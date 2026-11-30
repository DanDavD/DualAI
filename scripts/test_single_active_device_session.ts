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
    dev2Ws.close(1000, 'Test completed')
    console.log('PASS: Device 2 is streaming live audio smoothly.')

    console.log('\n==================================================================')
    console.log('ALL 7/7 SINGLE DEVICE ACTIVE SESSION TESTS PASSED (100%)')
    console.log('==================================================================\n')
  } finally {
    await gw.close()
  }
}

void runSingleDeviceSessionTestSuite().catch((err) => {
  console.error('TEST SUITE FAILED:', err)
  process.exit(1)
})
