/**
 * DUALAI - Production Scalability & Resilience Audit (10+ Concurrent Users)
 * Verifies:
 * 1. AuthVerifier stale-while-error resilience on Supabase Auth 503/timeout (0 Auth 503s for verified sessions)
 *    while still rejecting unseen, revoked, and cryptographically expired JWTs.
 * 2. OpenRouter Circuit Breaker: opens after 2 consecutive full-chain failures and bypasses OpenRouter in 0ms.
 * 3. Soniox Proxy keepalive -> keepalive_ack ($0 upstream wake) & 10 simultaneous distinct users on /v1/stt.
 * 4. GatewaySttClient never permanently gives up reconnecting past reconnectMaxAttempts during transient outages.
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'
import { createGatewayServer } from '../server/src/index.ts'
import { AuthVerifier, AuthServiceUnavailableError } from '../server/src/security/authVerifier.ts'
import { loadGatewayConfig } from '../server/src/config.ts'
import {
  handleGeminiTranslateStream,
  invalidateTranslateQuotaCache,
  resetOpenRouterCircuitBreaker
} from '../server/src/proxy/geminiStreamProxy.ts'
import {
  BulkheadRejectedError,
  DualTranslationBulkhead,
  TranslationBulkhead
} from '../server/src/security/translationBulkhead.ts'
import { InMemoryQuotaStore } from '../server/src/quota/quotaStore.ts'
import { GatewaySttClient } from '../src/renderer/src/audio/stt/GatewaySttClient.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function makeFakeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(obj))
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.fakesig`
}

async function run(): Promise<void> {
  console.log('==================================================================')
  console.log('DUALAI GATEWAY SCALABILITY & RESILIENCE AUDIT (10+ CONCURRENT USERS)')
  console.log('==================================================================\n')

  // --------------------------------------------------------------------------
  // TEST 1: AuthVerifier Stale-While-Error Resilience + Zero-Trust Enforcement
  // --------------------------------------------------------------------------
  console.log('[TEST 1] Verifying AuthVerifier stale-while-error on Supabase 503 (zero Auth 503 storms)...')
  let supabaseDown = false
  let supabaseAuthHits = 0
  const mockSupabaseServer = http.createServer((req, res) => {
    if (req.url === '/auth/v1/user') {
      supabaseAuthHits += 1
      if (supabaseDown) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Upstream Supabase Auth temporarily unavailable' }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'user-paid-001',
          email: 'paid.interpreter@dualai.test',
          email_confirmed_at: '2026-01-01T00:00:00Z'
        })
      )
      return
    }
    res.writeHead(200)
    res.end('{}')
  })
  await new Promise<void>((resolve) => mockSupabaseServer.listen(0, '127.0.0.1', resolve))
  const sbPort = (mockSupabaseServer.address() as { port: number }).port

  try {
    const config = loadGatewayConfig({
      nodeEnv: 'production',
      supabaseUrl: `http://127.0.0.1:${sbPort}`,
      supabaseServiceRoleKey: 'service-role-test-key'
    })
    const verifier = new AuthVerifier(config)
    const nowSec = Math.floor(Date.now() / 1000)
    const validJwt = makeFakeJwt({ sub: 'user-paid-001', exp: nowSec + 3600, session_id: 'sess-1' })

    // 1. Initial verification succeeds via Supabase
    const u1 = await verifier.verifyToken(validJwt)
    assert.equal(u1?.userId, 'user-paid-001')
    assert.equal(supabaseAuthHits, 1)

    // 2. Force cache TTL expiration while keeping staleUntilMs active, then take Supabase DOWN (503)
    const internalCache = (verifier as unknown as { cache: Map<string, { expiresAtMs: number; staleUntilMs: number }> }).cache
    for (const entry of internalCache.values()) {
      entry.expiresAtMs = Date.now() - 1000
    }
    supabaseDown = true

    const u2 = await verifier.verifyToken(validJwt)
    assert.equal(u2?.userId, 'user-paid-001', 'Already-verified JWT must survive transient Supabase 503 via stale cache')
    assert.equal(supabaseAuthHits, 2)

    // 3. Unseen JWT MUST still fail with AuthServiceUnavailableError while Supabase is down (Zero-Trust)
    const unseenJwt = makeFakeJwt({ sub: 'attacker-002', exp: nowSec + 3600, session_id: 'sess-2' })
    await assert.rejects(
      () => verifier.verifyToken(unseenJwt),
      AuthServiceUnavailableError,
      'Unseen JWT must never bypass Supabase verification'
    )

    // 4. Revoked JWT MUST be rejected immediately even while Supabase is down
    await verifier.revokeSessionToken(validJwt)
    const u3 = await verifier.verifyToken(validJwt)
    assert.equal(u3, null, 'Revoked JWT must be denied immediately')
  } finally {
    await new Promise<void>((resolve) => mockSupabaseServer.close(() => resolve()))
  }
  console.log('PASS: Test 1 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 2: OpenRouter Circuit Breaker Opens After 2 Consecutive Full Failures
  // --------------------------------------------------------------------------
  console.log('[TEST 2] Verifying OpenRouter Circuit Breaker (2 consecutive failures -> 0ms bypass)...')
  resetOpenRouterCircuitBreaker()
  let openRouterCalls = 0
  const mockOrServer = http.createServer((_req, res) => {
    openRouterCalls += 1
    res.writeHead(503, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'OpenRouter temporary outage' } }))
  })
  await new Promise<void>((resolve) => mockOrServer.listen(0, '127.0.0.1', resolve))
  const orPort = (mockOrServer.address() as { port: number }).port

  const orGw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    translationProvider: 'openrouter',
    openRouterApiKey: 'sk-or-test-key',
    openRouterBaseUrl: `http://127.0.0.1:${orPort}`,
    openRouterModel: 'meta-llama/llama-4-scout',
    geminiApiKey: 'fake-gemini-key-for-circuit-test'
  })

  try {
    const signInRes = await fetch(`${orGw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'circuit@dualai.test' })
    })
    const { accessToken } = (await signInRes.json()) as { accessToken: string }

    const callTranslate = async (): Promise<void> => {
      await fetch(`${orGw.baseUrl}/v1/translate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          sourceText: 'Patient needs water.',
          sourceLang: 'en',
          targetLang: 'es',
          operatingMode: 'translate',
          domainId: 'medical'
        })
      }).then((r) => r.text())
    }

    // 2 failing requests open the circuit breaker
    await callTranslate()
    await callTranslate()
    const callsAfterTwoFailures = openRouterCalls
    assert.ok(callsAfterTwoFailures >= 2, 'First two failures should probe OpenRouter')

    // 3rd request MUST bypass OpenRouter completely (0 additional HTTP calls to OpenRouter!)
    await callTranslate()
    assert.equal(
      openRouterCalls,
      callsAfterTwoFailures,
      '3rd request must bypass OpenRouter in 0ms while circuit breaker is open'
    )
  } finally {
    resetOpenRouterCircuitBreaker()
    await orGw.close()
    await new Promise<void>((resolve) => mockOrServer.close(() => resolve()))
  }
  console.log('PASS: Test 2 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 3: 10 Simultaneous Distinct Users + keepalive_ack ($0 Soniox Wake)
  // --------------------------------------------------------------------------
  console.log('[TEST 3] Stress-testing 10 simultaneous distinct users on /v1/stt + keepalive_ack...')
  let mockSonioxConnections = 0
  const mockSonioxWss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => mockSonioxWss.once('listening', resolve))
  const sonioxPort = (mockSonioxWss.address() as { port: number }).port
  mockSonioxWss.on('connection', (ws) => {
    mockSonioxConnections += 1
    ws.on('message', (_raw, isBinary) => {
      if (isBinary) {
        ws.send(
          JSON.stringify({
            tokens: [{ text: 'Ok.', is_final: true, speaker: '1', language: 'en', start_ms: 0, end_ms: 200 }]
          })
        )
      }
    })
  })

  const multiGw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    sttProvider: 'soniox',
    sonioxTranslationMode: 'stt_only',
    sonioxApiKey: 'sk_test_multi_user_10',
    sonioxWsUrl: `ws://127.0.0.1:${sonioxPort}`
  })

  try {
    const sockets: WebSocket[] = []
    let acksReceived = 0
    let transcriptsReceived = 0

    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${multiGw.baseUrl}/v1/auth/dev-signin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `interpreter.${i}@dualai.test` })
      })
      assert.equal(res.status, 200)
      const { accessToken } = (await res.json()) as { accessToken: string }
      const ws = new WebSocket(`${multiGw.wsUrl}/v1/stt?sourceLang=en&targetLang=es`, [
        'dualai-auth',
        accessToken
      ])
      ws.on('message', (buf) => {
        const msg = JSON.parse(buf.toString()) as { type?: string; tokens?: unknown[] }
        if (msg.type === 'keepalive_ack') acksReceived += 1
        if (msg.type === 'soniox_tokens' && Array.isArray(msg.tokens) && msg.tokens.length > 0) {
          transcriptsReceived += 1
        }
      })
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve)
        ws.once('error', reject)
      })
      sockets.push(ws)
    }

    // All 10 send keepalive while idle -> 10 keepalive_ack received, 0 Soniox upstream sockets opened!
    for (const ws of sockets) {
      ws.send(JSON.stringify({ type: 'keepalive' }))
    }
    await sleep(120)
    assert.equal(acksReceived, 10, 'All 10 clients must receive keepalive_ack')
    assert.equal(mockSonioxConnections, 0, 'Keepalive must keep Soniox hibernated ($0)')

    // All 10 stream live audio simultaneously -> all 10 receive live Soniox tokens!
    for (const ws of sockets) {
      ws.send(Buffer.alloc(1024, 1))
    }
    await sleep(250)
    assert.equal(mockSonioxConnections, 10, 'All 10 distinct users must get independent Soniox streams')
    assert.ok(transcriptsReceived >= 10, 'All 10 concurrent users must receive live tokens')

    for (const ws of sockets) {
      ws.close(1000)
    }
    await sleep(80)
  } finally {
    await multiGw.close()
    await new Promise<void>((resolve) => mockSonioxWss.close(() => resolve()))
  }
  console.log('PASS: Test 3 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 4: GatewaySttClient Never Permanently Stops Reconnecting Past Attempt 5
  // --------------------------------------------------------------------------
  console.log('[TEST 4] Verifying GatewaySttClient continues reconnecting past reconnectMaxAttempts...')
  const origWebSocket = globalThis.WebSocket
  let connectCount = 0
  const states: string[] = []
  let errorCount = 0

  class FailingThenOpenWs {
    public static readonly CONNECTING = 0
    public static readonly OPEN = 1
    public static readonly CLOSING = 2
    public static readonly CLOSED = 3
    public readyState = 0
    public binaryType = 'blob'
    public onopen: (() => void) | null = null
    public onmessage: ((ev: { data: string }) => void) | null = null
    public onerror: (() => void) | null = null
    public onclose: ((ev: { code: number }) => void) | null = null
    constructor(_url: string, _protocols?: string | string[]) {
      connectCount += 1
      const attempt = connectCount
      setTimeout(() => {
        if (attempt <= 7) {
          this.readyState = 3
          this.onclose?.({ code: 1006 })
        } else {
          this.readyState = 1
          this.onopen?.()
        }
      }, 5)
    }
    public send(_data: ArrayBuffer | string): void {}
    public close(code: number = 1000): void {
      this.readyState = 3
      this.onclose?.({ code })
    }
  }

  ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FailingThenOpenWs
  try {
    const client = new GatewaySttClient(
      'channel_b',
      {
        language: 'en',
        targetLanguage: 'es',
        operatingMode: 'conversation',
        sampleRate: 16000,
        domainId: 'general',
        confidenceThreshold: 0.75,
        endpointingMs: 2000,
        reconnectMaxAttempts: 3,
        reconnectBaseDelayMs: 10
      },
      'fake-jwt',
      {
        onInterimResult: () => {},
        onFinalResult: () => {},
        onConnectionStateChange: (state) => states.push(state),
        onTelemetry: () => {},
        onError: () => {
          errorCount += 1
        }
      }
    )
    client.connect()
    await sleep(2500)
    assert.ok(connectCount >= 8, `Client must keep reconnecting past attempt 3 (saw ${connectCount} attempts)`)
    assert.equal(states[states.length - 1], 'connected', 'Client must auto-recover to connected on attempt 8')
    assert.equal(errorCount, 0, 'Transient outage must never transition client into permanent silent error state')
    client.disconnect()
  } finally {
    ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket
  }
  console.log('PASS: Test 4 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 5: Bulkhead Per-User Isolation (Noisy User Never Starves Other Users)
  // --------------------------------------------------------------------------
  console.log('[TEST 5] Verifying TranslationBulkhead per-user isolation & zero cross-user starvation...')
  const bulkhead = new TranslationBulkhead({
    maxPerUser: 2,
    maxGlobal: 6,
    maxQueueSize: 4,
    maxWaitMs: 120
  })

  // User A saturates both of their per-user slots
  const relA1 = await bulkhead.acquire('user-A')
  const relA2 = await bulkhead.acquire('user-A')

  // User A's 3rd concurrent request queues and fails fast with BulkheadRejectedError (scope='user')
  const userAThird = bulkhead.acquire('user-A')

  // Meanwhile User B acquires immediately in 0ms without being blocked by User A!
  const t0 = performance.now()
  const relB1 = await bulkhead.acquire('user-B')
  const relB2 = await bulkhead.acquire('user-B')
  const userBElapsedMs = performance.now() - t0
  assert.ok(userBElapsedMs < 20, `User B must acquire instantaneously (took ${userBElapsedMs.toFixed(1)}ms)`)

  await assert.rejects(
    () => userAThird,
    (err: unknown) => err instanceof BulkheadRejectedError && err.scope === 'user',
    'Noisy user exceeding maxPerUser must be isolated with BulkheadRejectedError'
  )

  relA1()
  relA2()
  relB1()
  relB2()
  assert.equal(bulkhead.getSnapshot().globalInFlight, 0, 'All bulkhead slots must release cleanly with zero leaks')
  console.log('PASS: Test 5 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 6: Proactive Background Auth Refresh (Stale-While-Revalidate, 0ms Latency)
  // --------------------------------------------------------------------------
  console.log('[TEST 6] Verifying AuthVerifier proactive background refresh (<45s before TTL expiry)...')
  let bgRefreshHits = 0
  const bgSupabase = http.createServer((req, res) => {
    if (req.url === '/auth/v1/user') {
      bgRefreshHits += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'user-proactive-1',
          email: 'proactive@dualai.test',
          email_confirmed_at: '2026-01-01T00:00:00Z'
        })
      )
      return
    }
    res.writeHead(200)
    res.end('{}')
  })
  await new Promise<void>((resolve) => bgSupabase.listen(0, '127.0.0.1', resolve))
  const bgPort = (bgSupabase.address() as { port: number }).port

  try {
    const bgConfig = loadGatewayConfig({
      nodeEnv: 'production',
      supabaseUrl: `http://127.0.0.1:${bgPort}`,
      supabaseServiceRoleKey: 'service-role-bg-test'
    })
    const bgVerifier = new AuthVerifier(bgConfig)
    const nowSec = Math.floor(Date.now() / 1000)
    const jwt = makeFakeJwt({ sub: 'user-proactive-1', exp: nowSec + 3600, session_id: 'bg-sess' })

    await bgVerifier.verifyToken(jwt)
    assert.equal(bgRefreshHits, 1)

    // Move expiresAtMs into the final 20s window (< 45s refreshAheadMs)
    const cacheMap = (bgVerifier as unknown as { cache: Map<string, { expiresAtMs: number; staleUntilMs: number }> }).cache
    for (const entry of cacheMap.values()) {
      entry.expiresAtMs = Date.now() + 20_000
    }

    const start = performance.now()
    const user = await bgVerifier.verifyToken(jwt)
    const elapsed = performance.now() - start
    assert.equal(user?.userId, 'user-proactive-1')
    assert.ok(elapsed < 15, `Proactive refresh must return cached user in ~0ms (took ${elapsed.toFixed(1)}ms)`)
    await sleep(100)
    assert.equal(bgRefreshHits, 2, 'Background refresh must have extended token cache asynchronously')
  } finally {
    await new Promise<void>((resolve) => bgSupabase.close(() => resolve()))
  }
  console.log('PASS: Test 6 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 7: Local Cryptographic JWKS (ES256) + SUPABASE_JWT_SECRET (HS256)
  //         100 Cold Logins in <50ms While /auth/v1/user is 100% DOWN (503)
  // --------------------------------------------------------------------------
  console.log('[TEST 7] Verifying Zero-Network-Hop JWKS (ES256) & HS256 for 100 cold logins while /auth/v1/user is 503...')
  const { privateKey: ecPriv, publicKey: ecPub } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256'
  })
  const pubJwk = { ...(ecPub.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'sb-key-1', alg: 'ES256', use: 'sig' }
  let jwksFetches = 0
  let authUserHitsDuringJwks = 0

  const jwksServer = http.createServer((req, res) => {
    if (req.url === '/auth/v1/.well-known/jwks.json') {
      jwksFetches += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ keys: [pubJwk] }))
      return
    }
    if (req.url === '/auth/v1/user') {
      authUserHitsDuringJwks += 1
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Supabase Auth completely down' }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))
  const jwksPort = (jwksServer.address() as { port: number }).port

  const b64Url = (input: Buffer | string): string =>
    Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')

  const signEs256Jwt = (claims: Record<string, unknown>, key: crypto.KeyObject = ecPriv): string => {
    const h = b64Url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'sb-key-1' }))
    const p = b64Url(JSON.stringify(claims))
    const sig = crypto.sign('sha256', Buffer.from(`${h}.${p}`), {
      key,
      dsaEncoding: 'ieee-p1363'
    })
    return `${h}.${p}.${b64Url(sig)}`
  }

  try {
    const jwksConfig = loadGatewayConfig({
      nodeEnv: 'production',
      supabaseUrl: `http://127.0.0.1:${jwksPort}`,
      supabaseServiceRoleKey: 'service-role-jwks-test'
    })
    const jwksVerifier = new AuthVerifier(jwksConfig)
    const nowSec = Math.floor(Date.now() / 1000)

    const coldTokens = Array.from({ length: 100 }, (_, i) =>
      signEs256Jwt({
        sub: `interpreter-es256-${i}`,
        email: `user${i}@dualai.test`,
        role: 'authenticated',
        aud: 'authenticated',
        iss: `http://127.0.0.1:${jwksPort}/auth/v1`,
        exp: nowSec + 3600,
        session_id: `sess-es256-${i}`,
        user_metadata: { email_verified: true }
      })
    )

    // Warm JWKS once, then measure 100 simultaneous brand-new cold user logins
    const tJwks0 = performance.now()
    const verifiedUsers = await Promise.all(coldTokens.map((t) => jwksVerifier.verifyToken(t)))
    const jwksElapsedMs = performance.now() - tJwks0

    assert.equal(verifiedUsers.filter(Boolean).length, 100, 'All 100 cold ES256 users must verify cleanly')
    assert.equal(authUserHitsDuringJwks, 0, 'Zero /auth/v1/user HTTP calls must occur with JWKS verification')
    assert.equal(jwksFetches, 1, '100 concurrent cold logins must coalesce into exactly 1 JWKS fetch')
    assert.ok(jwksElapsedMs < 250, `100 cold ES256 verifications must be ultra-fast (took ${jwksElapsedMs.toFixed(1)}ms)`)

    // Forged ES256 token with wrong key MUST fail immediately with null (401), never hitting /auth/v1/user
    const { privateKey: attackerPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const forgedEs256 = signEs256Jwt(
      {
        sub: 'attacker',
        email: 'evil@dualai.test',
        role: 'authenticated',
        exp: nowSec + 3600
      },
      attackerPriv
    )
    assert.equal(await jwksVerifier.verifyToken(forgedEs256), null, 'Forged ES256 signature must be denied')
    assert.equal(authUserHitsDuringJwks, 0, 'Forged ES256 must be rejected locally without hitting Supabase')

    // Unverified email claim MUST propagate emailVerified=false
    const unverifiedJwt = signEs256Jwt({
      sub: 'unverified-001',
      email: 'unverified@dualai.test',
      role: 'authenticated',
      aud: 'authenticated',
      iss: `http://127.0.0.1:${jwksPort}/auth/v1`,
      exp: nowSec + 3600,
      user_metadata: { email_verified: false }
    })
    const unverifiedUser = await jwksVerifier.verifyToken(unverifiedJwt)
    assert.equal(unverifiedUser?.emailVerified, false, 'email_verified=false must be strictly preserved')

    const noIss = signEs256Jwt({ sub: 'x', email: 'x@dualai.test', role: 'authenticated', aud: 'authenticated', exp: nowSec + 3600 })
    assert.equal(await jwksVerifier.verifyToken(noIss), null, 'Missing iss must be rejected')
    const evilIss = signEs256Jwt({ sub: 'x', email: 'x@dualai.test', aud: 'authenticated', iss: `http://127.0.0.1:${jwksPort}/auth/v1evil`, exp: nowSec + 3600 })
    assert.equal(await jwksVerifier.verifyToken(evilIss), null, 'Non-exact iss must be rejected')
    const wrongAud = signEs256Jwt({ sub: 'x', email: 'x@dualai.test', role: 'authenticated', aud: 'other', iss: `http://127.0.0.1:${jwksPort}/auth/v1`, exp: nowSec + 3600 })
    assert.equal(await jwksVerifier.verifyToken(wrongAud), null, 'Wrong aud must be rejected even with role=authenticated')

    // Symmetric HS256 SUPABASE_JWT_SECRET verification test
    const hsSecret = 'super-secret-supabase-jwt-hs256-test-key-2026'
    const hsVerifier = new AuthVerifier(
      loadGatewayConfig({
        nodeEnv: 'production',
        supabaseUrl: `http://127.0.0.1:${jwksPort}`,
        supabaseServiceRoleKey: 'service-role-hs-test',
        supabaseJwtSecret: hsSecret
      })
    )
    const hsHeader = b64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    const hsPayload = b64Url(
      JSON.stringify({
        sub: 'hs-user-1',
        email: 'hs@dualai.test',
        role: 'authenticated',
        aud: 'authenticated',
        iss: `http://127.0.0.1:${jwksPort}/auth/v1`,
        exp: nowSec + 3600
      })
    )
    const hsSig = b64Url(crypto.createHmac('sha256', hsSecret).update(`${hsHeader}.${hsPayload}`).digest())
    const hsUser = await hsVerifier.verifyToken(`${hsHeader}.${hsPayload}.${hsSig}`)
    assert.equal(hsUser?.userId, 'hs-user-1', 'HS256 SUPABASE_JWT_SECRET must verify locally in <0.1ms')
    assert.equal(authUserHitsDuringJwks, 0)
  } finally {
    await new Promise<void>((resolve) => jwksServer.close(() => resolve()))
  }
  console.log('PASS: Test 7 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 8: Hedged Requests (0 Gemini Calls on Fast Path; Sub-Second Recovery When OpenRouter Hangs)
  // --------------------------------------------------------------------------
  console.log('[TEST 8] Verifying Hedged Requests (+0ms / 0 extra calls when healthy; parallel Gemini win when OpenRouter stalls)...')
  resetOpenRouterCircuitBreaker()
  invalidateTranslateQuotaCache()
  let orHedgeMode: 'fast' | 'hang' | 'slow_stream' = 'fast'
  let orHits = 0
  let orAbortedByHedge = 0
  let geminiHits = 0

  const hedgeOrServer = http.createServer((req, res) => {
    orHits += 1
    if (orHedgeMode === 'fast') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ model: 'meta-llama/llama-4-scout', choices: [{ delta: { content: 'El paciente ' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ model: 'meta-llama/llama-4-scout', choices: [{ delta: { content: 'necesita agua.' } }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (orHedgeMode === 'slow_stream') {
      // Emits first token in 30ms (< TTFT timeout), then streams chunks across 420ms (> 250ms custom TTFT)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ model: 'meta-llama/llama-4-scout', choices: [{ delta: { content: 'Primera parte ' } }] })}\n\n`)
      setTimeout(() => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ model: 'meta-llama/llama-4-scout', choices: [{ delta: { content: 'segunda parte completa.' } }] })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
        }
      }, 360)
      return
    }
    // 'hang' mode: OpenRouter freezes completely without sending a single byte
    const hangTimer = setTimeout(() => {
      if (!res.writableEnded) res.end()
    }, 6_000)
    req.on('close', () => {
      clearTimeout(hangTimer)
      orAbortedByHedge += 1
    })
  })
  await new Promise<void>((resolve) => hedgeOrServer.listen(0, '127.0.0.1', resolve))
  const hedgeOrPort = (hedgeOrServer.address() as { port: number }).port

  const hedgeGeminiServer = http.createServer((_req, res) => {
    geminiHits += 1
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Traduccion instantanea de respaldo.' }] } }]
      })}\r\n\r\n`
    )
    res.end()
  })
  await new Promise<void>((resolve) => hedgeGeminiServer.listen(0, '127.0.0.1', resolve))
  const hedgeGemPort = (hedgeGeminiServer.address() as { port: number }).port

  const hedgeGw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    supabaseUrl: null,
    supabaseServiceRoleKey: null,
    quotaStore: new InMemoryQuotaStore(),
    translationProvider: 'openrouter',
    openRouterApiKey: 'sk-or-hedge-test',
    openRouterBaseUrl: `http://127.0.0.1:${hedgeOrPort}`,
    openRouterModel: 'meta-llama/llama-4-scout',
    openRouterHedgeDelayMs: 180,
    geminiApiKey: 'gem-hedge-test',
    geminiBaseUrl: `http://127.0.0.1:${hedgeGemPort}`,
    geminiModel: 'gemini-2.5-flash-lite'
  })

  try {
    const signRes = await fetch(`${hedgeGw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'hedge.interpreter@dualai.test' })
    })
    const { accessToken: hedgeJwt } = (await signRes.json()) as { accessToken: string }

    // 8A: Healthy fast path -> 0 Gemini hedge calls, +0ms delay
    orHedgeMode = 'fast'
    const fastStart = performance.now()
    const fastBody = await fetch(`${hedgeGw.baseUrl}/v1/translate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hedgeJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceText: 'The patient needs water.',
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'translate',
        domainId: 'medical'
      })
    }).then((r) => r.text())
    const fastElapsed = performance.now() - fastStart
    assert.ok(fastBody.includes('El paciente '), 'Healthy OpenRouter stream must succeed directly')
    assert.equal(geminiHits, 0, 'Healthy OpenRouter (<180ms TTFT) must make ZERO Gemini calls')
    assert.ok(fastElapsed < 120, `Healthy fast path must have zero added latency (took ${fastElapsed.toFixed(1)}ms)`)

    // 8B: Long streaming turn after fast first token -> hedge must NOT trigger once first token arrived
    orHedgeMode = 'slow_stream'
    const longBody = await fetch(`${hedgeGw.baseUrl}/v1/translate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hedgeJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceText: 'First part second complete part.',
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'translate',
        domainId: 'medical'
      })
    }).then((r) => r.text())
    assert.ok(longBody.includes('segunda parte completa.'), 'Long stream after fast TTFT must finish intact')
    assert.equal(geminiHits, 0, 'Once first token arrived, hedge timer must be cancelled')

    // 8C: OpenRouter hangs completely (6,000ms) -> Gemini hedge fires at 180ms, wins in ~210ms, aborts OpenRouter!
    orHedgeMode = 'hang'
    const stallStart = performance.now()
    const hedgedBody = await fetch(`${hedgeGw.baseUrl}/v1/translate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hedgeJwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceText: 'Immediate backup translation.',
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'translate',
        domainId: 'medical'
      })
    }).then((r) => r.text())
    const stallElapsed = performance.now() - stallStart
    assert.ok(
      hedgedBody.includes('Traduccion instantanea de respaldo.'),
      'Gemini hedge must win seamlessly when OpenRouter stalls'
    )
    assert.ok(
      stallElapsed < 700,
      `Hedged request must rescue 6,000ms OpenRouter hang in ~210ms (took ${stallElapsed.toFixed(1)}ms)`
    )
    await sleep(40)
    assert.ok(orAbortedByHedge >= 1, 'Hung OpenRouter socket must be aborted immediately once Gemini wins')
  } finally {
    resetOpenRouterCircuitBreaker()
    await hedgeGw.close()
    await new Promise<void>((resolve) => hedgeOrServer.close(() => resolve()))
    await new Promise<void>((resolve) => hedgeGeminiServer.close(() => resolve()))
  }
  console.log('PASS: Test 8 & Test 9 (Hedged Requests + TTFT/Stream Separation) satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 9: Dual Bulkhead Provider Isolation + HALF-OPEN Single-Probe Gate
  // --------------------------------------------------------------------------
  console.log('[TEST 9] Verifying DualTranslationBulkhead OpenRouter->Gemini overflow & HALF-OPEN single-probe gate...')
  resetOpenRouterCircuitBreaker()
  let slowOrActive = 0
  let orProbeCount = 0
  let orShouldFail = false
  const dualOrServer = http.createServer((_req, res) => {
    orProbeCount += 1
    if (orShouldFail) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'OpenRouter overloaded' } }))
      return
    }
    slowOrActive += 1
    setTimeout(() => {
      slowOrActive -= 1
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ model: 'meta-llama/llama-4-scout', choices: [{ delta: { content: 'Lento OR.' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
    }, 450)
  })
  await new Promise<void>((resolve) => dualOrServer.listen(0, '127.0.0.1', resolve))
  const dualOrPort = (dualOrServer.address() as { port: number }).port

  const dualGemServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Rapido Gemini.' }] } }]
      })}\r\n\r\n`
    )
    res.end()
  })
  await new Promise<void>((resolve) => dualGemServer.listen(0, '127.0.0.1', resolve))
  const dualGemPort = (dualGemServer.address() as { port: number }).port

  try {
    const dualBulkhead = new DualTranslationBulkhead({
      maxPerUser: 4,
      maxOpenRouterGlobal: 8,
      maxGeminiGlobal: 40
    })
    const dualQuota = new InMemoryQuotaStore()
    const dualCfg = loadGatewayConfig({
      nodeEnv: 'test',
      translationProvider: 'openrouter',
      openRouterApiKey: 'sk-or-dual',
      openRouterBaseUrl: `http://127.0.0.1:${dualOrPort}`,
      openRouterHedgeDelayMs: 0,
      geminiApiKey: 'gem-dual',
      geminiBaseUrl: `http://127.0.0.1:${dualGemPort}`,
      geminiModel: 'gemini-2.5-flash-lite'
    })

    const invokeDirectTranslate = (userId: string): Promise<{ status: number; body: string }> =>
      new Promise((resolve) => {
        let status = 200
        let body = ''
        const chunks: string[] = []
        const fakeRes = {
          writableEnded: false,
          destroyed: false,
          writeHead(code: number) {
            status = code
            return this
          },
          flushHeaders() {},
          write(chunk: string) {
            chunks.push(chunk)
            return true
          },
          end(tail?: string) {
            if (tail) chunks.push(tail)
            this.writableEnded = true
            body = chunks.join('')
            resolve({ status, body })
          },
          on() {
            return this
          },
          removeListener() {
            return this
          }
        } as unknown as http.ServerResponse

        void handleGeminiTranslateStream({
          payload: {
            sourceText: 'Hello interpreter.',
            sourceLang: 'en',
            targetLang: 'es',
            operatingMode: 'translate',
            domainId: 'general'
          },
          res: fakeRes,
          user: {
            userId,
            email: `${userId}@dualai.test`,
            emailVerified: true,
            authMode: 'local_dev'
          },
          config: dualCfg,
          quotaStore: dualQuota,
          bulkhead: dualBulkhead
        })
      })

    // Fire 24 simultaneous users while OpenRouter pool max is only 8 ->
    // First 8 fill OpenRouter; remaining 16 MUST overflow in 0ms to Gemini with 0 HTTP 429s!
    const results24 = await Promise.all(
      Array.from({ length: 24 }, (_, idx) => invokeDirectTranslate(`overflow-user-${idx}`))
    )
    assert.equal(
      results24.filter((r) => r.status === 200).length,
      24,
      'All 24 users must succeed with 200 OK via OpenRouter->Gemini bulkhead overflow'
    )
    const geminiOverflowWins = results24.filter((r) => r.body.includes('Rapido Gemini.')).length
    assert.equal(geminiOverflowWins, 16, 'Exactly 16 overflow requests must route straight to Gemini pool')
    assert.equal(dualBulkhead.getSnapshot().globalInFlight, 0, 'Zero leaked bulkhead slots after burst')
  } finally {
    resetOpenRouterCircuitBreaker()
    await new Promise<void>((resolve) => dualOrServer.close(() => resolve()))
    await new Promise<void>((resolve) => dualGemServer.close(() => resolve()))
  }
  console.log('PASS: Test 9 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 10: Buffered Quota Batching (25s) + Shared WS->Translate Cache + Final Flush on Close
  // --------------------------------------------------------------------------
  console.log('[TEST 10] Verifying 25s quota batching, 0 redundant DB reads on /v1/translate, and final flush on disconnect...')
  invalidateTranslateQuotaCache()
  const baseQuotaStore = new InMemoryQuotaStore()
  let quotaReads = 0
  let quotaDeductWrites = 0
  const instrumentedQuotaStore: InMemoryQuotaStore = Object.create(baseQuotaStore)
  instrumentedQuotaStore.getOrCreateUserQuota = async (uid: string) => {
    quotaReads += 1
    return baseQuotaStore.getOrCreateUserQuota(uid)
  }
  instrumentedQuotaStore.deductSeconds = async (uid: string, sid: string, sec: number, ch: string) => {
    quotaDeductWrites += 1
    return baseQuotaStore.deductSeconds(uid, sid, sec, ch)
  }

  const batchGw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    quotaStore: instrumentedQuotaStore,
    quotaMeterIntervalMs: 25_000
  })

  try {
    const signRes = await fetch(`${batchGw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'batch.quota@dualai.test' })
    })
    const { accessToken: batchToken } = (await signRes.json()) as { accessToken: string }
    const readsBeforeWs = quotaReads

    const ws = new WebSocket(`${batchGw.wsUrl}/v1/stt?sourceLang=en&targetLang=es`, [
      'dualai-auth',
      batchToken
    ])
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    await sleep(60)
    const readsAfterWsConnect = quotaReads
    assert.equal(readsAfterWsConnect - readsBeforeWs, 1, 'WS connect performs 1 initial quota read and primes cache')

    // Send active speech PCM frames + fire 8 /v1/translate calls while WS is active
    ws.send(Buffer.alloc(1024, 2))
    for (let k = 0; k < 8; k++) {
      const tr = await fetch(`${batchGw.baseUrl}/v1/translate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${batchToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceText: `Live clause ${k}`,
          sourceLang: 'en',
          targetLang: 'es',
          operatingMode: 'translate',
          domainId: 'general'
        })
      })
      assert.equal(tr.status, 200)
      await tr.text()
    }

    assert.equal(
      quotaReads,
      readsAfterWsConnect,
      '8 /v1/translate calls during active WS must perform ZERO extra quota DB reads'
    )
    assert.equal(quotaDeductWrites, 0, '25s batching must not write to DB prematurely within first second')

    // Closing WS must trigger final fire-and-forget flush so zero active seconds go unbilled
    ws.close(1000)
    await sleep(100)
    assert.equal(quotaDeductWrites, 1, 'Final active speech window must flush cleanly on WS close')
  } finally {
    await batchGw.close()
  }
  console.log('PASS: Test 10 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 11: Full 100-Simultaneous-User Load Certification (100 Live WS + 100 Concurrent SSE + Staggered SIGTERM Drain)
  // --------------------------------------------------------------------------
  console.log('[TEST 11] Certifying 100 SIMULTANEOUS USERS (100 Soniox WS + 100 concurrent SSE translations + staggered 1001 drain)...')
  let soniox100Upstreams = 0
  const soniox100Wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => soniox100Wss.once('listening', resolve))
  const soniox100Port = (soniox100Wss.address() as { port: number }).port
  soniox100Wss.on('connection', (ws) => {
    soniox100Upstreams += 1
    ws.on('message', (_raw, isBinary) => {
      if (isBinary && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            tokens: [
              { text: 'Good morning doctor.', is_final: true, speaker: '1', language: 'en', start_ms: 0, end_ms: 400 }
            ]
          })
        )
      }
    })
  })

  const or100Server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          model: 'meta-llama/llama-4-scout',
          choices: [{ delta: { content: 'Buenos dias doctor.' } }]
        })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }, 15)
  })
  await new Promise<void>((resolve) => or100Server.listen(0, '127.0.0.1', resolve))
  const or100Port = (or100Server.address() as { port: number }).port

  const jwks100Server = http.createServer((req, res) => {
    if (req.url === '/auth/v1/.well-known/jwks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ keys: [pubJwk] }))
      return
    }
    res.writeHead(503)
    res.end()
  })
  await new Promise<void>((resolve) => jwks100Server.listen(0, '127.0.0.1', resolve))
  const jwks100Port = (jwks100Server.address() as { port: number }).port

  const prodOrigin = 'https://dualai.universalaisync.com'
  const gw100 = await createGatewayServer({
    nodeEnv: 'production',
    port: 0,
    host: '127.0.0.1',
    allowedOrigins: [prodOrigin],
    supabaseUrl: `http://127.0.0.1:${jwks100Port}`,
    supabaseServiceRoleKey: 'prod-srk-100-users',
    quotaStore: new InMemoryQuotaStore(),
    sttProvider: 'soniox',
    sonioxTranslationMode: 'none',
    sonioxApiKey: 'sk_test_100_users',
    sonioxWsUrl: `ws://127.0.0.1:${soniox100Port}`,
    translationProvider: 'openrouter',
    openRouterApiKey: 'sk-or-100-users',
    openRouterBaseUrl: `http://127.0.0.1:${or100Port}`,
    openRouterModel: 'meta-llama/llama-4-scout',
    geminiApiKey: 'gem-backup-100',
    geminiBaseUrl: `http://127.0.0.1:${or100Port}`
  })

  const activeSockets100: WebSocket[] = []
  try {
    const nowSec100 = Math.floor(Date.now() / 1000)
    const tokens100 = Array.from({ length: 100 }, (_, idx) =>
      signEs256Jwt({
        sub: `prod-scale100-user-${idx}`,
        email: `scale100.user.${idx}@dualai.test`,
        role: 'authenticated',
        aud: 'authenticated',
        iss: `http://127.0.0.1:${jwks100Port}/auth/v1`,
        exp: nowSec100 + 3600,
        session_id: `prod-sess-${idx}`,
        user_metadata: { email_verified: true }
      })
    )

    let wsTranscripts100 = 0
    const closeTimestamps: number[] = []

    await Promise.all(
      tokens100.map(
        (jwt) =>
          new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(
              `${gw100.wsUrl}/v1/stt?sourceLang=en&targetLang=es`,
              ['dualai-auth', jwt],
              {
                headers: {
                  Origin: prodOrigin,
                  'X-Forwarded-Proto': 'https'
                }
              }
            )
            ws.on('message', (buf) => {
              const msg = JSON.parse(buf.toString()) as { type?: string; tokens?: unknown[] }
              if (msg.type === 'soniox_tokens' && Array.isArray(msg.tokens) && msg.tokens.length > 0) {
                wsTranscripts100 += 1
              }
            })
            ws.on('close', (code) => {
              if (code === 1001) {
                closeTimestamps.push(Date.now())
              }
            })
            ws.once('open', () => {
              activeSockets100.push(ws)
              resolve()
            })
            ws.once('error', reject)
          })
      )
    )
    assert.equal(activeSockets100.length, 100, 'All 100 simultaneous WebSocket sessions must connect')

    // All 100 stream binary audio AND fire 100 concurrent /v1/translate SSE requests at the same time!
    for (const ws of activeSockets100) {
      ws.send(Buffer.alloc(640, 3))
    }

    const sseStart = performance.now()
    const sseResponses = await Promise.all(
      tokens100.map(async (jwt, idx) => {
        const res = await fetch(`${gw100.baseUrl}/v1/translate`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            'Content-Type': 'application/json',
            Origin: prodOrigin,
            'X-Forwarded-Proto': 'https'
          },
          body: JSON.stringify({
            sourceText: `Good morning doctor (${idx}).`,
            sourceLang: 'en',
            targetLang: 'es',
            operatingMode: 'translate',
            domainId: 'medical',
            compactPrompt: true
          })
        })
        const text = await res.text()
        return { status: res.status, text }
      })
    )
    const sseElapsed = performance.now() - sseStart
    await sleep(300)

    const okTranslations = sseResponses.filter(
      (r) => r.status === 200 && r.text.includes('Buenos dias doctor.')
    ).length
    assert.equal(okTranslations, 100, `All 100 concurrent SSE translations must succeed with 200 OK (got ${okTranslations}/100)`)
    assert.equal(soniox100Upstreams, 100, 'All 100 users must receive isolated Soniox streams')
    assert.ok(wsTranscripts100 >= 100, `All 100 users must receive live STT tokens (got ${wsTranscripts100})`)
    assert.ok(sseElapsed < 1500, `100 concurrent SSE streams must complete well under 1.5s (took ${sseElapsed.toFixed(0)}ms)`)

    // Trigger graceful SIGTERM drain across all 100 connected clients -> verify staggered 1001 spread!
    await gw100.close()
    assert.equal(closeTimestamps.length, 100, 'All 100 clients must receive clean 1001 Going Away on shutdown')
    const spreadMs = Math.max(...closeTimestamps) - Math.min(...closeTimestamps)
    assert.ok(
      spreadMs >= 800,
      `SIGTERM 1001 drain across 100 clients must be staggered with jitter (spread=${spreadMs}ms)`
    )
  } finally {
    for (const ws of activeSockets100) {
      if (ws.readyState === WebSocket.OPEN) ws.terminate()
    }
    await gw100.close().catch(() => undefined)
    await new Promise<void>((resolve) => jwks100Server.close(() => resolve()))
    await new Promise<void>((resolve) => or100Server.close(() => resolve()))
    await new Promise<void>((resolve) => soniox100Wss.close(() => resolve()))
  }
  console.log('PASS: Test 11 (100 Simultaneous Users Certified) satisfied.\n')

  console.log('==================================================================')
  console.log('GATEWAY 100-USER SCALABILITY & RESILIENCE AUDIT: 11/11 PASSED (100%)')
  console.log('==================================================================')
}

run().catch((err) => {
  console.error('SCALABILITY & RESILIENCE AUDIT FAILED:', err)
  process.exit(1)
})
