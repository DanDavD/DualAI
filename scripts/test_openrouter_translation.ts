/**
 * DUALAI - OpenRouter (Llama 4 Scout Latency-Sorted) Streaming Translation Verification Suite
 * Empirically verifies:
 * 1. resolveActiveTranslationProvider ('auto' / 'openrouter' / 'gemini') switching.
 * 2. Live Gateway /v1/translate -> mock OpenRouter SSE streaming (payload, latency sorting,
 *    compact medical system prompt, compact history tail-trimming, max_tokens cap,
 *    token streaming, done event, and /v1/health telemetry).
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import { loadGatewayConfig, resolveActiveTranslationProvider } from '../server/src/config.ts'
import { createGatewayServer } from '../server/src/index.ts'

async function run(): Promise<void> {
  console.log('==================================================================')
  console.log('DUALAI OPENROUTER STREAMING TRANSLATION AUDIT')
  console.log('==================================================================\n')

  // TEST 1: Provider Resolution Switch
  const cfgAutoWithOR = loadGatewayConfig({
    nodeEnv: 'test',
    translationProvider: 'auto',
    openRouterApiKey: 'sk-or-v1-test-openrouter-key-1234567890',
    geminiApiKey: 'mock-gemini-test-key-local-only'
  })
  assert.equal(resolveActiveTranslationProvider(cfgAutoWithOR), 'openrouter')

  const cfgAutoWithoutOR = loadGatewayConfig({
    nodeEnv: 'test',
    translationProvider: 'auto',
    openRouterApiKey: null,
    geminiApiKey: 'mock-gemini-test-key-local-only'
  })
  assert.equal(resolveActiveTranslationProvider(cfgAutoWithoutOR), 'gemini')

  const cfgForceGemini = loadGatewayConfig({
    nodeEnv: 'test',
    translationProvider: 'gemini',
    openRouterApiKey: 'sk-or-v1-test-openrouter-key-1234567890',
    geminiApiKey: 'mock-gemini-test-key-local-only'
  })
  assert.equal(resolveActiveTranslationProvider(cfgForceGemini), 'gemini')
  console.log('PASS [1]: resolveActiveTranslationProvider (auto / openrouter / gemini) verified.')

  // TEST 2: Live Gateway /v1/translate -> Mock OpenRouter SSE Server
  let capturedAuth = ''
  let capturedBody: {
    model?: string
    models?: string[]
    stream?: boolean
    max_tokens?: number
    provider?: { sort?: string; allow_fallbacks?: boolean }
    messages?: Array<{ role: string; content: string }>
  } | null = null
  let simulatePrimary429 = false
  let simulateBurstMixed429 = false
  let burstCounter = 0
  let emergencyHitCount = 0

  const mockOpenRouter = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      capturedAuth = String(req.headers.authorization || '')
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as typeof capturedBody
        capturedBody = parsed
        const isPrimaryModel = parsed?.model === 'meta-llama/llama-4-scout'
        const isEmergencyModel = parsed?.model === 'meta-llama/llama-3.1-8b-instruct'

        if (isPrimaryModel && simulatePrimary429) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              error: {
                code: 429,
                message: 'Provider returned error',
                metadata: { raw: 'meta-llama/llama-4-scout is temporarily rate-limited upstream.' }
              }
            })
          )
          return
        }

        if (isPrimaryModel && simulateBurstMixed429 && burstCounter++ % 2 === 0) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { code: 429, message: 'Upstream 429 during peak burst' } }))
          return
        }

        if (isEmergencyModel) {
          emergencyHitCount++
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        })
        res.write(
          `data: ${JSON.stringify({ model: parsed?.model, choices: [{ delta: { content: 'El paciente ' } }] })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({ model: parsed?.model, choices: [{ delta: { content: 'toma metformina 500 mg.' } }] })}\n\n`
        )
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>((resolve) => mockOpenRouter.listen(0, '127.0.0.1', resolve))
  const mockAddr = mockOpenRouter.address()
  assert.ok(mockAddr && typeof mockAddr === 'object')
  const mockBaseUrl = `http://127.0.0.1:${mockAddr.port}`

  const gw = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    sttProvider: 'soniox',
    sonioxApiKey: 'sk_test_soniox_key_1234567890',
    sonioxTranslationMode: 'none',
    translationProvider: 'auto',
    openRouterApiKey: 'sk-or-v1-test-openrouter-key-1234567890',
    openRouterModel: 'meta-llama/llama-4-scout',
    openRouterBaseUrl: mockBaseUrl,
    geminiApiKey: null
  })

  try {
    const healthRes = await fetch(`${gw.baseUrl}/v1/health`)
    const health = (await healthRes.json()) as {
      activeEngine: string
      activeTranslationProvider: string
      openRouterConfigured: boolean
      openRouterModel: string
      translationConfigured: boolean
    }
    assert.equal(health.activeEngine, 'soniox-openrouter')
    assert.equal(health.activeTranslationProvider, 'openrouter')
    assert.equal(health.openRouterConfigured, true)
    assert.equal(health.openRouterModel, 'meta-llama/llama-4-scout')
    assert.equal(health.translationConfigured, true)

    const signInRes = await fetch(`${gw.baseUrl}/v1/auth/dev-signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'openrouter@dualai.test' })
    })
    const signIn = (await signInRes.json()) as { accessToken: string }

    const translateRes = await fetch(`${gw.baseUrl}/v1/translate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signIn.accessToken}`
      },
      body: JSON.stringify({
        sourceText: 'The patient takes metformin 500 mg.',
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'conversation',
        domainId: 'medical',
        trustSourceLang: true,
        compactPrompt: true,
        dialogueHistory: [
          {
            speakerLabel: 'Speaker 1',
            sourceLang: 'en',
            targetLang: 'es',
            sourceText:
              'Good morning, welcome to the clinic today. Before we start, let us review every single medication you have been taking over the last six months at home including insulin.',
            translatedText:
              'Buenos días, bienvenido a la clínica hoy. Antes de empezar, revisemos cada uno de los medicamentos que ha estado tomando en los últimos seis meses en casa incluyendo insulina.'
          }
        ]
      })
    })
    assert.equal(translateRes.status, 200)
    const rawSse = await translateRes.text()

    assert.equal(capturedAuth, 'Bearer sk-or-v1-test-openrouter-key-1234567890')
    assert.ok(capturedBody, 'OpenRouter must receive request body')
    assert.equal(capturedBody.model, 'meta-llama/llama-4-scout')
    assert.deepEqual(capturedBody.models, [
      'meta-llama/llama-4-scout',
      'openai/gpt-4.1-nano',
      'mistralai/mistral-small-3.2-24b-instruct'
    ])
    assert.equal(capturedBody.stream, true)
    assert.equal(capturedBody.max_tokens, 256)
    assert.equal(capturedBody.provider?.sort, 'throughput')
    assert.equal(capturedBody.provider?.allow_fallbacks, true)
    const sysMsg = capturedBody.messages?.find((m) => m.role === 'system')?.content || ''
    const userMsg = capturedBody.messages?.find((m) => m.role === 'user')?.content || ''
    assert.ok(
      sysMsg.length < 220,
      `Compact medical system instruction should be ultra-short (got ${sysMsg.length} chars)`
    )
    assert.ok(
      userMsg.includes('including insulin.') && userMsg.includes('...'),
      'Compact dialogueHistory must preserve the recent trailing tail while trimming long heads'
    )
    assert.ok(
      !userMsg.includes('Good morning, welcome to the clinic today.'),
      'Compact dialogueHistory must trim verbose leading text to keep input tokens low'
    )
    assert.ok(rawSse.includes('event: token'))
    assert.ok(rawSse.includes('El paciente '))
    assert.ok(rawSse.includes('toma metformina 500 mg.'))
    assert.ok(rawSse.includes('"provider":"openrouter"'))
    console.log(
      'PASS [2]: Live /v1/translate -> OpenRouter 3-model chain (throughput sort, compact prompt & tail-trimmed history) verified.'
    )

    // TEST 3: Primary HTTP 429 -> Automatic Emergency Retry to meta-llama/llama-3.1-8b-instruct (ZERO Gemini needed)
    simulatePrimary429 = true
    emergencyHitCount = 0
    const failoverRes = await fetch(`${gw.baseUrl}/v1/translate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signIn.accessToken}`
      },
      body: JSON.stringify({
        sourceText: 'The patient takes metformin 500 mg daily.',
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'translate',
        domainId: 'medical',
        compactPrompt: true
      })
    })
    assert.equal(failoverRes.status, 200)
    const failoverSse = await failoverRes.text()
    assert.equal(emergencyHitCount, 1, 'Emergency OpenRouter model must serve when primary chain returns 429')
    assert.ok(failoverSse.includes('"model":"meta-llama/llama-3.1-8b-instruct"'))
    assert.ok(failoverSse.includes('toma metformina 500 mg.'))
    simulatePrimary429 = false
    console.log(
      'PASS [3]: Primary HTTP 429 -> automatic emergency failover to meta-llama/llama-3.1-8b-instruct inside OpenRouter verified.'
    )
  } finally {
    await gw.close()
    await new Promise<void>((resolve) => mockOpenRouter.close(() => resolve()))
  }

  // TEST 4: 50-User Simultaneous Burst Stress Test (50 concurrent authenticated users, 50% primary 429s -> 50/50 HTTP 200)
  const { GatewayRateLimiter } = await import('../server/src/security/rateLimiter.js')
  const burstMock = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { model?: string }
        if (parsed.model === 'meta-llama/llama-4-scout' && burstCounter++ % 2 === 0) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { code: 429, message: 'Simulated peak 429' } }))
          return
        }
        if (parsed.model === 'meta-llama/llama-3.1-8b-instruct') {
          emergencyHitCount++
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(`data: ${JSON.stringify({ model: parsed.model, choices: [{ delta: { content: 'Traduccion exitosa.' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => burstMock.listen(0, '127.0.0.1', resolve))
  const burstAddr = burstMock.address()
  assert.ok(burstAddr && typeof burstAddr === 'object')
  const burstGw2 = await createGatewayServer({
    nodeEnv: 'test',
    port: 0,
    host: '127.0.0.1',
    rateLimiter: new GatewayRateLimiter({ maxTokens: 300, refillPerSecond: 60 }),
    sttProvider: 'soniox',
    sonioxApiKey: 'sk_test_soniox_key_1234567890',
    sonioxTranslationMode: 'none',
    translationProvider: 'auto',
    openRouterApiKey: 'sk-or-v1-test-openrouter-key-1234567890',
    openRouterModel: 'meta-llama/llama-4-scout',
    openRouterBaseUrl: `http://127.0.0.1:${burstAddr.port}`,
    geminiApiKey: null
  })
  try {
    const tokens: string[] = []
    for (let i = 0; i < 50; i++) {
      const r = await fetch(`${burstGw2.baseUrl}/v1/auth/dev-signin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `interpreter-${i}@dualai.app` })
      })
      const d = (await r.json()) as { accessToken: string }
      tokens.push(d.accessToken)
    }

    emergencyHitCount = 0
    burstCounter = 0
    const results = await Promise.all(
      tokens.map(async (tok, idx) => {
        const r = await fetch(`${burstGw2.baseUrl}/v1/translate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tok}`
          },
          body: JSON.stringify({
            sourceText: `Patient number ${idx} needs assistance now.`,
            sourceLang: 'en',
            targetLang: 'es',
            operatingMode: 'translate',
            domainId: 'medical',
            compactPrompt: true
          })
        })
        const text = await r.text()
        return { status: r.status, ok: text.includes('Traduccion exitosa.') && text.includes('event: done') }
      })
    )
    const passedCount = results.filter((r) => r.status === 200 && r.ok).length
    assert.equal(passedCount, 50, `All 50 concurrent users must succeed (got ${passedCount}/50)`)
    assert.equal(emergencyHitCount, 25, `Exactly 25 rate-limited requests must fail over cleanly to emergency model (got ${emergencyHitCount})`)
    console.log(
      `PASS [4]: 50-user simultaneous burst stress test (50/50 HTTP 200, ${emergencyHitCount} seamless 429 failovers, 0 Gemini calls) verified.`
    )
  } finally {
    await burstGw2.close()
    await new Promise<void>((resolve) => burstMock.close(() => resolve()))
  }

  console.log('\nALL OPENROUTER TRANSLATION TESTS PASSED (100%)')
}

run().catch((err) => {
  console.error('OPENROUTER TEST FAILED:', err)
  process.exit(1)
})
