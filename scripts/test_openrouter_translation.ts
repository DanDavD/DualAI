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
    stream?: boolean
    max_tokens?: number
    provider?: { sort?: string; allow_fallbacks?: boolean }
    messages?: Array<{ role: string; content: string }>
  } | null = null

  const mockOpenRouter = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      capturedAuth = String(req.headers.authorization || '')
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        capturedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        })
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'El paciente ' } }] })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'toma metformina 500 mg.' } }] })}\n\n`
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
    assert.equal(capturedBody.stream, true)
    assert.equal(capturedBody.max_tokens, 256)
    assert.equal(capturedBody.provider?.sort, 'latency')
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
      'PASS [2]: Live /v1/translate -> OpenRouter SSE (meta-llama/llama-4-scout, latency sort, compact prompt & tail-trimmed history) verified.'
    )
  } finally {
    await gw.close()
    await new Promise<void>((resolve) => mockOpenRouter.close(() => resolve()))
  }

  console.log('\nALL OPENROUTER TRANSLATION TESTS PASSED (100%)')
}

run().catch((err) => {
  console.error('OPENROUTER TEST FAILED:', err)
  process.exit(1)
})
