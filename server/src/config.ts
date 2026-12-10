/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Server Configuration
 * Loads secrets strictly inside the isolated server runtime.
 * Secrets are NEVER serialized into HTTP responses, WebSocket frames, or client bundles.
 */

import fs from 'node:fs'
import path from 'node:path'

export type SttProviderPreference = 'auto' | 'soniox' | 'deepgram'
export type SonioxTranslationMode = 'none' | 'unified'
export type TranslationProviderPreference = 'auto' | 'openrouter' | 'gemini'

export interface GatewayConfig {
  nodeEnv: 'development' | 'production' | 'test'
  port: number
  host: string
  allowedOrigins: string[]
  sttProvider: SttProviderPreference
  sonioxApiKey: string | null
  sonioxModel: string
  sonioxTranslationMode: SonioxTranslationMode
  sonioxWsUrl: string
  sonioxIdleHibernateMs: number
  sonioxMuteHibernateMs: number
  sonioxFinalizeDrainMs: number
  deepgramApiKey: string | null
  deepgramModel: string
  deepgramWsUrl: string
  deepgramIdleHibernateMs: number
  deepgramMuteHibernateMs: number
  deepgramFinalizeDrainMs: number
  translationProvider: TranslationProviderPreference
  openRouterApiKey: string | null
  openRouterModel: string
  openRouterBaseUrl: string
  openRouterHedgeDelayMs: number
  geminiApiKey: string | null
  geminiModel: string
  geminiBaseUrl: string | null
  supabaseUrl: string | null
  supabaseServiceRoleKey: string | null
  supabaseJwtSecret: string | null
  msStoreTenantId: string | null
  msStoreClientId: string | null
  msStoreClientSecret: string | null
  billingWebhookSecret: string | null
  paypalCheckoutBaseUrl: string
  paddleCheckoutBaseUrl: string
  paddleApiKey: string | null
  paddleEnvironment: 'sandbox' | 'production'
  devLocalAuthSecret: string
  quotaMeterIntervalMs: number
}

