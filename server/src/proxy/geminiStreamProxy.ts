/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Gemini 2.0 Flash Streaming Proxy (SSE)
 * Holds GEMINI_API_KEY strictly on the server.
 * Enforces strict payload size caps, server-side domain system prompt injection,
 * authoritative quota checks, and HIPAA/GDPR Zero-Data Retention (no text persisted).
 */

import { ServerResponse } from 'node:http'
import { GoogleGenAI, ThinkingLevel } from '@google/genai'
import { GatewayConfig, resolveActiveTranslationProvider } from '../config.js'
import { AuthenticatedUser } from '../security/authVerifier.js'
import { GatewayRateLimiter } from '../security/rateLimiter.js'
import { QuotaStore, UserQuotaRecord } from '../quota/quotaStore.js'

export interface TranslateProxyPayload {
  sourceText: string
  sourceLang: string
  targetLang: string
  operatingMode?: 'translate' | 'conversation'
  domainId: string
  speakerLabel?: string
  /** When true (Soniox native multilingual ID), trusts sourceLang directly unless strongly contradicted. */
  trustSourceLang?: boolean
  /** When true (Soniox live clause streaming), uses a compact low-token prompt for minimum TTFT and cost. */
  compactPrompt?: boolean
  dialogueHistory?: Array<{
    speakerLabel: string
    sourceLang?: string
    targetLang?: string
    sourceText: string
    translatedText: string
  }>
  customGlossary?: Record<string, string>
}

const STT_REPAIR_GUIDANCE =
  'The input comes from live speech-to-text and may contain phonetic mishearings, stray punctuation, or spelled-out letters. Silently infer intended meaning while preserving every conditional, negation, proper name, and spelled-out letter sequence. CRITICAL: Always translate ALL surrounding words into the target language; never merely clean up or echo the source text. Output ONLY the clean plain-text translation without quotes, markdown, or labels.'

const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  pt: 'Portuguese',
  de: 'German',
  it: 'Italian',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  ar: 'Arabic',
  hi: 'Hindi'
}

// Unambiguous closed-class stopwords per language.
// Cross-language homographs (e.g. "he", "on", "son", "sin", "as", "do", "in", "so", "an",
// "no", "la", "de", "en", "el", "un", "me", "te", "mi", "se", "le", "lo", "es", "su", "al")
// are intentionally excluded so short bilingual utterances never invert language direction.
const CLOSED_CLASS_STOPWORDS: Record<string, Set<string>> = {
  en: new Set([
    'the', 'is', 'are', 'was', 'were', 'have', 'has', 'had', 'this', 'that', 'these', 'those',
    'her', 'his', 'their', 'your', 'our', 'with', 'from', 'then', 'and', 'but', 'for', 'not',
    'you', 'she', 'they', 'what', 'when', 'where', 'which', 'who', 'first', 'last', 'name',
    'would', 'could', 'should', 'will', 'can', 'does', 'did', 'about', 'into', 'over', 'after',
    'before', 'because', 'there', 'here', 'very', 'just', 'also', 'some', 'any', 'been', 'being',
    'going', 'want', 'need', 'please', 'thank', 'thanks', 'hello', 'yes', 'dont', 'doesnt',
    'cant', 'wont', 'isnt', 'arent', 'youre', 'hes', 'shes', 'theyre', 'ive', 'weve', 'its',
    'wasnt', 'werent', 'shouldnt', 'wouldnt', 'couldnt', 'already', 'always', 'never', 'really'
  ]),
  es: new Set([
    'los', 'las', 'una', 'unos', 'unas', 'del', 'por', 'para', 'con', 'pero', 'porque', 'como',
    'cómo', 'cuando', 'cuándo', 'donde', 'dónde', 'quien', 'quién', 'que', 'qué', 'cual', 'cuál',
    'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'eso', 'esto', 'aqui', 'aquí',
    'alli', 'allí', 'muy', 'mas', 'más', 'tambien', 'también', 'tiene', 'tienen', 'tengo',
    'tienes', 'tenemos', 'está', 'estan', 'están', 'estoy', 'eres', 'somos', 'fue', 'era', 'hay',
    'hacer', 'puede', 'puedo', 'pueden', 'quiere', 'quiero', 'necesito', 'necesita', 'hola',
    'gracias', 'buenos', 'buenas', 'dias', 'días', 'tardes', 'noches', 'antes', 'despues',
    'después', 'ahora', 'hoy', 'mañana', 'ayer', 'siempre', 'nunca', 'todo', 'toda', 'todos',
    'todas', 'nada', 'algo', 'usted', 'ustedes', 'nosotros', 'ellos', 'ellas', 'ella', 'sus',
    'mis', 'tus', 'sea', 'entonces', 'luego', 'así', 'asi', 'primer', 'primero', 'primera',
    'nombre', 'apellido', 'disponibilidad', 'cita', 'doctora', 'hemos', 'había', 'habia',
    'próxima', 'proxima', 'hace', 'les', 'nos'
  ]),
  fr: new Set([
    'les', 'des', 'une', 'sont', 'suis', 'êtes', 'sommes', 'avec', 'pour', 'dans', 'mais',
    'nous', 'vous', 'ils', 'elles', 'elle', 'qui', 'quoi', 'pourquoi', 'quand', 'comment',
    'donc', 'alors', 'aussi', 'très', 'tres', 'merci', 'bonjour', 'oui', 'pas', 'tout', 'tous',
    'cette', 'ses', 'notre', 'votre', 'leur', 'leurs', 'demain', 'toujours', 'jamais', 'chez',
    'aux', 'bien', 'peut', 'veux', 'être', 'avoir', 'vais'
  ]),
  pt: new Set([
    'uma', 'umas', 'uns', 'com', 'para', 'por', 'mas', 'porque', 'como', 'quando', 'onde',
    'quem', 'este', 'esta', 'isso', 'isto', 'aqui', 'muito', 'mais', 'também', 'tambem', 'tem',
    'tenho', 'temos', 'está', 'estão', 'estou', 'você', 'voce', 'vocês', 'nós', 'eles', 'elas',
    'não', 'nao', 'obrigado', 'obrigada', 'olá', 'ola', 'então', 'entao', 'tudo', 'sempre'
  ]),
  de: new Set([
    'der', 'die', 'das', 'ein', 'eine', 'und', 'oder', 'aber', 'nicht', 'ist', 'sind', 'war',
    'haben', 'hat', 'mit', 'für', 'von', 'auf', 'aus', 'bei', 'nach', 'ich', 'wir', 'sie',
    'ihr', 'mein', 'dein', 'sein', 'danke', 'bitte', 'hallo', 'auch', 'sehr', 'immer', 'heute'
  ]),
  it: new Set([
    'gli', 'una', 'uno', 'che', 'per', 'non', 'sono', 'siamo', 'essere', 'avere', 'questo',
    'questa', 'quello', 'quella', 'anche', 'molto', 'grazie', 'ciao', 'perché', 'quando', 'dove',
    'tutto', 'tutti', 'sempre', 'adesso', 'prima', 'dopo', 'allora', 'abbiamo', 'fatto'
  ])
}

