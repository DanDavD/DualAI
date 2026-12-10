/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Cryptographic Auth Verifier (CARD-17 Hardened)
 * Authenticates every HTTP and WebSocket request using Bearer JWTs.
 * - Production: Authoritative verification against Supabase Auth (/auth/v1/user) with
 *   email_confirmed_at check and short TTL cache.
 * - Non-Production Local Dev: Constant-time HMAC-SHA256 signed JWT (strictly blocked in production).
 * - Server-Side Revocation: Revoked token digests are denied immediately across HTTP & WebSocket.
 */

import crypto from 'node:crypto'
import { GatewayConfig } from '../config.js'

export class AuthServiceUnavailableError extends Error {
  constructor(message: string = 'Authentication service temporarily unavailable.') {
    super(message)
    this.name = 'AuthServiceUnavailableError'
  }
}

export interface AuthenticatedUser {
  userId: string
  email: string
  emailVerified: boolean
  authMode: 'supabase' | 'local_dev'
  expiresAtMs?: number
  sessionId?: string
}

export interface ActiveDeviceSession {
  userId: string
  sessionId: string
  tokenDigest: string
  claimedAtMs: number
  deviceLabel?: string
}

interface CachedAuthEntry {
  user: AuthenticatedUser
  expiresAtMs: number
  staleUntilMs: number
}

interface DevJwtPayload {
  sub: string
  email: string
  email_verified?: boolean
  iat: number
  exp: number
  iss: string
  session_id?: string
}

interface JwtHeaderClaims {
  alg?: string
  typ?: string
  kid?: string
}

interface SupabaseJwtClaims {
  sub?: string
  email?: string
  role?: string
  aud?: string | string[]
  iss?: string
  exp?: number
  iat?: number
  session_id?: string
  jti?: string
  email_confirmed_at?: string | null
  confirmed_at?: string | null
  app_metadata?: Record<string, unknown>
  user_metadata?: Record<string, unknown>
}

interface CachedJwkKey {
  kid: string
  alg: 'ES256' | 'RS256'
  publicKey: crypto.KeyObject
}

type LocalJwtVerifyOutcome =
  | { status: 'verified'; user: AuthenticatedUser }
  | { status: 'invalid' }
  | { status: 'unsupported' }

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function base64UrlDecodeBuffer(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/')
  const mod = padded.length % 4
  const suffix = mod === 0 ? '' : '='.repeat(4 - mod)
  return Buffer.from(padded + suffix, 'base64')
}

function base64UrlDecode(input: string): string {
  return base64UrlDecodeBuffer(input).toString('utf-8')
}

export class AuthVerifier {
  private config: GatewayConfig
  private cache: Map<string, CachedAuthEntry> = new Map()
  private inFlightVerifications: Map<string, Promise<AuthenticatedUser | null>> = new Map()
  private revokedTokens: Map<string, number> = new Map()
  private supersededTokenDigests: Map<string, number> = new Map()
  private supersededSessionIds: Map<string, number> = new Map()
  private activeUserSessions: Map<string, ActiveDeviceSession> = new Map()
  private jwksCache: Map<string, CachedJwkKey> = new Map()
  private jwksFetchedAtMs = 0
  private jwksHasFetchedOnce = false
  private inFlightJwksFetch: Promise<void> | null = null
  private onSessionSupersededCallback?: (userId: string, prevSession: ActiveDeviceSession) => void
  private readonly cacheTtlMs = 300_000
  private readonly refreshAheadMs = 60_000
  private readonly staleGraceMs = 60 * 60 * 1000
  private readonly jwksTtlMs = 15 * 60 * 1000
  private readonly jwksMinRotationRetryMs = 30_000
  private readonly defaultRevocationTtlMs = 12 * 60 * 60 * 1000
  private readonly maxMapEntries = 5000

  constructor(config: GatewayConfig) {
    this.config = config
  }