function loadLocalEnvFile(envFilePath: string): void {
  if (!fs.existsSync(envFilePath)) return
  const raw = fs.readFileSync(envFilePath, 'utf-8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) continue
    const key = trimmed.slice(0, eqIdx).trim()
    const value = trimmed
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

function normalizeSecret(val?: string): string | null {
  if (!val) return null
  const trimmed = val.trim()
  if (
    trimmed.length < 10 ||
    trimmed.startsWith('your_') ||
    trimmed === 'changeme'
  ) {
    return null
  }
  return trimmed
}

function normalizeSttProvider(val?: string): SttProviderPreference {
  const cleaned = val?.trim().toLowerCase()
  if (cleaned === 'deepgram' || cleaned === 'soniox') {
    return cleaned
  }
  return 'auto'
}

function normalizeSonioxTranslationMode(val?: string): SonioxTranslationMode {
  const cleaned = val?.trim().toLowerCase()
  if (cleaned === 'unified') {
    return 'unified'
  }
  return 'none'
}

function normalizeTranslationProvider(val?: string): TranslationProviderPreference {
  const cleaned = val?.trim().toLowerCase()
  if (cleaned === 'openrouter' || cleaned === 'gemini') {
    return cleaned
  }
  return 'auto'
}

/**
 * Resolves the active LLM translation engine without requiring deleted credentials.
 * In 'auto' mode, prefers OpenRouter (default meta-llama/llama-4-scout sorted by lowest latency)
 * whenever OPENROUTER_API_KEY is configured, falling back to Gemini otherwise.
 */
export function resolveActiveTranslationProvider(
  config: GatewayConfig
): 'openrouter' | 'gemini' {
  if (config.translationProvider === 'openrouter') return 'openrouter'
  if (config.translationProvider === 'gemini') return 'gemini'
  return config.openRouterApiKey ? 'openrouter' : 'gemini'
}

/**
 * Resolves the active real-time STT engine without requiring the operator to delete
 * stored provider credentials. Setting STT_PROVIDER=deepgram strictly disables Soniox
 * ($0 Soniox usage) while keeping SONIOX_API_KEY intact for instant reactivation later.
 */
export function resolveActiveSttProvider(config: GatewayConfig): 'soniox' | 'deepgram' {
  if (config.sttProvider === 'deepgram') return 'deepgram'
  if (config.sttProvider === 'soniox') return 'soniox'
  return config.sonioxApiKey ? 'soniox' : 'deepgram'
}

export function loadGatewayConfig(overrides?: Partial<GatewayConfig>): GatewayConfig {
  const serverEnvPath = path.resolve(process.cwd(), 'server', '.env')
  loadLocalEnvFile(serverEnvPath)

  const rawEnv = process.env.NODE_ENV
  const nodeEnv: GatewayConfig['nodeEnv'] =
    rawEnv === 'production' ? 'production' : rawEnv === 'test' ? 'test' : 'development'

  const port = Number(process.env.PORT || process.env.GATEWAY_PORT || 8787)
  const host =
    process.env.GATEWAY_HOST?.trim() || (nodeEnv === 'production' ? '0.0.0.0' : '127.0.0.1')
  const allowedOrigins = (
    process.env.ALLOWED_ORIGINS ||
    'http://localhost:5173,app://dualai,file://,https://dualai.universalaisync.com'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const config: GatewayConfig = {
    nodeEnv,
    port: Number.isFinite(port) && port > 0 ? port : 8787,
    host,
    allowedOrigins,
    sttProvider: normalizeSttProvider(process.env.STT_PROVIDER),
    sonioxApiKey: normalizeSecret(process.env.SONIOX_API_KEY),
    sonioxModel: process.env.SONIOX_MODEL?.trim() || 'stt-rt-v6',
    sonioxTranslationMode: normalizeSonioxTranslationMode(process.env.SONIOX_TRANSLATION_MODE),
    sonioxWsUrl:
      process.env.SONIOX_WS_URL?.trim() || 'wss://stt-rt.soniox.com/transcribe-websocket',
    sonioxIdleHibernateMs: Math.max(
      2000,
      Number(process.env.SONIOX_IDLE_HIBERNATE_MS || 3500) || 3500
    ),
    sonioxMuteHibernateMs: Math.max(
      300,
      Number(process.env.SONIOX_MUTE_HIBERNATE_MS || 1000) || 1000
    ),
    sonioxFinalizeDrainMs: Math.max(
      200,
      Number(process.env.SONIOX_FINALIZE_DRAIN_MS || 4000) || 4000
    ),
    deepgramApiKey: normalizeSecret(process.env.DEEPGRAM_API_KEY),
    deepgramModel: process.env.DEEPGRAM_MODEL?.trim() || 'nova-3',
    deepgramWsUrl:
      process.env.DEEPGRAM_WS_URL?.trim() || 'wss://api.deepgram.com/v1/listen',
    deepgramIdleHibernateMs: Math.max(
      2000,
      Number(process.env.DEEPGRAM_IDLE_HIBERNATE_MS || 8000) || 8000
    ),
    deepgramMuteHibernateMs: Math.max(
      300,
      Number(process.env.DEEPGRAM_MUTE_HIBERNATE_MS || 1500) || 1500
    ),
    deepgramFinalizeDrainMs: Math.max(
      200,
      Number(process.env.DEEPGRAM_FINALIZE_DRAIN_MS || 900) || 900
    ),
    translationProvider: normalizeTranslationProvider(process.env.TRANSLATION_PROVIDER),
    openRouterApiKey: normalizeSecret(process.env.OPENROUTER_API_KEY),
    openRouterModel: process.env.OPENROUTER_MODEL?.trim() || 'meta-llama/llama-4-scout',
    openRouterBaseUrl:
      process.env.OPENROUTER_BASE_URL?.trim().replace(/\/+$/, '') ||
      'https://openrouter.ai/api/v1',
    openRouterHedgeDelayMs: Math.max(
      0,
      process.env.OPENROUTER_HEDGE_DELAY_MS !== undefined &&
        process.env.OPENROUTER_HEDGE_DELAY_MS.trim() !== '' &&
        Number.isFinite(Number(process.env.OPENROUTER_HEDGE_DELAY_MS))
        ? Number(process.env.OPENROUTER_HEDGE_DELAY_MS)
        : 750
    ),
    geminiApiKey: normalizeSecret(process.env.GEMINI_API_KEY),
    geminiModel: (() => {
      const raw = process.env.GEMINI_MODEL?.trim()
      if (!raw || /^gemini-2\.[05]-flash(?:-[a-z0-9-]+)*$/i.test(raw)) {
        return 'gemini-3.5-flash-lite'
      }
      return raw
    })(),
    geminiBaseUrl: process.env.GEMINI_BASE_URL?.trim().replace(/\/+$/, '') || null,
    supabaseUrl: process.env.SUPABASE_URL?.trim() || null,
    supabaseServiceRoleKey: normalizeSecret(process.env.SUPABASE_SERVICE_ROLE_KEY),
    supabaseJwtSecret: normalizeSecret(process.env.SUPABASE_JWT_SECRET),
    msStoreTenantId: process.env.MS_STORE_TENANT_ID?.trim() || null,
    msStoreClientId: process.env.MS_STORE_CLIENT_ID?.trim() || null,
    msStoreClientSecret: normalizeSecret(process.env.MS_STORE_CLIENT_SECRET),
    billingWebhookSecret: normalizeSecret(
      process.env.PADDLE_NOTIFICATION_WEBHOOK_SECRET ||
      process.env.BILLING_WEBHOOK_SECRET ||
      process.env.PADDLE_WEBHOOK_SECRET
    ),
    paypalCheckoutBaseUrl:
      process.env.PAYPAL_CHECKOUT_BASE_URL?.trim() || 'https://checkout.dualai.app/paypal',
    paddleCheckoutBaseUrl:
      process.env.PADDLE_CHECKOUT_BASE_URL?.trim() || 'https://dualai.universalaisync.com/checkout',
    paddleApiKey: normalizeSecret(process.env.PADDLE_API_KEY),
    paddleEnvironment:
      process.env.PADDLE_ENV?.trim() === 'sandbox' ||
      process.env.NEXT_PUBLIC_PADDLE_ENV?.trim() === 'sandbox' ||
      process.env.PADDLE_ENVIRONMENT?.trim() === 'sandbox'
        ? 'sandbox'
        : 'production',
    devLocalAuthSecret:
      process.env.DEV_LOCAL_AUTH_SECRET?.trim() || 'dualai_local_dev_hmac_secret_ephemeral',
    quotaMeterIntervalMs: Math.max(
      1000,
      Number(process.env.QUOTA_METER_INTERVAL_MS || 25000) || 25000
    ),
    ...overrides
  }

  if (config.nodeEnv === 'production') {
    if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
      throw new Error(
        '[SECURITY-FATAL] Production Gateway requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
      )
    }
  }

  return config
}