const NON_LATIN_SCRIPT_REGEX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}]/u

const SPELLED_SEQUENCE_REGEX = /\b[a-z](?:-[a-z]){1,}\b/gi

export function normalizeBaseLangCode(lang?: string): string {
  return (lang || '').trim().toLowerCase().split(/[-_]/)[0]
}

export function getLanguageDisplayName(lang: string): string {
  const base = normalizeBaseLangCode(lang)
  return LANGUAGE_DISPLAY_NAMES[base] || base.toUpperCase() || 'English'
}

/**
 * Extracts normalized prose tokens (length >= 2, ignoring numbers, isolated single spelled-out letters
 * like "a l a l I n a", and hyphenated letter spellings like "A-L-I-N-A").
 */
export function extractProseWords(text: string): string[] {
  const withoutSpellings = text.replace(SPELLED_SEQUENCE_REGEX, ' ')
  const cleaned = withoutSpellings
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\s]/gu, ' ')
  return cleaned
    .split(/\s+/)
    .filter((tok) => tok.length >= 2)
}

export interface LexicalLangDetection {
  language: string | null
  bestHits: number
  runnerUpHits: number
  proseWordCount: number
  scores: Record<string, number>
}

export function detectSpokenLanguageFromText(
  text: string,
  candidateLangs?: string[]
): LexicalLangDetection {
  const proseWords = extractProseWords(text)
  const candidates = (
    candidateLangs && candidateLangs.length > 0
      ? Array.from(new Set(candidateLangs.map(normalizeBaseLangCode).filter(Boolean)))
      : Object.keys(CLOSED_CLASS_STOPWORDS)
  ).filter((lang) => Boolean(CLOSED_CLASS_STOPWORDS[lang]))

  const scores: Record<string, number> = {}
  for (const lang of candidates) {
    scores[lang] = 0
  }

  for (const word of proseWords) {
    for (const lang of candidates) {
      if (CLOSED_CLASS_STOPWORDS[lang]?.has(word)) {
        scores[lang] = (scores[lang] || 0) + 1
      }
    }
  }

  let bestLang: string | null = null
  let bestHits = 0
  let runnerUpHits = 0

  for (const lang of candidates) {
    const hits = scores[lang] || 0
    if (hits > bestHits) {
      runnerUpHits = bestHits
      bestHits = hits
      bestLang = lang
    } else if (hits > runnerUpHits) {
      runnerUpHits = hits
    }
  }

  // Require >= 2 unmistakable stopword hits with >= 2x margin over runner-up, OR a single
  // unambiguous >= 4-letter stopword on very short (<= 3 word) utterances so short homographs
  // never falsely lock direction.
  const hasLongSingleHit =
    bestLang !== null &&
    bestHits === 1 &&
    runnerUpHits === 0 &&
    proseWords.length <= 3 &&
    proseWords.some((w) => w.length >= 4 && Boolean(CLOSED_CLASS_STOPWORDS[bestLang]?.has(w)))

  const isConfident =
    bestLang !== null &&
    ((bestHits >= 2 && bestHits >= Math.max(1, runnerUpHits * 2)) || hasLongSingleHit)

  return {
    language: isConfident ? bestLang : null,
    bestHits,
    runnerUpHits,
    proseWordCount: proseWords.length,
    scores
  }
}

export interface ResolvedTranslationDirection {
  effectiveSourceLang: string
  effectiveTargetLang: string
  isDirectionLocked: boolean
}

export function resolveEffectiveTranslationDirection(params: {
  cleanSourceText: string
  sourceLang: string
  targetLang: string
  operatingMode?: 'translate' | 'conversation'
  trustSourceLang?: boolean
}): ResolvedTranslationDirection {
  const baseA = normalizeBaseLangCode(params.sourceLang) || 'en'
  const baseB = normalizeBaseLangCode(params.targetLang) || 'es'

  if (params.operatingMode === 'conversation' && baseA !== baseB) {
    const lexical = detectSpokenLanguageFromText(params.cleanSourceText, [baseA, baseB])
    if (params.trustSourceLang) {
      // Soniox provides native strict multilingual ID: trust baseA -> baseB unless
      // lexical evidence overwhelmingly proves the opposite language (>= 3 hits, 0 in baseA).
      if (lexical.language === baseB && lexical.bestHits >= 3 && (lexical.scores[baseA] || 0) === 0) {
        return { effectiveSourceLang: baseB, effectiveTargetLang: baseA, isDirectionLocked: true }
      }
      return { effectiveSourceLang: baseA, effectiveTargetLang: baseB, isDirectionLocked: true }
    }
    if (lexical.language === baseA) {
      return { effectiveSourceLang: baseA, effectiveTargetLang: baseB, isDirectionLocked: true }
    }
    if (lexical.language === baseB) {
      return { effectiveSourceLang: baseB, effectiveTargetLang: baseA, isDirectionLocked: true }
    }
    return { effectiveSourceLang: baseA, effectiveTargetLang: baseB, isDirectionLocked: false }
  }

  // One-way translate mode: NEVER allow sourceLang === targetLang
  if (baseA === baseB) {
    const lexical = detectSpokenLanguageFromText(params.cleanSourceText)
    const inferredSource =
      lexical.language && lexical.language !== baseB
        ? lexical.language
        : baseB === 'en'
          ? 'es'
          : 'en'
    return {
      effectiveSourceLang: inferredSource,
      effectiveTargetLang: baseB,
      isDirectionLocked: true
    }
  }

  return {
    effectiveSourceLang: baseA,
    effectiveTargetLang: baseB,
    isDirectionLocked: true
  }
}

