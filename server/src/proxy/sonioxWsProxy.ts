/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Soniox Unified Real-Time WebSocket Proxy
 * Holds SONIOX_API_KEY strictly on the server.
 * Streams 16kHz PCM audio to wss://stt-rt.soniox.com/transcribe-websocket for
 * single-pipeline STT + 15-speaker diarization + automatic language identification
 * + semantic endpoint detection + simultaneous one-way/two-way translation.
 *
 * Cost-Optimization Architecture:
 * - Lazy Upstream Dial (Wake-on-Audio): never opens a billed Soniox stream until
 *   actual speech PCM frames arrive from the client.
 * - Transparent Idle & Mute Hibernation: cleanly closes ONLY the upstream Soniox
 *   WebSocket after extended silence (default 12s) or explicit mute pause (default 1.5s)
 *   while keeping the client socket open, eliminating idle stream billing ($0 during pauses).
 * - Seamless Re-Wake: buffers initial PCM frames during the ~100ms upstream handshake so
 *   zero syllables are dropped when speech resumes.
 * - Enforces server-authoritative quota deduction and hard 4002 cutoff at 0 seconds.
 */

import crypto from 'node:crypto'
import https from 'node:https'
import { IncomingMessage } from 'node:http'
import { WebSocket, RawData } from 'ws'
import { GatewayConfig, SonioxTranslationMode } from '../config.js'
import { AuthenticatedUser } from '../security/authVerifier.js'
import { GatewayRateLimiter } from '../security/rateLimiter.js'
import { QuotaStore } from '../quota/quotaStore.js'
import { primeTranslateQuotaCache } from './geminiStreamProxy.js'
import { trackQuotaFlush } from '../quota/pendingFlushes.js'
import { SonioxSessionTelemetry } from '../telemetry/sonioxTelemetryRecorder.js'

const sharedSonioxTlsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 256,
  maxFreeSockets: 64,
  maxCachedSessions: 256
})
const MAX_CONSECUTIVE_QUOTA_SYNC_ERRORS = 12

const WS_CLOSE_QUOTA_EXHAUSTED = 4002
const WS_CLOSE_CONCURRENCY_LIMIT = 4003
export const WS_CLOSE_SESSION_SUPERSEDED = 4009
const WS_CLOSE_UPSTREAM_UNAVAILABLE = 4011

const DEFAULT_SONIOX_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'
const MAX_PENDING_AUDIO_CHUNKS = 300
const MAX_GLOSSARY_TERMS = 50

const ALLOWED_LANGUAGES = new Set([
  'af', 'sq', 'ar', 'az', 'eu', 'be', 'bn', 'bs', 'bg', 'ca',
  'zh', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'gl',
  'de', 'el', 'gu', 'he', 'hi', 'hu', 'id', 'it', 'ja', 'kn',
  'kk', 'ko', 'lv', 'lt', 'mk', 'ms', 'ml', 'mr', 'no', 'fa',
  'pl', 'pt', 'pa', 'ro', 'ru', 'sr', 'sk', 'sl', 'es', 'sw',
  'sv', 'tl', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'vi', 'cy'
])

const DOMAIN_CONTEXT_LABELS: Record<string, string> = {
  medical: 'Clinical medical interpretation (ICD-10, dosages, vitals)',
  legal: 'Legal courtroom interpretation (statutory terms)',
  technical: 'Software and systems engineering interpretation',
  business: 'Corporate finance and business negotiation',
  general: 'Real-time bilingual interpretation'
}

export interface SonioxInitPayloadParams {
  model: string
  sampleRate: number
  sourceLang: string
  targetLang: string
  operatingMode: 'translate' | 'conversation'
  domainId: string
  endpointDelayMs: number
  glossaryTerms?: string[]
  /**
   * 'none' (default): STT-Only (~$0.12/hr) — omits Soniox translation and generic domain context
   * so Gemini 2.5 Flash-Lite performs translation & domain prompting at ~40x lower token cost.
   * 'unified': Legacy Soniox built-in simultaneous translation (~$0.18/hr).
   */
  translationMode?: SonioxTranslationMode
}

/**
 * Normalizes and case-insensitively deduplicates glossary terms to avoid wasting
 * Soniox input text tokens on repeated or blank entries.
 */