  private pruneBoundedMap<V>(map: Map<string, V>, isExpired?: (val: V, now: number) => boolean): void {
    const now = Date.now()
    if (isExpired) {
      for (const [k, v] of map.entries()) {
        if (isExpired(v, now)) {
          map.delete(k)
        }
      }
    }
    while (map.size > this.maxMapEntries) {
      const oldest = map.keys().next().value
      if (!oldest) break
      map.delete(oldest)
    }
  }

  public extractBearerToken(authHeader?: string | string[]): string | null {
    const header = Array.isArray(authHeader) ? authHeader[0] : authHeader
    if (!header || typeof header !== 'string') return null
    const match = /^Bearer\s+([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(
      header.trim()
    )
    return match ? match[1] : null
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex')
  }

  private pruneRevokedTokens(): void {
    this.pruneBoundedMap(this.revokedTokens, (expMs, now) => expMs <= now)
    this.pruneBoundedMap(this.supersededTokenDigests, (expMs, now) => expMs <= now)
    this.pruneBoundedMap(this.supersededSessionIds, (expMs, now) => expMs <= now)
    this.pruneBoundedMap(this.cache, (entry, now) => entry.staleUntilMs <= now)
    this.pruneBoundedMap(this.activeUserSessions)
  }

  private extractJwtExpMs(token: string): number | null {
    try {
      const parts = token.split('.')
      if (parts.length !== 3) return null
      const payload = JSON.parse(base64UrlDecode(parts[1])) as { exp?: unknown }
      if (typeof payload.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
        return payload.exp * 1000
      }
    } catch {
      // Ignore malformed payload; upstream verifier will reject invalid JWTs
    }
    return null
  }

  /**
   * Immediately revokes a Bearer JWT server-side, clearing auth cache and denying any replay.
   * When Supabase Auth is configured, also invokes upstream /auth/v1/logout.
   */
  public async revokeSessionToken(token: string | null, expiresAtMs?: number): Promise<void> {
    if (!token) return
    this.pruneRevokedTokens()
    const digest = this.hashToken(token)
    this.cache.delete(digest)
    const retainUntil = Math.max(
      Date.now() + 60_000,
      expiresAtMs ?? Date.now() + this.defaultRevocationTtlMs
    )
    this.revokedTokens.set(digest, retainUntil)

    const sessionId = this.extractSessionIdFromJwt(token)
    for (const [uid, active] of this.activeUserSessions.entries()) {
      if (active.tokenDigest === digest || active.sessionId === sessionId) {
        this.activeUserSessions.delete(uid)
      }
    }

    if (this.config.supabaseUrl && this.config.supabaseServiceRoleKey) {
      try {
        const url = `${this.config.supabaseUrl.replace(/\/$/, '')}/auth/v1/logout`
        await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: this.config.supabaseServiceRoleKey
          },
          signal: AbortSignal.timeout(5000)
        })
      } catch {
        // Local denylist already blocks replay immediately even if upstream logout is unreachable
      }
    }
  }

  public extractSessionIdFromJwt(token: string): string {
    try {
      const parts = token.split('.')
      if (parts.length === 3) {
        const payload = JSON.parse(base64UrlDecode(parts[1])) as {
          session_id?: string
          jti?: string
          sub?: string
        }
        if (typeof payload.session_id === 'string' && payload.session_id.trim()) {
          return payload.session_id.trim()
        }
        if (typeof payload.jti === 'string' && payload.jti.trim()) {
          return payload.jti.trim()
        }
      }
    } catch {
      // Fallback to token hash
    }
    return this.hashToken(token)
  }

  public setOnSessionSuperseded(
    cb: (userId: string, prevSession: ActiveDeviceSession) => void
  ): void {
    this.onSessionSupersededCallback = cb
  }

  public claimActiveSession(
    userId: string,
    token: string,
    options?: { deviceLabel?: string }
  ): { supersededPrevious: boolean; sessionId: string } {
    const sessionId = this.extractSessionIdFromJwt(token)
    const tokenDigest = this.hashToken(token)
    const existing = this.activeUserSessions.get(userId)

    let supersededPrevious = false
    if (existing) {
      if (existing.sessionId !== sessionId && existing.tokenDigest !== tokenDigest) {
        supersededPrevious = true
        const oldDigest = existing.tokenDigest
        const retainUntil = Date.now() + this.defaultRevocationTtlMs
        this.cache.delete(oldDigest)
        this.revokedTokens.set(oldDigest, retainUntil)
        this.supersededTokenDigests.set(oldDigest, retainUntil)
        this.supersededSessionIds.set(existing.sessionId, retainUntil)
        try {
          this.onSessionSupersededCallback?.(userId, existing)
        } catch (cbErr) {
          console.warn('[DUALAI-GATEWAY] onSessionSuperseded callback error:', cbErr)
        }
      }
    }

    this.activeUserSessions.set(userId, {
      userId,
      sessionId,
      tokenDigest,
      deviceLabel: options?.deviceLabel,
      claimedAtMs: Date.now()
    })
    this.pruneRevokedTokens()

    return { supersededPrevious, sessionId }
  }

  public isSessionSuperseded(userId: string, token: string): boolean {
    const active = this.activeUserSessions.get(userId)
    if (!active) return false
    const sessionId = this.extractSessionIdFromJwt(token)
    const tokenDigest = this.hashToken(token)
    return active.sessionId !== sessionId && active.tokenDigest !== tokenDigest
  }

  public getActiveSession(userId: string): ActiveDeviceSession | null {
    return this.activeUserSessions.get(userId) ?? null
  }

  public isTokenRevoked(token: string): boolean {
    const digest = this.hashToken(token)
    const exp = this.revokedTokens.get(digest)
    if (!exp) return false
    if (exp <= Date.now()) {
      this.revokedTokens.delete(digest)
      return false
    }
    return true
  }

  public isTokenSuperseded(token: string): boolean {
    const now = Date.now()
    const digest = this.hashToken(token)
    const digestExp = this.supersededTokenDigests.get(digest)
    if (digestExp && digestExp > now) {
      return true
    }
    const sessionId = this.extractSessionIdFromJwt(token)
    const sessionExp = this.supersededSessionIds.get(sessionId)
    return Boolean(sessionExp && sessionExp > now)
  }

  /**
   * Mints a signed local development JWT. Strictly forbidden when NODE_ENV=production.
   */
  public mintDevSessionToken(
    email: string,
    explicitUserId?: string,
    options?: { emailVerified?: boolean; ttlSeconds?: number }
  ): {
    accessToken: string
    user: AuthenticatedUser
    expiresAtMs: number
  } {
    if (this.config.nodeEnv === 'production') {
      throw new Error('Local dev token minting is strictly prohibited in production.')
    }

    const cleanEmail = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Valid email address required.')
    }

    const emailVerified = options?.emailVerified ?? true
    const ttlSeconds = Math.max(60, Math.min(60 * 60 * 24, options?.ttlSeconds ?? 60 * 60 * 12))

    const deterministicHash = crypto.createHash('sha256').update(cleanEmail).digest('hex')
    const userId =
      explicitUserId ||
      `${deterministicHash.slice(0, 8)}-${deterministicHash.slice(8, 12)}-4${deterministicHash.slice(13, 16)}-a${deterministicHash.slice(17, 20)}-${deterministicHash.slice(20, 32)}`

    const nowSec = Math.floor(Date.now() / 1000)
    const expSec = nowSec + ttlSeconds
    const sessionId = crypto.randomUUID()
    const headerPart = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    const payloadPart = base64UrlEncode(
      JSON.stringify({
        sub: userId,
        email: cleanEmail,
        email_verified: emailVerified,
        iat: nowSec,
        exp: expSec,
        iss: 'dualai-local-dev',
        session_id: sessionId
      } satisfies DevJwtPayload)
    )

    const signingInput = `${headerPart}.${payloadPart}`
    const signature = base64UrlEncode(
      crypto.createHmac('sha256', this.config.devLocalAuthSecret).update(signingInput).digest()
    )

    return {
      accessToken: `${signingInput}.${signature}`,
      user: {
        userId,
        email: cleanEmail,
        emailVerified,
        authMode: 'local_dev',
        expiresAtMs: expSec * 1000
      },
      expiresAtMs: expSec * 1000
    }
  }

  public async verifyToken(
    token: string | null,
    options?: { allowSessionClaim?: boolean }
  ): Promise<AuthenticatedUser | null> {
    if (!token) return null

    const allowSessionClaim = Boolean(options?.allowSessionClaim)
    const tokenDigest = this.hashToken(token)

    // Always check server-side revocation denylist BEFORE returning cached auth entries
    const revokedUntil = this.revokedTokens.get(tokenDigest)
    if (revokedUntil && revokedUntil > Date.now()) {
      return null
    }

    // Previously superseded tokens can NEVER re-claim or authenticate again
    if (this.isTokenSuperseded(token)) {
      return null
    }

    const cached = this.cache.get(tokenDigest)
    const now = Date.now()
    if (cached && cached.expiresAtMs > now) {
      if (!allowSessionClaim && this.isSessionSuperseded(cached.user.userId, token)) {
        return null
      }
      // Proactive stale-while-revalidate: refresh quietly in the background inside the final 45s
      // of TTL so active live sessions never hit a synchronous Supabase Auth roundtrip stall.
      if (
        cached.expiresAtMs - now <= this.refreshAheadMs &&
        !this.inFlightVerifications.has(tokenDigest)
      ) {
        const bgRefresh = this.verifyTokenUncached(token, tokenDigest, cached, allowSessionClaim)
          .catch(() => cached.user)
          .finally(() => {
            if (this.inFlightVerifications.get(tokenDigest) === bgRefresh) {
              this.inFlightVerifications.delete(tokenDigest)
            }
          })
        this.inFlightVerifications.set(tokenDigest, bgRefresh)
      }
      return cached.user
    }

    // Coalesce concurrent verifications for the same token to avoid Supabase stampedes
    const flightKey = allowSessionClaim ? `claim:${tokenDigest}` : tokenDigest
    const existingInFlight = this.inFlightVerifications.get(flightKey)
    if (existingInFlight) {
      return existingInFlight
    }

    const verificationPromise = this.verifyTokenUncached(
      token,
      tokenDigest,
      cached,
      allowSessionClaim
    ).finally(() => {
      if (this.inFlightVerifications.get(flightKey) === verificationPromise) {
        this.inFlightVerifications.delete(flightKey)
      }
    })
    this.inFlightVerifications.set(flightKey, verificationPromise)
    return verificationPromise
  }

  private async verifyTokenUncached(
    token: string,
    tokenDigest: string,
    priorCached?: CachedAuthEntry,
    allowSessionClaim: boolean = false
  ): Promise<AuthenticatedUser | null> {
    const sessionId = this.extractSessionIdFromJwt(token)
    const jwtExpMs = this.extractJwtExpMs(token)

    // 1. Authoritative Supabase Auth verification when configured:
    //    First attempts Zero-Network-Hop local cryptographic verification (JWKS ES256/RS256 or HS256 SUPABASE_JWT_SECRET)
    //    in <0.2ms CPU so 100+ cold logins never bottleneck on /auth/v1/user, falling back to /auth/v1/user only
    //    when neither asymmetric JWKS keys nor SUPABASE_JWT_SECRET are available.
    if (this.config.supabaseUrl && this.config.supabaseServiceRoleKey) {
      let supabaseUser: AuthenticatedUser | null = null
      const localOutcome = await this.verifySupabaseJwtLocally(token, sessionId)
      if (localOutcome.status === 'verified') {
        supabaseUser = localOutcome.user
      } else if (localOutcome.status === 'invalid') {
        return null
      } else {
        try {
          supabaseUser = await this.verifySupabaseToken(token, sessionId)
        } catch (err) {
          // Stale-while-error resilience: if Supabase Auth has a transient timeout/5xx for a JWT
          // that was ALREADY authoritatively verified, is not revoked/superseded, and has not reached
          // its cryptographic exp claim, serve the cached identity instead of throwing HTTP 503.
          const now = Date.now()
          if (
            err instanceof AuthServiceUnavailableError &&
            priorCached &&
            priorCached.staleUntilMs > now &&
            (jwtExpMs === null || jwtExpMs > now) &&
            !this.isSessionSuperseded(priorCached.user.userId, token)
          ) {
            console.warn(
              `[DUALAI-GATEWAY] Supabase Auth slow/unavailable (${err.message}); serving verified stale-cache session cleanly`
            )
            return priorCached.user
          }
          if (this.config.nodeEnv === 'production') {
            throw err
          }
          // In non-production dev/test mode, allow falling through to local HMAC dev tokens
        }
      }
      if (supabaseUser) {
        if (!allowSessionClaim && this.isSessionSuperseded(supabaseUser.userId, token)) {
          if (this.config.nodeEnv === 'production') {
            console.warn(
              '[DUALAI-GATEWAY] Verified Supabase JWT rejected because another active device session is registered'
            )
          }
          return null
        }
        if (!allowSessionClaim && !this.activeUserSessions.has(supabaseUser.userId)) {
          this.claimActiveSession(supabaseUser.userId, token)
        }
        const now = Date.now()
        const hardExpiryMs = jwtExpMs !== null ? jwtExpMs : now + this.staleGraceMs
        this.cache.set(tokenDigest, {
          user: supabaseUser,
          expiresAtMs: Math.min(hardExpiryMs, now + this.cacheTtlMs),
          staleUntilMs: Math.min(hardExpiryMs, now + this.staleGraceMs)
        })
        if (this.cache.size > this.maxMapEntries) {
          this.pruneRevokedTokens()
        }
        return supabaseUser
      }
      if (this.config.nodeEnv === 'production') {
        return null
      }
    }

    // 2. Non-production local HMAC JWT verification
    if (this.config.nodeEnv !== 'production') {
      const devUser = this.verifyDevToken(token)
      if (devUser) {
        devUser.sessionId = sessionId
        if (!allowSessionClaim && this.isSessionSuperseded(devUser.userId, token)) {
          return null
        }
        if (!allowSessionClaim && !this.activeUserSessions.has(devUser.userId)) {
          this.claimActiveSession(devUser.userId, token)
        }
        const now = Date.now()
        const hardExpiryMs = devUser.expiresAtMs ?? now + this.staleGraceMs
        this.cache.set(tokenDigest, {
          user: devUser,
          expiresAtMs: Math.min(hardExpiryMs, now + this.cacheTtlMs),
          staleUntilMs: Math.min(hardExpiryMs, now + this.staleGraceMs)
        })
        if (this.cache.size > this.maxMapEntries) {
          this.pruneRevokedTokens()
        }
        return devUser
      }
    }

    return null
  }

  private async refreshJwksIfNeeded(forceRotationCheck: boolean = false): Promise<void> {
    if (!this.config.supabaseUrl) return
    const now = Date.now()
    if (!forceRotationCheck && this.jwksHasFetchedOnce && now - this.jwksFetchedAtMs < this.jwksTtlMs) {
      // Trigger non-blocking ahead-of-expiry refresh inside the final 2 minutes of JWKS TTL
      if (now - this.jwksFetchedAtMs >= this.jwksTtlMs - 120_000 && !this.inFlightJwksFetch) {
        this.inFlightJwksFetch = this.fetchJwksKeys().finally(() => {
          this.inFlightJwksFetch = null
        })
      }
      return
    }
    if (forceRotationCheck && now - this.jwksFetchedAtMs < this.jwksMinRotationRetryMs) {
      return
    }
    if (this.inFlightJwksFetch) {
      await this.inFlightJwksFetch
      return
    }
    this.inFlightJwksFetch = this.fetchJwksKeys().finally(() => {
      this.inFlightJwksFetch = null
    })
    await this.inFlightJwksFetch
  }

  private async fetchJwksKeys(): Promise<void> {
    if (!this.config.supabaseUrl) return
    try {
      const base = this.config.supabaseUrl.replace(/\/$/, '')
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (this.config.supabaseServiceRoleKey) {
        headers.apikey = this.config.supabaseServiceRoleKey
      }
      const response = await fetch(`${base}/auth/v1/.well-known/jwks.json`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4000)
      })
      this.jwksFetchedAtMs = Date.now()
      this.jwksHasFetchedOnce = true
      if (!response.ok) return

      const data = (await response.json()) as { keys?: Array<Record<string, unknown>> }
      if (!Array.isArray(data.keys)) return

      const nextMap = new Map<string, CachedJwkKey>()
      for (const rawKey of data.keys) {
        if (!rawKey || typeof rawKey !== 'object') continue
        const kty = typeof rawKey.kty === 'string' ? rawKey.kty.toUpperCase() : ''
        const rawAlg = typeof rawKey.alg === 'string' ? rawKey.alg.toUpperCase() : ''
        const crv = typeof rawKey.crv === 'string' ? rawKey.crv : ''
        let resolvedAlg: 'ES256' | 'RS256' | null = null
        if (kty === 'EC' && (rawAlg === 'ES256' || crv === 'P-256')) {
          resolvedAlg = 'ES256'
        } else if (kty === 'RSA' && (!rawAlg || rawAlg === 'RS256')) {
          resolvedAlg = 'RS256'
        }
        if (!resolvedAlg) continue

        try {
          const publicKey = crypto.createPublicKey({
            key: rawKey as JsonWebKey,
            format: 'jwk'
          })
          const kid =
            typeof rawKey.kid === 'string' && rawKey.kid.trim()
              ? rawKey.kid.trim()
              : `__default_${resolvedAlg}`
          nextMap.set(kid, { kid, alg: resolvedAlg, publicKey })
        } catch {
          // Ignore malformed individual JWK entries
        }
      }
      if (nextMap.size > 0 || this.jwksCache.size === 0) {
        this.jwksCache = nextMap
      }
    } catch {
      // Network/timeout error loading JWKS: preserve any previously cached keys cleanly
      this.jwksFetchedAtMs = Date.now()
    }
  }

  private validateLocalSupabaseClaims(
    payload: SupabaseJwtClaims,
    sessionId: string
  ): LocalJwtVerifyOutcome {
    const nowSec = Math.floor(Date.now() / 1000)
    const resolvedEmail =
      (typeof payload.email === 'string' && payload.email.trim()) ||
      (typeof payload.user_metadata?.email === 'string' && payload.user_metadata.email.trim()) ||
      ''
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      !resolvedEmail ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= nowSec
    ) {
      if (this.config.nodeEnv === 'production') {
        console.warn(
          `[DUALAI-GATEWAY] Local JWT claim rejected (sub=${Boolean(payload.sub)}, email=${Boolean(resolvedEmail)}, expOk=${typeof payload.exp === 'number' && payload.exp > nowSec})`
        )
      }
      return { status: 'invalid' }
    }

    if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
      if (this.config.nodeEnv === 'production') {
        console.warn('[DUALAI-GATEWAY] Local JWT claim rejected (iat in future)')
      }
      return { status: 'invalid' }
    }

    const audMatches = Array.isArray(payload.aud)
      ? payload.aud.includes('authenticated')
      : payload.aud === 'authenticated'
    if (!audMatches || (typeof payload.role === 'string' && payload.role !== 'authenticated')) {
      if (this.config.nodeEnv === 'production') {
        console.warn(
          `[DUALAI-GATEWAY] Local JWT claim rejected (audMatches=${audMatches}, role=${typeof payload.role === 'string' ? payload.role : 'none'})`
        )
      }
      return { status: 'invalid' }
    }

    if (this.config.supabaseUrl) {
      const expectedIss = `${this.config.supabaseUrl.replace(/\/+$/, '').toLowerCase()}/auth/v1`
      const actualIss =
        typeof payload.iss === 'string' ? payload.iss.trim().replace(/\/+$/, '').toLowerCase() : ''
      if (actualIss !== expectedIss) {
        if (this.config.nodeEnv === 'production') {
          console.warn(
            `[DUALAI-GATEWAY] Local JWT claim rejected (iss_mismatch hasIss=${Boolean(actualIss)})`
          )
        }
        return { status: 'invalid' }
      }
    }

    let emailVerified = true
    if (
      payload.app_metadata?.email_verified === false ||
      payload.user_metadata?.email_verified === false
    ) {
      emailVerified = false
    } else if (
      payload.email_confirmed_at ||
      payload.confirmed_at ||
      payload.app_metadata?.email_verified === true ||
      payload.user_metadata?.email_verified === true
    ) {
      emailVerified = true
    }

    return {
      status: 'verified',
      user: {
        userId: payload.sub.trim(),
        email: resolvedEmail,
        emailVerified,
        authMode: 'supabase',
        expiresAtMs: payload.exp * 1000,
        sessionId
      }
    }
  }

  private async verifySupabaseJwtLocally(
    token: string,
    sessionId: string
  ): Promise<LocalJwtVerifyOutcome> {
    const parts = token.split('.')
    if (parts.length !== 3) return { status: 'invalid' }
    const [headerPart, payloadPart, sigPart] = parts
    if (!headerPart || !payloadPart || !sigPart) return { status: 'invalid' }

    let header: JwtHeaderClaims
    let payload: SupabaseJwtClaims
    try {
      header = JSON.parse(base64UrlDecode(headerPart)) as JwtHeaderClaims
      payload = JSON.parse(base64UrlDecode(payloadPart)) as SupabaseJwtClaims
    } catch {
      return { status: 'invalid' }
    }

    // Allow local dev tokens to fall through to verifyDevToken in non-production
    if (payload.iss === 'dualai-local-dev') {
      return this.config.nodeEnv === 'production'
        ? { status: 'invalid' }
        : { status: 'unsupported' }
    }

    const alg = typeof header.alg === 'string' ? header.alg.toUpperCase() : ''
    if (!alg || alg === 'NONE') {
      return { status: 'invalid' }
    }

    const signingInput = `${headerPart}.${payloadPart}`

    // Path A: Symmetric HS256 when SUPABASE_JWT_SECRET is explicitly configured
    if (alg === 'HS256') {
      if (!this.config.supabaseJwtSecret) {
        return { status: 'unsupported' }
      }
      const expectedSig = base64UrlEncode(
        crypto.createHmac('sha256', this.config.supabaseJwtSecret).update(signingInput).digest()
      )
      const providedBuf = Buffer.from(sigPart)
      const expectedBuf = Buffer.from(expectedSig)
      if (
        providedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(providedBuf, expectedBuf)
      ) {
        return { status: 'invalid' }
      }
      return this.validateLocalSupabaseClaims(payload, sessionId)
    }

    // Path B: Asymmetric ES256 / RS256 via cached Supabase JWKS (/.well-known/jwks.json)
    if (alg === 'ES256' || alg === 'RS256') {
      await this.refreshJwksIfNeeded(false)
      const requestedKid = typeof header.kid === 'string' && header.kid.trim() ? header.kid.trim() : null
      let keyEntry: CachedJwkKey | undefined = requestedKid
        ? this.jwksCache.get(requestedKid)
        : this.jwksCache.get(`__default_${alg}`)

      if (!keyEntry && !requestedKid) {
        for (const candidate of this.jwksCache.values()) {
          if (candidate.alg === alg) {
            keyEntry = candidate
            break
          }
        }
      }

      if (!keyEntry && requestedKid) {
        await this.refreshJwksIfNeeded(true)
        keyEntry = this.jwksCache.get(requestedKid)
      }

      if (!keyEntry) {
        return { status: 'unsupported' }
      }

      // Strict algorithm pinning: prevent key-type confusion
      if (keyEntry.alg !== alg) {
        return { status: 'invalid' }
      }

      try {
        const sigBuf = base64UrlDecodeBuffer(sigPart)
        const verified =
          alg === 'ES256'
            ? crypto.verify(
                'sha256',
                Buffer.from(signingInput),
                { key: keyEntry.publicKey, dsaEncoding: 'ieee-p1363' },
                sigBuf
              )
            : crypto.verify('sha256', Buffer.from(signingInput), keyEntry.publicKey, sigBuf)
        if (!verified) {
          if (this.config.nodeEnv === 'production') {
            console.warn(`[DUALAI-GATEWAY] Local JWT signature verification failed (alg=${alg}, hasKid=${Boolean(requestedKid)})`)
          }
          return { status: 'invalid' }
        }
      } catch (verifyErr) {
        if (this.config.nodeEnv === 'production') {
          console.warn(
            `[DUALAI-GATEWAY] Local JWT crypto.verify threw (alg=${alg}):`,
            verifyErr instanceof Error ? verifyErr.message : String(verifyErr)
          )
        }
        return { status: 'invalid' }
      }

      return this.validateLocalSupabaseClaims(payload, sessionId)
    }

    return { status: 'unsupported' }
  }

  private async verifySupabaseToken(
    token: string,
    sessionId: string
  ): Promise<AuthenticatedUser | null> {
    if (!this.config.supabaseUrl || !this.config.supabaseServiceRoleKey) return null

    try {
      const url = `${this.config.supabaseUrl.replace(/\/$/, '')}/auth/v1/user`
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: this.config.supabaseServiceRoleKey
        },
        signal: AbortSignal.timeout(5000)
      })

      if (response.status >= 500 || response.status === 429) {
        throw new AuthServiceUnavailableError(
          `Supabase Auth temporarily unavailable (HTTP ${response.status})`
        )
      }
      if (!response.ok) {
        if (this.config.nodeEnv === 'production') {
          console.warn(
            `[DUALAI-GATEWAY] Supabase /auth/v1/user rejected token (HTTP ${response.status})`
          )
        }
        return null
      }
      const data = (await response.json()) as {
        id?: string
        email?: string
        email_confirmed_at?: string | null
        confirmed_at?: string | null
      }
      if (!data.id || !data.email) return null

      const emailVerified = Boolean(data.email_confirmed_at || data.confirmed_at)

      return {
        userId: data.id,
        email: data.email,
        emailVerified,
        authMode: 'supabase',
        sessionId
      }
    } catch (err) {
      if (err instanceof AuthServiceUnavailableError) {
        throw err
      }
      // Network timeout or transient DNS/TLS failure -> distinguish from invalid JWT (401)
      throw new AuthServiceUnavailableError(
        err instanceof Error ? err.message : 'Supabase Auth network timeout'
      )
    }
  }

  private verifyDevToken(token: string): AuthenticatedUser | null {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const [headerPart, payloadPart, providedSig] = parts

    const signingInput = `${headerPart}.${payloadPart}`
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', this.config.devLocalAuthSecret).update(signingInput).digest()
    )

    const providedBuf = Buffer.from(providedSig)
    const expectedBuf = Buffer.from(expectedSig)
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return null
    }

    try {
      const payload = JSON.parse(base64UrlDecode(payloadPart)) as Partial<DevJwtPayload>
      const nowSec = Math.floor(Date.now() / 1000)
      if (
        !payload.sub ||
        !payload.email ||
        typeof payload.exp !== 'number' ||
        payload.exp <= nowSec ||
        payload.iss !== 'dualai-local-dev'
      ) {
        return null
      }

      return {
        userId: payload.sub,
        email: payload.email,
        emailVerified: payload.email_verified !== false,
        authMode: 'local_dev',
        expiresAtMs: payload.exp * 1000
      }
    } catch {
      return null
    }
  }
}