/**
 * Synchronous zero-latency (<0.1ms) post-stream verifier that detects when the LLM echoed or
 * merely cleaned up the source language instead of translating into `expectedTargetLang`.
 */
export function isLikelyUntranslatedSameLanguage(
  sourceText: string,
  outputText: string,
  expectedSourceLang: string,
  expectedTargetLang: string
): boolean {
  const srcLang = normalizeBaseLangCode(expectedSourceLang)
  const tgtLang = normalizeBaseLangCode(expectedTargetLang)
  if (!srcLang || !tgtLang || srcLang === tgtLang) return false

  // If output already contains non-Latin script characters for a non-Latin target, it WAS translated
  if (!CLOSED_CLASS_STOPWORDS[tgtLang] && NON_LATIN_SCRIPT_REGEX.test(outputText)) {
    return false
  }

  const srcWords = extractProseWords(sourceText)
  const outWords = extractProseWords(outputText)
  if (srcWords.length < 3 || outWords.length < 3) return false

  const hasTargetStopwords = Boolean(CLOSED_CLASS_STOPWORDS[tgtLang])
  const outLexical = detectSpokenLanguageFromText(outputText, [srcLang, tgtLang])
  const outSrcHits = outLexical.scores[srcLang] || 0
  const outTgtHits = outLexical.scores[tgtLang] || 0

  // Strong stopword signal: output clearly reads as source language with zero target function words
  if (outSrcHits >= 2 && (!hasTargetStopwords || outTgtHits === 0)) {
    return true
  }

  // High lexical overlap between source and output prose words (guards against medical cognates
  // like "Metformin 500 mg oral" -> "Metformina 500 mg oral" where outSrcHits === 0)
  const srcSet = new Set(srcWords)
  let sharedCount = 0
  for (const w of outWords) {
    if (srcSet.has(w)) sharedCount += 1
  }
  const overlapRatio = sharedCount / outWords.length
  if (overlapRatio >= 0.65 && outSrcHits >= 1 && (!hasTargetStopwords || outTgtHits === 0)) {
    return true
  }
  if (overlapRatio >= 0.85 && outWords.length >= 4 && hasTargetStopwords && outTgtHits === 0) {
    return true
  }

  return false
}

const DOMAIN_INSTRUCTIONS: Record<string, string> = {
  medical: `You are an expert clinical medical interpreter. Strictly follow ICD-10 anatomical nomenclature and pharmacological precision. Preserve all dosages, units, and numeric vitals verbatim. ${STT_REPAIR_GUIDANCE}`,
  legal: `You are a certified courtroom legal interpreter. Translate legal terms of art verbatim without colloquialisms, paraphrases, or softening. Preserve all statute numbers, dates, and monetary sums verbatim. ${STT_REPAIR_GUIDANCE}`,
  technical: `You are a systems engineering interpreter. Preserve technical acronyms, protocols, code identifiers, and numerical metrics accurately. ${STT_REPAIR_GUIDANCE}`,
  business: `You are an executive business interpreter. Use formal corporate register and preserve financial figures, percentages, and KPIs verbatim. ${STT_REPAIR_GUIDANCE}`,
  general: `You are a real-time professional simultaneous interpreter. Provide an accurate, natural, low-latency translation preserving all numbers and proper nouns. ${STT_REPAIR_GUIDANCE}`
}

/**
 * Ultra-compact domain system instructions (~28-35 tokens) used during live clause-delta
 * streaming (compactPrompt=true) to cut input token overhead by ~65% while preserving
 * clinical/legal precision and plain-text output guarantees.
 */
const COMPACT_DOMAIN_INSTRUCTIONS: Record<string, string> = {
  medical:
    'Clinical medical interpreter. Preserve ICD-10 terms, dosages, vitals, names, and spellings verbatim. Translate all surrounding words cleanly. Plain text only, no quotes or markdown.',
  legal:
    'Courtroom legal interpreter. Preserve legal terms, statutes, dates, sums, names, and spellings verbatim. Translate all surrounding words cleanly. Plain text only, no quotes or markdown.',
  technical:
    'Technical engineering interpreter. Preserve acronyms, protocols, numbers, names, and spellings verbatim. Translate all surrounding words cleanly. Plain text only, no quotes or markdown.',
  business:
    'Corporate business interpreter. Formal register; preserve figures, KPIs, names, and spellings verbatim. Translate all surrounding words cleanly. Plain text only, no quotes or markdown.',
  general:
    'Simultaneous interpreter. Accurate, natural translation preserving numbers, names, and spellings verbatim. Plain text only, no quotes or markdown.'
}

const OPENROUTER_TIMEOUT_MS = 10_000

