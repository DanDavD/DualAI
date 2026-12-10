/**
 * DUALAI - Zero-Trust Gateway WebSocket STT Client
 * Connects exclusively to the DualAI Cloud Gateway (/v1/stt) using the user's Bearer JWT.
 * Zero upstream Deepgram API keys ever exist in this client or renderer bundle.
 * Receives relayed interim/final transcript frames and authoritative server quota updates.
 */

import { ChannelId } from '../../../../types/audio'
import { DomainId } from '../../../../types/domain'
import {
  SttClientCallbacks,
  SttClientConfig,
  SttConnectionState,
  TranscriptToken,
  TranscriptUtterance
} from '../../../../types/stt'
import { getGatewayWsUrl } from '../../services/gatewayAuthService'
import {
  SonioxRawToken,
  SonioxStreamAssembler,
  UnifiedTurnSnapshot
} from './sonioxStreamAssembler'

export interface RelayedWord {
  word: string
  start: number
  end: number
  confidence: number
  punctuated_word?: string
  speaker?: number
  speaker_confidence?: number
  language?: string
}

export interface DeepgramSpeakerSegment {
  speakerId?: string
  speakerLabel: string
  speakerConfidence?: number
  text: string
  tokens: TranscriptToken[]
  averageConfidence: number
  language?: string
}

const SINGLE_CHAR_OR_DIGIT_WORD_REGEX = /^(?:[\p{L}]|\d+)$/u

/**
 * Smooths transient 1-2 word Deepgram diarization speaker-ID blips flanked by the same speaker
 * (e.g. [S0, S1, S0] -> [S0, S0, S0], or low-confidence [S0, S1, S1, S0] -> [S0, S0, S0, S0])
 * without erasing genuine multi-word speaker interruptions.
 */
function smoothDiarizationBlips(words: RelayedWord[]): Array<number | undefined> {
  const speakers: Array<number | undefined> = words.map((w) =>
    typeof w.speaker === 'number' && Number.isFinite(w.speaker) ? w.speaker : undefined
  )
  const n = speakers.length
  if (n < 3) return speakers

  // Pass 1: 1-word ABA blip [S0, S1, S0] -> [S0, S0, S0]
  for (let i = 1; i < n - 1; i++) {
    const prev = speakers[i - 1]
    const curr = speakers[i]
    const next = speakers[i + 1]
    if (prev !== undefined && next !== undefined && prev === next && curr !== undefined && curr !== prev) {
      speakers[i] = prev
    }
  }

  // Pass 2: 2-word low-confidence ABBA blip [S0, S1, S1, S0] when speaker_confidence < 0.72
  for (let i = 1; i < n - 2; i++) {
    const prev = speakers[i - 1]
    const next = speakers[i + 2]
    if (
      prev !== undefined &&
      next !== undefined &&
      prev === next &&
      speakers[i] !== undefined &&
      speakers[i] === speakers[i + 1] &&
      speakers[i] !== prev
    ) {
      const c1 = words[i].speaker_confidence
      const c2 = words[i + 1].speaker_confidence
      const isLowConf =
        (typeof c1 === 'number' && c1 < 0.72) || (typeof c2 === 'number' && c2 < 0.72)
      if (isLowConf) {
        speakers[i] = prev
        speakers[i + 1] = prev
      }
    }
  }

  return speakers
}

/**
 * Splits a single Deepgram Results word array into ordered contiguous speaker runs
 * so mid-frame speaker interruptions (e.g. Speaker 0 -> Speaker 1) emit separate
 * utterances and trigger immediate 0ms paragraph separation in ParagraphTurnAccumulator.
 * Clamps word languages to `allowedLanguages` when provided and excludes isolated single-letter
 * spelled tokens ("a l a l I n a") from language voting and mid-frame language splits.
 */
