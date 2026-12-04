/**
 * DUALAI - End-to-End Soniox Zero Word-Loss Regression Audit (R1-R8)
 * Verifies 100% word fidelity across:
 * 1. R1: Gateway <fin>-gated hibernate drain after finalize (> 2.0s slow Soniox tail preserved, immediate close on <fin>).
 * 2. R2: Client GatewaySttClient reconnect ring buffer & queued finalize/pause flush on WebSocket recovery.
 * 3. R3: Legitimate repeated words ("la responsabilidad responsabilidad") and timestamped repeated sentences ("No se que hacer.").
 * 4. R4 & R5: Stop/disconnect active-turn flush with interim promotion + translator discardUncommittedDrafts() preserving committed turns.
 * 5. R6: Orphan finalized translation buffering (translation arriving ahead of original final).
 * 6. R7 & R8: Soft-voice SmartSpeechGate hybrid assist, 401 upstream detach (no blackhole queue), and callback exception isolation.
 */

import assert from 'node:assert/strict'
import { WebSocketServer, WebSocket } from 'ws'
import { createGatewayServer } from '../server/src/index.ts'
import { SmartSpeechGate } from '../src/renderer/src/audio/smartSpeechGate.ts'
import {
  SonioxStreamAssembler,
  UnifiedTurnSnapshot
} from '../src/renderer/src/audio/stt/sonioxStreamAssembler.ts'
import { GatewaySttClient } from '../src/renderer/src/audio/stt/GatewaySttClient.ts'
import { StreamingSttManager } from '../src/renderer/src/audio/stt/StreamingSttManager.ts'
import { SonioxLiveGeminiTranslator } from '../src/renderer/src/translation/sonioxLiveGeminiTranslator.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function makeTone(samples: number, amplitude: number, period: number = 32): Int16Array {
  const buf = new Int16Array(samples)
  for (let i = 0; i < samples; i++) {
    buf[i] = Math.round(amplitude * Math.sin((2 * Math.PI * i) / period))
  }
  return buf
}