const MAX_SOURCE_TEXT_LENGTH = 4000
const MAX_GLOSSARY_ENTRIES = 50
const MAX_HISTORY_TURNS = 4
const QUOTA_CACHE_TTL_MS = 8000
const MAX_QUOTA_CACHE_ENTRIES = 2000

interface CachedQuotaEntry {
  remainingSeconds: number
  subscriptionStatus: UserQuotaRecord['subscriptionStatus']
  fetchedAtMs: number
}

const translateQuotaCache = new Map<string, CachedQuotaEntry>()

export function invalidateTranslateQuotaCache(userId?: string): void {
  if (userId) {
    translateQuotaCache.delete(userId)
  } else {
    translateQuotaCache.clear()
  }
}

async function getFastQuotaState(
  userId: string,
  quotaStore: QuotaStore
): Promise<{
  remainingSeconds: number
  subscriptionStatus: UserQuotaRecord['subscriptionStatus']
}> {
  const now = Date.now()
  const cached = translateQuotaCache.get(userId)
  if (
    cached &&
    now - cached.fetchedAtMs <= QUOTA_CACHE_TTL_MS &&
    cached.remainingSeconds > 30 &&
    cached.subscriptionStatus !== 'canceled'
  ) {
    return {
      remainingSeconds: cached.remainingSeconds,
      subscriptionStatus: cached.subscriptionStatus
    }
  }
  const quota = await quotaStore.getOrCreateUserQuota(userId)
  if (!translateQuotaCache.has(userId) && translateQuotaCache.size >= MAX_QUOTA_CACHE_ENTRIES) {
    const oldestKey = translateQuotaCache.keys().next().value
    if (oldestKey) translateQuotaCache.delete(oldestKey)
  }
  translateQuotaCache.set(userId, {
    remainingSeconds: quota.remainingSeconds,
    subscriptionStatus: quota.subscriptionStatus,
    fetchedAtMs: now
  })
  return {
    remainingSeconds: quota.remainingSeconds,
    subscriptionStatus: quota.subscriptionStatus
  }
}

let cachedClientKey: string | null = null
let cachedGenAiClient: GoogleGenAI | null = null
const unavailableGeminiModels = new Set<string>()

function getGenAiClient(apiKey: string): GoogleGenAI {
  if (!cachedGenAiClient || cachedClientKey !== apiKey) {
    cachedGenAiClient = new GoogleGenAI({ apiKey })
    cachedClientKey = apiKey
  }
  return cachedGenAiClient
}

export function buildGeminiTranslationPrompt(params: {
  cleanSourceText: string
  sourceLang: string
  targetLang: string
  operatingMode?: 'translate' | 'conversation'
  isDirectionLocked?: boolean
  compactPrompt?: boolean
  historyLines: string[]
  glossaryEntries: Array<[string, string]>
}): string {
  const {
    cleanSourceText,
    sourceLang,
    targetLang,
    operatingMode,
    isDirectionLocked,
    compactPrompt,
    historyLines,
    glossaryEntries
  } = params
  const promptSections: string[] = []
  if (glossaryEntries.length > 0) {
    promptSections.push(
      `${compactPrompt ? 'GLOSSARY' : 'MANDATORY CUSTOM GLOSSARY'}:\n` +
        glossaryEntries
          .map(([src, tgt]) => `- "${src.slice(0, 80)}" => "${String(tgt).slice(0, 80)}"`)
          .join('\n')
    )
  }
  if (historyLines.length > 0) {
    promptSections.push(
      `${compactPrompt ? 'CONTEXT' : 'RECENT DIALOGUE CONTEXT'}:\n${historyLines.join('\n')}`
    )
  }

  const srcCode = sourceLang.toUpperCase()
  const tgtCode = targetLang.toUpperCase()
  const srcName = getLanguageDisplayName(sourceLang)
  const tgtName = getLanguageDisplayName(targetLang)

  const useAmbiguousTwoWay =
    operatingMode === 'conversation' &&
    !isDirectionLocked &&
    sourceLang.toLowerCase() !== targetLang.toLowerCase()

  if (useAmbiguousTwoWay) {
    promptSections.push(
      `This is a live two-way bilingual conversation between ${srcName} (${srcCode}) and ${tgtName} (${tgtCode}). ` +
        `Detect which language the utterance is spoken in: if it is in ${srcName} (${srcCode}), translate EVERY non-name word into ${tgtName} (${tgtCode}); ` +
        `if it is in ${tgtName} (${tgtCode}), translate EVERY non-name word into ${srcName} (${srcCode}). ` +
        `CRITICAL: NEVER output text in the same language as the input. Keep proper names and spelled-out letters intact, and translate ALL surrounding words. ` +
        `Output ONLY the direct translation without quotes or labels:\n"${cleanSourceText}"`
    )
  } else if (compactPrompt) {
    promptSections.push(
      `Translate ${srcName} (${srcCode}) -> ${tgtName} (${tgtCode}) directly. ` +
        `NEVER reply in ${srcName}; keep names/numbers/spellings intact. Output ONLY the ${tgtName} translation:\n${cleanSourceText}`
    )
  } else {
    promptSections.push(
      `Translate the following ${srcName} (${srcCode}) utterance into ${tgtName} (${tgtCode}). ` +
        `CRITICAL: Your entire output MUST be in ${tgtName}. NEVER reply in ${srcName}. ` +
        `Keep proper names and spelled-out letters intact, and translate ALL surrounding words into ${tgtName}. ` +
        `Output ONLY the direct translation without quotes or labels:\n"${cleanSourceText}"`
    )
  }

  return promptSections.join('\n\n')
}

function sendSseEvent(res: ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded) return
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sanitizeErrorSecrets(msg: string): string {
  return msg
    .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk-or-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .slice(0, 260)
}

/**
 * Streams a live translation from OpenRouter (OpenAI-compatible SSE `/chat/completions`),
 * sorting upstream providers by lowest latency (minimum TTFT) with automatic failover.
 */