export function splitDeepgramWordsBySpeaker(params: {
  words: RelayedWord[]
  fallbackTranscript: string
  fallbackConfidence: number
  alternativeLanguages?: string[]
  allowedLanguages?: string[]
  channelId: ChannelId
  utteranceIdPrefix: string
  confidenceThreshold: number
}): DeepgramSpeakerSegment[] {
  const {
    words,
    fallbackTranscript,
    fallbackConfidence,
    alternativeLanguages,
    allowedLanguages,
    channelId,
    utteranceIdPrefix,
    confidenceThreshold
  } = params

  const allowedSet =
    Array.isArray(allowedLanguages) && allowedLanguages.length > 0
      ? new Set(
          allowedLanguages
            .map((l) => (l || '').trim().toLowerCase().split(/[-_]/)[0])
            .filter(Boolean)
        )
      : null

  const clampLang = (lang?: string): string | undefined => {
    if (typeof lang !== 'string' || !lang.trim()) return undefined
    const base = lang.trim().toLowerCase().split(/[-_]/)[0]
    if (!base) return undefined
    if (allowedSet && !allowedSet.has(base)) return undefined
    return base
  }

  const defaultLabel = channelId === 'channel_a' ? 'Channel A (Mic)' : 'Speaker 1'
  const fallbackAltLang =
    Array.isArray(alternativeLanguages)
      ? alternativeLanguages.map((l) => clampLang(l)).find((l): l is string => Boolean(l))
      : undefined

  if (!Array.isArray(words) || words.length === 0) {
    const clean = fallbackTranscript.trim()
    if (!clean) return []
    return [
      {
        speakerId: channelId === 'channel_b' ? '1' : undefined,
        speakerLabel: defaultLabel,
        text: clean,
        tokens: [],
        averageConfidence: Math.round((fallbackConfidence || 0.9) * 100) / 100,
        language: fallbackAltLang
      }
    ]
  }

  const smoothedSpeakers = smoothDiarizationBlips(words)

  interface MutableRun {
    speakerNum?: number
    language?: string
    langCounts: Map<string, number>
    words: RelayedWord[]
  }

  const SENTENCE_END_WORD_REGEX = /[.!?。？！]["”'»)]*$/
  const isLanguageVotableToken = (rawText: string): boolean => {
    const bare = rawText.replace(/[^\p{L}\p{N}]/gu, '')
    if (!bare) return false
    return !SINGLE_CHAR_OR_DIGIT_WORD_REGEX.test(bare)
  }
  const normalizeWordLang = (w: RelayedWord): string | undefined => {
    const textPiece = (w.punctuated_word || w.word || '').trim()
    if (!isLanguageVotableToken(textPiece)) return undefined
    return clampLang(w.language)
  }
  const recordRunLang = (run: MutableRun, lang?: string): void => {
    if (!lang) return
    const nextCount = (run.langCounts.get(lang) || 0) + 1
    run.langCounts.set(lang, nextCount)
    const currentBest = run.language ? run.langCounts.get(run.language) || 0 : 0
    if (!run.language || nextCount >= currentBest) {
      run.language = lang
    }
  }

  const runs: MutableRun[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const textPiece = (w.punctuated_word || w.word || '').trim()
    if (!textPiece) continue
    const speakerNum = smoothedSpeakers[i]
    const wordLang = normalizeWordLang(w)
    const lastRun = runs[runs.length - 1]
    if (!lastRun) {
      const created: MutableRun = { speakerNum, langCounts: new Map(), words: [w] }
      recordRunLang(created, wordLang)
      runs.push(created)
      continue
    }

    const isDifferentSpeaker =
      speakerNum !== undefined &&
      lastRun.speakerNum !== undefined &&
      speakerNum !== lastRun.speakerNum

    let isMidFrameLanguageSwitch = false
    const dominantLangCount = lastRun.language ? lastRun.langCounts.get(lastRun.language) || 0 : 0
    if (
      !isDifferentSpeaker &&
      dominantLangCount >= 2 &&
      wordLang &&
      lastRun.language &&
      wordLang !== lastRun.language
    ) {
      const prevWord = lastRun.words[lastRun.words.length - 1]
      const prevText = (prevWord?.punctuated_word || prevWord?.word || '').trim()
      const prevEndedSentence = SENTENCE_END_WORD_REGEX.test(prevText)
      const nextWordLang = i + 1 < words.length ? normalizeWordLang(words[i + 1]) : undefined
      // Split on language switch at sentence boundary OR >= 2 consecutive real words in new language
      // (requires >= 2 words of prior dominant language so opening cognates/spellings never false-split)
      if (prevEndedSentence || nextWordLang === wordLang) {
        isMidFrameLanguageSwitch = true
      }
    }

    if (isDifferentSpeaker || isMidFrameLanguageSwitch) {
      const created: MutableRun = { speakerNum, langCounts: new Map(), words: [w] }
      recordRunLang(created, wordLang)
      runs.push(created)
    } else {
      if (lastRun.speakerNum === undefined && speakerNum !== undefined) {
        lastRun.speakerNum = speakerNum
      }
      recordRunLang(lastRun, wordLang)
      lastRun.words.push(w)
    }
  }

  const segments: DeepgramSpeakerSegment[] = []
  for (let runIdx = 0; runIdx < runs.length; runIdx++) {
    const run = runs[runIdx]
    const speakerId =
      run.speakerNum !== undefined ? String(run.speakerNum + 1) : channelId === 'channel_b' ? '1' : undefined
    const speakerLabel = speakerId ? `Speaker ${speakerId}` : defaultLabel

    let confSum = 0
    let speakerConfSum = 0
    let speakerConfCount = 0
    const langVotes = new Map<string, number>()
    let lastVotedLang: string | undefined
    const tokens: TranscriptToken[] = run.words.map((w, idx) => {
      const conf = typeof w.confidence === 'number' ? w.confidence : 0.88
      const roundedConf = Math.round(conf * 100) / 100
      confSum += roundedConf
      const spkConf =
        typeof w.speaker_confidence === 'number' && Number.isFinite(w.speaker_confidence)
          ? Math.round(w.speaker_confidence * 100) / 100
          : undefined
      if (spkConf !== undefined) {
        speakerConfSum += spkConf
        speakerConfCount += 1
      }
      const votableLang = normalizeWordLang(w)
      if (votableLang) {
        langVotes.set(votableLang, (langVotes.get(votableLang) || 0) + 1)
        lastVotedLang = votableLang
      }
      return {
        id: `${utteranceIdPrefix}-r${runIdx}-${idx}`,
        text: w.punctuated_word || w.word || '',
        confidence: roundedConf,
        isLowConfidence: roundedConf < confidenceThreshold,
        startTimeMs: Math.round((w.start || 0) * 1000),
        endTimeMs: Math.round((w.end || 0) * 1000),
        isPunctuated: Boolean(w.punctuated_word),
        speakerId,
        speakerConfidence: spkConf
      }
    })

    // Majority vote over real prose word languages avoids false switches from cognates & spelled letters
    let detectedLang: string | undefined = fallbackAltLang
    if (langVotes.size > 0) {
      let bestCount = -1
      for (const [lang, count] of langVotes.entries()) {
        if (count > bestCount || (count === bestCount && lang === lastVotedLang)) {
          bestCount = count
          detectedLang = lang
        }
      }
    }

    const joined = tokens
      .map((t) => t.text.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .trim()

    if (!joined) continue

    segments.push({
      speakerId,
      speakerLabel,
      speakerConfidence:
        speakerConfCount > 0 ? Math.round((speakerConfSum / speakerConfCount) * 100) / 100 : undefined,
      text: joined,
      tokens,
      averageConfidence:
        tokens.length > 0
          ? Math.round((confSum / tokens.length) * 100) / 100
          : Math.round((fallbackConfidence || 0.9) * 100) / 100,
      language: detectedLang
    })
  }

  return segments
}

interface RelayedGatewayMessage {
  type?: string
  code?: string
  message?: string
  provider?: string
  remainingSeconds?: number
  totalAllocatedSeconds?: number
  duration?: number
  is_final?: boolean
  speech_final?: boolean
  tokens?: SonioxRawToken[]
  finished?: boolean
  translationMode?: 'none' | 'unified'
  channel?: {
    alternatives?: Array<{
      transcript: string
      confidence: number
      words: RelayedWord[]
      languages?: string[]
    }>
  }
}

export interface GatewaySttExtraCallbacks {
  onQuotaUpdate?: (remainingSeconds: number, totalAllocatedSeconds: number) => void
  onQuotaExhausted?: (message: string) => void
  onSessionSuperseded?: (message: string) => void
  onConcurrencyLimit?: (message: string) => void
  onUnifiedDraft?: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedCommit?: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedCommitUpdate?: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedDraftDiscard?: (channelId: ChannelId, turnId: string) => void
}

const MAX_RECONNECT_AUDIO_CHUNKS = 220

export class GatewaySttClient {
  private channelId: ChannelId
  private config: SttClientConfig
  private accessToken: string
  private callbacks: SttClientCallbacks & GatewaySttExtraCallbacks
  private socket: WebSocket | null = null
  private connectionState: SttConnectionState = 'disconnected'
  private reconnectAttempts: number = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private speechStartTimestamp: number = 0
  private currentUtteranceId: string = ''
  private static readonly CONCURRENCY_RETRY_DELAYS_MS: readonly number[] = [250, 500]
  private isManuallyClosed: boolean = false
  private concurrencyRetriesRemaining: number = 0
  private concurrencyRetryAttempt: number = 0
  private shouldSendReplaceParam: boolean = false
  private concurrencyErrorEmittedForSocket: boolean = false
  private reconnectAudioQueue: ArrayBuffer[] = []
  private pendingFinalizeOnOpen: boolean = false
  private pendingPauseOnOpen: boolean = false
  private activeProvider: 'soniox-stt' | 'soniox-unified' | 'deepgram-nova-3' | 'deepgram-nova-2' =
    'soniox-stt'
  private sonioxAssembler: SonioxStreamAssembler
  private finalOriginalTokens: number = 0
  private finalTranslationTokens: number = 0
  private finalizesSent: number = 0

  constructor(
    channelId: ChannelId,
    config: SttClientConfig,
    accessToken: string,
    callbacks: SttClientCallbacks & GatewaySttExtraCallbacks
  ) {
    this.channelId = channelId
    this.config = config
    this.accessToken = accessToken
    this.callbacks = callbacks
    this.sonioxAssembler = new SonioxStreamAssembler(
      {
        channelId: this.channelId,
        sourceLang: this.config.language,
        targetLang: this.config.targetLanguage || 'es',
        operatingMode: this.config.operatingMode || 'conversation',
        domainId: (this.config.domainId as DomainId) || 'general',
        confidenceThreshold: this.config.confidenceThreshold,
        sameLanguageSettleMs: 4500
      },
      {
        onUnifiedDraft: (snap) => this.callbacks.onUnifiedDraft?.(snap),
        onUnifiedCommit: (snap) => this.callbacks.onUnifiedCommit?.(snap),
        onUnifiedCommitUpdate: (snap) => this.callbacks.onUnifiedCommitUpdate?.(snap),
        onUnifiedDraftDiscard: (chId, turnId) => this.callbacks.onUnifiedDraftDiscard?.(chId, turnId)
      }
    )
  }

  /**
   * Silently rotates the Bearer JWT in-place without disconnecting an active WebSocket call,
   * ensuring future automatic reconnections during 2-hour+ sessions always use a fresh token.
   */
  public updateAccessTokenSilently(nextToken: string): void {
    const cleaned = nextToken.trim()
    if (cleaned.length > 20) {
      this.accessToken = cleaned
    }
  }

  public connect(options?: { isReplacingSession?: boolean }): void {
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return
    }

    if (options?.isReplacingSession) {
      this.shouldSendReplaceParam = true
      this.concurrencyRetriesRemaining = GatewaySttClient.CONCURRENCY_RETRY_DELAYS_MS.length
      this.concurrencyRetryAttempt = 0
    }

    if (!this.accessToken) {
      this.updateState('error', 'User authentication required')
      this.callbacks.onError(new Error('Sign in required for live DualAI Cloud Gateway STT'))
      return
    }

    this.isManuallyClosed = false
    this.concurrencyErrorEmittedForSocket = false
    this.updateState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting')

    try {
      const queryParams = new URLSearchParams({
        language: this.config.language,
        sourceLang: this.config.language,
        targetLang: this.config.targetLanguage || 'es',
        mode: this.config.operatingMode || 'conversation',
        domain: this.config.domainId || 'general',
        endpointing: String(this.config.endpointingMs ?? 250),
        endpointDelayMs: '2000',
        sampleRate: String(this.config.sampleRate || 16000),
        channel: this.channelId,
        route: this.channelId === 'channel_a' ? 'mic' : 'system'
      })
      if (this.shouldSendReplaceParam || this.reconnectAttempts > 0) {
        queryParams.set('replace', '1')
      }
      if (this.config.glossaryTerms && this.config.glossaryTerms.length > 0) {
        queryParams.set('terms', this.config.glossaryTerms.slice(0, 40).join(','))
      }
      const wsUrl = `${getGatewayWsUrl()}/v1/stt?${queryParams.toString()}`

      // Authenticate via WebSocket subprotocol (never place JWT inside URL query string)
      this.socket = new WebSocket(wsUrl, ['dualai-auth', this.accessToken])
      this.socket.binaryType = 'arraybuffer'

      this.socket.onopen = () => {
        this.reconnectAttempts = 0
        // Do NOT clear concurrencyRetriesRemaining or shouldSendReplaceParam here:
        // onopen fires immediately on HTTP 101 before the Gateway finishes async quota
        // lookup & slot acquisition, so any 4003 close frame arrives AFTER onopen.
        // They are cleared once the authoritative dualai_quota handshake arrives.
        this.updateState('connected')
        this.startKeepalive()
        this.flushPendingReconnectAudioAndControl()
      }

      this.socket.onmessage = (event: MessageEvent) => {
        this.handleMessage(event)
      }

      this.socket.onerror = () => {
        // Handled cleanly via onclose state transition
      }

      this.socket.onclose = (event: CloseEvent) => {
        this.stopKeepalive()
        this.socket = null

        if (this.isManuallyClosed || event.code === 1000) {
          this.clearPendingReconnectQueue()
          this.updateState('disconnected')
          return
        }

        // Authoritative server quota exhaustion, concurrency lock, or session superseded: do NOT auto-reconnect
        if (event.code === 4002) {
          this.clearPendingReconnectQueue()
          this.updateState('error', 'Interpretation quota exhausted')
          this.callbacks.onQuotaExhausted?.(
            'Your interpretation hours have been used. Upgrade your plan to continue.'
          )
          return
        }
        if (event.code === 4009) {
          this.clearPendingReconnectQueue()
          this.updateState('error', 'Session closed from another device')
          this.callbacks.onSessionSuperseded?.(
            'Your session has been closed because you logged in from another device.'
          )
          return
        }
        if (event.code === 4003) {
          // During rapid Stop -> Start or intentional mid-session reconnects (language/mode/domain switch),
          // the new WS upgrade can briefly race a closing socket across the network — retry with replace=1
          // (250ms, then 500ms) and suppress false errors until retries are exhausted.
          if (this.concurrencyRetriesRemaining > 0) {
            const delayMs =
              GatewaySttClient.CONCURRENCY_RETRY_DELAYS_MS[this.concurrencyRetryAttempt] ?? 500
            this.concurrencyRetriesRemaining -= 1
            this.concurrencyRetryAttempt += 1
            this.shouldSendReplaceParam = true
            this.updateState('reconnecting', 'Switching session...')
            this.clearReconnectTimer()
            this.reconnectTimer = setTimeout(() => {
              this.reconnectTimer = null
              if (!this.isManuallyClosed) {
                this.connect()
              }
            }, delayMs)
            return
          }
          this.shouldSendReplaceParam = false
          this.clearPendingReconnectQueue()
          if (!this.concurrencyErrorEmittedForSocket) {
            this.concurrencyErrorEmittedForSocket = true
            this.updateState('error', 'Concurrent session limit reached')
            this.callbacks.onConcurrencyLimit?.(
              'Maximum concurrent sessions active on your account.'
            )
            this.callbacks.onError(
              new Error('Maximum concurrent sessions active on your account.')
            )
          }
          return
        }

        // Flush & reset assembler before reconnecting so a fresh Soniox session starting at 0ms
        // never collides with stale lastTokenEndMs timestamps from the dropped socket, while
        // promoting any unfinalized provisional words so zero visible speech is lost.
        this.sonioxAssembler.flushActiveTurn({ promoteInterim: true })
        this.sonioxAssembler.reset()
        this.handleReconnection(`Gateway socket closed (code: ${event.code})`)
      }
    } catch (err) {
      this.handleReconnection(`Gateway connection error: ${(err as Error).message}`)
    }
  }

  private flushPendingReconnectAudioAndControl(): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return

    while (this.reconnectAudioQueue.length > 0 && this.socket.readyState === WebSocket.OPEN) {
      const chunk = this.reconnectAudioQueue.shift()
      if (chunk) {
        this.socket.send(chunk)
      }
    }

    if (this.pendingPauseOnOpen && this.socket.readyState === WebSocket.OPEN) {
      this.pendingPauseOnOpen = false
      this.pendingFinalizeOnOpen = false
      this.socket.send(JSON.stringify({ type: 'pause' }))
    } else if (this.pendingFinalizeOnOpen && this.socket.readyState === WebSocket.OPEN) {
      this.pendingFinalizeOnOpen = false
      const msgType = this.isDeepgramProvider() ? 'Finalize' : 'finalize'
      this.socket.send(JSON.stringify({ type: msgType }))
      this.finalizesSent++
    }
  }

  public sendAudio(pcmData: Int16Array): void {
    if (!(pcmData.buffer instanceof ArrayBuffer)) {
      return
    }
    const payload =
      pcmData.byteOffset === 0 && pcmData.byteLength === pcmData.buffer.byteLength
        ? pcmData.buffer.slice(0)
        : pcmData.buffer.slice(pcmData.byteOffset, pcmData.byteOffset + pcmData.byteLength)

    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      if (!this.isManuallyClosed && this.connectionState !== 'error') {
        if (this.reconnectAudioQueue.length >= MAX_RECONNECT_AUDIO_CHUNKS) {
          this.reconnectAudioQueue.shift()
        }
        this.reconnectAudioQueue.push(payload)
        this.pendingFinalizeOnOpen = false
        this.pendingPauseOnOpen = false
      }
      return
    }

    if (this.speechStartTimestamp === 0) {
      this.speechStartTimestamp = performance.now()
      this.currentUtteranceId = `${this.channelId}-${Date.now()}`
    }

    this.socket.send(payload)
  }

  private isDeepgramProvider(): boolean {
    return this.activeProvider === 'deepgram-nova-3' || this.activeProvider === 'deepgram-nova-2'
  }

  public signalSpeechEnd(): void {
    this.speechStartTimestamp = 0
    // Both Soniox and Deepgram use native endpointing + explicit pause finalization
    // (finalizeTurn from SmartSpeechGate), avoiding premature mid-sentence chops on short VAD dips.
  }

  /**
   * Explicitly tells the active upstream engine (Soniox or Deepgram) to finalize all pending
   * words once audio goes silent, queuing the finalize if the Gateway WebSocket is mid-reconnect.
   */
  public finalizeTurn(): void {
    this.speechStartTimestamp = 0
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      const msgType = this.isDeepgramProvider() ? 'Finalize' : 'finalize'
      this.socket.send(JSON.stringify({ type: msgType }))
      this.finalizesSent++
    } else if (!this.isManuallyClosed && this.connectionState !== 'error') {
      this.pendingFinalizeOnOpen = true
    }
  }

  public getTokenTelemetry(): {
    finalOriginalTokens: number
    finalTranslationTokens: number
    finalizesSent: number
  } {
    return {
      finalOriginalTokens: this.finalOriginalTokens,
      finalTranslationTokens: this.finalTranslationTokens,
      finalizesSent: this.finalizesSent
    }
  }

  public resetTokenTelemetry(): void {
    this.finalOriginalTokens = 0
    this.finalTranslationTokens = 0
    this.finalizesSent = 0
  }

  /**
   * Notifies the Gateway that this channel was explicitly muted/paused so it can finalize
   * any pending words and fast-hibernate the upstream WebSocket ($0 idle billing for both
   * Soniox and Deepgram).
   */
  public signalPause(): void {
    this.speechStartTimestamp = 0
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'pause' }))
    } else if (!this.isManuallyClosed && this.connectionState !== 'error') {
      this.pendingPauseOnOpen = true
    }
  }

  public getActiveProvider():
    | 'soniox-stt'
    | 'soniox-unified'
    | 'deepgram-nova-3'
    | 'deepgram-nova-2' {
    return this.activeProvider
  }

  private handleMessage(event: MessageEvent): void {
    this.lastServerActivityAtMs = Date.now()
    if (typeof event.data !== 'string') return

    try {
      const data = JSON.parse(event.data) as RelayedGatewayMessage

      if (data.type === 'keepalive_ack') {
        return
      }

      if (data.type === 'dualai_quota') {
        // Authoritative Gateway confirmation that this connection acquired the active session slot.
        this.concurrencyRetriesRemaining = 0
        this.concurrencyRetryAttempt = 0
        this.shouldSendReplaceParam = false
        if (data.provider === 'soniox-stt') {
          this.activeProvider = 'soniox-stt'
          this.sonioxAssembler.updateConfig({ translationMode: 'none' })
        } else if (data.provider === 'soniox-unified') {
          this.activeProvider = 'soniox-unified'
          this.sonioxAssembler.updateConfig({ translationMode: 'unified' })
        } else if (data.provider === 'deepgram-nova-3') {
          this.activeProvider = 'deepgram-nova-3'
        } else if (data.provider === 'deepgram-nova-2') {
          this.activeProvider = 'deepgram-nova-2'
        }
        if (
          typeof data.remainingSeconds === 'number' &&
          typeof data.totalAllocatedSeconds === 'number'
        ) {
          this.callbacks.onQuotaUpdate?.(data.remainingSeconds, data.totalAllocatedSeconds)
        }
        return
      }

      if (data.type === 'dualai_error') {
        if (data.code === 'SERVER_RESTARTING') {
          // Graceful server rolling restart (HTTP/WS 1001): reconnect silently without flashing an error banner
          this.updateState('reconnecting', 'Reconnecting...')
          return
        }
        if (data.code === 'SESSION_SUPERSEDED') {
          this.updateState('error', 'Session closed from another device')
          this.callbacks.onSessionSuperseded?.(
            data.message || 'You have logged in from another device. This session has been closed.'
          )
          return
        }
        if (data.code === 'CONCURRENCY_LIMIT') {
          // During rapid Stop -> Start or intentional mid-session reconnects (Translate <-> Two-Way
          // Conversation, language, or domain switch), the server sends this text frame just before
          // closing with 4003. Suppress the false error while concurrency retries remain.
          if (this.concurrencyRetriesRemaining > 0) {
            this.updateState('reconnecting', 'Switching session...')
            return
          }
          if (!this.concurrencyErrorEmittedForSocket) {
            this.concurrencyErrorEmittedForSocket = true
            this.updateState('error', 'Concurrent session limit reached')
            this.callbacks.onConcurrencyLimit?.(
              data.message || 'Maximum concurrent sessions active on your account.'
            )
            this.callbacks.onError(new Error(data.message || 'Concurrent session limit reached'))
          }
          return
        }
        if (data.code === 'QUOTA_EXHAUSTED') {
          this.callbacks.onQuotaExhausted?.(
            data.message || 'Interpretation quota exhausted. Upgrade your plan to continue.'
          )
        } else {
          this.callbacks.onError(new Error(data.message || 'Gateway STT error'))
        }
        return
      }

      if (data.type === 'soniox_stream_reset') {
        this.sonioxAssembler.promoteActiveInterimOnStreamReset()
        return
      }

      // Isolated Soniox Real-Time Token Stream (STT-Only + Gemini Live OR Unified Translation)
      // Bypasses Deepgram's splitDeepgramWordsBySpeaker & ParagraphTurnAccumulator completely.
      if (data.type === 'soniox_tokens' && Array.isArray(data.tokens)) {
        const hasBuiltInTranslation = data.tokens.some(
          (tok) => tok?.translation_status === 'translation'
        )
        const isSttOnly =
          data.translationMode === 'none' ||
          (data.translationMode !== 'unified' &&
            !hasBuiltInTranslation &&
            this.activeProvider === 'soniox-stt')
        this.activeProvider = isSttOnly ? 'soniox-stt' : 'soniox-unified'
        this.sonioxAssembler.updateConfig({ translationMode: isSttOnly ? 'none' : 'unified' })

        const now = performance.now()
        const latencyMs =
          this.speechStartTimestamp > 0
            ? Math.max(15, Math.round(now - this.speechStartTimestamp))
            : 45

        this.sonioxAssembler.ingestTokens(data.tokens)

        for (const tok of data.tokens) {
          if (!tok || !tok.text || tok.text === '<end>' || tok.text === '<fin>') continue
          if (tok.is_final) {
            if (tok.translation_status === 'translation') {
              this.finalTranslationTokens++
            } else {
              this.finalOriginalTokens++
            }
          }
        }

        this.callbacks.onTelemetry({
          channelId: this.channelId,
          latencyMs,
          tokensCount: data.tokens.length,
          connectionState: this.connectionState,
          reconnectCount: this.reconnectAttempts,
          provider: this.activeProvider
        })

        if (data.finished) {
          this.sonioxAssembler.flushActiveTurn()
        }
        return
      }

      const alternative = data.channel?.alternatives?.[0]
      if (!alternative || !alternative.transcript) return

      const now = performance.now()
      const latencyMs =
        this.speechStartTimestamp > 0 ? Math.max(15, Math.round(now - this.speechStartTimestamp)) : 48

      const isFinal = Boolean(data.is_final || data.speech_final)
      const isSpeechFinal = Boolean(data.speech_final)
      const baseUtteranceId = this.currentUtteranceId || `${this.channelId}-${Date.now()}`
      const allowedLanguages = [this.config.language, this.config.targetLanguage].filter(
        (l): l is string => Boolean(l && l.trim())
      )
      const speakerSegments = splitDeepgramWordsBySpeaker({
        words: alternative.words || [],
        fallbackTranscript: alternative.transcript,
        fallbackConfidence: alternative.confidence,
        alternativeLanguages: alternative.languages,
        allowedLanguages,
        channelId: this.channelId,
        utteranceIdPrefix: baseUtteranceId,
        confidenceThreshold: this.config.confidenceThreshold
      })

      if (speakerSegments.length === 0) return

      const telemetryProvider =
        this.activeProvider === 'deepgram-nova-3' ? 'deepgram-nova-3' : 'deepgram-nova-2'
      const totalTokens = speakerSegments.reduce((sum, seg) => sum + seg.tokens.length, 0)

      if (isFinal) {
        this.finalOriginalTokens += totalTokens
      }

      this.callbacks.onTelemetry({
        channelId: this.channelId,
        latencyMs,
        tokensCount: totalTokens,
        connectionState: this.connectionState,
        reconnectCount: this.reconnectAttempts,
        provider: telemetryProvider
      })

      const isConversationMode = (this.config.operatingMode || 'conversation') === 'conversation'

      for (let idx = 0; idx < speakerSegments.length; idx++) {
        const seg = speakerSegments[idx]
        // In Conversation mode (language=multi), omit language when Deepgram did not tag it so
        // ParagraphTurnAccumulator inherits the active speaker's language instead of falsely switching.
        const resolvedLanguage = seg.language || (isConversationMode ? '' : this.config.language)
        const utterance: TranscriptUtterance = {
          id: speakerSegments.length === 1 ? baseUtteranceId : `${baseUtteranceId}-s${idx}`,
          channelId: this.channelId,
          speakerId: seg.speakerId,
          speakerLabel: seg.speakerLabel,
          speakerConfidence: seg.speakerConfidence,
          language: resolvedLanguage,
          text: seg.text,
          tokens: seg.tokens,
          isFinal,
          speechFinal: isSpeechFinal && idx === speakerSegments.length - 1,
          timestampMs: Date.now(),
          durationMs: data.duration ? Math.round(data.duration * 1000) : 0,
          averageConfidence: seg.averageConfidence,
          receivedAtMs: Date.now()
        }

        if (isFinal) {
          this.callbacks.onFinalTranscript(utterance)
        } else {
          this.callbacks.onInterimTranscript(utterance)
        }
      }

      if (isFinal) {
        this.currentUtteranceId = ''
        this.speechStartTimestamp = 0
      }
    } catch (err) {
      console.warn('[DUALAI-STT] Error handling Gateway WebSocket message:', err)
    }
  }

  private clearPendingReconnectQueue(): void {
    this.reconnectAudioQueue = []
    this.pendingFinalizeOnOpen = false
    this.pendingPauseOnOpen = false
  }

  private handleReconnection(reason: string): void {
    if (this.isManuallyClosed) return

    this.reconnectAttempts++
    this.shouldSendReplaceParam = true
    this.concurrencyRetriesRemaining = GatewaySttClient.CONCURRENCY_RETRY_DELAYS_MS.length
    this.concurrencyRetryAttempt = 0
    // Never permanently give up on transient network/Supabase outages during an active live session:
    // drop stale buffered audio once past reconnectMaxAttempts to bound memory, then continue capped 5s retries.
    if (this.reconnectAttempts > this.config.reconnectMaxAttempts) {
      this.clearPendingReconnectQueue()
    }
    const cappedExponent = Math.min(this.reconnectAttempts - 1, 5)
    const delay =
      Math.min(5000, this.config.reconnectBaseDelayMs * Math.pow(1.5, cappedExponent)) +
      Math.floor(Math.random() * 350)

    this.updateState('reconnecting', `Reconnecting (attempt ${this.reconnectAttempts}): ${reason}`)
    this.clearReconnectTimer()
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
  }

  private lastKeepaliveSentAtMs: number = 0
  private lastServerActivityAtMs: number = 0

  private startKeepalive(): void {
    this.stopKeepalive()
    const startedAt = Date.now()
    this.lastKeepaliveSentAtMs = startedAt
    this.lastServerActivityAtMs = startedAt
    this.keepaliveTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        const now = Date.now()
        // Detect half-open zombie TCP sockets (no server tokens or keepalive_ack for > 28s)
        // and force a clean reconnect instead of silently sending audio into a dead connection.
        if (now - this.lastServerActivityAtMs > 28_000) {
          console.warn('[DUALAI-STT] Gateway WebSocket heartbeat timeout (zombie socket); forcing reconnect')
          // Detach immediately: a blackholed socket would sit in CLOSING for ~60s before onclose fires.
          const deadSocket = this.socket
          this.stopKeepalive()
          deadSocket.onopen = null
          deadSocket.onmessage = null
          deadSocket.onerror = null
          deadSocket.onclose = null
          this.socket = null
          try {
            deadSocket.close(4000, 'Heartbeat timeout')
          } catch {
            // ignore close error
          }
          this.sonioxAssembler.flushActiveTurn({ promoteInterim: true })
          this.sonioxAssembler.reset()
          this.handleReconnection('Gateway heartbeat timeout')
          return
        }
        const minIntervalMs = this.isDeepgramProvider() ? 5000 : 10000
        if (now - this.lastKeepaliveSentAtMs < minIntervalMs - 250) {
          return
        }
        this.lastKeepaliveSentAtMs = now
        // Gateway absorbs keepalive cleanly while upstream (Soniox or Deepgram) is hibernated.
        // 5000ms interval safely beats Deepgram's 10s NET-0001 idle timeout; Soniox uses 10000ms.
        const keepaliveType = this.isDeepgramProvider() ? 'KeepAlive' : 'keepalive'
        this.socket.send(JSON.stringify({ type: keepaliveType }))
      }
    }, 5000)
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private updateState(state: SttConnectionState, details?: string): void {
    this.connectionState = state
    this.callbacks.onConnectionStateChange(state, details)
  }

  public disconnect(options?: { flushActiveTurn?: boolean }): void {
    this.isManuallyClosed = true
    this.concurrencyRetriesRemaining = 0
    this.concurrencyRetryAttempt = 0
    this.shouldSendReplaceParam = false
    this.concurrencyErrorEmittedForSocket = false
    this.clearReconnectTimer()
    this.stopKeepalive()
    this.clearPendingReconnectQueue()
    if (options?.flushActiveTurn) {
      this.sonioxAssembler.flushActiveTurn({ promoteInterim: true })
    }
    this.sonioxAssembler.reset()

    if (this.socket) {
      this.socket.onopen = null
      this.socket.onmessage = null
      this.socket.onerror = null
      this.socket.onclose = null
      if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
        this.socket.close(1000, 'Session terminated')
      }
      this.socket = null
    }

    this.updateState('disconnected')
  }
}
