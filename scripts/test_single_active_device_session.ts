/**
 * DUALAI - SINGLE ACTIVE DEVICE SESSION PREEMPTION & MULTI-DEVICE PROTECTION TEST
 * Verifies that:
 * 1. An account can never have two active sessions simultaneously across devices.
 * 2. Logging in on a new device immediately preempts and revokes prior device sessions.
 * 3. Active streaming WebSockets on the old device are terminated cleanly with code 4009 (SESSION_SUPERSEDED).
 * 4. Rate-limiter concurrency locks are automatically freed so the new device starts cleanly.
 * 5. Replaying a superseded token on HTTP or WebSocket fails immediately with 401 SESSION_SUPERSEDED.
 */

import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { createGatewayServer } from '../server/src/index.ts'
import { InMemoryQuotaStore } from '../server/src/quota/quotaStore.ts'
import { GatewaySttClient } from '../src/renderer/src/audio/stt/GatewaySttClient.ts'

async function runSingleDeviceSessionTestSuite(): Promise<void> {
  console.log('==================================================================')
  console.log('DUALAI SINGLE ACTIVE DEVICE SESSION AUDIT')
  console.log('==================================================================\n')

  const gw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1'
  })

  try {
    const testEmail = 'pilot.interpreter@dualai.com'

    // ------------------------------------------------------------------------
    // STEP 1: Device 1 Signs In
    // ------------------------------------------------------------------------
    console.log('[STEP 1] Device 1 signs in and claims initial session...')
    const dev1LoginRes = await fetch(`${gw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail })
    })
    assert.equal(dev1LoginRes.status, 200)
    const dev1Data = (await dev1LoginRes.json()) as { accessToken: string; user: { userId: string } }
    const dev1Token = dev1Data.accessToken
    const userId = dev1Data.user.userId
    assert.ok(dev1Token, 'Device 1 must receive a valid token')

    // Verify session status is active for Device 1
    const dev1StatusRes = await fetch(`${gw.baseUrl}/v1/auth/session-status`, {
      headers: { Authorization: `Bearer ${dev1Token}` }
    })
    assert.equal(dev1StatusRes.status, 200)
    const dev1Status = (await dev1StatusRes.json()) as { ok: boolean; active: boolean }
    assert.equal(dev1Status.active, true, 'Device 1 must be active initially')
    console.log('PASS: Device 1 successfully established active session.')

    // ------------------------------------------------------------------------
    // STEP 2: Device 1 Starts Active Audio Streaming via WebSocket
    // ------------------------------------------------------------------------
    console.log('[STEP 2] Device 1 connects to /v1/stt WebSocket and streams audio...')
    let dev1WsClosed = false
    let dev1CloseCode = 0
    let dev1CloseReason = ''
    let dev1SupersededMsgReceived = false

    const dev1Ws = new WebSocket(`${gw.wsUrl}/v1/stt?language=en&targetLang=es`, [
      'dualai-auth',
      dev1Token
    ])

    await new Promise<void>((resolve, reject) => {
      dev1Ws.on('open', () => resolve())
      dev1Ws.on('error', (err) => reject(err))
    })

    dev1Ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string; code?: string }
        if (msg.type === 'dualai_error' && msg.code === 'SESSION_SUPERSEDED') {
          dev1SupersededMsgReceived = true
        }
      } catch {
        // ignore non-json
      }
    })

    dev1Ws.on('close', (code, reason) => {
      dev1WsClosed = true
      dev1CloseCode = code
      dev1CloseReason = reason.toString()
    })

    // Send audio packet from Device 1
    const dummyAudio = Buffer.alloc(640)
    dev1Ws.send(dummyAudio)
    console.log('PASS: Device 1 is actively streaming audio.')

    // ------------------------------------------------------------------------
    // STEP 3: User Logs In on Device 2 on the Same Account
    // ------------------------------------------------------------------------
    console.log('[STEP 3] User logs into Device 2 on the same account...')
    const dev2LoginRes = await fetch(`${gw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail })
    })
    assert.equal(dev2LoginRes.status, 200)
    const dev2Data = (await dev2LoginRes.json()) as { accessToken: string }
    const dev2Token = dev2Data.accessToken
    assert.ok(dev2Token && dev2Token !== dev1Token, 'Device 2 must have a fresh distinct token')

    // Device 2 explicitly claims session (re-asserting or claiming with metadata)
    const claimRes = await fetch(`${gw.baseUrl}/v1/auth/claim-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${dev2Token}`
      },
      body: JSON.stringify({ deviceLabel: 'MacBook Pro M2 - Device 2' })
    })
    assert.equal(claimRes.status, 200)
    const claimData = (await claimRes.json()) as { ok: boolean; active: boolean }
    assert.equal(claimData.active, true, 'Device 2 must be confirmed as active session')
    console.log('PASS: Device 2 successfully claimed authoritative active session.')

    // ------------------------------------------------------------------------
    // STEP 4: Verify Device 1 WebSocket was Disconnected with Code 4009
    // ------------------------------------------------------------------------
    console.log('[STEP 4] Verifying Device 1 WebSocket was terminated gracefully...')
    // Wait up to 500ms for close event on Device 1
    const startWait = Date.now()
    while (!dev1WsClosed && Date.now() - startWait < 1500) {
      await new Promise((r) => setTimeout(r, 50))
    }

    assert.equal(dev1WsClosed, true, 'Device 1 WebSocket must be closed immediately upon Device 2 login')
    assert.equal(dev1CloseCode, 4009, 'Close code must be 4009 (WS_CLOSE_SESSION_SUPERSEDED)')
    assert.equal(dev1SupersededMsgReceived, true, 'Device 1 must receive SESSION_SUPERSEDED notice')
    console.log('PASS: Device 1 WebSocket cleanly terminated with code 4009 & SESSION_SUPERSEDED frame.')

    // ------------------------------------------------------------------------
    // STEP 5: Verify Device 1 HTTP Requests are Denied (401 SESSION_SUPERSEDED)
    // ------------------------------------------------------------------------
    console.log('[STEP 5] Verifying Device 1 HTTP requests receive 401 SESSION_SUPERSEDED...')
    const dev1QuotaRes = await fetch(`${gw.baseUrl}/v1/account/quota`, {
      headers: { Authorization: `Bearer ${dev1Token}` }
    })
    assert.equal(dev1QuotaRes.status, 401, 'Device 1 quota call must be rejected with 401')
    const dev1QuotaErr = (await dev1QuotaRes.json()) as { code: string }
    assert.equal(dev1QuotaErr.code, 'SESSION_SUPERSEDED', 'Error code must be SESSION_SUPERSEDED')

    const dev1Heartbeat = await fetch(`${gw.baseUrl}/v1/auth/session-status`, {
      headers: { Authorization: `Bearer ${dev1Token}` }
    })
    assert.equal(dev1Heartbeat.status, 401, 'Device 1 heartbeat must be rejected with 401')
    console.log('PASS: Device 1 HTTP requests securely blocked with 401 SESSION_SUPERSEDED.')

    // ------------------------------------------------------------------------
    // STEP 6: Verify Device 1 Cannot Reconnect to WebSocket /v1/stt
    // ------------------------------------------------------------------------
    console.log('[STEP 6] Verifying Device 1 cannot open new WebSocket...')
    const dev1ReplayWs = new WebSocket(`${gw.wsUrl}/v1/stt?language=en&targetLang=es`, [
      'dualai-auth',
      dev1Token
    ])

    const dev1ReplayRejected = await new Promise<boolean>((resolve) => {
      dev1ReplayWs.on('open', () => resolve(false))
      dev1ReplayWs.on('error', () => resolve(true))
    })
    assert.equal(dev1ReplayRejected, true, 'Device 1 connection attempt must fail at HTTP upgrade')
    console.log('PASS: Device 1 WebSocket replay blocked.')

    // ------------------------------------------------------------------------
    // STEP 7: Verify Device 2 Can Stream Audio Immediately (Zero Concurrency Lock)
    // ------------------------------------------------------------------------
    console.log('[STEP 7] Verifying Device 2 can stream audio cleanly without concurrency locks...')
    let dev2WsOpen = false
    let dev2ErrorReceived = false

    const dev2Ws = new WebSocket(`${gw.wsUrl}/v1/stt?language=en&targetLang=es`, [
      'dualai-auth',
      dev2Token
    ])

    await new Promise<void>((resolve, reject) => {
      dev2Ws.on('open', () => {
        dev2WsOpen = true
        resolve()
      })
      dev2Ws.on('error', (err) => {
        dev2ErrorReceived = true
        reject(err)
      })
    })

    assert.equal(dev2WsOpen, true, 'Device 2 must connect cleanly')
    assert.equal(dev2ErrorReceived, false, 'Device 2 must not experience concurrency or error locks')

    // Send audio packet from Device 2
    dev2Ws.send(dummyAudio)
    console.log('PASS: Device 2 is streaming live audio smoothly.')

    // ------------------------------------------------------------------------
    // STEP 8: Rapid Stop -> Start & Overlapping Same-Session Replace (replace=1)
    // ------------------------------------------------------------------------
    console.log('[STEP 8] Verifying rapid Stop -> Start with replace=1 from same sessionId succeeds without 4003...')
    let currentWs = dev2Ws
    for (let cycle = 0; cycle < 5; cycle++) {
      const prevWs = currentWs
      const prevClosePromise = new Promise<number>((resolve) => {
        if (prevWs.readyState === WebSocket.CLOSED) {
          resolve(1000)
          return
        }
        prevWs.once('close', (code) => resolve(code))
      })

      // Fire replacement socket immediately (even before close frame completes) with replace=1
      if (cycle % 2 === 0) {
        prevWs.close(1000, 'Rapid stop')
      }
      const nextWs = new WebSocket(`${gw.wsUrl}/v1/stt?language=en&targetLang=es&replace=1`, [
        'dualai-auth',
        dev2Token
      ])

      const nextResult = await new Promise<{ quotaReceived: boolean; closeCode: number | null }>(
        (resolve, reject) => {
          let settled = false
          const finish = (res: { quotaReceived: boolean; closeCode: number | null }): void => {
            if (settled) return
            settled = true
            resolve(res)
          }
          nextWs.on('message', (raw) => {
            try {
              const msg = JSON.parse(raw.toString()) as { type?: string }
              if (msg.type === 'dualai_quota') {
                finish({ quotaReceived: true, closeCode: null })
              }
            } catch {
              // ignore
            }
          })
          nextWs.once('close', (code) => finish({ quotaReceived: false, closeCode: code }))
          nextWs.once('error', reject)
        }
      )

      const prevCloseCode = await prevClosePromise
      assert.equal(prevCloseCode, 1000, `Previous socket on cycle ${cycle} must close cleanly with 1000`)
      assert.equal(
        nextResult.quotaReceived,
        true,
        `Rapid replace=1 cycle ${cycle} must acquire slot and receive dualai_quota (got closeCode=${nextResult.closeCode})`
      )
      currentWs = nextWs
    }

    // Strict 1-socket cap WITHOUT replace=1 must STILL reject with 4003 while currentWs is OPEN
    const noReplaceCloseCode = await new Promise<number>((resolve) => {
      const rogueWs = new WebSocket(`${gw.wsUrl}/v1/stt?language=en&targetLang=es`, [
        'dualai-auth',
        dev2Token
      ])
      rogueWs.once('close', (code) => resolve(code))
      rogueWs.once('error', () => resolve(4003))
    })
    assert.equal(
      noReplaceCloseCode,
      4003,
      'Simultaneous 2nd socket WITHOUT replace=1 must still be strictly rejected with 4003'
    )
    assert.equal(currentWs.readyState, WebSocket.OPEN, 'Active socket must remain OPEN after 4003 rejection')
    currentWs.close(1000, 'Step 8 complete')
    await new Promise((r) => setTimeout(r, 50))
    console.log('PASS: 5x rapid Stop -> Start with replace=1 succeeded with zero 4003s; strict 4003 without replace=1 preserved.')

    // ------------------------------------------------------------------------
    // STEP 9: In-Flight Quota-Lookup Race (Slow Socket 1 Superseded by Newer Socket 2)
    // ------------------------------------------------------------------------
    console.log('[STEP 9] Verifying in-flight getOrCreateUserQuota race with replace=1 from same sessionId...')
    const baseRaceQuota = new InMemoryQuotaStore()
    let raceArmActive = false
    let quotaCallNum = 0
    const slowRaceQuota: InMemoryQuotaStore = Object.create(baseRaceQuota)
    slowRaceQuota.getOrCreateUserQuota = async (uid: string) => {
      if (raceArmActive) {
        quotaCallNum += 1
        const callIdx = quotaCallNum
        if (callIdx === 1) {
          // Socket 1 hangs in quota DB lookup while Socket 2 arrives and completes first
          await new Promise((r) => setTimeout(r, 220))
        } else {
          await new Promise((r) => setTimeout(r, 10))
        }
      }
      return baseRaceQuota.getOrCreateUserQuota(uid)
    }

    const raceGw = await createGatewayServer({
      nodeEnv: 'test',
      port: 0,
      host: '127.0.0.1',
      sttProvider: 'soniox',
      sonioxApiKey: 'sk_test_soniox_inflight_race_key_12345',
      quotaStore: slowRaceQuota
    })
    try {
      const raceLogin = await fetch(`${raceGw.baseUrl}/v1/auth/dev-signin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'inflight.race@dualai.test' })
      })
      const { accessToken: raceToken } = (await raceLogin.json()) as { accessToken: string }

      // Arm the in-flight race delay strictly AFTER dev-signin so ws1 is call #1 (220ms) and ws2 is call #2 (10ms)
      raceArmActive = true
      quotaCallNum = 0

      let ws1CloseCode = 0
      let ws1QuotaReceived = false
      const ws1 = new WebSocket(`${raceGw.wsUrl}/v1/stt?language=en&targetLang=es&replace=1`, [
        'dualai-auth',
        raceToken
      ])
      ws1.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string }
          if (msg.type === 'dualai_quota') ws1QuotaReceived = true
        } catch {
          // ignore
        }
      })
      ws1.on('close', (code) => {
        ws1CloseCode = code
      })
      await new Promise<void>((resolve, reject) => {
        ws1.once('open', resolve)
        ws1.once('error', reject)
      })

      // 30ms later (while ws1 is STILL awaiting slow 220ms getOrCreateUserQuota), ws2 arrives with replace=1
      await new Promise((r) => setTimeout(r, 30))
      let ws2QuotaOk = false
      let ws2Closed = false
      const ws2 = new WebSocket(`${raceGw.wsUrl}/v1/stt?language=en&targetLang=es&replace=1`, [
        'dualai-auth',
        raceToken
      ])
      ws2.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string }
          if (msg.type === 'dualai_quota') ws2QuotaOk = true
        } catch {
          // ignore
        }
      })
      ws2.on('close', () => {
        ws2Closed = true
      })
      await new Promise<void>((resolve, reject) => {
        ws2.once('open', resolve)
        ws2.once('error', reject)
      })

      // Wait until AFTER ws1's slow 220ms quota lookup resolves
      await new Promise((r) => setTimeout(r, 320))
      assert.equal(ws1CloseCode, 1000, 'Superseded in-flight Socket 1 must abort cleanly with 1000')
      assert.equal(ws1QuotaReceived, false, 'Superseded in-flight Socket 1 must abort before acquiring session or sending dualai_quota')
      assert.equal(ws2QuotaOk, true, 'Newer Socket 2 must acquire session and receive dualai_quota')
      assert.equal(ws2Closed, false, 'Stale Socket 1 completing quota lookup must NEVER evict Socket 2')

      // Confirm strict 4003 without replace=1 still blocks a 3rd socket
      const thirdCode = await new Promise<number>((resolve) => {
        const ws3 = new WebSocket(`${raceGw.wsUrl}/v1/stt?language=en&targetLang=es`, [
          'dualai-auth',
          raceToken
        ])
        ws3.once('close', (code) => resolve(code))
        ws3.once('error', () => resolve(4003))
      })
      assert.equal(thirdCode, 4003, '2nd simultaneous socket without replace=1 must still return 4003')
      ws2.close(1000)
    } finally {
      await raceGw.close()
    }
    console.log('PASS: In-flight quota-lookup race resolved cleanly with zero 4003s and zero stale eviction.')

    // ------------------------------------------------------------------------
    // STEP 10: GatewaySttClient 4003 Retries Preserve replace=1 & Suppress False Error
    // ------------------------------------------------------------------------
    console.log('[STEP 10] Verifying GatewaySttClient retries 4003 with replace=1 and suppresses false errors...')
    const origGlobalWs = globalThis.WebSocket
    const seenUrls: string[] = []
    let mockAttempt = 0
    let failAllAttempts = false

    class MockConcurrencyRaceWs {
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
      constructor(url: string, _protocols?: string | string[]) {
        seenUrls.push(url)
        mockAttempt += 1
        const thisAttempt = mockAttempt
        setTimeout(() => {
          this.readyState = 1
          this.onopen?.()
          setTimeout(() => {
            if (failAllAttempts || thisAttempt <= 2) {
              this.onmessage?.({
                data: JSON.stringify({
                  type: 'dualai_error',
                  code: 'CONCURRENCY_LIMIT',
                  message: 'Maximum concurrent active interpretation sessions reached for your plan.'
                })
              })
              this.readyState = 3
              this.onclose?.({ code: 4003 })
            } else {
              this.onmessage?.({
                data: JSON.stringify({
                  type: 'dualai_quota',
                  remainingSeconds: 3600,
                  totalAllocatedSeconds: 3600,
                  provider: 'soniox-stt'
                })
              })
            }
          }, 5)
        }, 5)
      }
      public send(_data: ArrayBuffer | string): void {}
      public close(code: number = 1000): void {
        this.readyState = 3
        this.onclose?.({ code })
      }
    }

    ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = MockConcurrencyRaceWs
    try {
      let concurrencyErrs = 0
      let genericErrs = 0
      let lastState = ''
      const client = new GatewaySttClient(
        'channel_b',
        {
          model: 'soniox-rt',
          language: 'en',
          targetLanguage: 'es',
          operatingMode: 'conversation',
          sampleRate: 16000,
          domainId: 'general',
          confidenceThreshold: 0.75,
          interimResults: true,
          smartFormat: true,
          endpointingMs: 2000,
          reconnectMaxAttempts: 5,
          reconnectBaseDelayMs: 100
        },
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig',
        {
          onInterimTranscript: () => {},
          onFinalTranscript: () => {},
          onConnectionStateChange: (s) => {
            lastState = s
          },
          onTelemetry: () => {},
          onError: () => {
            genericErrs += 1
          },
          onConcurrencyLimit: () => {
            concurrencyErrs += 1
          }
        }
      )
      client.connect({ isReplacingSession: true })
      await new Promise((r) => setTimeout(r, 1000))
      assert.equal(seenUrls.length, 3, `Expected 1 initial connect + 2 retries (saw ${seenUrls.length})`)
      for (const u of seenUrls) {
        assert.ok(u.includes('replace=1'), `Every connect & 4003 retry must carry replace=1 (saw ${u})`)
      }
      assert.equal(concurrencyErrs, 0, 'Suppressed transient 4003 retries must not emit onConcurrencyLimit')
      assert.equal(genericErrs, 0, 'Suppressed transient 4003 retries must not emit onError')
      assert.equal(lastState, 'connected', 'Client must recover cleanly on attempt 3')
      client.disconnect()

      // Verify exhausted retries emit onConcurrencyLimit exactly once (no double-emit)
      seenUrls.length = 0
      mockAttempt = 0
      failAllAttempts = true
      concurrencyErrs = 0
      genericErrs = 0
      client.connect({ isReplacingSession: true })
      await new Promise((r) => setTimeout(r, 1000))
      assert.equal(seenUrls.length, 3, 'Exhausted retries must stop after 1 initial + 2 retries')
      assert.equal(concurrencyErrs, 1, 'Exhausted 4003 retries must emit onConcurrencyLimit exactly once')
      assert.equal(genericErrs, 1, 'Exhausted 4003 retries must emit onError exactly once')
      client.disconnect()
    } finally {
      ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = origGlobalWs
    }
    console.log('PASS: GatewaySttClient 4003 retry-with-replace=1 & single-emit exhaustion verified.')

    // ------------------------------------------------------------------------
    // STEP 11: External/OAuth JWT Claim-Session Over Existing Active Session
    // Reproduces production Supabase Google OAuth / Email re-login where a brand-new
    // JWT with a fresh session_id calls POST /v1/auth/claim-session while an older
    // session_id is still registered in activeUserSessions.
    // ------------------------------------------------------------------------
    console.log('[STEP 11] Verifying fresh external/OAuth JWT can claim session over existing active session...')
    const oauthReLogin = gw.authVerifier.mintDevSessionToken(testEmail)
    assert.notEqual(
      oauthReLogin.accessToken,
      dev2Token,
      'Fresh OAuth JWT must have a distinct token and session_id'
    )
    const oauthClaimRes = await fetch(`${gw.baseUrl}/v1/auth/claim-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${oauthReLogin.accessToken}`
      },
      body: JSON.stringify({ deviceLabel: 'Google OAuth Fresh Login' })
    })
    assert.equal(
      oauthClaimRes.status,
      200,
      'POST /v1/auth/claim-session must accept a valid fresh OAuth JWT even when another session is active'
    )
    const oauthClaimBody = (await oauthClaimRes.json()) as {
      ok: boolean
      active: boolean
      supersededPrevious: boolean
    }
    assert.equal(oauthClaimBody.ok, true)
    assert.equal(oauthClaimBody.active, true)
    assert.equal(oauthClaimBody.supersededPrevious, true)

    const oauthQuotaRes = await fetch(`${gw.baseUrl}/v1/account/quota`, {
      headers: { Authorization: `Bearer ${oauthReLogin.accessToken}` }
    })
    assert.equal(
      oauthQuotaRes.status,
      200,
      'Immediate /v1/account/quota after Google OAuth claim-session must succeed with 200'
    )

    // Superseded Device 2 token must NOT be allowed to re-claim via /v1/auth/claim-session
    const staleReclaimRes = await fetch(`${gw.baseUrl}/v1/auth/claim-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${dev2Token}`
      },
      body: JSON.stringify({ deviceLabel: 'Stale Superseded Reclaim Attempt' })
    })
    assert.equal(
      staleReclaimRes.status,
      401,
      'Already-superseded token must be rejected from re-claiming /v1/auth/claim-session'
    )
    const staleReclaimErr = (await staleReclaimRes.json()) as { code: string }
    assert.equal(staleReclaimErr.code, 'SESSION_SUPERSEDED')
    console.log('PASS: External/OAuth fresh JWT claim-session and superseded re-claim block verified.')

    console.log('\n==================================================================')
    console.log('ALL 11/11 SINGLE DEVICE ACTIVE SESSION & CONCURRENCY RACE TESTS PASSED (100%)')
    console.log('==================================================================\n')
  } finally {
    await gw.close()
  }
}

void runSingleDeviceSessionTestSuite().catch((err) => {
  console.error('TEST SUITE FAILED:', err)
  process.exit(1)
})