export function normalizeGlossaryTerms(rawTerms?: string[]): string[] {
  if (!rawTerms || rawTerms.length === 0) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of rawTerms) {
    const cleaned = raw.trim()
    if (cleaned.length === 0 || cleaned.length > 80) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
    if (result.length >= MAX_GLOSSARY_TERMS) break
  }
  return result
}

/**
 * Pure builder for the Soniox WebSocket initial configuration message (exported for unit tests).
 * Never includes api_key (authenticated strictly via HTTP Authorization: Bearer header).
 */
export function buildSonioxConfigMessage(params: SonioxInitPayloadParams): Record<string, unknown> {
  const safeSource = ALLOWED_LANGUAGES.has(params.sourceLang) ? params.sourceLang : 'en'
  const safeTarget = ALLOWED_LANGUAGES.has(params.targetLang) ? params.targetLang : 'es'
  const isTwoWay = params.operatingMode === 'conversation' && safeSource !== safeTarget
  const isUnifiedTranslation = (params.translationMode ?? 'none') === 'unified'

  const languageHints = isTwoWay
    ? Array.from(new Set([safeSource, safeTarget]))
    : [safeSource]

  const cleanTerms = normalizeGlossaryTerms(params.glossaryTerms)

  const payload: Record<string, unknown> = {
    model: params.model || 'stt-rt-v6',
    audio_format: 'pcm_s16le',
    sample_rate: params.sampleRate,
    num_channels: 1,
    language_hints: languageHints,
    language_hints_strict: true,
    enable_speaker_diarization: true,
    enable_language_identification: true,
    // Per Soniox official guidance for calls & meetings: disable endpoint detection when
    // speaker diarization accuracy is the priority so the model retains full speaker context
    // and avoids premature mid-sentence splits across brief breaths.
    enable_endpoint_detection: false
  }

  if (isUnifiedTranslation) {
    const domainValue = DOMAIN_CONTEXT_LABELS[params.domainId] || DOMAIN_CONTEXT_LABELS.general
    const context: Record<string, unknown> = {
      general: [{ key: 'domain', value: domainValue }]
    }
    if (cleanTerms.length > 0) {
      context.terms = cleanTerms
    }
    payload.context = context
    payload.translation = isTwoWay
      ? {
          type: 'two_way',
          language_a: safeSource,
          language_b: safeTarget
        }
      : {
          type: 'one_way',
          target_language: safeTarget
        }
  } else if (cleanTerms.length > 0) {
    // STT-Only mode (~$0.12/hr): omit generic domain context & translation to avoid $4/1M input
    // and output token overhead on wake-ups; only pass explicit user glossary terms when present.
    payload.context = {
      terms: cleanTerms
    }
  }

  return payload
}