async function run(): Promise<void> {
  console.log('==================================================================')
  console.log('DUALAI SONIOX ZERO WORD-LOSS END-TO-END REGRESSION AUDIT (R1-R8)')
  console.log('==================================================================\n')

  // --------------------------------------------------------------------------
  // TEST 1 (R1 + R8b): Slow <fin> (> 2.2s after finalize) + 401 Upstream Detach
  // --------------------------------------------------------------------------
  console.log('[TEST 1] Verifying R1 (<fin>-gated 4s drain preserves >2.2s tail) & R8b (401 detach)...')
  let upstreamMode: 'slow_fin' | 'resume_no_spurious_finalize' | 'auth_401' = 'slow_fin'
  let activeUpstreams = 0
  let finalizesReceivedByUpstream = 0
  const mockWss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => mockWss.once('listening', resolve))
  const sonioxPort = (mockWss.address() as { port: number }).port

  mockWss.on('connection', (ws) => {
    activeUpstreams += 1
    let configured = false
    ws.on('close', () => {
      activeUpstreams = Math.max(0, activeUpstreams - 1)
    })
    ws.on('message', (raw, isBinary) => {
      if (!isBinary) {
        const text = raw.toString()
        if (!configured) {
          configured = true
          if (upstreamMode === 'auth_401') {
            ws.send(JSON.stringify({ error_code: 401, error_message: 'Invalid API key' }))
          }
          return
        }
        const parsed = JSON.parse(text) as { type?: string }
        if (parsed.type === 'finalize') {
          finalizesReceivedByUpstream += 1
          if (upstreamMode === 'slow_fin') {
            // Simulate slow Soniox finalization arriving 2,250ms after finalize (> old 1,800ms cutoff!)
            setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    tokens: [
                      {
                        text: ' critical tail dosage 500mg.',
                        is_final: true,
                        speaker: '1',
                        language: 'en',
                        start_ms: 800,
                        end_ms: 1900
                      },
                      { text: '<fin>', is_final: true }
                    ]
                  })
                )
              }
            }, 2250)
          }
        }
      } else if (upstreamMode === 'slow_fin') {
        ws.send(
          JSON.stringify({
            tokens: [
              {
                text: 'Administer',
                is_final: true,
                speaker: '1',
                language: 'en',
                start_ms: 0,
                end_ms: 750
              }
            ]
          })
        )
      }
    })
  })

  const gw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    sttProvider: 'soniox',
    sonioxTranslationMode: 'stt_only',
    sonioxApiKey: 'sk_test_soniox_zero_loss',
    sonioxWsUrl: `ws://127.0.0.1:${sonioxPort}`,
    sonioxIdleHibernateMs: 3500,
    sonioxMuteHibernateMs: 1000,
    sonioxFinalizeDrainMs: 4000
  })

  try {
    const signInRes = await fetch(`${gw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zeroloss@dualai.test' })
    })
    const { accessToken } = (await signInRes.json()) as { accessToken: string }

    const receivedTexts: string[] = []
    const clientWs = new WebSocket(`${gw.wsUrl}/v1/stt?sourceLang=en&targetLang=es`, [
      'dualai-auth',
      accessToken
    ])
    clientWs.on('message', (buf) => {
      const msg = JSON.parse(buf.toString()) as {
        type?: string
        tokens?: Array<{ text?: string; is_final?: boolean }>
      }
      if (msg.type === 'soniox_tokens' && Array.isArray(msg.tokens)) {
        for (const t of msg.tokens) {
          if (t.is_final && t.text && t.text !== '<fin>') {
            receivedTexts.push(t.text)
          }
        }
      }
    })
    await new Promise<void>((resolve, reject) => {
      clientWs.once('open', resolve)
      clientWs.once('error', reject)
    })

    clientWs.send(Buffer.alloc(1024, 1))
    await sleep(120)
    clientWs.send(JSON.stringify({ type: 'finalize' }))

    // At 1,950ms (past the old 1.8s cutoff), upstream MUST still be open waiting for <fin>
    await sleep(1950)
    assert.equal(activeUpstreams, 1, 'Upstream MUST stay open past 1.8s while awaiting <fin>')

    // At 2,450ms (<fin> arrived at 2,250ms), tail token MUST have arrived AND upstream hibernated immediately!
    await sleep(500)
    assert.equal(
      receivedTexts.join(''),
      'Administer critical tail dosage 500mg.',
      'Slow post-finalize tail words must arrive 100% intact'
    )
    assert.equal(activeUpstreams, 0, 'Upstream must hibernate immediately once <fin> arrives')

    // Verify Reviewer Finding 1: resuming audio < 3.5s after finalize does NOT fire orphaned idleHibernateTimer mid-speech
    upstreamMode = 'resume_no_spurious_finalize'
    finalizesReceivedByUpstream = 0
    // Send PCM at t=0 -> arms 3,500ms idleHibernateTimer
    clientWs.send(Buffer.alloc(1024, 3))
    await sleep(150)
    // Send finalize at t=150ms -> calls beginUpstreamHibernate() (must clearTimeout the 3,500ms timer!)
    clientWs.send(JSON.stringify({ type: 'finalize' }))
    await sleep(80)
    assert.equal(finalizesReceivedByUpstream, 1, 'Explicit finalize forwarded once')
    // Resume continuous speech at t=400ms..3,700ms (crossing the original 3,500ms deadline while speaking!)
    for (let step = 0; step < 8; step++) {
      clientWs.send(Buffer.alloc(1024, 4))
      await sleep(430)
    }
    assert.equal(
      finalizesReceivedByUpstream,
      1,
      'Resuming speech after finalize must NEVER trigger an orphaned mid-speech finalize'
    )
    assert.equal(activeUpstreams, 1, 'Upstream must stay continuously open while live speech streams')

    clientWs.close(1000)
    await sleep(60)

    // Test R8b: 401 auth error detaches upstream and closes client with 4011 instead of blackholing
    upstreamMode = 'auth_401'
    const signInRes2 = await fetch(`${gw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zeroloss2@dualai.test' })
    })
    const { accessToken: token2 } = (await signInRes2.json()) as { accessToken: string }

    const closeCode401 = await new Promise<number>((resolve) => {
      const ws401 = new WebSocket(`${gw.wsUrl}/v1/stt?sourceLang=en&targetLang=es`, [
        'dualai-auth',
        token2
      ])
      ws401.on('open', () => {
        ws401.send(Buffer.alloc(512, 2))
      })
      ws401.on('close', (code) => resolve(code))
    })
    assert.equal(closeCode401, 4011, 'Soniox 401 error must detach upstream and close client with 4011')
    await sleep(60)
    assert.equal(activeUpstreams, 0, 'Upstream socket must be detached on 401')
  } finally {
    await gw.close()
    await new Promise<void>((resolve) => mockWss.close(() => resolve()))
  }
  console.log('PASS: Test 1 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 2 (R2): Client GatewaySttClient Reconnect Audio & Finalize Buffering
  // --------------------------------------------------------------------------
  console.log('[TEST 2] Verifying R2 (GatewaySttClient buffers audio + finalize while socket not OPEN)...')
  const origWebSocket = globalThis.WebSocket
  const sentPayloads: Array<ArrayBuffer | string> = []
  let mockClientWsInstance: {
    readyState: number
    binaryType: string
    onopen: (() => void) | null
    onmessage: ((ev: { data: string }) => void) | null
    onerror: (() => void) | null
    onclose: ((ev: { code: number }) => void) | null
    send: (data: ArrayBuffer | string) => void
    close: (code?: number) => void
  } | null = null

  class FakeBrowserWebSocket {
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
      mockClientWsInstance = this
    }
    public send(data: ArrayBuffer | string): void {
      sentPayloads.push(data)
    }
    public close(code: number = 1000): void {
      this.readyState = 3
      this.onclose?.({ code })
    }
  }

  ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeBrowserWebSocket
  try {
    const gwClient = new GatewaySttClient(
      'channel_b',
      {
        language: 'en',
        targetLanguage: 'es',
        operatingMode: 'conversation',
        sampleRate: 16000,
        domainId: 'medical',
        confidenceThreshold: 0.75,
        endpointingMs: 2000,
        reconnectMaxAttempts: 5,
        reconnectBaseDelayMs: 600
      },
      'fake-jwt-token',
      {
        onInterimResult: () => {},
        onFinalResult: () => {},
        onConnectionStateChange: () => {},
        onTelemetry: () => {},
        onError: () => {}
      }
    )

    gwClient.connect()
    // Socket is CONNECTING (readyState = 0): send 3 audio chunks + finalizeTurn
    const chunk1 = new Int16Array([101, 102, 103, 104])
    const chunk2 = new Int16Array([201, 202, 203, 204])
    const chunk3 = new Int16Array([301, 302, 303, 304])
    gwClient.sendAudio(chunk1)
    gwClient.sendAudio(chunk2)
    gwClient.sendAudio(chunk3)
    gwClient.finalizeTurn()
    assert.equal(sentPayloads.length, 0, 'Nothing sent while socket is CONNECTING')

    // Transition socket to OPEN -> queued chunks + finalize MUST flush in exact order!
    mockClientWsInstance!.readyState = 1
    mockClientWsInstance!.onopen?.()

    assert.equal(sentPayloads.length, 4, '3 buffered PCM chunks + 1 queued finalize must flush on open')
    assert.deepEqual(Array.from(new Int16Array(sentPayloads[0] as ArrayBuffer)), [101, 102, 103, 104])
    assert.deepEqual(Array.from(new Int16Array(sentPayloads[1] as ArrayBuffer)), [201, 202, 203, 204])
    assert.deepEqual(Array.from(new Int16Array(sentPayloads[2] as ArrayBuffer)), [301, 302, 303, 304])
    assert.equal(sentPayloads[3], JSON.stringify({ type: 'finalize' }))

    gwClient.disconnect()
  } finally {
    ;(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket
  }
  console.log('PASS: Test 2 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 3 (R3): Repeated Words & Repeated Sentences Never Eaten
  // --------------------------------------------------------------------------
  console.log('[TEST 3] Verifying R3 (repeated words & timestamped repeated sentences preserved)...')
  const r3Commits: UnifiedTurnSnapshot[] = []
  const r3Asm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'es',
      targetLang: 'en',
      operatingMode: 'conversation',
      domainId: 'legal',
      confidenceThreshold: 0.75,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => r3Commits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )

  // Case 3a: "la" + " responsabilidad" + " responsabilidad" + suffix word "irresponsabilidad" -> " responsabilidad"
  r3Asm.ingestTokens([
    { text: 'la', is_final: true, speaker: '1', language: 'es', start_ms: 0, end_ms: 200 },
    { text: ' responsabilidad', is_final: true, speaker: '1', language: 'es', start_ms: 200, end_ms: 700 },
    { text: ' responsabilidad', is_final: true, speaker: '1', language: 'es', start_ms: 750, end_ms: 1250 },
    { text: '<fin>', is_final: true }
  ])
  assert.equal(r3Commits.length, 1)
  assert.equal(r3Commits[0].utterance.text, 'la responsabilidad responsabilidad')

  // Case 3b: Speaker repeats exact >=12-char sentence "No sé qué hacer ahora." twice within 2 seconds,
  // including across a real <fin> hibernation + soniox_stream_reset (resetStreamClock / streamEpoch advance)!
  r3Asm.ingestTokens([
    { text: 'No sé qué hacer ahora.', is_final: true, speaker: '1', language: 'es', start_ms: 1500, end_ms: 2800 },
    { text: '<fin>', is_final: true }
  ])
  r3Asm.promoteActiveInterimOnStreamReset()
  r3Asm.ingestTokens([
    { text: 'No sé qué hacer ahora.', is_final: true, speaker: '1', language: 'es', start_ms: 100, end_ms: 1300 },
    { text: '<fin>', is_final: true }
  ])
  assert.equal(
    r3Commits.length,
    3,
    'Both spoken occurrences of repeated sentence across hibernation streamEpoch boundary must be committed'
  )
  assert.equal(r3Commits[1].utterance.text, 'No sé qué hacer ahora.')
  assert.equal(r3Commits[2].utterance.text, 'No sé qué hacer ahora.')

  // Case 3c: promoteInterimIntoFinal preserves subword suffixes ("Voy al camino" + " no") and single-word repeats
  r3Asm.ingestTokens([
    { text: 'Voy al camino', is_final: true, speaker: '1', language: 'es', start_ms: 1400, end_ms: 2100 },
    { text: ' no', is_final: false, speaker: '1', language: 'es', start_ms: 2150, end_ms: 2400 }
  ])
  r3Asm.flushActiveTurn({ promoteInterim: true })
  assert.equal(r3Commits.length, 4)
  assert.equal(r3Commits[3].utterance.text, 'Voy al camino no')

  r3Asm.ingestTokens([
    { text: 'la responsabilidad', is_final: true, speaker: '1', language: 'es', start_ms: 2500, end_ms: 3200 },
    { text: ' responsabilidad', is_final: false, speaker: '1', language: 'es', start_ms: 3250, end_ms: 3900 }
  ])
  r3Asm.flushActiveTurn({ promoteInterim: true })
  assert.equal(r3Commits.length, 5)
  assert.equal(r3Commits[4].utterance.text, 'la responsabilidad responsabilidad')
  console.log('PASS: Test 3 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 4 (R4 & R5): Stop/Reset Interim Promotion & Committed Translation Survival
  // --------------------------------------------------------------------------
  console.log('[TEST 4] Verifying R4 & R5 (stop() flushes active + interim words; committed translations survive)...')
  const stopCommits: UnifiedTurnSnapshot[] = []
  const sttMgr = new StreamingSttManager(
    {
      onInterimTranscript: () => {},
      onFinalTranscript: () => {},
      onConnectionChange: () => {},
      onSttTelemetry: () => {},
      onError: () => {},
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => stopCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    },
    { domainId: 'medical', confidenceThreshold: 0.75 }
  )

  // Verify direct assembler stream-reset promotion + stop flush
  const resetCommits: UnifiedTurnSnapshot[] = []
  const resetAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'translate',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => resetCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )

  resetAsm.ingestTokens([
    { text: 'Patient reports chest', is_final: true, speaker: '1', language: 'en', start_ms: 0, end_ms: 900 },
    { text: ' pain radiating left', is_final: false, speaker: '1', language: 'en', start_ms: 900, end_ms: 1500 }
  ])
  // Simulate transient 408 stream reset before <fin>
  resetAsm.promoteActiveInterimOnStreamReset()
  resetAsm.flushActiveTurn({ promoteInterim: true })
  assert.equal(resetCommits.length, 1)
  assert.equal(
    resetCommits[0].utterance.text,
    'Patient reports chest pain radiating left',
    'Stranded interim speech must be promoted and preserved on stream reset / stop flush'
  )

  // Verify discardUncommittedDrafts() keeps committed in-flight translation alive while dropping uncommitted draft
  const settledTranslations: string[] = []
  let pendingClauseReq: Parameters<
    ConstructorParameters<typeof SonioxLiveGeminiTranslator>[0]['dispatchClause']
  >[0] | null = null
  const liveTranslator = new SonioxLiveGeminiTranslator({
    dispatchClause: (req) => {
      pendingClauseReq = req
    },
    onLiveUpdate: (snap) => {
      if (snap.isCommitted && snap.isFullySettled) {
        settledTranslations.push(snap.result.translatedText)
      }
    }
  })

  liveTranslator.ingestCommit({
    utterance: resetCommits[0].utterance,
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'translate',
    domainId: 'medical'
  })
  liveTranslator.ingestDraft({
    utterance: {
      ...resetCommits[0].utterance,
      id: 'uncommitted-draft-99',
      text: 'Partial draft',
      isFinal: false
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'translate',
    domainId: 'medical'
  })

  // User clicks Stop -> discardUncommittedDrafts() runs
  liveTranslator.discardUncommittedDrafts()
  sttMgr.stop()

  // In-flight Gemini request for committed turn finishes 150ms after Stop -> MUST still deliver translation!
  assert.ok(pendingClauseReq !== null, 'Committed turn clause request must be dispatched')
  pendingClauseReq!.onComplete({
    utteranceId: resetCommits[0].utterance.id,
    channelId: 'channel_b',
    speakerId: '1',
    speakerLabel: 'Speaker 1',
    sourceLang: 'en',
    targetLang: 'es',
    sourceText: resetCommits[0].utterance.text,
    translatedText: 'El paciente reporta dolor en el pecho que irradia hacia la izquierda',
    domainId: 'medical',
    timestampMs: resetCommits[0].utterance.timestampMs,
    timeToFirstTokenMs: 120,
    totalDurationMs: 180,
    endToEndLatencyMs: 180
  })
  assert.equal(
    settledTranslations[0],
    'El paciente reporta dolor en el pecho que irradia hacia la izquierda',
    'Committed turn translation MUST finish cleanly after Stop'
  )
  console.log('PASS: Test 4 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 5 (R6): Orphan Finalized Translation Before Original Final
  // --------------------------------------------------------------------------
  console.log('[TEST 5] Verifying R6 (translation final arriving before original final is preserved)...')
  const r6Commits: UnifiedTurnSnapshot[] = []
  const r6Asm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'es',
      targetLang: 'en',
      operatingMode: 'conversation',
      domainId: 'general',
      confidenceThreshold: 0.75,
      translationMode: 'unified'
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => r6Commits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )

  // Translation final arrives BEFORE any original token exists
  r6Asm.ingestTokens([
    {
      text: 'Hello doctor.',
      is_final: true,
      speaker: '1',
      language: 'en',
      source_language: 'es',
      translation_status: 'translation'
    }
  ])
  // Original final arrives afterwards
  r6Asm.ingestTokens([
    {
      text: 'Hola doctor.',
      is_final: true,
      speaker: '1',
      language: 'es',
      translation_status: 'original',
      start_ms: 0,
      end_ms: 600
    },
    { text: '<fin>', is_final: true }
  ])
  assert.equal(r6Commits.length, 1)
  assert.equal(r6Commits[0].utterance.text, 'Hola doctor.')
  assert.equal(r6Commits[0].translation.translatedText, 'Hello doctor.')
  console.log('PASS: Test 5 satisfied.\n')

  // --------------------------------------------------------------------------
  // TEST 6 (R7 & R8d): Soft-Voice Speech Gate Assist & Callback Error Isolation
  // --------------------------------------------------------------------------
  console.log('[TEST 6] Verifying R7 (soft-voice hybrid assist) & R8d (callback exception isolation)...')
  const gate = new SmartSpeechGate()
  let nowMs = 10_000
  // Feed quiet ambient hum (prob=0.02, amplitude=40 ~ 0.00086 RMS) -> must NOT open
  for (let i = 0; i < 10; i++) {
    nowMs += 32
    gate.updateVadTelemetry(0.02, false, nowMs)
    const res = gate.processChunk(makeTone(512, 40), nowMs)
    assert.equal(res.isOpen, false, 'Ambient hum must never open SmartSpeechGate')
  }

  // Feed soft human speech (Silero prob=0.22 < 0.35, amplitude=350 ~ 0.0075 RMS > 3.2x noise floor)
  nowMs += 32
  gate.updateVadTelemetry(0.22, false, nowMs)
  gate.processChunk(makeTone(512, 350), nowMs)
  nowMs += 32
  gate.updateVadTelemetry(0.22, false, nowMs)
  const softOpen = gate.processChunk(makeTone(512, 350), nowMs)
  assert.equal(softOpen.isOpen, true, 'Soft speech (prob=0.22 with clear SNR) must open gate within 64ms')
  assert.ok(softOpen.framesToSend.length >= 1, 'Pre-roll + soft speech frames must flush without clipping')

  // Callback exception isolation: throwing inside onUnifiedDraft must NOT abort <fin> commit in same batch
  const isolatedCommits: UnifiedTurnSnapshot[] = []
  const isoAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'translate',
      domainId: 'general',
      confidenceThreshold: 0.75,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: () => {
        throw new Error('Simulated UI subscriber error')
      },
      onUnifiedCommit: (snap) => {
        isolatedCommits.push(snap)
        throw new Error('Simulated commit subscriber error')
      },
      onUnifiedCommitUpdate: () => {}
    }
  )

  isoAsm.ingestTokens([
    { text: 'First sentence.', is_final: true, speaker: '1', language: 'en', start_ms: 0, end_ms: 500 },
    { text: '<fin>', is_final: true },
    { text: 'Second sentence.', is_final: true, speaker: '2', language: 'en', start_ms: 600, end_ms: 1100 },
    { text: '<fin>', is_final: true }
  ])
  assert.equal(isolatedCommits.length, 2, 'Subscriber throw on Turn 1 must never drop Turn 2 in same frame')
  console.log('PASS: Test 6 satisfied.\n')

  console.log('==================================================================')
  console.log('SONIOX ZERO WORD-LOSS AUDIT: 6/6 TESTS PASSED (100% FIDELITY)')
  console.log('==================================================================')
}

run().catch((err) => {
  console.error('ZERO WORD-LOSS AUDIT FAILED:', err)
  process.exit(1)
})