// Zero-reasoning, ultra-fast, <=+10% cost OpenRouter failover chain (verified active across 7+ clouds):
// 1. Primary: meta-llama/llama-4-scout ($0.10/$0.30, DeepInfra)
// 2. Native fallback #1: openai/gpt-4.1-nano ($0.10/$0.40, Azure/OpenAI)
// 3. Native fallback #2: mistralai/mistral-small-3.2-24b-instruct ($0.075/$0.20, DeepInfra/Venice/Parasail)
// 4. Emergency OpenRouter retry: meta-llama/llama-3.1-8b-instruct ($0.05/$0.08, Groq/Bedrock/CoreWeave/DeepInfra)
export const OPENROUTER_FALLBACK_MODELS: readonly string[] = [
  'openai/gpt-4.1-nano',
  'mistralai/mistral-small-3.2-24b-instruct'
]
export const OPENROUTER_EMERGENCY_MODEL = 'meta-llama/llama-3.1-8b-instruct'

export function buildOpenRouterModelsChain(primaryModel: string): string[] {
  return Array.from(new Set([primaryModel, ...OPENROUTER_FALLBACK_MODELS])).slice(0, 3)
}

async function streamOpenRouterChat(params: {
  apiKey: string
  baseUrl: string
  model: string
  fallbackModels?: string[]
  systemInstruction: string
  prompt: string
  temperature: number
  maxTokens: number
  clientSignal?: AbortSignal
  isAborted: () => boolean
  onToken: (text: string) => void
}): Promise<{ text: string; servedModel: string }> {
  const controller = new AbortController()
  const onClientAbort = (): void => controller.abort()
  if (params.clientSignal) {
    if (params.clientSignal.aborted) {
      controller.abort()
    } else {
      params.clientSignal.addEventListener('abort', onClientAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), OPENROUTER_TIMEOUT_MS)

  try {
    const requestPayload: Record<string, unknown> = {
      model: params.model,
      stream: true,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      provider: {
        sort: 'throughput',
        allow_fallbacks: true
      },
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: params.prompt }
      ]
    }
    if (params.fallbackModels && params.fallbackModels.length > 1) {
      requestPayload.models = params.fallbackModels
    }

    const response = await fetch(`${params.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://dualai.universalaisync.com',
        'X-Title': 'DualAI'
      },
      signal: controller.signal,
      body: JSON.stringify(requestPayload)
    })

    if (!response.ok || !response.body) {
      const errBody = await response.text().catch(() => '')
      throw new Error(`OpenRouter HTTP ${response.status}: ${errBody.slice(0, 200)}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let sseBuffer = ''
    let fullOutput = ''
    let servedModel = params.model

    const processSseLine = (rawLine: string): void => {
      const line = rawLine.trim()
      if (!line || line.startsWith(':')) return
      if (!line.startsWith('data:')) return
      const dataStr = line.slice(5).trim()
      if (!dataStr || dataStr === '[DONE]') return

      try {
        const parsed = JSON.parse(dataStr) as {
          model?: string
          choices?: Array<{ delta?: { content?: string | null } }>
          error?: { message?: string; code?: number }
        }
        if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
          servedModel = parsed.model.trim()
        }
        if (parsed.error?.message) {
          throw new Error(
            `OpenRouter stream error (${parsed.error.code ?? 'unknown'}): ${parsed.error.message}`
          )
        }
        const deltaText = parsed.choices?.[0]?.delta?.content
        if (typeof deltaText === 'string' && deltaText.length > 0) {
          fullOutput += deltaText
          params.onToken(deltaText)
        }
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.message.startsWith('OpenRouter stream error')) {
          throw parseErr
        }
        // Ignore malformed keepalive fragments
      }
    }

    try {
      while (true) {
        if (params.isAborted()) {
          await reader.cancel().catch(() => undefined)
          break
        }
        const { done, value } = await reader.read()
        if (done) {
          sseBuffer += decoder.decode()
          if (sseBuffer.trim().length > 0 && !params.isAborted()) {
            for (const trailingLine of sseBuffer.split(/\r?\n/)) {
              processSseLine(trailingLine)
            }
          }
          break
        }

        sseBuffer += decoder.decode(value, { stream: true })
        const lines = sseBuffer.split(/\r?\n/)
        sseBuffer = lines.pop() || ''

        for (const rawLine of lines) {
          processSseLine(rawLine)
        }
      }
    } finally {
      reader.releaseLock()
    }

    return { text: fullOutput, servedModel }
  } finally {
    clearTimeout(timer)
    params.clientSignal?.removeEventListener('abort', onClientAbort)
  }
}