export async function handleSonioxWebSocketProxy(params: {
  clientSocket: WebSocket
  req: IncomingMessage
  user: AuthenticatedUser
  config: GatewayConfig
  quotaStore: QuotaStore
  rateLimiter: GatewayRateLimiter
  isConnectionSuperseded?: () => boolean
  replaceSameSessionSocket?: () => boolean
  onSessionAcquired?: (releaseCallback: () => void) => void
}): Promise<void> {
  const {
    clientSocket,
    req,
    user,
    config,
    quotaStore,
    rateLimiter,
    isConnectionSuperseded,
    replaceSameSessionSocket,
    onSessionAcquired
  } = params
  const sessionId = `soniox-${crypto.randomUUID()}`

  // Guard against client disconnect while async quota lookup is in flight (prevents permanent 4003 lockout & timer leak)
  let disconnectedEarly = clientSocket.readyState !== WebSocket.OPEN
  const onEarlyClose = (): void => {
    disconnectedEarly = true
  }
  clientSocket.once('close', onEarlyClose)
  clientSocket.once('error', onEarlyClose)

  let quota: Awaited<ReturnType<QuotaStore['getOrCreateUserQuota']>>
  try {
    quota = await quotaStore.getOrCreateUserQuota(user.userId)
  } catch (err) {
    clientSocket.removeListener('close', onEarlyClose)
    clientSocket.removeListener('error', onEarlyClose)
    if (config.nodeEnv !== 'production') {
      console.warn(
        '[DUALAI-GATEWAY] Soniox WS quota lookup failed:',
        err instanceof Error ? err.message : err
      )
    }
    if (clientSocket.readyState === WebSocket.OPEN) {
      try {
        clientSocket.send(
          JSON.stringify({
            type: 'dualai_error',
            code: 'QUOTA_SYNC_ERROR',
            message: 'Unable to verify account quota right now. Please try again.'
          })
        )
        clientSocket.close(WS_CLOSE_UPSTREAM_UNAVAILABLE, 'QUOTA_LOOKUP_FAILED')
      } catch {
        // ignore close error
      }
    }
    return
  }
  clientSocket.removeListener('close', onEarlyClose)
  clientSocket.removeListener('error', onEarlyClose)

  if (disconnectedEarly || isConnectionSuperseded?.() || clientSocket.readyState !== WebSocket.OPEN) {
    if (isConnectionSuperseded?.() && clientSocket.readyState === WebSocket.OPEN) {
      try {
        clientSocket.close(1000, 'Replaced by newer connection from same session')
      } catch {
        // ignore close error
      }
    }
    return
  }
  if (quota.subscriptionStatus === 'canceled') {
    clientSocket.send(
      JSON.stringify({
        type: 'dualai_error',
        code: 'SUBSCRIPTION_CANCELED',
        message: 'Your subscription has ended. Upgrade your plan to continue.'
      })
    )
    clientSocket.close(WS_CLOSE_QUOTA_EXHAUSTED, 'SUBSCRIPTION_CANCELED')
    return
  }

  if (quota.remainingSeconds <= 0) {
    clientSocket.send(
      JSON.stringify({
        type: 'dualai_error',
        code: 'QUOTA_EXHAUSTED',
        message: 'Your interpretation quota has been exhausted. Upgrade your plan to continue.'
      })
    )
    clientSocket.close(WS_CLOSE_QUOTA_EXHAUSTED, 'QUOTA_EXHAUSTED')
    return
  }

  primeTranslateQuotaCache(user.userId, quota.remainingSeconds, quota.subscriptionStatus)

  // Enforce strict single-stream concurrent session cap (1 Soniox stream per user session).
  // If the same authenticated device session is reconnecting (e.g. mid-live mode/language switch
  // or Wi-Fi recovery), cleanly evict its stale socket before rejecting with 4003.
  const maxSockets = quota.maxConcurrentSessions
  let acquired = rateLimiter.acquireSession(user.userId, sessionId, maxSockets)
  if (!acquired && replaceSameSessionSocket?.()) {
    acquired = rateLimiter.acquireSession(user.userId, sessionId, maxSockets)
  }
  if (!acquired) {
    clientSocket.send(
      JSON.stringify({
        type: 'dualai_error',
        code: 'CONCURRENCY_LIMIT',
        message: 'Maximum concurrent active interpretation sessions reached for your plan.'
      })
    )
    clientSocket.close(WS_CLOSE_CONCURRENCY_LIMIT, 'CONCURRENCY_LIMIT')
    return
  }

  if (!config.sonioxApiKey && config.nodeEnv === 'production') {
    rateLimiter.releaseSession(user.userId, sessionId)
    clientSocket.send(
      JSON.stringify({
        type: 'dualai_error',
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'Speech translation provider is not configured on Gateway.'
      })
    )
    clientSocket.close(WS_CLOSE_UPSTREAM_UNAVAILABLE, 'PROVIDER_NOT_CONFIGURED')
    return
  }

  const parsedUrl = new URL(req.url || '/v1/stt', 'http://localhost')
  const requestedSource = (
    parsedUrl.searchParams.get('sourceLang') ||
    parsedUrl.searchParams.get('language') ||
    'en'
  ).toLowerCase()
  const requestedTarget = (parsedUrl.searchParams.get('targetLang') || 'es').toLowerCase()
  const sourceLang = ALLOWED_LANGUAGES.has(requestedSource) ? requestedSource : 'en'
  const targetLang = ALLOWED_LANGUAGES.has(requestedTarget) ? requestedTarget : 'es'
  const rawMode = (parsedUrl.searchParams.get('mode') || 'conversation').toLowerCase()
  const operatingMode: 'translate' | 'conversation' =
    rawMode === 'translate' ? 'translate' : 'conversation'
  const domainId = (parsedUrl.searchParams.get('domain') || 'general').toLowerCase()
  const rawEndpointDelay = Number(parsedUrl.searchParams.get('endpointDelayMs') || '2000')
  const endpointDelayMs = Math.max(
    500,
    Math.min(3000, Number.isFinite(rawEndpointDelay) ? rawEndpointDelay : 2000)
  )
  const rawSampleRate = Number(parsedUrl.searchParams.get('sampleRate') || '16000')
  const sampleRate = [16000, 24000, 44100, 48000].includes(rawSampleRate) ? rawSampleRate : 16000
  const channelMode = parsedUrl.searchParams.get('route') || 'system'
  const rawTerms = parsedUrl.searchParams.get('terms') || ''
  const glossaryTerms = normalizeGlossaryTerms(rawTerms ? rawTerms.split(',') : [])

  const sonioxWsUrl = config.sonioxWsUrl || DEFAULT_SONIOX_WS_URL
  const isSttOnly = config.sonioxTranslationMode !== 'unified'
  const providerLabel = config.sonioxApiKey
    ? isSttOnly
      ? 'soniox-stt'
      : 'soniox-unified'
    : 'gateway-dev-mock'
  const idleHibernateMs = Math.max(500, config.sonioxIdleHibernateMs || 3500)
  const finalizeDrainMs = Math.max(150, config.sonioxFinalizeDrainMs || 4000)

  if (config.nodeEnv !== 'production') {
    console.log(
      `[DUALAI-GATEWAY] WS /v1/stt (${isSttOnly ? 'Soniox STT-Only + Gemini Live' : 'Soniox Unified'}, lazy-dial) connected (mode=${operatingMode}, pair=${sourceLang}<->${targetLang}, rate=${sampleRate}Hz, domain=${domainId})`
    )
  }

  let upstreamSocket: WebSocket | null = null
  let upstreamReady = false
  let isDrainingForHibernate = false
  let sentFinalizeSinceLastAudio = false
  let sawFinSinceLastFinalize = false
  let lastFinalizeSentAtMs = 0
  let pendingFinalizeOnOpen = false
  let pendingPauseOnOpen = false
  const pendingAudioQueue: Buffer[] = []
  let meterTimer: ReturnType<typeof setInterval> | null = null
  let idleHibernateTimer: ReturnType<typeof setTimeout> | null = null
  let drainCloseTimer: ReturnType<typeof setTimeout> | null = null
  let lastMeterTimestamp = Date.now()
  let receivedAudioInWindow = false
  let loggedFirstAudio = false
  let cleanedUp = false

  const telemetry = new SonioxSessionTelemetry({
    enabled: config.nodeEnv === 'development' && Boolean(config.sonioxApiKey),
    sessionId,
    model: config.sonioxModel,
    mode: operatingMode,
    pair: `${sourceLang}<->${targetLang}`,
    domain: domainId,
    sampleRate
  })

  const clearHibernateTimers = (): void => {
    if (idleHibernateTimer) {
      clearTimeout(idleHibernateTimer)
      idleHibernateTimer = null
    }
    if (drainCloseTimer) {
      clearTimeout(drainCloseTimer)
      drainCloseTimer = null
    }
    isDrainingForHibernate = false
  }

  const notifyClientStreamReset = (): void => {
    if (clientSocket.readyState === WebSocket.OPEN) {
      try {
        clientSocket.send(JSON.stringify({ type: 'soniox_stream_reset' }))
      } catch {
        // ignore send error
      }
    }
  }

  const detachAndCloseUpstream = (reason: string): void => {
    clearHibernateTimers()
    pendingAudioQueue.length = 0
    pendingFinalizeOnOpen = false
    pendingPauseOnOpen = false
    sentFinalizeSinceLastAudio = false
    sawFinSinceLastFinalize = false
    if (!upstreamSocket) return
    telemetry.recordUpstreamClosed(reason === 'Idle hibernation' ? 'hibernate' : 'close')
    const sock = upstreamSocket
    upstreamSocket = null
    upstreamReady = false
    sock.removeAllListeners()
    // Swallow teardown errors when closing a mid-handshake CONNECTING upstream socket
    sock.on('error', () => undefined)
    if (sock.readyState === WebSocket.OPEN) {
      sock.close(1000, reason)
    } else if (sock.readyState === WebSocket.CONNECTING) {
      sock.terminate()
    }
    notifyClientStreamReset()
  }

  const beginUpstreamHibernate = (): void => {
    if (idleHibernateTimer) {
      clearTimeout(idleHibernateTimer)
      idleHibernateTimer = null
    }
    if (cleanedUp || !upstreamSocket) return

    if (upstreamSocket.readyState === WebSocket.OPEN && upstreamReady) {
      const now = Date.now()
      if (!sentFinalizeSinceLastAudio) {
        sentFinalizeSinceLastAudio = true
        sawFinSinceLastFinalize = false
        lastFinalizeSentAtMs = now
        upstreamSocket.send(JSON.stringify({ type: 'finalize' }))
        telemetry.recordFinalizeSent()
      }
      if (!sawFinSinceLastFinalize) {
        const elapsedSinceFinalize = Math.max(0, now - lastFinalizeSentAtMs)
        const remainingDrainMs = Math.max(150, finalizeDrainMs - elapsedSinceFinalize)
        isDrainingForHibernate = true
        if (drainCloseTimer) {
          clearTimeout(drainCloseTimer)
        }
        drainCloseTimer = setTimeout(() => {
          drainCloseTimer = null
          if (!cleanedUp && isDrainingForHibernate) {
            if (config.nodeEnv !== 'production') {
              console.log('[DUALAI-GATEWAY] Upstream Soniox hibernated after silence drain')
            }
            detachAndCloseUpstream('Idle hibernation')
          }
        }, remainingDrainMs)
        return
      }
    }

    if (config.nodeEnv !== 'production') {
      console.log('[DUALAI-GATEWAY] Upstream Soniox hibernated (zero idle billing)')
    }
    detachAndCloseUpstream('Idle hibernation')
  }

  const scheduleIdleHibernate = (delayMs: number): void => {
    clearHibernateTimers()
    if (cleanedUp || !upstreamSocket) return
    idleHibernateTimer = setTimeout(() => {
      beginUpstreamHibernate()
    }, delayMs)
  }

  const ensureUpstreamConnected = (): void => {
    if (cleanedUp || !config.sonioxApiKey || upstreamSocket) return

    const sock = new WebSocket(sonioxWsUrl, {
      headers: {
        Authorization: `Bearer ${config.sonioxApiKey}`
      },
      handshakeTimeout: 8000,
      ...(sonioxWsUrl.startsWith('wss://') ? { agent: sharedSonioxTlsAgent } : {})
    })
    upstreamSocket = sock
    upstreamReady = false
    isDrainingForHibernate = false

    sock.on('open', () => {
      if (cleanedUp || upstreamSocket !== sock) {
        sock.close(1000, 'Stale upstream closed')
        return
      }

      const initPayload = buildSonioxConfigMessage({
        model: config.sonioxModel,
        sampleRate,
        sourceLang,
        targetLang,
        operatingMode,
        domainId,
        endpointDelayMs,
        glossaryTerms,
        translationMode: config.sonioxTranslationMode
      })

      sock.send(JSON.stringify(initPayload))
      upstreamReady = true
      telemetry.recordUpstreamOpened(initPayload)

      if (config.nodeEnv !== 'production') {
        console.log(
          `[DUALAI-GATEWAY] Upstream ${isSttOnly ? 'Soniox STT-Only' : 'Soniox Unified'} awake (model=${config.sonioxModel}, mode=${operatingMode}, pair=${sourceLang}<->${targetLang})`
        )
      }

      // Flush all PCM audio captured while handshake completed
      while (pendingAudioQueue.length > 0 && sock.readyState === WebSocket.OPEN) {
        const chunk = pendingAudioQueue.shift()
        if (chunk) {
          sock.send(chunk, { binary: true })
          telemetry.recordAudioBytesSent(chunk.length)
        }
      }

      if ((pendingFinalizeOnOpen || pendingPauseOnOpen) && sock.readyState === WebSocket.OPEN) {
        pendingFinalizeOnOpen = false
        pendingPauseOnOpen = false
        sentFinalizeSinceLastAudio = true
        sawFinSinceLastFinalize = false
        lastFinalizeSentAtMs = Date.now()
        sock.send(JSON.stringify({ type: 'finalize' }))
        telemetry.recordFinalizeSent()
        beginUpstreamHibernate()
        return
      }

      scheduleIdleHibernate(idleHibernateMs)
    })

    sock.on('message', (data: RawData) => {
      if (cleanedUp || upstreamSocket !== sock || clientSocket.readyState !== WebSocket.OPEN) return

      try {
        const parsed = JSON.parse(data.toString()) as {
          tokens?: unknown[]
          finished?: boolean
          final_audio_proc_ms?: number
          total_audio_proc_ms?: number
          error_code?: number
          error_message?: string
        }

        telemetry.recordSonioxResponse(parsed)

        if (parsed.error_code || parsed.error_message) {
          const errCode = parsed.error_code ?? 'unknown'
          const errMsg = String(parsed.error_message || '').slice(0, 180)
          console.warn(
            `[DUALAI-GATEWAY] Upstream Soniox error (code=${errCode}): ${errMsg || 'no message'}`
          )
          // Mark upstream unhealthy immediately so we never bill quota for failed upstream frames
          upstreamReady = false
          const isAuthOrBilling =
            parsed.error_code === 401 || parsed.error_code === 403 || parsed.error_code === 402
          if (isAuthOrBilling) {
            clientSocket.send(
              JSON.stringify({
                type: 'dualai_error',
                code: 'UPSTREAM_SONIOX_ERROR',
                message:
                  'Real-time transcription service is temporarily unavailable. Please try again shortly.'
              })
            )
            detachAndCloseUpstream('Upstream Soniox auth or billing error')
            cleanup(WS_CLOSE_UPSTREAM_UNAVAILABLE, 'UPSTREAM_SONIOX_ERROR')
          } else {
            // Transient upstream error (e.g. Soniox 408 timeout / stream recycle):
            // silently reset upstream socket so lazy-dial transparently reconnects on next PCM frame.
            detachAndCloseUpstream('Recovering transient Soniox stream error')
          }
          return
        }

        if (Array.isArray(parsed.tokens) || parsed.finished) {
          const rawTokens = Array.isArray(parsed.tokens)
            ? (parsed.tokens as Array<{ translation_status?: string }>)
            : []
          const relayedTokens = isSttOnly
            ? rawTokens.filter((tok) => tok?.translation_status !== 'translation')
            : rawTokens
          clientSocket.send(
            JSON.stringify({
              type: 'soniox_tokens',
              tokens: relayedTokens,
              finished: Boolean(parsed.finished),
              translationMode: isSttOnly ? 'none' : 'unified'
            })
          )
        }

        const sawFinToken =
          Array.isArray(parsed.tokens) &&
          (parsed.tokens as Array<{ text?: string }>).some((tok) => tok?.text === '<fin>')

        if (parsed.finished || sawFinToken) {
          sawFinSinceLastFinalize = true
          if (isDrainingForHibernate) {
            detachAndCloseUpstream('Idle hibernation')
          }
        }
      } catch {
        // Drop malformed upstream frames safely
      }
    })

    sock.on('error', () => {
      if (cleanedUp || upstreamSocket !== sock) return
      if (clientSocket.readyState === WebSocket.OPEN) {
        clientSocket.send(
          JSON.stringify({
            type: 'dualai_error',
            code: 'UPSTREAM_SONIOX_ERROR',
            message: 'Upstream Soniox speech translation link interrupted.'
          })
        )
      }
    })

    sock.on('close', (code) => {
      // Only handle unexpected drops of the active upstream socket
      if (cleanedUp || upstreamSocket !== sock) return
      upstreamSocket = null
      upstreamReady = false
      clearHibernateTimers()
      // P0-5: If upstream Soniox closed with clean 1000 (e.g. session max duration recycle),
      // keep clientSocket open so lazy-dial transparently re-establishes Soniox on the next audio frame
      // instead of sending 1000 to client (which mimics manual Stop and kills transcription silently).
      if (code === 1000) {
        notifyClientStreamReset()
        return
      }
      cleanup(WS_CLOSE_UPSTREAM_UNAVAILABLE, 'Upstream closed')
    })
  }

  const safeMeterChannel = ['system', 'mic', 'bilateral', 'app'].includes(channelMode)
    ? channelMode
    : 'system'
  const flushIntervalMs = Math.max(1000, config.quotaMeterIntervalMs)
  const tickIntervalMs = Math.min(5000, flushIntervalMs)
  let lastFlushTimestamp = Date.now()
  let lastKnownRemainingSeconds = quota.remainingSeconds
  let isMetering = false
  let pendingMeteredSeconds = 0
  let consecutiveQuotaSyncErrors = 0

  const cleanup = (closeCode?: number, closeReason?: string): void => {
    if (cleanedUp) return
    cleanedUp = true

    if (meterTimer) {
      clearInterval(meterTimer)
      meterTimer = null
    }

    if (closeCode !== WS_CLOSE_QUOTA_EXHAUSTED) {
      if (receivedAudioInWindow) {
        receivedAudioInWindow = false
        const finalElapsedSec = Math.max(1, Math.round((Date.now() - lastMeterTimestamp) / 1000))
        pendingMeteredSeconds += finalElapsedSec
      }
      if (pendingMeteredSeconds > 0) {
        const finalSecondsToDeduct = pendingMeteredSeconds
        pendingMeteredSeconds = 0
        void trackQuotaFlush(quotaStore
          .deductSeconds(user.userId, sessionId, finalSecondsToDeduct, safeMeterChannel))
          .then((updated) => {
            telemetry.recordQuotaDeducted(finalSecondsToDeduct)
            primeTranslateQuotaCache(
              user.userId,
              updated.remainingSeconds,
              updated.exhausted ? 'exhausted' : quota.subscriptionStatus
            )
          })
          .catch(() => undefined)
      }
    }

    detachAndCloseUpstream('Proxy session closed')
    telemetry.finish()
    rateLimiter.releaseSession(user.userId, sessionId)

    if (
      closeCode &&
      (clientSocket.readyState === WebSocket.OPEN || clientSocket.readyState === WebSocket.CONNECTING)
    ) {
      clientSocket.close(closeCode, closeReason || 'Session ended')
    }
  }

  onSessionAcquired?.(() => cleanup(1000, 'Replaced by newer connection from same session'))

  // Send authoritative initial quota & engine handshake to client immediately (before lazy upstream dial)
  if (clientSocket.readyState === WebSocket.OPEN) {
    clientSocket.send(
      JSON.stringify({
        type: 'dualai_quota',
        remainingSeconds: quota.remainingSeconds,
        totalAllocatedSeconds: quota.totalAllocatedSeconds,
        planId: quota.planId,
        provider: providerLabel
      })
    )
  }

  // Authoritative server-side quota metering loop:
  // Samples active speech at <=5s precision while batching DB writes every `flushIntervalMs` (default 25s,
  // tightening to per-tick precision inside the final 30s of quota) and tolerating up to 12 transient DB errors.
  meterTimer = setInterval(async () => {
    if (cleanedUp) return
    const now = Date.now()
    const elapsedSec = Math.max(1, Math.round((now - lastMeterTimestamp) / 1000))
    lastMeterTimestamp = now

    if (receivedAudioInWindow) {
      receivedAudioInWindow = false
      pendingMeteredSeconds += elapsedSec
    }

    if (isMetering || pendingMeteredSeconds <= 0) return

    const nearExhaustion = lastKnownRemainingSeconds - pendingMeteredSeconds <= 30
    const flushDue = now - lastFlushTimestamp >= flushIntervalMs
    if (!nearExhaustion && !flushDue) return

    isMetering = true
    lastFlushTimestamp = now
    const secondsToDeduct = pendingMeteredSeconds
    pendingMeteredSeconds = 0

    try {
      const updated = await quotaStore.deductSeconds(
        user.userId,
        sessionId,
        secondsToDeduct,
        safeMeterChannel
      )
      consecutiveQuotaSyncErrors = 0
      lastKnownRemainingSeconds = updated.remainingSeconds
      telemetry.recordQuotaDeducted(secondsToDeduct)
      primeTranslateQuotaCache(
        user.userId,
        updated.remainingSeconds,
        updated.exhausted ? 'exhausted' : quota.subscriptionStatus
      )

      if (clientSocket.readyState === WebSocket.OPEN) {
        clientSocket.send(
          JSON.stringify({
            type: 'dualai_quota',
            remainingSeconds: updated.remainingSeconds,
            totalAllocatedSeconds: updated.totalAllocatedSeconds,
            planId: quota.planId,
            provider: providerLabel
          })
        )
      }

      if (updated.exhausted) {
        if (clientSocket.readyState === WebSocket.OPEN) {
          clientSocket.send(
            JSON.stringify({
              type: 'dualai_error',
              code: 'QUOTA_EXHAUSTED',
              message: 'Interpretation quota exhausted. Upgrade your plan to continue.'
            })
          )
        }
        cleanup(WS_CLOSE_QUOTA_EXHAUSTED, 'QUOTA_EXHAUSTED')
      }
    } catch {
      pendingMeteredSeconds += secondsToDeduct
      consecutiveQuotaSyncErrors += 1
      if (consecutiveQuotaSyncErrors >= MAX_CONSECUTIVE_QUOTA_SYNC_ERRORS) {
        cleanup(WS_CLOSE_UPSTREAM_UNAVAILABLE, 'QUOTA_SYNC_ERROR')
      }
    } finally {
      isMetering = false
    }
  }, tickIntervalMs)

  clientSocket.on('message', (data: RawData, isBinary: boolean) => {
    if (cleanedUp) return

    if (isBinary) {
      sentFinalizeSinceLastAudio = false
      sawFinSinceLastFinalize = false

      if (!loggedFirstAudio && config.nodeEnv !== 'production') {
        loggedFirstAudio = true
        console.log('[DUALAI-GATEWAY] WS /v1/stt (Soniox) receiving live binary PCM frames')
      }

      if (config.sonioxApiKey) {
        if (!upstreamSocket) {
          ensureUpstreamConnected()
        } else {
          // Audio resumed during warm window or drain grace period: cancel hibernation
          isDrainingForHibernate = false
          scheduleIdleHibernate(idleHibernateMs)
        }

        const buf = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.isBuffer(data)
            ? data
            : Buffer.from(data as ArrayBuffer)
        if (upstreamSocket && upstreamReady && upstreamSocket.readyState === WebSocket.OPEN) {
          receivedAudioInWindow = true
          upstreamSocket.send(buf, { binary: true })
          telemetry.recordAudioBytesSent(buf.length)
        } else if (upstreamSocket) {
          // Preserve opening word onsets during slow handshakes; only drop overflow tail beyond ~9.6s
          if (pendingAudioQueue.length < MAX_PENDING_AUDIO_CHUNKS) {
            pendingAudioQueue.push(buf)
          } else {
            console.warn(
              `[DUALAI-GATEWAY] Soniox pendingAudioQueue saturated (${MAX_PENDING_AUDIO_CHUNKS} chunks); dropping overflow frame to preserve word onsets`
            )
          }
        }
      } else {
        // Test / mock mode without upstream key still exercises quota metering
        receivedAudioInWindow = true
      }
      return
    }

    // Allow strictly whitelisted Soniox control messages (keepalive / finalize / pause)
    try {
      const parsed = JSON.parse(data.toString()) as { type?: string }
      const ctrl = parsed.type?.toLowerCase()

      if (ctrl === 'pause') {
        // Explicit mute/pause: finalize active speech and drain until <fin> (capped at finalizeDrainMs)
        if (upstreamSocket && upstreamReady && upstreamSocket.readyState === WebSocket.OPEN) {
          if (!sentFinalizeSinceLastAudio) {
            sentFinalizeSinceLastAudio = true
            sawFinSinceLastFinalize = false
            lastFinalizeSentAtMs = Date.now()
            upstreamSocket.send(JSON.stringify({ type: 'finalize' }))
            telemetry.recordFinalizeSent()
          }
          beginUpstreamHibernate()
        } else if (upstreamSocket) {
          // Preserve pendingAudioQueue and finalize/hibernate as soon as upstream opens
          pendingPauseOnOpen = true
        }
        return
      }

      if (ctrl === 'finalize') {
        if (upstreamSocket && upstreamReady && upstreamSocket.readyState === WebSocket.OPEN) {
          sentFinalizeSinceLastAudio = true
          sawFinSinceLastFinalize = false
          lastFinalizeSentAtMs = Date.now()
          upstreamSocket.send(JSON.stringify({ type: 'finalize' }))
          telemetry.recordFinalizeSent()
          beginUpstreamHibernate()
        } else if (upstreamSocket) {
          // Queue finalize after buffered opening PCM frames so trailing words are never stuck unfinalized
          pendingFinalizeOnOpen = true
        }
        return
      }

      if (ctrl === 'keepalive') {
        // Always acknowledge client liveness ($0 Soniox cost) so client detects half-open zombie sockets
        if (clientSocket.readyState === WebSocket.OPEN) {
          try {
            clientSocket.send(JSON.stringify({ type: 'keepalive_ack' }))
          } catch {
            // ignore send error
          }
        }
        // Only forward keepalive while upstream is actively warm (not hibernated or draining)
        if (
          upstreamSocket &&
          upstreamReady &&
          !isDrainingForHibernate &&
          upstreamSocket.readyState === WebSocket.OPEN
        ) {
          upstreamSocket.send(JSON.stringify({ type: 'keepalive' }))
          telemetry.recordKeepalive(true)
        } else {
          telemetry.recordKeepalive(false)
        }
      }
    } catch {
      // Ignore malformed control frames
    }
  })

  clientSocket.on('close', () => cleanup())
  clientSocket.on('error', () => cleanup())
}
