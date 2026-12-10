/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Main HTTP & WebSocket Entrypoint (CARD-17 Hardened)
 * Sole architectural owner of Soniox, Deepgram, Gemini, Supabase Service Role, and Billing secrets.
 * Enforces:
 * - Strict ALLOWED_ORIGINS verification on HTTP and WebSocket upgrades
 * - TLS / HSTS security headers in production
 * - Verified-email gating before activating free-tier live streaming or inference
 * - Silent JWT refresh & server-side session revocation on Sign Out
 * - Structured Zero-PII security event logging
 */

import http, { IncomingMessage, ServerResponse } from 'node:http'
import https from 'node:https'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'
import {
  GatewayConfig,
  loadGatewayConfig,
  resolveActiveSttProvider,
  resolveActiveTranslationProvider
} from './config.js'
import { AuthServiceUnavailableError, AuthVerifier } from './security/authVerifier.js'
import { GatewayRateLimiter } from './security/rateLimiter.js'
import { DualTranslationBulkhead } from './security/translationBulkhead.js'
import {
  SecurityEventLogger,
  SecurityEventSink,
  isDisposableEmailDomain,
  isOriginAllowed
} from './security/securityLogger.js'
import {
  PLAN_CATALOG,
  PlanId,
  QuotaStore,
  createQuotaStore,
  findPlanByPaddlePriceId,
  findPlanByPaddleProductId
} from './quota/quotaStore.js'
import {
  BillingVerifier,
  CheckoutProvider,
  getPaddleAllowedIps,
  isIpInPaddleCidrList
} from './billing/billingVerifier.js'
import { PaddleFulfillmentService } from './billing/paddleFulfillment.js'
import { awaitPendingQuotaFlushes } from './quota/pendingFlushes.js'
import { handleSttWebSocketProxy } from './proxy/deepgramWsProxy.js'
import { handleSonioxWebSocketProxy } from './proxy/sonioxWsProxy.js'
import {
  handleGeminiTranslateStream,
  invalidateTranslateQuotaCache,
  isOpenRouterCircuitOpenNow,
  TranslateProxyPayload
} from './proxy/geminiStreamProxy.js'

// Configure outbound HTTP/HTTPS keep-alive & TLS session caching for 100+ concurrent users
http.globalAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 256,
  maxFreeSockets: 64
})
https.globalAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 256,
  maxFreeSockets: 64,
  maxCachedSessions: 256
})

const MAX_JSON_BODY_BYTES = 64 * 1024 // 64 KB strict cap

export interface RunningGatewayServer {
  server: http.Server
  wss: WebSocketServer
  port: number
  baseUrl: string
  wsUrl: string
  authVerifier: AuthVerifier
  quotaStore: QuotaStore
  paddleFulfillment: PaddleFulfillmentService
  close: () => Promise<void>
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0

    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', (err) => reject(err))
  })
}

function applySecurityHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  config: GatewayConfig
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')

  const forwardedProto = req.headers['x-forwarded-proto']
  const isHttps =
    config.nodeEnv === 'production' ||
    forwardedProto === 'https' ||
    (Array.isArray(forwardedProto) && forwardedProto.includes('https'))

  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload')
  }

  const origin = req.headers.origin
  if (origin && isOriginAllowed(origin, config, false)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Access-Control-Max-Age', '86400')
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.writableEnded) return
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export async function createGatewayServer(
  overrides?: Partial<GatewayConfig> & {
    quotaStore?: QuotaStore
    rateLimiter?: GatewayRateLimiter
    onSecurityEvent?: SecurityEventSink
    billingFetchImpl?: typeof fetch
  }
): Promise<RunningGatewayServer> {
  const {
    quotaStore: customQuotaStore,
    rateLimiter: customRateLimiter,
    onSecurityEvent,
    billingFetchImpl,
    ...configOverrides
  } = overrides || {}

  const config = loadGatewayConfig(configOverrides)
  const authVerifier = new AuthVerifier(config)
  const quotaStore = customQuotaStore || createQuotaStore(config)
  const rateLimiter = customRateLimiter || new GatewayRateLimiter()
  const translationBulkhead = new DualTranslationBulkhead()
  const billingVerifier = new BillingVerifier(config, quotaStore, billingFetchImpl)
  const paddleFulfillment = new PaddleFulfillmentService(config, quotaStore)
  const securityLogger = new SecurityEventLogger({
    sink: onSecurityEvent,
    silentConsole: config.nodeEnv === 'test' && !onSecurityEvent
  })

  interface TrackedUserSocketEntry {
    gen: number
    ws: WebSocket
    sessionId?: string
    superseded: boolean
    acquired: boolean
    release: (() => void) | null
  }

  const trackedSocketsByUserId = new Map<string, Set<TrackedUserSocketEntry>>()
  let nextWsConnectionGen = 0
  let isClosing = false

  const removeTrackedUserSocket = (userId: string, entry: TrackedUserSocketEntry): void => {
    const entries = trackedSocketsByUserId.get(userId)
    if (!entries) return
    entries.delete(entry)
    if (entries.size === 0) {
      trackedSocketsByUserId.delete(userId)
    }
  }

  const supersedeTrackedUserSocket = (
    userId: string,
    prev: TrackedUserSocketEntry,
    reason: string
  ): void => {
    prev.superseded = true
    removeTrackedUserSocket(userId, prev)
    if (prev.release) {
      const releaseFn = prev.release
      prev.release = null
      try {
        releaseFn()
      } catch {
        // ignore release error
      }
      return
    }
    if (prev.ws.readyState === WebSocket.OPEN || prev.ws.readyState === WebSocket.CONNECTING) {
      try {
        prev.ws.close(1000, reason)
      } catch {
        prev.ws.terminate()
      }
    }
  }

  authVerifier.setOnSessionSuperseded((userId) => {
    securityLogger.log({
      level: 'info',
      event: 'auth_session_superseded',
      route: '/v1/auth/claim-session',
      status: 200,
      actorId: userId,
      reason: 'User session claimed on newer device; superseded previous session'
    })
    const existingEntries = trackedSocketsByUserId.get(userId)
    if (existingEntries) {
      trackedSocketsByUserId.delete(userId)
      for (const existing of Array.from(existingEntries)) {
        existing.superseded = true
        try {
          if (existing.ws.readyState === WebSocket.OPEN) {
            existing.ws.send(
              JSON.stringify({
                type: 'dualai_error',
                code: 'SESSION_SUPERSEDED',
                message: 'Your session has been closed because you logged in from another device.'
              })
            )
          }
          if (
            existing.ws.readyState === WebSocket.OPEN ||
            existing.ws.readyState === WebSocket.CONNECTING
          ) {
            existing.ws.close(4009, 'SESSION_SUPERSEDED')
          }
        } catch {
          // ignore close error
        }
      }
    }
    rateLimiter.releaseAllUserSessions(userId)
  })

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res).catch((err) => {
      if (config.nodeEnv !== 'test') {
        console.error(
          '[DUALAI-GATEWAY] Unhandled HTTP route error:',
          err instanceof Error ? err.message : err
        )
      }
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 500, {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected server error occurred. Please retry.'
        })
      }
    })
  })

  // Prevent Node 5s keepAliveTimeout vs Fly Proxy ~60s race (eliminates random 502 Bad Gateway)
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000
  server.requestTimeout = 30_000

  server.on('clientError', (_err, socket) => {
    if (socket.writable && !socket.destroyed) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    } else {
      socket.destroy()
    }
  })

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(req, res, config)

    const parsedUrl = new URL(req.url || '/', 'http://localhost')
    const pathname = parsedUrl.pathname
    const flyClientIp = req.headers['fly-client-ip']
    const xForwardedFor = req.headers['x-forwarded-for']
    const rawForwarded = Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor
    const clientIp =
      (typeof flyClientIp === 'string' && flyClientIp.trim()) ||
      (typeof rawForwarded === 'string' && rawForwarded.split(',')[0].trim()) ||
      req.socket.remoteAddress ||
      'unknown'
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined

    // Enforce TLS in production when behind reverse proxy terminating TLS
    if (config.nodeEnv === 'production') {
      const forwardedProto = req.headers['x-forwarded-proto']
      const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto
      if (proto && proto.toLowerCase() === 'http') {
        securityLogger.log({
          level: 'warn',
          event: 'tls_downgrade_rejected',
          route: pathname,
          status: 426,
          actorId: clientIp,
          reason: 'Plaintext HTTP request rejected in production'
        })
        sendJson(res, 426, {
          code: 'TLS_REQUIRED',
          message: 'HTTPS is strictly required in production.'
        })
        return
      }

      // Enforce strict ALLOWED_ORIGINS whenever a browser/Electron Origin header is present
      if (originHeader && !isOriginAllowed(originHeader, config, true)) {
        securityLogger.log({
          level: 'warn',
          event: 'http_origin_rejected',
          route: pathname,
          status: 403,
          actorId: clientIp,
          reason: 'Origin not present in ALLOWED_ORIGINS',
          origin: originHeader
        })
        sendJson(res, 403, {
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Request origin is not authorized.'
        })
        return
      }
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    // Global IP rate-limit guard:
    // - Production uses 100-seat call-center NAT-safe ceilings (600 burst / 120 rps) and dedicated webhook ceiling (120 burst / 20 rps)
    // - Test mode retains default rateLimiter bucket for deterministic flood assertions
    const isWebhookPath = pathname === '/v1/billing/webhook' || pathname === '/api/webhook'
    const ipLimit =
      !customRateLimiter && config.nodeEnv !== 'test'
        ? isWebhookPath
          ? rateLimiter.consumeWithLimits(`webhook:${clientIp}`, 1, 120, 20)
          : rateLimiter.consumeWithLimits(`ip:${clientIp}`, 1, 600, 120)
        : rateLimiter.consume(`ip:${clientIp}`, 1)
    if (!ipLimit.allowed) {
      securityLogger.log({
        level: 'warn',
        event: 'rate_limit_triggered',
        route: pathname,
        status: 429,
        actorId: clientIp,
        reason: 'IP request rate limit exceeded'
      })
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec))
      sendJson(res, 429, {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down.'
      })
      return
    }

    // 1. Public Health & Plan Catalog (ZERO secrets ever exposed)
    if (req.method === 'GET' && pathname === '/v1/health') {
      if (isClosing) {
        sendJson(res, 503, { status: 'draining' })
        return
      }
      const activeStt = resolveActiveSttProvider(config)
      const activeTranslator = resolveActiveTranslationProvider(config)
      const isSonioxUnified = activeStt === 'soniox' && config.sonioxTranslationMode === 'unified'
      const sttConfigured =
        activeStt === 'soniox' ? Boolean(config.sonioxApiKey) : Boolean(config.deepgramApiKey)
      const translationConfigured = isSonioxUnified
        ? Boolean(config.sonioxApiKey)
        : Boolean(config.openRouterApiKey || config.geminiApiKey)

      if (config.nodeEnv === 'production') {
        const bulkheadStats = translationBulkhead.getSnapshot()
        sendJson(res, 200, {
          status: 'ok',
          mode: 'production',
          sttConfigured,
          translationConfigured,
          activeTranslations: bulkheadStats.globalInFlight,
          queuedTranslations: bulkheadStats.queuedCount,
          openRouterInFlight: bulkheadStats.openRouterInFlight,
          geminiInFlight: bulkheadStats.geminiInFlight,
          openRouterCircuitOpen: isOpenRouterCircuitOpenNow()
        })
        return
      }

      const activeEngine =
        activeStt === 'soniox'
          ? isSonioxUnified
            ? 'soniox-unified'
            : `soniox-${activeTranslator}`
          : `deepgram-${activeTranslator}`
      sendJson(res, 200, {
        status: 'ok',
        mode: config.nodeEnv,
        sttProviderMode: config.sttProvider,
        translationProviderMode: config.translationProvider,
        activeTranslationProvider: activeTranslator,
        activeEngine,
        sonioxConfigured: Boolean(config.sonioxApiKey),
        sonioxModel: config.sonioxModel,
        sonioxTranslationMode: config.sonioxTranslationMode,
        deepgramConfigured: Boolean(config.deepgramApiKey),
        deepgramModel: config.deepgramModel,
        openRouterConfigured: Boolean(config.openRouterApiKey),
        openRouterModel: config.openRouterModel,
        geminiConfigured: Boolean(config.geminiApiKey),
        geminiModel: config.geminiModel,
        sttConfigured,
        translationConfigured,
        supabaseAuthConfigured: Boolean(config.supabaseUrl && config.supabaseServiceRoleKey),
        msStoreConfigured: Boolean(
          config.msStoreTenantId && config.msStoreClientId && config.msStoreClientSecret
        )
      })
      return
    }

    if (req.method === 'GET' && pathname === '/v1/plans') {
      sendJson(res, 200, { plans: Object.values(PLAN_CATALOG) })
      return
    }

    // 2. Non-Production Local Dev Sign-In (strictly 404 when NODE_ENV=production)
    if (req.method === 'POST' && pathname === '/v1/auth/dev-signin') {
      if (config.nodeEnv === 'production') {
        sendJson(res, 404, { code: 'NOT_FOUND', message: 'Endpoint not available.' })
        return
      }
      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const parsed = JSON.parse(raw.toString('utf-8')) as {
          email?: string
          emailVerified?: boolean
          ttlSeconds?: number
        }
        if (!parsed.email) {
          sendJson(res, 400, { code: 'INVALID_EMAIL', message: 'Email is required.' })
          return
        }
        if (isDisposableEmailDomain(parsed.email)) {
          securityLogger.log({
            level: 'warn',
            event: 'auth_disposable_email_blocked',
            route: pathname,
            status: 403,
            actorId: clientIp,
            reason: 'Disposable email provider blocked from free-tier signup'
          })
          sendJson(res, 403, {
            code: 'DISPOSABLE_EMAIL_NOT_ALLOWED',
            message: 'Disposable email addresses cannot be used to activate a free-tier account.'
          })
          return
        }
        const session = authVerifier.mintDevSessionToken(parsed.email, undefined, {
          emailVerified: parsed.emailVerified ?? true,
          ttlSeconds: parsed.ttlSeconds
        })
        authVerifier.claimActiveSession(session.user.userId, session.accessToken)
        const quota = await quotaStore.getOrCreateUserQuota(session.user.userId)
        sendJson(res, 200, {
          accessToken: session.accessToken,
          expiresAtMs: session.expiresAtMs,
          user: session.user,
          quota
        })
      } catch (err) {
        sendJson(res, 400, {
          code: 'AUTH_ERROR',
          message: err instanceof Error ? err.message : 'Unable to issue local dev session.'
        })
      }
      return
    }

    // 3. Cross-Platform Billing Webhook (PayPal / Paddle - verified via HMAC-SHA256 & IP Allowlist)
    if (req.method === 'POST' && (pathname === '/v1/billing/webhook' || pathname === '/api/webhook')) {
      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const rawBodyText = raw.toString('utf-8')
        const sigHeader = req.headers['x-dualai-signature']
        const sig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader
        const paddleSigHeader = req.headers['paddle-signature']
        const paddleSig = Array.isArray(paddleSigHeader) ? paddleSigHeader[0] : paddleSigHeader
        const userAgent = req.headers['user-agent'] || ''
        const isPaddleRequest = Boolean(paddleSig) || userAgent.toLowerCase().includes('paddle')

        // Case A: Native Paddle Request with Paddle-Signature
        if (paddleSig) {
          let eventData: Awaited<ReturnType<typeof paddleFulfillment.unmarshalWebhook>>
          try {
            eventData = await paddleFulfillment.unmarshalWebhook(rawBodyText, paddleSig)
          } catch (unmarshalErr) {
            securityLogger.log({
              level: 'warn',
              event: 'webhook_signature_failed',
              route: pathname,
              status: 401,
              actorId: clientIp,
              reason: unmarshalErr instanceof Error ? unmarshalErr.message : 'Paddle webhook unmarshal failed'
            })
            sendJson(res, 401, {
              code: 'INVALID_WEBHOOK_SIGNATURE',
              message: 'Cryptographic webhook signature verification failed.'
            })
            return
          }

          if (eventData) {
            try {
              const result = await paddleFulfillment.processVerifiedEvent(eventData)
              invalidateTranslateQuotaCache()
              sendJson(res, 200, { received: true, ...result })
            } catch (processErr) {
              // Return 500 on transient DB/upstream failure so Paddle retries automatically
              console.error('[DUALAI-GATEWAY] Webhook processing failed:', processErr)
              sendJson(res, 500, {
                code: 'WEBHOOK_PROCESSING_ERROR',
                message: 'Temporary billing processing error. Please retry.'
              })
            }
            return
          }
        }

        // Production requires strict cryptographic Paddle-Signature on every webhook
        if (config.nodeEnv === 'production') {
          securityLogger.log({
            level: 'warn',
            event: 'webhook_signature_failed',
            route: pathname,
            status: 401,
            actorId: clientIp,
            reason: 'Missing Paddle-Signature header in production'
          })
          sendJson(res, 401, {
            code: 'INVALID_WEBHOOK_SIGNATURE',
            message: 'Cryptographic webhook signature verification failed.'
          })
          return
        }

        // Case B: Fallback / PayPal / Simulator IP Check / Internal Test Runner
        const isSigValid = billingVerifier.verifyWebhookSignature(raw, sig, paddleSig)
        if (!isSigValid) {
          securityLogger.log({
            level: 'warn',
            event: 'webhook_signature_failed',
            route: pathname,
            status: 401,
            actorId: clientIp,
            reason: 'Invalid HMAC-SHA256 billing webhook signature'
          })
          sendJson(res, 401, {
            code: 'INVALID_WEBHOOK_SIGNATURE',
            message: 'Cryptographic webhook signature verification failed.'
          })
          return
        }

        // 2. Strict IP Allowlist for live unauthenticated requests without Paddle-Signature
        if (isPaddleRequest && !paddleSig && config.nodeEnv !== 'test') {
          const allowedIps = await getPaddleAllowedIps()
          if (!isIpInPaddleCidrList(clientIp, allowedIps)) {
            securityLogger.log({
              level: 'warn',
              event: 'webhook_ip_rejected',
              route: pathname,
              status: 403,
              actorId: clientIp,
              reason: 'Webhook request IP is not within Paddle official IP range'
            })
            sendJson(res, 403, {
              code: 'UNTRUSTED_WEBHOOK_IP',
              message: 'Request origin IP does not belong to Paddle IP allowlist.'
            })
            return
          }
        }

        const rawJson = JSON.parse(rawBodyText) as Record<string, unknown>
        let provider: 'paypal' | 'paddle' = 'paddle'
        let transactionId = ''
        let userId = ''
        let planId = ''

        // Native Paddle Billing Webhook Format (e.g. transaction.completed, subscription.created)
        if (rawJson.event_type && typeof rawJson.data === 'object' && rawJson.data !== null) {
          const data = rawJson.data as Record<string, unknown>
          const customData = (data.custom_data || {}) as Record<string, unknown>
          provider = 'paddle'
          transactionId = String(data.id || rawJson.event_id || '')
          userId = String(customData.user_id || customData.userId || '')

          const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : []
          const firstItem = items[0]
          const priceObj = firstItem?.price as Record<string, unknown> | undefined
          const priceId = priceObj?.id ? String(priceObj.id) : ''
          const productId = priceObj?.product_id ? String(priceObj.product_id) : ''

          const matchedPlan =
            (priceId ? findPlanByPaddlePriceId(priceId) : null) ||
            (productId ? findPlanByPaddleProductId(productId) : null)

          if (matchedPlan) {
            planId = matchedPlan.id
          } else if (customData.plan_id || customData.planId) {
            planId = String(customData.plan_id || customData.planId)
          }

          // Handle simulator test events gracefully: return 200 so Paddle simulator verifies immediately
          if (!userId || !planId) {
            sendJson(res, 200, {
              received: true,
              simulated: true,
              eventType: rawJson.event_type,
              message: 'Paddle simulation or test event verified and received successfully.'
            })
            return
          }
        } else {
          // Standard / Direct Webhook Format
          provider = (rawJson.provider as 'paypal' | 'paddle') || 'paddle'
          transactionId = String(rawJson.transactionId || '')
          userId = String(rawJson.userId || '')
          planId = String(rawJson.planId || '')
        }

        if (
          (provider !== 'paypal' && provider !== 'paddle') ||
          !transactionId ||
          !userId ||
          !planId
        ) {
          sendJson(res, 400, { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Malformed webhook body.' })
          return
        }

        const result = await billingVerifier.processVerifiedWebhook({
          provider,
          transactionId,
          userId,
          planId
        })
        if (result.verified) {
          invalidateTranslateQuotaCache(userId)
        }
        sendJson(res, result.verified ? 200 : 400, result)
      } catch {
        sendJson(res, 400, { code: 'WEBHOOK_PARSE_ERROR', message: 'Invalid webhook payload.' })
      }
      return
    }

    // 4. All Remaining Routes Require Verified Bearer JWT
    // Query-string token is strictly restricted to GET portal redirect routes (never POST/API routes)
    const isPortalRedirectGet =
      req.method === 'GET' &&
      (pathname === '/v1/billing/customer-portal/redirect' || pathname === '/account/portal')
    const queryToken = isPortalRedirectGet
      ? parsedUrl.searchParams.get('token') || parsedUrl.searchParams.get('access_token')
      : null
    const token = authVerifier.extractBearerToken(req.headers.authorization) || queryToken || ''
    const isSessionClaimRequest = req.method === 'POST' && pathname === '/v1/auth/claim-session'
    let user: Awaited<ReturnType<AuthVerifier['verifyToken']>>
    try {
      user = await authVerifier.verifyToken(token, { allowSessionClaim: isSessionClaimRequest })
    } catch (authErr) {
      if (authErr instanceof AuthServiceUnavailableError) {
        console.warn(`[DUALAI-GATEWAY] Auth 503 on ${pathname}: ${authErr.message}`)
        sendJson(res, 503, {
          code: 'AUTH_SERVICE_UNAVAILABLE',
          message: 'Authentication service is temporarily unavailable. Please retry shortly.'
        })
        return
      }
      throw authErr
    }
    if (!user) {
      if (token && authVerifier.isTokenSuperseded(token)) {
        securityLogger.log({
          level: 'warn',
          event: 'auth_unauthorized',
          route: pathname,
          status: 401,
          actorId: clientIp,
          reason: 'Session superseded on newer device'
        })
        sendJson(res, 401, {
          code: 'SESSION_SUPERSEDED',
          message: 'Session closed: You have logged in from another device.'
        })
        return
      }
      securityLogger.log({
        level: 'warn',
        event: 'auth_unauthorized',
        route: pathname,
        status: 401,
        actorId: clientIp,
        reason: 'Missing, expired, forged, or revoked Bearer token'
      })
      sendJson(res, 401, {
        code: 'UNAUTHORIZED',
        message: 'Valid Bearer authentication token required.'
      })
      return
    }

    const userLimit =
      !customRateLimiter && config.nodeEnv !== 'test'
        ? rateLimiter.consumeWithLimits(`user:${user.userId}`, 1, 90, 12)
        : rateLimiter.consume(`user:${user.userId}`, 1)
    if (!userLimit.allowed) {
      securityLogger.log({
        level: 'warn',
        event: 'rate_limit_triggered',
        route: pathname,
        status: 429,
        actorId: user.userId,
        reason: 'Authenticated user rate limit exceeded'
      })
      res.setHeader('Retry-After', String(userLimit.retryAfterSec))
      sendJson(res, 429, {
        code: 'USER_RATE_LIMITED',
        message: 'Account request rate limit exceeded.'
      })
      return
    }

    // POST /v1/auth/signout (Server-side immediate JWT revocation + upstream Supabase logout)
    if (req.method === 'POST' && pathname === '/v1/auth/signout') {
      await authVerifier.revokeSessionToken(token, user.expiresAtMs)
      securityLogger.log({
        level: 'info',
        event: 'auth_session_revoked',
        route: pathname,
        status: 200,
        actorId: user.userId,
        reason: 'Session revoked server-side on sign out'
      })
      sendJson(res, 200, { revoked: true })
      return
    }

    // POST /v1/auth/refresh (Silent JWT refresh preventing mid-session disconnects on 2h+ calls)
    if (req.method === 'POST' && pathname === '/v1/auth/refresh') {
      if (user.authMode === 'local_dev' && config.nodeEnv !== 'production') {
        const refreshed = authVerifier.mintDevSessionToken(user.email, user.userId, {
          emailVerified: user.emailVerified
        })
        authVerifier.claimActiveSession(user.userId, refreshed.accessToken)
        securityLogger.log({
          level: 'info',
          event: 'auth_token_refreshed',
          route: pathname,
          status: 200,
          actorId: user.userId,
          reason: 'Silent session JWT rotated cleanly'
        })
        sendJson(res, 200, {
          accessToken: refreshed.accessToken,
          expiresAtMs: refreshed.expiresAtMs,
          user: refreshed.user
        })
        return
      }
      // Supabase sessions refresh directly via Supabase refresh_token; return verified status
      sendJson(res, 200, {
        user: {
          userId: user.userId,
          email: user.email,
          emailVerified: user.emailVerified,
          authMode: user.authMode
        }
      })
      return
    }

    // POST /v1/auth/claim-session (Enforces single active device session across accounts)
    if (req.method === 'POST' && pathname === '/v1/auth/claim-session') {
      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const body =
          raw.length > 0 ? (JSON.parse(raw.toString('utf-8')) as { deviceLabel?: string }) : {}
        const claim = authVerifier.claimActiveSession(user.userId, token, {
          deviceLabel: body.deviceLabel
        })
        sendJson(res, 200, {
          ok: true,
          active: true,
          sessionId: claim.sessionId,
          supersededPrevious: claim.supersededPrevious,
          claimedAtMs: Date.now()
        })
      } catch {
        const claim = authVerifier.claimActiveSession(user.userId, token)
        sendJson(res, 200, {
          ok: true,
          active: true,
          sessionId: claim.sessionId,
          supersededPrevious: claim.supersededPrevious,
          claimedAtMs: Date.now()
        })
      }
      return
    }

    // GET /v1/auth/session-status (Heartbeat & pre-flight session check)
    if (req.method === 'GET' && pathname === '/v1/auth/session-status') {
      if (authVerifier.isSessionSuperseded(user.userId, token)) {
        sendJson(res, 401, {
          ok: false,
          code: 'SESSION_SUPERSEDED',
          message: 'Session closed: You have logged in from another device.'
        })
      } else {
        sendJson(res, 200, {
          ok: true,
          active: true
        })
      }
      return
    }

    // GET /v1/account/quota (supports ?sync=1 for explicit live Paddle reconciliation)
    if (req.method === 'GET' && pathname === '/v1/account/quota') {
      try {
        const forceSync = parsedUrl.searchParams.get('sync') === '1'
        const [quota, subscription] = await Promise.all([
          quotaStore.getOrCreateUserQuota(user.userId),
          forceSync
            ? paddleFulfillment.reconcileActiveSubscriptionForUser({
                userId: user.userId,
                email: user.email
              })
            : paddleFulfillment.getActiveSubscriptionForUser({
                userId: user.userId,
                email: user.email
              })
        ])
        if (config.nodeEnv === 'production' && isDisposableEmailDomain(user.email) && quota.planId === 'free_tier') {
          sendJson(res, 403, {
            code: 'DISPOSABLE_EMAIL_BLOCKED',
            message: 'Disposable email addresses are not eligible for free trial access.'
          })
          return
        }
        sendJson(res, 200, {
          user: {
            userId: user.userId,
            email: user.email,
            emailVerified: user.emailVerified
          },
          quota,
          subscription,
          plans: Object.values(PLAN_CATALOG)
        })
      } catch {
        sendJson(res, 500, { code: 'QUOTA_FETCH_ERROR', message: 'Unable to retrieve quota.' })
      }
      return
    }

    // POST /v1/translate (Streaming Gemini SSE Proxy - blocks unverified emails!)
    if (req.method === 'POST' && pathname === '/v1/translate') {
      if (!user.emailVerified) {
        securityLogger.log({
          level: 'warn',
          event: 'auth_email_unverified_blocked',
          route: pathname,
          status: 403,
          actorId: user.userId,
          reason: 'Unverified email account blocked from live translation'
        })
        sendJson(res, 403, {
          code: 'EMAIL_NOT_VERIFIED',
          message: 'Please verify your email address before activating live interpretation.'
        })
        return
      }

      if (config.nodeEnv === 'production' && isDisposableEmailDomain(user.email)) {
        const userQuota = await quotaStore.getOrCreateUserQuota(user.userId)
        if (userQuota.planId === 'free_tier') {
          sendJson(res, 403, {
            code: 'DISPOSABLE_EMAIL_BLOCKED',
            message: 'Disposable email addresses are not eligible for free trial access.'
          })
          return
        }
      }

      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const payload = JSON.parse(raw.toString('utf-8')) as TranslateProxyPayload
        await handleGeminiTranslateStream({
          payload,
          res,
          user,
          config,
          quotaStore,
          rateLimiter,
          bulkhead: translationBulkhead
        })
      } catch (err) {
        if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
          sendJson(res, 413, {
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request body exceeds 64KB limit.'
          })
          return
        }
        sendJson(res, 400, { code: 'INVALID_JSON', message: 'Invalid JSON request payload.' })
      }
      return
    }

    // POST /v1/billing/checkout-session (Authoritative PayPal / Paddle / Microsoft Store Checkout)
    if (req.method === 'POST' && pathname === '/v1/billing/checkout-session') {
      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const body = JSON.parse(raw.toString('utf-8')) as {
          planId?: string
          provider?: CheckoutProvider
        }
        const provider: CheckoutProvider =
          body.provider === 'paddle' || body.provider === 'microsoft_store'
            ? body.provider
            : 'paypal'

        if (provider === 'paddle' && paddleFulfillment.getPaddleClient()) {
          const paddleTx = await paddleFulfillment.createPaddleCheckoutTransaction(
            body.planId || '',
            { userId: user.userId, email: user.email }
          )
          if (paddleTx.ok && (paddleTx.checkoutUrl || paddleTx.upgradedInPlace)) {
            if (paddleTx.upgradedInPlace) {
              invalidateTranslateQuotaCache(user.userId)
            }
            const plan = PLAN_CATALOG[body.planId as PlanId]
            sendJson(res, 200, {
              ok: true,
              provider: 'paddle',
              planId: body.planId,
              planName: plan?.name,
              monthlyPriceUsd: plan?.monthlyPriceUsd,
              includedHours: Math.round((plan?.includedSeconds || 3600) / 3600),
              checkoutSessionId: `chk_${Date.now()}`,
              checkoutUrl: paddleTx.checkoutUrl,
              upgradedInPlace: paddleTx.upgradedInPlace || false,
              message: paddleTx.message,
              paddlePriceId: plan?.paddlePriceId
            })
            return
          }
          // Return explicit Paddle rejection (e.g. duplicate active subscription) instead of falling through
          if (paddleTx.error) {
            sendJson(res, 400, { ok: false, error: paddleTx.error })
            return
          }
        }

        if (provider === 'paddle' && !paddleFulfillment.getPaddleClient() && config.nodeEnv === 'production') {
          sendJson(res, 503, {
            ok: false,
            error: 'Billing checkout is temporarily unavailable. Please try again shortly.'
          })
          return
        }

        const sessionRes = billingVerifier.createCheckoutSession({
          userId: user.userId,
          planId: body.planId || '',
          provider
        })
        sendJson(res, sessionRes.ok ? 200 : 400, sessionRes)
      } catch {
        sendJson(res, 400, {
          code: 'INVALID_CHECKOUT_REQUEST',
          message: 'Invalid checkout session request body.'
        })
      }
      return
    }

    // POST /v1/billing/microsoft-store/verify (Windows MSIX Native Store Receipt Verification)
    if (req.method === 'POST' && pathname === '/v1/billing/microsoft-store/verify') {
      try {
        const raw = await readRawBody(req, MAX_JSON_BODY_BYTES)
        const body = JSON.parse(raw.toString('utf-8')) as {
          storeIdKey?: string
          productId?: string
          transactionId?: string
        }
        const result = await billingVerifier.verifyMicrosoftStoreEntitlement({
          userId: user.userId,
          storeIdKey: body.storeIdKey || '',
          productId: body.productId || '',
          transactionId: body.transactionId
        })
        if (result.verified) {
          invalidateTranslateQuotaCache(user.userId)
        }
        sendJson(res, result.verified ? 200 : 400, result)
      } catch {
        sendJson(res, 400, {
          code: 'INVALID_REQUEST',
          message: 'Invalid Microsoft Store receipt body.'
        })
      }
      return
    }

    // Subscription Cancellation: POST /v1/billing/subscription/cancel & /undo-cancel
    // Zero-trust server-resolved ownership: never trusts client-supplied subscriptionId.
    if (req.method === 'POST' && pathname === '/v1/billing/subscription/cancel') {
      try {
        const result = await paddleFulfillment.cancelSubscriptionForUser({
          userId: user.userId,
          email: user.email
        })
        if (result.ok) {
          invalidateTranslateQuotaCache(user.userId)
        }
        sendJson(res, result.ok ? 200 : 400, result)
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to cancel subscription right now.'
        })
      }
      return
    }

    if (req.method === 'POST' && pathname === '/v1/billing/subscription/undo-cancel') {
      try {
        const result = await paddleFulfillment.undoCancelSubscriptionForUser({
          userId: user.userId,
          email: user.email
        })
        if (result.ok) {
          invalidateTranslateQuotaCache(user.userId)
        }
        sendJson(res, result.ok ? 200 : 400, result)
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to keep subscription right now.'
        })
      }
      return
    }

    // Customer Portal: POST /v1/billing/customer-portal or GET redirect endpoint
    const isPortalRoute =
      pathname === '/v1/billing/customer-portal' ||
      pathname === '/api/customer-portal' ||
      pathname === '/v1/billing/customer-portal/redirect' ||
      pathname === '/account/portal'

    if (isPortalRoute && (req.method === 'POST' || req.method === 'GET')) {
      try {
        const portalResult = await paddleFulfillment.createCustomerPortalSession({
          userId: user.userId,
          email: user.email
        })

        const wantsRedirect =
          pathname.endsWith('/redirect') ||
          pathname === '/account/portal' ||
          parsedUrl.searchParams.get('redirect') === 'true' ||
          (req.headers.accept && req.headers.accept.includes('text/html'))

        if (wantsRedirect && portalResult.ok && portalResult.portalUrl) {
          res.writeHead(302, {
            Location: portalResult.portalUrl,
            'Cache-Control': 'no-store, max-age=0'
          })
          res.end()
          return
        }

        sendJson(res, portalResult.ok ? 200 : 400, portalResult)
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to generate customer portal session.'
        })
      }
      return
    }

    sendJson(res, 404, { code: 'NOT_FOUND', message: 'Route not found.' })
  }

  // Zero-Trust WebSocket Upgrade Handler (/v1/stt)
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 128 * 1024,
    handleProtocols: (protocols: Set<string>) => {
      if (protocols.has('dualai-auth')) return 'dualai-auth'
      return false
    }
  })

  // Server-side WebSocket heartbeat (ping/pong every 20s): terminates half-open ghost sockets
  // after Wi-Fi drops, sleep, or client crashes so users are never stuck behind 4003 locks.
  const wsAliveSet = new WeakSet<WebSocket>()
  const wsHeartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (!wsAliveSet.has(client)) {
        client.terminate()
        continue
      }
      wsAliveSet.delete(client)
      try {
        client.ping()
      } catch {
        client.terminate()
      }
    }
  }, 20_000)
  wsHeartbeatTimer.unref?.()

  server.on('upgrade', (req, socket, head) => {
    // Attach error handler immediately before any async await so ECONNRESET never crashes Node
    socket.on('error', () => {
      try {
        socket.destroy()
      } catch {
        // ignore
      }
    })

    void handleWsUpgrade(req, socket, head).catch((err) => {
      if (config.nodeEnv !== 'test') {
        console.error(
          '[DUALAI-GATEWAY] Unhandled WS upgrade error:',
          err instanceof Error ? err.message : err
        )
      }
      if (!socket.destroyed) {
        try {
          socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n')
        } catch {
          // ignore
        }
        socket.destroy()
      }
    })
  })

  async function handleWsUpgrade(
    req: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer
  ): Promise<void> {
    if (isClosing) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n')
      socket.destroy()
      return
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost')
    if (parsedUrl.pathname !== '/v1/stt') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }

    const flyClientIp = req.headers['fly-client-ip']
    const xForwardedFor = req.headers['x-forwarded-for']
    const rawForwarded = Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor
    const clientIp =
      (typeof flyClientIp === 'string' && flyClientIp.trim()) ||
      (typeof rawForwarded === 'string' && rawForwarded.split(',')[0].trim()) ||
      req.socket.remoteAddress ||
      'unknown'
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined

    // Enforce strict WebSocket Origin allowlist in production (CSWSH defense)
    if (config.nodeEnv === 'production' && !isOriginAllowed(originHeader, config, true)) {
      securityLogger.log({
        level: 'warn',
        event: 'ws_origin_rejected',
        route: '/v1/stt',
        status: 403,
        actorId: clientIp,
        reason: 'WebSocket Origin rejected by ALLOWED_ORIGINS policy',
        origin: originHeader || 'missing'
      })
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }

    // Rate-limit WebSocket upgrade handshakes per IP in production (NAT-safe for 100-seat call centers)
    if (config.nodeEnv === 'production') {
      const wsIpLimit = rateLimiter.consumeWithLimits(`ws-ip:${clientIp}`, 1, 150, 25)
      if (!wsIpLimit.allowed) {
        securityLogger.log({
          level: 'warn',
          event: 'rate_limit_triggered',
          route: '/v1/stt',
          status: 429,
          actorId: clientIp,
          reason: 'WebSocket upgrade IP rate limit exceeded'
        })
        socket.write(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${wsIpLimit.retryAfterSec}\r\n\r\n`
        )
        socket.destroy()
        return
      }
    }

    // Accept Bearer JWT via Authorization header OR Sec-WebSocket-Protocol ['dualai-auth', <jwt>]
    // Never accept tokens in URL query strings so access logs never capture credentials
    let token = authVerifier.extractBearerToken(req.headers.authorization)
    if (!token) {
      const protocolHeader = req.headers['sec-websocket-protocol']
      if (typeof protocolHeader === 'string') {
        const parts = protocolHeader.split(',').map((p) => p.trim())
        const authIdx = parts.indexOf('dualai-auth')
        if (authIdx >= 0 && parts[authIdx + 1]) {
          token = parts[authIdx + 1]
        }
      }
    }

    let user: Awaited<ReturnType<AuthVerifier['verifyToken']>>
    try {
      user = await authVerifier.verifyToken(token)
    } catch (authErr) {
      if (authErr instanceof AuthServiceUnavailableError) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n')
        socket.destroy()
        return
      }
      throw authErr
    }
    if (!user) {
      const isSuperseded = token ? authVerifier.isTokenSuperseded(token) : false
      securityLogger.log({
        level: 'warn',
        event: 'auth_unauthorized',
        route: '/v1/stt',
        status: 401,
        actorId: clientIp,
        reason: isSuperseded
          ? 'WebSocket upgrade rejected: session superseded on another device'
          : 'WebSocket upgrade rejected: invalid or revoked token'
      })
      if (isSuperseded) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nX-DualAI-Error: SESSION_SUPERSEDED\r\n\r\n')
      } else {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      }
      socket.destroy()
      return
    }

    // Block unverified email accounts from activating free-tier live streaming (CARD-17 DoD)
    if (!user.emailVerified) {
      securityLogger.log({
        level: 'warn',
        event: 'auth_email_unverified_blocked',
        route: '/v1/stt',
        status: 403,
        actorId: user.userId,
        reason: 'Unverified email account blocked from live STT WebSocket streaming'
      })
      socket.write('HTTP/1.1 403 Forbidden\r\nX-DualAI-Error: EMAIL_NOT_VERIFIED\r\n\r\n')
      socket.destroy()
      return
    }

    // Block disposable email free-trial farming in production
    if (config.nodeEnv === 'production' && isDisposableEmailDomain(user.email)) {
      try {
        const userQuota = await quotaStore.getOrCreateUserQuota(user.userId)
        if (userQuota.planId === 'free_tier') {
          socket.write('HTTP/1.1 403 Forbidden\r\nX-DualAI-Error: DISPOSABLE_EMAIL_BLOCKED\r\n\r\n')
          socket.destroy()
          return
        }
      } catch {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n')
        socket.destroy()
        return
      }
    }

    if (socket.destroyed) return

    wss.handleUpgrade(req, socket, head, (ws) => {
      wsAliveSet.add(ws)
      ws.on('pong', () => {
        wsAliveSet.add(ws)
      })
      ws.on('error', () => {
        // Prevent uncaught 'error' events on individual client sockets
      })

      const wantsSessionReplace = parsedUrl.searchParams.get('replace') === '1'
      const entry: TrackedUserSocketEntry = {
        gen: ++nextWsConnectionGen,
        ws,
        sessionId: user.sessionId,
        superseded: false,
        acquired: false,
        release: null
      }

      const existingUserEntries = trackedSocketsByUserId.get(user.userId)
      if (wantsSessionReplace && user.sessionId && existingUserEntries) {
        // Immediately supersede any earlier in-flight or active socket from the SAME authenticated
        // device session so rapid Stop -> Start or mid-live switches never collide with stale slots.
        for (const prev of Array.from(existingUserEntries)) {
          if (prev.gen < entry.gen && prev.sessionId === user.sessionId) {
            supersedeTrackedUserSocket(
              user.userId,
              prev,
              'Replaced by newer connection from same session'
            )
          }
        }
      }

      let currentUserEntries = trackedSocketsByUserId.get(user.userId)
      if (!currentUserEntries) {
        currentUserEntries = new Set<TrackedUserSocketEntry>()
        trackedSocketsByUserId.set(user.userId, currentUserEntries)
      }
      currentUserEntries.add(entry)

      ws.once('close', () => {
        removeTrackedUserSocket(user.userId, entry)
      })

      const isConnectionSuperseded = (): boolean => entry.superseded

      const replaceSameSessionSocket = (): boolean => {
        const entries = trackedSocketsByUserId.get(user.userId)
        if (!entries) return false
        let releasedAny = false
        for (const prev of Array.from(entries)) {
          if (prev === entry) continue
          // Always release lingering CLOSING/CLOSED sockets so TCP teardown frames never cause false 4003.
          if (prev.ws.readyState === WebSocket.CLOSING || prev.ws.readyState === WebSocket.CLOSED) {
            supersedeTrackedUserSocket(user.userId, prev, 'Releasing closing socket')
            releasedAny = true
            continue
          }
          // Only auto-replace OPEN/CONNECTING sockets when client explicitly requests replacement
          // from the SAME non-empty authenticated device session and for an older generation.
          if (
            wantsSessionReplace &&
            user.sessionId &&
            prev.sessionId === user.sessionId &&
            prev.gen < entry.gen
          ) {
            supersedeTrackedUserSocket(
              user.userId,
              prev,
              'Replaced by newer connection from same session'
            )
            releasedAny = true
          }
        }
        return releasedAny
      }

      const onSessionAcquired = (releaseCallback: () => void): void => {
        if (
          entry.superseded ||
          ws.readyState === WebSocket.CLOSING ||
          ws.readyState === WebSocket.CLOSED
        ) {
          removeTrackedUserSocket(user.userId, entry)
          try {
            releaseCallback()
          } catch {
            // ignore release error
          }
          return
        }
        entry.acquired = true
        entry.release = releaseCallback
      }

      const activeStt = resolveActiveSttProvider(config)
      if (activeStt === 'soniox') {
        void handleSonioxWebSocketProxy({
          clientSocket: ws,
          req,
          user,
          config,
          quotaStore,
          rateLimiter,
          isConnectionSuperseded,
          replaceSameSessionSocket,
          onSessionAcquired
        }).catch((err) => {
          if (config.nodeEnv !== 'test') {
            console.error(
              '[DUALAI-GATEWAY] Soniox proxy error:',
              err instanceof Error ? err.message : err
            )
          }
          try {
            ws.close(1011, 'Proxy error')
          } catch {
            ws.terminate()
          }
        })
      } else {
        void handleSttWebSocketProxy({
          clientSocket: ws,
          req,
          user,
          config,
          quotaStore,
          rateLimiter,
          isConnectionSuperseded,
          replaceSameSessionSocket,
          onSessionAcquired
        }).catch((err) => {
          if (config.nodeEnv !== 'test') {
            console.error(
              '[DUALAI-GATEWAY] Deepgram proxy error:',
              err instanceof Error ? err.message : err
            )
          }
          try {
            ws.close(1011, 'Proxy error')
          } catch {
            ws.terminate()
          }
        })
      }
    })
  }

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => resolve())
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : config.port

  const closeGracefully = async (): Promise<void> => {
    if (isClosing) return
    isClosing = true
    clearInterval(wsHeartbeatTimer)

    // Notify active WebSocket clients with clean 1001 Going Away so desktops auto-reconnect cleanly.
    // When >5 clients are connected (rolling deploy under multi-user load), stagger 1001 frames with
    // bounded jitter (up to 2,500ms) so 100 clients do not reconnect in the exact same millisecond.
    const closingNotice = JSON.stringify({
      type: 'dualai_error',
      code: 'SERVER_RESTARTING',
      message: 'Gateway restarting cleanly. Reconnecting automatically...'
    })

    const activeClients = Array.from(wss.clients)
    const maxJitterMs =
      activeClients.length > 5 ? Math.min(2_500, activeClients.length * 25) : 0
    const jitterTimers: Array<ReturnType<typeof setTimeout>> = []

    for (let idx = 0; idx < activeClients.length; idx++) {
      const client = activeClients[idx]
      const closeClient = (): void => {
        if (client.readyState === client.OPEN) {
          try {
            client.send(closingNotice)
            client.close(1001, 'Gateway shutting down cleanly')
          } catch {
            client.terminate()
          }
        } else if (client.readyState === client.CONNECTING) {
          client.terminate()
        }
      }

      if (maxJitterMs <= 0) {
        closeClient()
      } else {
        // Deterministic spread + micro-jitter across [0, maxJitterMs]
        const baseDelay = Math.floor((idx / activeClients.length) * maxJitterMs)
        const jitter = Math.floor(Math.random() * 60)
        const delayMs = Math.min(maxJitterMs, baseDelay + jitter)
        if (delayMs <= 0) {
          closeClient()
        } else {
          jitterTimers.push(setTimeout(closeClient, delayMs))
        }
      }
    }

    // Allow bounded window for staggered 1001 close frames to flush before terminating stragglers
    if (wss.clients.size > 0) {
      const drainDeadlineMs = maxJitterMs + 450
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(() => {
          clearInterval(check)
          for (const t of jitterTimers) clearTimeout(t)
          for (const client of wss.clients) {
            client.terminate()
          }
          resolve()
        }, drainDeadlineMs)
        const check = setInterval(() => {
          if (wss.clients.size === 0) {
            for (const t of jitterTimers) clearTimeout(t)
            clearInterval(check)
            clearTimeout(deadline)
            resolve()
          }
        }, 25)
      })
    }

    await new Promise<void>((resolve) => wss.close(() => resolve()))
    await awaitPendingQuotaFlushes(5_000)
    await new Promise<void>((resolve) => {
      const hardTimeout = setTimeout(() => {
        server.closeAllConnections?.()
        resolve()
      }, 10_000)
      hardTimeout.unref?.()
      server.closeIdleConnections?.()
      server.close(() => {
        clearTimeout(hardTimeout)
        resolve()
      })
    })
  }

  return {
    server,
    wss,
    port: actualPort,
    baseUrl: `http://${config.host}:${actualPort}`,
    wsUrl: `ws://${config.host}:${actualPort}`,
    authVerifier,
    quotaStore,
    paddleFulfillment,
    close: closeGracefully
  }
}

// Direct CLI execution entrypoint with Railway / Fly.io SIGTERM & SIGINT graceful WebSocket drain
const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]

if (isDirectRun) {
  process.on('unhandledRejection', (reason) => {
    console.error(
      '[DUALAI-GATEWAY] Caught unhandledRejection (process kept alive):',
      reason instanceof Error ? reason.message : reason
    )
  })

  createGatewayServer()
    .then((gw) => {
      console.log(`[DUALAI-GATEWAY] Zero-Trust Cloud Gateway active at ${gw.baseUrl}`)

      let shutdownStarted = false
      const handleShutdownSignal = (signal: string) => {
        if (shutdownStarted) return
        shutdownStarted = true
        console.log(`[DUALAI-GATEWAY] Received ${signal}. Draining active WebSockets cleanly...`)
        const forceExit = setTimeout(() => process.exit(1), 24_000)
        forceExit.unref?.()
        void gw
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1))
      }

      process.on('SIGTERM', () => handleShutdownSignal('SIGTERM'))
      process.on('SIGINT', () => handleShutdownSignal('SIGINT'))
    })
    .catch((err) => {
      console.error('[DUALAI-GATEWAY] Fatal startup error:', err instanceof Error ? err.message : err)
      process.exit(1)
    })
}