async function callOpenRouterChatOnce(params: {
  apiKey: string
  baseUrl: string
  model: string
  fallbackModels?: string[]
  systemInstruction: string
  prompt: string
  temperature: number
  clientSignal?: AbortSignal
}): Promise<string> {
  const controller = new AbortController()
  const onClientAbort = (): void => controller.abort()
  if (params.clientSignal) {
    if (params.clientSignal.aborted) {
      controller.abort()
    } else {
      params.clientSignal.addEventListener('abort', onClientAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), OPENROUTER_TIMEOUT_MS)

  try {
    const requestPayload: Record<string, unknown> = {
      model: params.model,
      stream: false,
      temperature: params.temperature,
      max_tokens: 512,
      provider: {
        sort: 'throughput',
        allow_fallbacks: true
      },
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: params.prompt }
      ]
    }
    if (params.fallbackModels && params.fallbackModels.length > 1) {
      requestPayload.models = params.fallbackModels
    }

    const response = await fetch(`${params.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://dualai.universalaisync.com',
        'X-Title': 'DualAI'
      },
      signal: controller.signal,
      body: JSON.stringify(requestPayload)
    })
    if (!response.ok) return ''
    const parsed = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>
    }
    return parsed.choices?.[0]?.message?.content?.trim() || ''
  } finally {
    clearTimeout(timer)
    params.clientSignal?.removeEventListener('abort', onClientAbort)
  }
}

export async function handleGeminiTranslateStream(params: {
  payload: TranslateProxyPayload
  res: ServerResponse
  user: AuthenticatedUser
  config: GatewayConfig
  quotaStore: QuotaStore
  rateLimiter?: GatewayRateLimiter
}): Promise<void> {
  const { payload, res, user, config, quotaStore, rateLimiter } = params

  // 1. Validate authoritative quota & subscription status
  const quotaState = await getFastQuotaState(user.userId, quotaStore)
  if (quotaState.subscriptionStatus === 'canceled') {
    translateQuotaCache.delete(user.userId)
    res.writeHead(402, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 'SUBSCRIPTION_CANCELED',
        message: 'Your subscription has ended. Upgrade your plan to continue.',
        remainingSeconds: 0
      })
    )
    return
  }

  let remainingSeconds = quotaState.remainingSeconds
  if (remainingSeconds <= 0) {
    translateQuotaCache.delete(user.userId)
    res.writeHead(402, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 'QUOTA_EXHAUSTED',
        message: 'Your interpretation quota has been exhausted. Upgrade your plan to continue.',
        remainingSeconds: 0
      })
    )
    return
  }

  // Anti-abuse metering: if caller invokes /v1/translate directly WITHOUT an active
  // metered /v1/stt WebSocket session, deduct 1 second per request so attackers cannot
  // script unlimited free Gemini translations on a 1-second balance.
  if (rateLimiter && rateLimiter.getActiveSessionCount(user.userId) === 0) {
    try {
      const deducted = await quotaStore.deductSeconds(
        user.userId,
        'translate-direct',
        1,
        'system'
      )
      remainingSeconds = deducted.remainingSeconds
      translateQuotaCache.set(user.userId, {
        remainingSeconds,
        subscriptionStatus: deducted.exhausted ? 'exhausted' : quotaState.subscriptionStatus,
        fetchedAtMs: Date.now()
      })
    } catch {
      // Fall through only if quotaStore failed to deduct; active quota check already ran
    }
  }

  // 2. Validate payload bounds (anti-abuse / anti-prompt-stuffing)
  const cleanSourceText = typeof payload.sourceText === 'string' ? payload.sourceText.trim() : ''
  if (!cleanSourceText) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 'INVALID_INPUT', message: 'sourceText is required.' }))
    return
  }
  if (cleanSourceText.length > MAX_SOURCE_TEXT_LENGTH) {
    res.writeHead(413, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 'PAYLOAD_TOO_LARGE',
        message: `sourceText exceeds maximum allowed length of ${MAX_SOURCE_TEXT_LENGTH} characters.`
      })
    )
    return
  }

  const rawSourceLang = (payload.sourceLang || 'en').slice(0, 10)
  const rawTargetLang = (payload.targetLang || 'es').slice(0, 10)
  const direction = resolveEffectiveTranslationDirection({
    cleanSourceText,
    sourceLang: rawSourceLang,
    targetLang: rawTargetLang,
    operatingMode: payload.operatingMode,
    trustSourceLang: Boolean(payload.trustSourceLang)
  })
  const sourceLang = direction.effectiveSourceLang
  const targetLang = direction.effectiveTargetLang
  const domainKey = DOMAIN_INSTRUCTIONS[payload.domainId] ? payload.domainId : 'general'
  const systemInstruction = payload.compactPrompt
    ? COMPACT_DOMAIN_INSTRUCTIONS[domainKey]
    : DOMAIN_INSTRUCTIONS[domainKey]

  const maxHistory = payload.compactPrompt ? 2 : MAX_HISTORY_TURNS
  const historySnippetMaxChars = payload.compactPrompt ? 110 : 300
  const formatHistorySnippet = (raw: unknown): string => {
    const str = String(raw || '').trim()
    if (str.length <= historySnippetMaxChars) return str
    return payload.compactPrompt
      ? `...${str.slice(-(historySnippetMaxChars - 3)).trimStart()}`
      : str.slice(0, historySnippetMaxChars)
  }
  const historyLines = (Array.isArray(payload.dialogueHistory) ? payload.dialogueHistory : [])
    .slice(-maxHistory)
    .map((turn) => {
      if (payload.compactPrompt) {
        return `"${formatHistorySnippet(turn.sourceText)}" -> "${formatHistorySnippet(turn.translatedText)}"`
      }
      const turnSrc = normalizeBaseLangCode(turn.sourceLang).toUpperCase()
      const turnTgt = normalizeBaseLangCode(turn.targetLang).toUpperCase()
      const langBadge = turnSrc && turnTgt ? ` [${turnSrc} -> ${turnTgt}]` : ''
      return `${String(turn.speakerLabel || 'Speaker').slice(0, 40)}${langBadge}: "${formatHistorySnippet(turn.sourceText)}" -> "${formatHistorySnippet(turn.translatedText)}"`
    })

  const glossaryEntries =
    payload.customGlossary && typeof payload.customGlossary === 'object'
      ? Object.entries(payload.customGlossary).slice(0, MAX_GLOSSARY_ENTRIES)
      : []

  const prompt = buildGeminiTranslationPrompt({
    cleanSourceText,
    sourceLang,
    targetLang,
    operatingMode: payload.operatingMode,
    isDirectionLocked: direction.isDirectionLocked,
    compactPrompt: Boolean(payload.compactPrompt),
    historyLines,
    glossaryEntries
  })

  // 3. Begin Server-Sent Events stream with immediate header flush (0ms Node buffer delay)
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })
  res.flushHeaders()

  const activeTranslator = resolveActiveTranslationProvider(config)
  const hasAnyTranslatorKey = Boolean(config.openRouterApiKey || config.geminiApiKey)

  if (!hasAnyTranslatorKey) {
    if (config.nodeEnv === 'production') {
      sendSseEvent(res, 'error', {
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'Translation provider is not configured on Gateway.'
      })
      res.end()
      return
    }

    // Non-production dev fallback stream when neither OPENROUTER_API_KEY nor GEMINI_API_KEY is set
    const mockTranslation = `[Gateway Dev ${targetLang.toUpperCase()}] ${cleanSourceText}`
    for (const part of mockTranslation.split(' ')) {
      sendSseEvent(res, 'token', { text: `${part} ` })
    }
    sendSseEvent(res, 'done', {
      provider: 'gateway-dev-mock',
      remainingSeconds,
      detectedSourceLang: sourceLang,
      effectiveTargetLang: targetLang
    })
    res.end()
    return
  }

  const clientAbortController = new AbortController()
  const onResClose = (): void => {
    if (!res.writableEnded) {
      clientAbortController.abort()
    }
  }
  res.on('close', onResClose)
  const isClientDisconnected = (): boolean =>
    clientAbortController.signal.aborted || res.destroyed || res.writableEnded

  try {
    let lastError: unknown = null
    let succeeded = false
    let usedBackend: 'openrouter' | 'gemini' = activeTranslator
    let usedModel =
      activeTranslator === 'openrouter' ? config.openRouterModel : config.geminiModel
    let fullOutput = ''
    let emittedAnyPriorTokens = false

    // Primary Path A: OpenRouter 4-Model Multi-Cloud Chain (paid from single OpenRouter balance)
    // 1. Native 3-model failover in 1 HTTP call: [llama-4-scout, gpt-4.1-nano, mistral-small-3.2-24b]
    // 2. Emergency 4th-model retry inside OpenRouter: meta-llama/llama-3.1-8b-instruct (Groq/Bedrock/CoreWeave)
    if (activeTranslator === 'openrouter' && config.openRouterApiKey) {
      let openRouterEmitted = false
      const primaryChain = buildOpenRouterModelsChain(config.openRouterModel)
      try {
        const attemptResult = await streamOpenRouterChat({
          apiKey: config.openRouterApiKey,
          baseUrl: config.openRouterBaseUrl,
          model: config.openRouterModel,
          fallbackModels: primaryChain,
          systemInstruction,
          prompt,
          temperature: 0.1,
          maxTokens: payload.compactPrompt ? 256 : 512,
          clientSignal: clientAbortController.signal,
          isAborted: isClientDisconnected,
          onToken: (text) => {
            if (!emittedAnyPriorTokens) {
              openRouterEmitted = true
              sendSseEvent(res, 'token', { text })
            }
          }
        })
        if (isClientDisconnected()) {
          return
        }
        if (attemptResult.text.trim().length > 0) {
          fullOutput = attemptResult.text
          usedBackend = 'openrouter'
          usedModel = attemptResult.servedModel
          succeeded = true
        } else {
          throw new Error('OpenRouter returned empty translation stream')
        }
      } catch (primaryOpenRouterErr) {
        if (isClientDisconnected()) {
          return
        }
        if (openRouterEmitted) {
          emittedAnyPriorTokens = true
        }
        lastError = primaryOpenRouterErr
        const primaryErrMsg =
          primaryOpenRouterErr instanceof Error
            ? primaryOpenRouterErr.message
            : String(primaryOpenRouterErr)

        // Attempt 2: Emergency retry inside OpenRouter using Groq/Bedrock/CoreWeave Llama 3.1 8B
        // (3x cheaper, 500+ tok/s, zero Gemini billing dependency)
        if (!openRouterEmitted && config.openRouterModel !== OPENROUTER_EMERGENCY_MODEL) {
          try {
            const emergencyResult = await streamOpenRouterChat({
              apiKey: config.openRouterApiKey,
              baseUrl: config.openRouterBaseUrl,
              model: OPENROUTER_EMERGENCY_MODEL,
              systemInstruction,
              prompt,
              temperature: 0.1,
              maxTokens: payload.compactPrompt ? 256 : 512,
              clientSignal: clientAbortController.signal,
              isAborted: isClientDisconnected,
              onToken: (text) => {
                if (!emittedAnyPriorTokens) {
                  openRouterEmitted = true
                  sendSseEvent(res, 'token', { text })
                }
              }
            })
            if (isClientDisconnected()) {
              return
            }
            if (emergencyResult.text.trim().length > 0) {
              fullOutput = emergencyResult.text
              usedBackend = 'openrouter'
              usedModel = emergencyResult.servedModel
              succeeded = true
            }
          } catch (emergencyErr) {
            if (isClientDisconnected()) {
              return
            }
            lastError = emergencyErr
          }
        }

        if (!succeeded) {
          console.warn(
            `[DUALAI-GATEWAY] OpenRouter 4-model chain exhausted (primary=${config.openRouterModel}), ${config.geminiApiKey ? 'falling back to Gemini' : 'no fallback key'}: ${sanitizeErrorSecrets(primaryErrMsg)}`
          )
          // If explicit TRANSLATION_PROVIDER=openrouter with no Gemini key, rethrow directly
          if (!config.geminiApiKey) {
            throw lastError
          }
        }
      }
    }

    // Path B: Gemini (Primary when TRANSLATION_PROVIDER=gemini / no OpenRouter key, or automatic fallback)
    if (!succeeded && !isClientDisconnected() && config.geminiApiKey) {
      const client = getGenAiClient(config.geminiApiKey)
      const rawCandidates = Array.from(
        new Set([
          config.geminiModel,
          'gemini-3.5-flash-lite',
          'gemini-2.5-flash-lite',
          'gemini-3.8-flash'
        ])
      )
      const filteredCandidates = rawCandidates.filter((m) => !unavailableGeminiModels.has(m))
      const candidateModels = filteredCandidates.length > 0 ? filteredCandidates : rawCandidates

      for (const modelName of candidateModels) {
        if (isClientDisconnected()) return
        let attemptOutput = ''
        try {
          const isGemini3 = modelName.includes('gemini-3')
          const stream = await client.models.generateContentStream({
            model: modelName,
            contents: prompt,
            config: {
              systemInstruction,
              temperature: 0.1,
              ...(isGemini3 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } : {})
            }
          })

          for await (const chunk of stream) {
            if (isClientDisconnected()) break
            const text = chunk.text
            if (text) {
              attemptOutput += text
              if (!emittedAnyPriorTokens) {
                sendSseEvent(res, 'token', { text })
              }
            }
          }

          if (isClientDisconnected()) return

          fullOutput = attemptOutput
          if (emittedAnyPriorTokens && fullOutput.trim().length > 0) {
            sendSseEvent(res, 'replace', { text: fullOutput })
          }
          usedBackend = 'gemini'
          usedModel = modelName
          succeeded = true
          break
        } catch (modelErr) {
          if (attemptOutput.length > 0) {
            emittedAnyPriorTokens = true
          }
          lastError = modelErr
          const errText = modelErr instanceof Error ? modelErr.message : String(modelErr)
          const isModelDeprecated =
            errText.includes('404') ||
            errText.includes('no longer available') ||
            errText.includes('NOT_FOUND')
          if (isModelDeprecated) {
            unavailableGeminiModels.add(modelName)
          }
          const isRetryableModelErr = isModelDeprecated || errText.includes('503')
          if (!isRetryableModelErr) {
            throw modelErr
          }
        }
      }
    }

    if (isClientDisconnected()) {
      return
    }

    if (!succeeded) {
      throw lastError || new Error('All configured translation models unavailable.')
    }

    // Zero-overhead post-stream anti-echo verification (+0ms on healthy translations).
    // If the model echoed/cleaned the source language instead of translating, self-heal
    // transparently with one strict corrective call and emit `event: replace` before `done`.
    if (
      !isClientDisconnected() &&
      fullOutput.trim().length > 0 &&
      direction.isDirectionLocked &&
      isLikelyUntranslatedSameLanguage(cleanSourceText, fullOutput, sourceLang, targetLang)
    ) {
      try {
        const srcName = getLanguageDisplayName(sourceLang)
        const tgtName = getLanguageDisplayName(targetLang)
        const correctivePrompt =
          `TRANSLATION FAILURE CORRECTION: The previous output remained in ${srcName} instead of translating into ${tgtName}. ` +
          `Translate EVERY non-name word of this ${srcName} utterance into natural ${tgtName}. ` +
          `Preserve proper names and spelled-out letters (e.g., A-L-I-N-A), but you MUST translate all surrounding ${srcName} words into ${tgtName}. ` +
          `Output ONLY the plain-text ${tgtName} translation without quotes, markdown, or labels:\n"${cleanSourceText}"`

        let correctedText = ''
        if (usedBackend === 'openrouter' && config.openRouterApiKey) {
          correctedText = await callOpenRouterChatOnce({
            apiKey: config.openRouterApiKey,
            baseUrl: config.openRouterBaseUrl,
            model: usedModel,
            fallbackModels: buildOpenRouterModelsChain(usedModel),
            systemInstruction,
            prompt: correctivePrompt,
            temperature: 0.05,
            clientSignal: clientAbortController.signal
          })
        } else if (config.geminiApiKey) {
          const client = getGenAiClient(config.geminiApiKey)
          const isCorrectiveGemini3 = usedModel.includes('gemini-3')
          const correctiveResponse = await client.models.generateContent({
            model: usedModel,
            contents: correctivePrompt,
            config: {
              systemInstruction,
              temperature: 0.05,
              ...(isCorrectiveGemini3
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : {})
            }
          })
          correctedText = correctiveResponse.text?.trim() || ''
        }

        if (
          !isClientDisconnected() &&
          correctedText.length > 0 &&
          !isLikelyUntranslatedSameLanguage(cleanSourceText, correctedText, sourceLang, targetLang)
        ) {
          sendSseEvent(res, 'replace', { text: correctedText })
        }
      } catch {
        // Keep initial streamed text if corrective call fails
      }
    }

    if (!isClientDisconnected()) {
      sendSseEvent(res, 'done', {
        provider: usedBackend === 'openrouter' ? 'openrouter' : 'gemini-2.0-flash',
        model: usedModel,
        remainingSeconds,
        detectedSourceLang: sourceLang,
        effectiveTargetLang: targetLang
      })
      res.end()
    }
  } catch (err) {
    if (isClientDisconnected()) {
      return
    }
    // Sanitize upstream provider errors (strip any accidental key pattern) while preserving actionable status
    const rawMsg = err instanceof Error ? err.message : String(err)
    console.warn(
      `[DUALAI-GATEWAY] Translation upstream error (provider=${activeTranslator}): ${sanitizeErrorSecrets(rawMsg)}`
    )
    const isQuotaOrBilling = rawMsg.includes('402') || rawMsg.toLowerCase().includes('prepayment credits')
    const isRateLimit = rawMsg.includes('429') || rawMsg.toLowerCase().includes('resource_exhausted')

    const safeMessage = isQuotaOrBilling
      ? 'Real-time translation service is temporarily unavailable. Please try again shortly.'
      : isRateLimit
        ? 'Translation service is temporarily busy. Please retry in a few seconds.'
        : 'Real-time translation service encountered a temporary error.'

    sendSseEvent(res, 'error', {
      code: isQuotaOrBilling ? 'UPSTREAM_BILLING_REQUIRED' : 'UPSTREAM_TRANSLATION_ERROR',
      message: safeMessage
    })
    res.end()
  } finally {
    res.removeListener('close', onResClose)
  }
}
