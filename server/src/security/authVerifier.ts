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

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/')
  const mod = padded.length % 4
  const suffix = mod === 0 ? '' : '='.repeat(4 - mod)
  return Buffer.from(padded + suffix, 'base64').toString('utf-8')
}

export class AuthVerifier {
  private config: GatewayConfig
  private cache: Map<string, CachedAuthEntry> = new Map()
  private inFlightVerifications: Map<string, Promise<AuthenticatedUser | null>> = new Map()
  private revokedTokens: Map<string, number> = new Map()
  private supersededTokenDigests: Map<string, number> = new Map()
  private supersededSessionIds: Map<string, number> = new Map()
  private activeUserSessions: Map<string, ActiveDeviceSession> = new Map()
  private onSessionSupersededCallback?: (userId: string, prevSession: ActiveDeviceSession) => void
  private readonly cacheTtlMs = 45_000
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
    this.pruneBoundedMap(this.cache, (entry, now) => entry.expiresAtMs <= now)
    this.pruneBoundedMap(this.activeUserSessions)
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

    for (const [uid, active] of this.activeUserSessions.entries()) {
      if (active.tokenDigest === digest) {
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

  public async verifyToken(token: string | null): Promise<AuthenticatedUser | null> {
    if (!token) return null

    const tokenDigest = this.hashToken(token)

    // Always check server-side revocation denylist BEFORE returning cached auth entries
    const revokedUntil = this.revokedTokens.get(tokenDigest)
    if (revokedUntil && revokedUntil > Date.now()) {
      return null
    }

    const cached = this.cache.get(tokenDigest)
    if (cached && cached.expiresAtMs > Date.now()) {
      if (this.isSessionSuperseded(cached.user.userId, token)) {
        return null
      }
      return cached.user
    }

    // Coalesce concurrent verifications for the same token to avoid Supabase stampedes
    const existingInFlight = this.inFlightVerifications.get(tokenDigest)
    if (existingInFlight) {
      return existingInFlight
    }

    const verificationPromise = this.verifyTokenUncached(token, tokenDigest).finally(() => {
      if (this.inFlightVerifications.get(tokenDigest) === verificationPromise) {
        this.inFlightVerifications.delete(tokenDigest)
      }
    })
    this.inFlightVerifications.set(tokenDigest, verificationPromise)
    return verificationPromise
  }

  private async verifyTokenUncached(
    token: string,
    tokenDigest: string
  ): Promise<AuthenticatedUser | null> {
    const sessionId = this.extractSessionIdFromJwt(token)

    // 1. Authoritative Supabase Auth verification when configured
    if (this.config.supabaseUrl && this.config.supabaseServiceRoleKey) {
      let supabaseUser: AuthenticatedUser | null = null
      try {
        supabaseUser = await this.verifySupabaseToken(token, sessionId)
      } catch (err) {
        if (this.config.nodeEnv === 'production') {
          throw err
        }
        // In non-production dev/test mode, allow falling through to local HMAC dev tokens
      }
      if (supabaseUser) {
        if (this.isSessionSuperseded(supabaseUser.userId, token)) {
          return null
        }
        if (!this.activeUserSessions.has(supabaseUser.userId)) {
          this.claimActiveSession(supabaseUser.userId, token)
        }
        this.cache.set(tokenDigest, {
          user: supabaseUser,
          expiresAtMs: Date.now() + this.cacheTtlMs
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
        if (this.isSessionSuperseded(devUser.userId, token)) {
          return null
        }
        if (!this.activeUserSessions.has(devUser.userId)) {
          this.claimActiveSession(devUser.userId, token)
        }
        this.cache.set(tokenDigest, {
          user: devUser,
          expiresAtMs: Date.now() + this.cacheTtlMs
        })
        if (this.cache.size > this.maxMapEntries) {
          this.pruneRevokedTokens()
        }
        return devUser
      }
    }

    return null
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
      if (!response.ok) return null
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
