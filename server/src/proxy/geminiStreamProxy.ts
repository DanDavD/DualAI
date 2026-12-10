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
import {
  BulkheadRejectedError,
  DualTranslationBulkhead,
  TranslationBulkhead
} from '../security/translationBulkhead.js'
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
  'The input comes from live speech-to-text and may contain phonetic mishearings, stray punctuation, or spelled-out letters. Silently infer intended meaning and render natural, idiomatic phrasing in the target language (translate meaning, not word-for-word literal calques; smoothly omit spoken filler disfluencies like um/uh/er unless clinically or legally meaningful) while preserving every conditional, negation, proper name, and spelled-out letter sequence. Translate ALL translatable words into the target language; never merely echo translatable source sentences. If the input consists solely of proper names, spelled-out letters (e.g., K-A-T-H-L-E-E-N), numbers, or codes, output it verbatim ONCE and stop immediately. Continue seamlessly from CONTEXT or RECENT DIALOGUE CONTEXT without repeating prior clauses. NEVER add meta-commentary, explanations, or prefixes such as "Se traduce como:", "La traducción es:", "Translates as:", or "Final answer:". Output ONLY the clean plain-text translation without quotes, markdown, or labels.'

const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  af: 'Afrikaans',
  sq: 'Albanian',
  ar: 'Arabic',
  az: 'Azerbaijani',
  eu: 'Basque',
  be: 'Belarusian',
  bn: 'Bengali',
  bs: 'Bosnian',
  bg: 'Bulgarian',
  ca: 'Catalan',
  zh: 'Chinese',
  hr: 'Croatian',
  cs: 'Czech',
  da: 'Danish',
  nl: 'Dutch',
  en: 'English',
  et: 'Estonian',
  fi: 'Finnish',
  fr: 'French',
  gl: 'Galician',
  de: 'German',
  el: 'Greek',
  gu: 'Gujarati',
  he: 'Hebrew',
  hi: 'Hindi',
  hu: 'Hungarian',
  id: 'Indonesian',
  it: 'Italian',
  ja: 'Japanese',
  kn: 'Kannada',
  kk: 'Kazakh',
  ko: 'Korean',
  lv: 'Latvian',
  lt: 'Lithuanian',
  mk: 'Macedonian',
  ms: 'Malay',
  ml: 'Malayalam',
  mr: 'Marathi',
  no: 'Norwegian',
  fa: 'Persian',
  pl: 'Polish',
  pt: 'Portuguese',
  pa: 'Punjabi',
  ro: 'Romanian',
  ru: 'Russian',
  sr: 'Serbian',
  sk: 'Slovak',
  sl: 'Slovenian',
  es: 'Spanish',
  sw: 'Swahili',
  sv: 'Swedish',
  tl: 'Tagalog',
  ta: 'Tamil',
  te: 'Telugu',
  th: 'Thai',
  tr: 'Turkish',
  uk: 'Ukrainian',
  ur: 'Urdu',
  vi: 'Vietnamese',
  cy: 'Welsh'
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
    'gracias', 'buenos', 'buenas', 'día', 'dia', 'dias', 'días', 'tardes', 'noches', 'antes', 'despues',
    'después', 'ahora', 'hoy', 'mañana', 'ayer', 'siempre', 'nunca', 'todo', 'toda', 'todos',
    'todas', 'nada', 'algo', 'usted', 'ustedes', 'nosotros', 'ellos', 'ellas', 'ella', 'sus',
    'mis', 'tus', 'sea', 'entonces', 'luego', 'así', 'asi', 'primer', 'primero', 'primera',
    'nombre', 'apellido', 'disponibilidad', 'cita', 'doctora', 'hemos', 'había', 'habia',
    'próxima', 'proxima', 'hace', 'les', 'nos', 'yo', 'estaba', 'estaban', 'dio', 'hice',
    'hizo', 'sé', 'ni', 'pues', 'mismo', 'misma', 'mucho', 'mucha', 'muchos', 'muchas',
    'muchísimo', 'muchisimo', 'otro', 'otra', 'otros', 'otras', 'sí', 'frente', 'todavía',
    'todavia', 'aunque', 'sino', 'hacia', 'hasta', 'sobre', 'entre', 'desde', 'durante',
    'contra', 'tampoco', 'además', 'ademas'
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

const NON_LATIN_SCRIPT_REGEX =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Bengali}\p{Script=Gujarati}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Gurmukhi}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Thai}]/u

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

  const hasOtherAccentLang = candidates.some(
    (c) => c !== 'es' && ['fr', 'pt', 'it', 'de', 'ca', 'gl', 'hu', 'cs', 'sk', 'is', 'vi'].includes(c)
  )

  for (const word of proseWords) {
    let matchedAnyCandidate = false
    for (const lang of candidates) {
      if (CLOSED_CLASS_STOPWORDS[lang]?.has(word)) {
        scores[lang] = (scores[lang] || 0) + 1
        matchedAnyCandidate = true
      }
    }
    // Unambiguous Spanish orthographic diacritics: `ñ` is uniquely Spanish; acute/umlaut vowels
    // boost Spanish only when no other candidate language shares Latin acute/umlaut diacritics.
    if (
      scores.es !== undefined &&
      !matchedAnyCandidate &&
      (/ñ/i.test(word) || (!hasOtherAccentLang && /[áéíóúü]/i.test(word)))
    ) {
      scores.es += 1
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
      // Soniox provides native multilingual ID, but Spanglish/filler openings (e.g. "Mm-hmm. And, uh, el día...")
      // can cause Soniox to lock the wrong language tag onto a predominantly opposite-language turn.
      // Override cleanly whenever lexical evidence strongly favors baseB (>= 2 hits and >= 2x baseA hits).
      const baseAHits = lexical.scores[baseA] || 0
      if (
        lexical.language === baseB &&
        lexical.bestHits >= 2 &&
        lexical.bestHits >= Math.max(2, baseAHits * 2)
      ) {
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

const PROPER_NAME_PARTICLES = new Set([
  'de', 'del', 'da', 'das', 'do', 'dos', 'di', 'du', 'la', 'las', 'le', 'les',
  'van', 'von', 'der', 'den', 'bin', 'ibn', 'al'
])

function isCapitalizedProperNounOnly(text: string): boolean {
  const withoutSpellings = text.replace(SPELLED_SEQUENCE_REGEX, ' ')
  const rawWords = withoutSpellings.match(/\p{L}[\p{L}'’]*/gu) || []
  const words = rawWords.filter((w) => w.replace(/['’]/g, '').length >= 2)
  if (words.length === 0) return false
  let titleCaseCount = 0
  let particleCount = 0
  for (const word of words) {
    const isTitleCase = /^\p{Lu}[\p{L}'’]*\p{Ll}[\p{L}'’]*$/u.test(word)
    const isShortCredential = /^\p{Lu}{2,3}$/u.test(word)
    if (isTitleCase) {
      titleCaseCount += 1
    } else if (PROPER_NAME_PARTICLES.has(word.toLowerCase())) {
      particleCount += 1
    } else if (!isShortCredential) {
      return false
    }
  }
  if (particleCount > 0 && titleCaseCount <= particleCount) {
    return false
  }
  return titleCaseCount >= Math.min(2, words.length)
}

const NON_LATIN_TARGET_LANGS = new Set([
  'ar', 'be', 'bn', 'bg', 'zh', 'el', 'gu', 'he', 'hi', 'ja', 'kn', 'kk',
  'ko', 'mk', 'ml', 'mr', 'fa', 'pa', 'ru', 'sr', 'ta', 'te', 'th', 'uk', 'ur'
])

/**
 * Returns true when an utterance contains ONLY numbers, spelled-out hyphenated/multi-letter
 * sequences, alphanumeric codes, and punctuation (zero translatable prose words, zero diacritic
 * single-letter words like "É"/"È", zero isolated single-letter spoken words like "¿Y?"/"I?",
 * and zero non-Latin script). Bypasses the LLM in 0ms for zero latency and zero hallucination risk.
 */
export function isPureNonTranslatableUtterance(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (NON_LATIN_SCRIPT_REGEX.test(trimmed)) return false

  const withoutSpellings = trimmed.replace(SPELLED_SEQUENCE_REGEX, ' ')
  const hasHyphenatedSpelling = withoutSpellings !== trimmed
  const letterTokens = withoutSpellings.match(/\p{L}+/gu) || []

  for (const tok of letterTokens) {
    if (tok.length >= 2) return false
    if (/[^\x00-\x7F]/.test(tok)) return false
  }

  const hasDigits = /\d/.test(trimmed)
  if (letterTokens.length === 1 && !hasDigits && !hasHyphenatedSpelling) {
    return false
  }

  return extractProseWords(trimmed).length === 0
}

/**
 * Computes a proportional output token ceiling scaled to sourceText length and script density
 * (for both non-Latin source text and non-Latin target languages) so short utterances cannot
 * enter multi-hundred-token runaway degeneration loops while long or non-Latin translations
 * retain generous output headroom.
 */
export function computeDynamicMaxTokens(
  sourceText: string,
  compactPrompt = false,
  targetLang?: string
): number {
  const ceiling = compactPrompt ? 256 : 512
  const trimmed = sourceText.trim()
  const targetBase = normalizeBaseLangCode(targetLang)
  const useNonLatinBudget =
    NON_LATIN_SCRIPT_REGEX.test(trimmed) ||
    (targetBase.length > 0 && NON_LATIN_TARGET_LANGS.has(targetBase))
  const floor = useNonLatinBudget ? 64 : 48
  const multiplier = useNonLatinBudget ? 2.0 : 0.75
  const padding = useNonLatinBudget ? 48 : 32
  const estimated = Math.ceil(trimmed.length * multiplier) + padding
  return Math.max(floor, Math.min(ceiling, estimated))
}

export interface SanitizedTranslationResult {
  text: string
  modified: boolean
  reason?: 'meta_commentary' | 'repetition_loop' | 'length_runaway'
}

// Strictly unambiguous LLM meta-translation labels that do not occur as ordinary clinical/legal prose
const STRICT_META_COMMENTARY_CORE =
  'se\\s+traduce(?:\\s+directamente)?\\s+como|' +
  'la\\s+traducci[oó]n(?:\\s+(?:directa|final|literal))?\\s+es|' +
  'traducci[oó]n\\s+(?:directa|final|literal)|' +
  'traduce(?:\\s+directamente)?\\s+como|' +
  'translates(?:\\s+directly)?\\s+as|' +
  'the\\s+(?:direct\\s+|final\\s+|literal\\s+)?translation\\s+is|' +
  '(?:direct|final|literal)\\s+translation'

// Ambiguous prose phrases that can appear legitimately in clinical/legal speech with colons
const AMBIGUOUS_META_COMMENTARY_CORE =
  'la\\s+respuesta(?:\\s+final)?\\s+es|' +
  'se\\s+mantiene(?:\\s+(?:igual|como))?|' +
  'se\\s+conserva(?:\\s+(?:igual|como))?|' +
  'se\\s+convierte(?:\\s+directamente)?\\s+en|' +
  'final\\s+answer|' +
  'traducci[oó]n|' +
  'translation'

const LEADING_STRICT_META_REGEX = new RegExp(
  `^\\s*["'«“]?\\s*(?:${STRICT_META_COMMENTARY_CORE})\\s*:\\s*`,
  'i'
)
const LEADING_FINAL_ANSWER_REGEX = /^\s*["'«“]?\s*final\s+answer\s*:\s*/i

// Trailing meta-commentary MUST follow an explicit sentence/line boundary ([.!?\n;]) so mid-sentence
// colons ("El diagnóstico se mantiene: hipertensión.") are never truncated.
const TRAILING_STRICT_META_REGEX = new RegExp(
  `([.!?\n;])[ \\t\\r\\n"'»”(\\[\\-*–—]*(?:${STRICT_META_COMMENTARY_CORE})\\s*:\\s*`,
  'gi'
)
const TRAILING_AMBIGUOUS_META_REGEX = new RegExp(
  `([.!?\n;])[ \\t\\r\\n"'»”(\\[\\-*–—]*(?:${AMBIGUOUS_META_COMMENTARY_CORE})\\s*:\\s*`,
  'gi'
)

interface IndexedSegment {
  raw: string
  norm: string
  start: number
}

interface IndexedToken {
  norm: string
  start: number
}

function normalizeForRepetition(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function extractIndexedSegments(text: string): IndexedSegment[] {
  const segments: IndexedSegment[] = []
  const regex = /[^.!?\n;]+(?:[.!?\n;]+|$)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0]
    const norm = normalizeForRepetition(raw)
    if (norm.length > 0) {
      segments.push({ raw, norm, start: match.index })
    }
  }
  return segments
}

function extractIndexedTokens(text: string): IndexedToken[] {
  const tokens: IndexedToken[] = []
  const regex = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    tokens.push({
      norm: match[0].toLowerCase(),
      start: match.index
    })
  }
  return tokens
}

function getMaxSourceNgramRepeats(srcTokens: IndexedToken[], n: number): number {
  if (srcTokens.length < n) return 1
  const minGramLength = n === 1 ? 5 : 4
  const counts = new Map<string, number>()
  let maxCount = 1
  for (let i = 0; i <= srcTokens.length - n; i++) {
    let gram = srcTokens[i].norm
    for (let j = 1; j < n; j++) {
      gram += ` ${srcTokens[i + j].norm}`
    }
    if (gram.length < minGramLength) continue
    const next = (counts.get(gram) || 0) + 1
    counts.set(gram, next)
    if (next > maxCount) maxCount = next
  }
  return maxCount
}

function isExactRepeatingCycle(
  tokens: IndexedToken[],
  start0: number,
  start1: number,
  start2: number
): boolean {
  const stride1 = start1 - start0
  const stride2 = start2 - start1
  if (stride1 <= 0 || stride1 !== stride2) return false
  for (let offset = 0; offset < stride1; offset++) {
    if (tokens[start0 + offset].norm !== tokens[start1 + offset].norm) {
      return false
    }
  }
  return true
}

function doesFollowingEchoPreceding(
  sourceText: string,
  prefix: string,
  following: string
): boolean {
  const followingTokens = extractIndexedTokens(following)
    .map((t) => t.norm)
    .filter((t) => t.length >= 2)
    .slice(0, 14)
  if (followingTokens.length === 0) return false

  const knownTokens = new Set<string>()
  for (const tok of extractIndexedTokens(prefix)) {
    if (tok.norm.length >= 2) knownTokens.add(tok.norm)
  }
  for (const tok of extractIndexedTokens(sourceText)) {
    if (tok.norm.length >= 2) knownTokens.add(tok.norm)
  }

  let sharedCount = 0
  let hasLongSharedToken = false
  for (const tok of followingTokens) {
    if (knownTokens.has(tok)) {
      sharedCount += 1
      if (tok.length >= 6 || tok.includes('-')) {
        hasLongSharedToken = true
      }
    }
  }

  if (sharedCount >= 2) return true
  if (followingTokens.length <= 2 && sharedCount >= 1 && hasLongSharedToken) return true
  return false
}

function stripLeadingMetaPrefixes(
  sourceText: string,
  text: string
): { text: string; stripped: boolean } {
  let working = text
  let stripped = false
  const sourceHasColon = sourceText.includes(':')

  for (let i = 0; i < 4; i++) {
    const strictMatch = LEADING_STRICT_META_REGEX.exec(working)
    if (strictMatch) {
      working = working.slice(strictMatch[0].length).trimStart()
      stripped = true
      continue
    }
    if (!sourceHasColon) {
      const finalAnswerMatch = LEADING_FINAL_ANSWER_REGEX.exec(working)
      if (finalAnswerMatch) {
        working = working.slice(finalAnswerMatch[0].length).trimStart()
        stripped = true
        continue
      }
    }
    break
  }

  return { text: working, stripped }
}

function findTrailingMetaTruncateEnd(sourceText: string, working: string): number | null {
  let bestEnd: number | null = null

  // 1. Strictly unambiguous translation meta-labels after any sentence/line boundary
  TRAILING_STRICT_META_REGEX.lastIndex = 0
  const strictMatch = TRAILING_STRICT_META_REGEX.exec(working)
  if (strictMatch) {
    const boundaryChar = strictMatch[1]
    const endIdx = strictMatch.index + (boundaryChar === '\n' ? 0 : boundaryChar.length)
    if (endIdx > 0) {
      bestEnd = endIdx
    }
  }

  // 2. Ambiguous prose markers after a sentence/line boundary ONLY when sourceText has no ':'
  //    AND the text following the marker echoes tokens from the preceding output/source
  if (!sourceText.includes(':')) {
    TRAILING_AMBIGUOUS_META_REGEX.lastIndex = 0
    let ambigMatch: RegExpExecArray | null
    while ((ambigMatch = TRAILING_AMBIGUOUS_META_REGEX.exec(working)) !== null) {
      const boundaryChar = ambigMatch[1]
      const endIdx = ambigMatch.index + (boundaryChar === '\n' ? 0 : boundaryChar.length)
      if (endIdx <= 0) continue
      if (bestEnd !== null && endIdx >= bestEnd) break

      const prefix = working.slice(0, endIdx).trim()
      const following = working.slice(ambigMatch.index + ambigMatch[0].length).trim()
      if (prefix.length > 0 && doesFollowingEchoPreceding(sourceText, prefix, following)) {
        bestEnd = endIdx
        break
      }
    }
  }

  return bestEnd
}

function detectAndTrimRepetition(
  sourceText: string,
  text: string
): { text: string; reason: 'repetition_loop' | 'length_runaway' } | null {
  const srcSegments = extractIndexedSegments(sourceText)
  const srcSegCounts = new Map<string, number>()
  let maxSrcSegRepeats = 1
  for (const seg of srcSegments) {
    if (seg.norm.length >= 10) {
      const next = (srcSegCounts.get(seg.norm) || 0) + 1
      srcSegCounts.set(seg.norm, next)
      if (next > maxSrcSegRepeats) maxSrcSegRepeats = next
    }
  }

  const outSegments = extractIndexedSegments(text)
  const outSegPositions = new Map<string, number[]>()
  for (const seg of outSegments) {
    if (seg.norm.length < 10) continue
    const positions = outSegPositions.get(seg.norm) || []
    positions.push(seg.start)
    outSegPositions.set(seg.norm, positions)
    if (positions.length >= Math.max(3, maxSrcSegRepeats + 2)) {
      const trimmed = text.slice(0, positions[1]).trim()
      if (trimmed.length > 0) {
        return { text: trimmed, reason: 'repetition_loop' }
      }
    }
  }

  // Unpunctuated / comma-chained phrase repetition detector (O(N), zero regex backtracking)
  const srcTokens = extractIndexedTokens(sourceText)
  const outTokens = extractIndexedTokens(text)
  const srcTrimLen = sourceText.trim().length
  const isExpandedBeyondNormal = NON_LATIN_SCRIPT_REGEX.test(sourceText)
    ? text.length > Math.max(300, srcTrimLen * 5.0)
    : text.length > Math.max(160, srcTrimLen * 2.2)

  for (const n of [3, 2, 1]) {
    if (outTokens.length < n * 3) continue
    const maxSrcNgramRepeats = getMaxSourceNgramRepeats(srcTokens, n)
    const threshold = Math.max(3, maxSrcNgramRepeats + 2)
    const gramOccurrences = new Map<string, Array<{ tokIdx: number; charStart: number }>>()

    for (let i = 0; i <= outTokens.length - n; i++) {
      let gram = outTokens[i].norm
      for (let j = 1; j < n; j++) {
        gram += ` ${outTokens[i + j].norm}`
      }
      if (gram.length < 10) continue
      const list = gramOccurrences.get(gram) || []
      list.push({ tokIdx: i, charStart: outTokens[i].start })
      gramOccurrences.set(gram, list)

      if (list.length >= threshold) {
        const isExactCycle = isExactRepeatingCycle(
          outTokens,
          list[0].tokIdx,
          list[1].tokIdx,
          list[2].tokIdx
        )
        if (isExactCycle || isExpandedBeyondNormal) {
          const trimmed = text
            .slice(0, list[1].charStart)
            .replace(/[\s,;:—–-]+$/, '')
            .trim()
          if (trimmed.length > 0) {
            return { text: trimmed, reason: 'repetition_loop' }
          }
        }
      }
    }
  }

  // Extreme length runaway guard with repeated substrings
  const maxRunawayLen = NON_LATIN_SCRIPT_REGEX.test(sourceText)
    ? Math.max(360, srcTrimLen * 7)
    : Math.max(220, srcTrimLen * 4)

  if (text.length > maxRunawayLen) {
    if (outSegments.length >= 2 && outSegments[0].norm.length >= 10) {
      const firstSegPositions = outSegPositions.get(outSegments[0].norm)
      if (firstSegPositions && firstSegPositions.length >= 2) {
        const cleanFirst = outSegments[0].raw.trim()
        if (cleanFirst.length > 0) {
          return { text: cleanFirst, reason: 'length_runaway' }
        }
      }
    }

    let earliestSecondOccurrenceChar: number | null = null
    for (const positions of outSegPositions.values()) {
      if (positions.length >= 2) {
        const candidate = positions[1]
        if (earliestSecondOccurrenceChar === null || candidate < earliestSecondOccurrenceChar) {
          earliestSecondOccurrenceChar = candidate
        }
      }
    }

    if (earliestSecondOccurrenceChar === null) {
      for (const n of [2, 1]) {
        const seen = new Map<string, number>()
        for (let i = 0; i <= outTokens.length - n; i++) {
          const gram = n === 1 ? outTokens[i].norm : `${outTokens[i].norm} ${outTokens[i + 1].norm}`
          if (gram.length < 10) continue
          if (seen.has(gram)) {
            earliestSecondOccurrenceChar = outTokens[i].start
            break
          }
          seen.set(gram, outTokens[i].start)
        }
        if (earliestSecondOccurrenceChar !== null) break
      }
    }

    if (earliestSecondOccurrenceChar !== null && earliestSecondOccurrenceChar > 0) {
      const trimmed = text
        .slice(0, earliestSecondOccurrenceChar)
        .replace(/[\s,;:—–-]+$/, '')
        .trim()
      if (trimmed.length > 0) {
        return { text: trimmed, reason: 'length_runaway' }
      }
    }
  }

  return null
}

/**
 * Deterministic post-stream and mid-stream sanitizer that strips LLM meta-commentary labels
 * ("Se traduce como:", "La traducción es:", "Translates as:", "Final answer:", etc.) and
 * trims runaway repetition loops back to the clean initial translation.
 */
export function sanitizeTranslationOutput(
  sourceText: string,
  rawOutput: string
): SanitizedTranslationResult {
  if (!rawOutput || !rawOutput.trim()) {
    return { text: rawOutput, modified: false }
  }

  let working = rawOutput
  let modified = false
  let reason: SanitizedTranslationResult['reason']
  let hadLeadingMeta = false

  // 1. Strip one or more unambiguous leading meta-commentary prefixes
  const leadingRes = stripLeadingMetaPrefixes(sourceText, working)
  if (leadingRes.stripped) {
    working = leadingRes.text
    hadLeadingMeta = true
    modified = true
    reason = 'meta_commentary'
  }

  // 2. Truncate cleanly right before any sentence/line-bounded trailing meta-commentary marker
  const truncateEnd = findTrailingMetaTruncateEnd(sourceText, working)
  if (truncateEnd !== null && truncateEnd > 0) {
    const prefix = working.slice(0, truncateEnd).trim()
    if (prefix.length > 0) {
      working = prefix
      modified = true
      reason = 'meta_commentary'
    }
  }

  if (
    hadLeadingMeta &&
    working.length >= 2 &&
    /^["«“].+["»”]$/.test(working.trim()) &&
    !/^["«“]/.test(sourceText.trim())
  ) {
    working = working.trim().slice(1, -1).trim()
  }

  // 3. Detect & trim repeated-phrase loops or extreme length runaways
  const repetitionHit = detectAndTrimRepetition(sourceText, working)
  if (repetitionHit) {
    working = repetitionHit.text
    modified = true
    if (!reason) {
      reason = repetitionHit.reason
    }
  }

  if (!modified) {
    return { text: rawOutput, modified: false }
  }

  return {
    text: working.trim(),
    modified: true,
    reason
  }
}

function checkMidStreamDegeneration(
  sourceText: string,
  accumulated: string
): { abort: boolean; sanitizedText?: string } {
  if (!accumulated || accumulated.length < 16) {
    return { abort: false }
  }

  // Strip any leading meta-label without aborting yet (the actual translation follows it)
  const working = stripLeadingMetaPrefixes(sourceText, accumulated).text

  // Trailing meta-commentary marker AFTER clean translation -> abort upstream immediately
  const truncateEnd = findTrailingMetaTruncateEnd(sourceText, working)
  if (truncateEnd !== null && truncateEnd > 0) {
    const cleanPrefix = working.slice(0, truncateEnd).trim()
    if (cleanPrefix.length > 0) {
      const finalClean = sanitizeTranslationOutput(sourceText, cleanPrefix).text || cleanPrefix
      return { abort: true, sanitizedText: finalClean }
    }
  }

  // Repetition loop mid-stream -> abort upstream immediately
  const repetitionHit = detectAndTrimRepetition(sourceText, working)
  if (repetitionHit && repetitionHit.reason === 'repetition_loop' && repetitionHit.text.length > 0) {
    return { abort: true, sanitizedText: repetitionHit.text }
  }

  return { abort: false }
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
  if (
    overlapRatio >= 0.85 &&
    outWords.length >= 4 &&
    hasTargetStopwords &&
    outTgtHits === 0 &&
    !isCapitalizedProperNounOnly(sourceText)
  ) {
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
    'Clinical medical interpreter. Keep ICD-10, dosages, vitals, names, spellings verbatim. Translate meaning idiomatically; omit speech fillers (um/uh). Only names/numbers: echo once. Plain text; no labels/repeats.',
  legal:
    'Courtroom legal interpreter. Keep legal terms, statutes, dates, sums, names, spellings verbatim. Translate idiomatically without softening. Only names/numbers: echo once. Plain text; no meta-labels or repeats.',
  technical:
    'Systems engineering interpreter. Keep acronyms, protocols, numbers, names, spellings verbatim. Translate meaning idiomatically; omit fillers (um/uh). Only names/numbers: echo once. Plain text; no labels/repeats.',
  business:
    'Executive business interpreter. Formal register; keep figures, KPIs, names, spellings verbatim. Translate meaning idiomatically; omit fillers (um/uh). Only names/numbers: echo once. Plain text; no labels/repeats.',
  general:
    'Simultaneous interpreter. Keep numbers, names, spellings verbatim. Translate meaning naturally and idiomatically; omit speech fillers (um/uh). Only names/numbers: echo once. Plain text; no labels or repeats.'
}

const OPENROUTER_PRIMARY_TTFT_TIMEOUT_MS = 1_800
const OPENROUTER_EMERGENCY_TTFT_TIMEOUT_MS = 1_500
const OPENROUTER_TOTAL_STREAM_TIMEOUT_MS = 8_000
const GEMINI_TTFT_TIMEOUT_MS = 2_800
const GEMINI_TOTAL_STREAM_TIMEOUT_MS = 8_500
const OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = 2
const OPENROUTER_CIRCUIT_COOLDOWN_MS = 45_000

const MAX_SOURCE_TEXT_LENGTH = 4000
const MAX_GLOSSARY_ENTRIES = 50
const MAX_HISTORY_TURNS = 4
const QUOTA_CACHE_TTL_MS = 30_000
const QUOTA_STALE_GRACE_MS = 300_000
const MAX_QUOTA_CACHE_ENTRIES = 5000

let openRouterConsecutiveFailures = 0
let openRouterCircuitOpenUntilMs = 0
let openRouterHalfOpenProbeInFlight = false
const defaultTranslationBulkhead = new DualTranslationBulkhead()

export function resetOpenRouterCircuitBreaker(): void {
  openRouterConsecutiveFailures = 0
  openRouterCircuitOpenUntilMs = 0
  openRouterHalfOpenProbeInFlight = false
}

export function isOpenRouterCircuitOpenNow(): boolean {
  return Date.now() < openRouterCircuitOpenUntilMs || openRouterHalfOpenProbeInFlight
}

function tryEnterOpenRouterCircuit(hasGeminiBackup: boolean): {
  allowed: boolean
  isHalfOpenProbe: boolean
} {
  if (!hasGeminiBackup) {
    return { allowed: true, isHalfOpenProbe: false }
  }
  const now = Date.now()
  if (openRouterCircuitOpenUntilMs === 0) {
    return { allowed: true, isHalfOpenProbe: false }
  }
  if (now < openRouterCircuitOpenUntilMs) {
    return { allowed: false, isHalfOpenProbe: false }
  }
  // HALF-OPEN single-probe gate: let exactly 1 probe test OpenRouter while the other 99+ users stay on Gemini
  if (openRouterHalfOpenProbeInFlight) {
    return { allowed: false, isHalfOpenProbe: false }
  }
  openRouterHalfOpenProbeInFlight = true
  return { allowed: true, isHalfOpenProbe: true }
}

function recordOpenRouterSuccess(): void {
  openRouterConsecutiveFailures = 0
  openRouterCircuitOpenUntilMs = 0
  openRouterHalfOpenProbeInFlight = false
}

function recordOpenRouterFailure(
  hasGeminiBackup: boolean,
  wasHalfOpenProbe: boolean,
  primaryModel: string,
  errMsg: string
): void {
  openRouterConsecutiveFailures += 1
  if (wasHalfOpenProbe) {
    openRouterHalfOpenProbeInFlight = false
  }
  if (
    hasGeminiBackup &&
    (wasHalfOpenProbe || openRouterConsecutiveFailures >= OPENROUTER_CIRCUIT_FAILURE_THRESHOLD)
  ) {
    openRouterCircuitOpenUntilMs = Date.now() + OPENROUTER_CIRCUIT_COOLDOWN_MS
    console.warn(
      `[DUALAI-GATEWAY] OpenRouter circuit opened for ${OPENROUTER_CIRCUIT_COOLDOWN_MS / 1000}s after ${openRouterConsecutiveFailures} failure(s); routing directly to Gemini`
    )
  } else {
    console.warn(
      `[DUALAI-GATEWAY] OpenRouter 4-model chain exhausted (primary=${primaryModel}), ${hasGeminiBackup ? 'falling back to Gemini' : 'no fallback key'}: ${sanitizeErrorSecrets(errMsg)}`
    )
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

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

/**
 * Feeds authoritative remainingSeconds directly from WebSocket quota metering into
 * the /v1/translate cache so 100 concurrent active speakers avoid redundant DB reads.
 */
export function primeTranslateQuotaCache(
  userId: string,
  remainingSeconds: number,
  subscriptionStatus: UserQuotaRecord['subscriptionStatus']
): void {
  if (remainingSeconds <= 0 || subscriptionStatus === 'canceled') {
    translateQuotaCache.delete(userId)
    return
  }
  if (!translateQuotaCache.has(userId) && translateQuotaCache.size >= MAX_QUOTA_CACHE_ENTRIES) {
    const oldestKey = translateQuotaCache.keys().next().value
    if (oldestKey) translateQuotaCache.delete(oldestKey)
  }
  translateQuotaCache.set(userId, {
    remainingSeconds,
    subscriptionStatus,
    fetchedAtMs: Date.now()
  })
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
  let quota: UserQuotaRecord
  try {
    quota = await quotaStore.getOrCreateUserQuota(userId)
  } catch (err) {
    if (
      cached &&
      now - cached.fetchedAtMs <= QUOTA_STALE_GRACE_MS &&
      cached.remainingSeconds > 30 &&
      cached.subscriptionStatus !== 'canceled'
    ) {
      console.warn(
        '[DUALAI-GATEWAY] Quota store slow on /v1/translate; serving verified stale quota cache:',
        err instanceof Error ? err.message : String(err)
      )
      return {
        remainingSeconds: cached.remainingSeconds,
        subscriptionStatus: cached.subscriptionStatus
      }
    }
    throw err
  }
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
let cachedClientBaseUrl: string | null = null
let cachedGenAiClient: GoogleGenAI | null = null
const unavailableGeminiModels = new Set<string>()

function getGenAiClient(apiKey: string, baseUrl?: string | null): GoogleGenAI {
  const normalizedBaseUrl = baseUrl || null
  if (
    !cachedGenAiClient ||
    cachedClientKey !== apiKey ||
    cachedClientBaseUrl !== normalizedBaseUrl
  ) {
    cachedGenAiClient = new GoogleGenAI({
      apiKey,
      ...(normalizedBaseUrl ? { httpOptions: { baseUrl: normalizedBaseUrl } } : {})
    })
    cachedClientKey = apiKey
    cachedClientBaseUrl = normalizedBaseUrl
  }
  return cachedGenAiClient
}

export function formatDialogueHistoryLines(
  dialogueHistory: TranslateProxyPayload['dialogueHistory'],
  compactPrompt: boolean
): string[] {
  const maxHistory = compactPrompt ? 2 : MAX_HISTORY_TURNS
  const historySnippetMaxChars = compactPrompt ? 110 : 300
  const formatHistorySnippet = (raw: unknown): string => {
    const str = String(raw || '').replace(/[\r\n]+/g, ' ').trim()
    if (str.length <= historySnippetMaxChars) return str
    return compactPrompt
      ? `...${str.slice(-(historySnippetMaxChars - 3)).trimStart()}`
      : str.slice(0, historySnippetMaxChars)
  }
  return (Array.isArray(dialogueHistory) ? dialogueHistory : [])
    .slice(-maxHistory)
    .filter((turn) => Boolean(String(turn?.sourceText || '').trim()))
    .map((turn) => {
      const srcSnippet = formatHistorySnippet(turn.sourceText)
      const tgtSnippet = formatHistorySnippet(turn.translatedText)
      if (!tgtSnippet) {
        return `In-flight prior words: "${srcSnippet}"`
      }
      if (compactPrompt) {
        return `Source: "${srcSnippet}" | Translation: "${tgtSnippet}"`
      }
      const turnSrc = normalizeBaseLangCode(turn.sourceLang).toUpperCase()
      const turnTgt = normalizeBaseLangCode(turn.targetLang).toUpperCase()
      const langBadge = turnSrc && turnTgt ? ` [${turnSrc} -> ${turnTgt}]` : ''
      return `${String(turn.speakerLabel || 'Speaker').slice(0, 40)}${langBadge}: "${srcSnippet}" -> "${tgtSnippet}"`
    })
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
        `Detect which language the utterance is spoken in: if it is in ${srcName} (${srcCode}), translate EVERY translatable non-name word into ${tgtName} (${tgtCode}); ` +
        `if it is in ${tgtName} (${tgtCode}), translate EVERY translatable non-name word into ${srcName} (${srcCode}). ` +
        `CRITICAL: NEVER output text in the same language as the input for translatable sentences. Keep proper names, numbers, and spelled-out letters (e.g., K-A-T-H-L-E-E-N) intact; ` +
        `if the input consists solely of proper names, spelled-out letters, numbers, or codes, output it verbatim ONCE and stop immediately. ` +
        `NEVER add meta-commentary, explanations, or prefixes ("Se traduce como:", "La traducción es:", "Translates as:", "Final answer:"), and NEVER repeat lines from RECENT DIALOGUE CONTEXT. ` +
        `Output ONLY the direct translation without quotes or labels:\n"${cleanSourceText}"`
    )
  } else if (compactPrompt) {
    promptSections.push(
      `Translate ${srcName} (${srcCode}) -> ${tgtName} (${tgtCode}) directly. ` +
        `Translate meaning idiomatically into ${tgtName} (omit spoken fillers like um/uh); keep names/numbers/spellings intact. ` +
        `If input is ONLY names, spelled-out letters, or numbers, output it verbatim ONCE and stop. ` +
        `Continue seamlessly from CONTEXT without repeating prior clauses or adding labels ("Se traduce como:", "La traducción es:", "Translates as:", "Final answer:"). ` +
        `Output ONLY the ${tgtName} translation:\n${cleanSourceText}`
    )
  } else {
    promptSections.push(
      `Translate the following ${srcName} (${srcCode}) utterance into ${tgtName} (${tgtCode}) using natural, idiomatic phrasing. ` +
        `CRITICAL: Translate ALL translatable words into ${tgtName}; NEVER reply in ${srcName} for translatable sentences. ` +
        `Keep proper names, numbers, and spelled-out letters (e.g., K-A-T-H-L-E-E-N) intact; ` +
        `if the input consists solely of proper names, spelled-out letters, numbers, or codes, output it verbatim ONCE and stop immediately. ` +
        `Continue seamlessly from RECENT DIALOGUE CONTEXT without repeating prior clauses, and NEVER add meta-commentary, explanations, or prefixes ("Se traduce como:", "La traducción es:", "Translates as:", "Final answer:"). ` +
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
  ttftTimeoutMs?: number
  streamTimeoutMs?: number
  clientSignal?: AbortSignal
  hedgeAbortSignal?: AbortSignal
  isAborted: () => boolean
  onToken: (text: string) => void
  shouldAbortOnOutput?: (accumulatedText: string) => { abort: boolean; sanitizedText?: string }
}): Promise<{ text: string; servedModel: string; abortedForDegeneration: boolean }> {
  const controller = new AbortController()
  const onExternalAbort = (): void => controller.abort()
  if (params.clientSignal) {
    if (params.clientSignal.aborted) {
      controller.abort()
    } else {
      params.clientSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }
  if (params.hedgeAbortSignal) {
    if (params.hedgeAbortSignal.aborted) {
      controller.abort()
    } else {
      params.hedgeAbortSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  let receivedFirstToken = false
  const ttftTimer = setTimeout(() => {
    if (!receivedFirstToken) {
      controller.abort()
    }
  }, params.ttftTimeoutMs ?? OPENROUTER_PRIMARY_TTFT_TIMEOUT_MS)

  const streamTimer = setTimeout(
    () => controller.abort(),
    params.streamTimeoutMs ?? OPENROUTER_TOTAL_STREAM_TIMEOUT_MS
  )

  try {
    const requestPayload: Record<string, unknown> = {
      model: params.model,
      stream: true,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      frequency_penalty: 0.2,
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
    let degenerationAborted = false

    const processSseLine = (rawLine: string): void => {
      if (degenerationAborted) return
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
          if (!receivedFirstToken) {
            receivedFirstToken = true
            clearTimeout(ttftTimer)
          }
          fullOutput += deltaText
          if (params.shouldAbortOnOutput) {
            const guard = params.shouldAbortOnOutput(fullOutput)
            if (guard.abort && guard.sanitizedText && guard.sanitizedText.trim().length > 0) {
              degenerationAborted = true
              fullOutput = guard.sanitizedText
              controller.abort()
              return
            }
          }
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
        if (degenerationAborted || params.isAborted() || controller.signal.aborted) {
          await reader.cancel().catch(() => undefined)
          break
        }
        const { done, value } = await reader.read()
        if (done) {
          sseBuffer += decoder.decode()
          if (
            sseBuffer.trim().length > 0 &&
            !degenerationAborted &&
            !params.isAborted() &&
            !controller.signal.aborted
          ) {
            for (const trailingLine of sseBuffer.split(/\r?\n/)) {
              if (degenerationAborted) break
              processSseLine(trailingLine)
            }
          }
          break
        }

        sseBuffer += decoder.decode(value, { stream: true })
        const lines = sseBuffer.split(/\r?\n/)
        sseBuffer = lines.pop() || ''

        for (const rawLine of lines) {
          if (degenerationAborted) break
          processSseLine(rawLine)
        }
        if (degenerationAborted) {
          await reader.cancel().catch(() => undefined)
          break
        }
      }
    } catch (readErr) {
      if (!degenerationAborted) {
        throw readErr
      }
    } finally {
      reader.releaseLock()
    }

    return { text: fullOutput, servedModel, abortedForDegeneration: degenerationAborted }
  } finally {
    clearTimeout(ttftTimer)
    clearTimeout(streamTimer)
    params.clientSignal?.removeEventListener('abort', onExternalAbort)
    params.hedgeAbortSignal?.removeEventListener('abort', onExternalAbort)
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
  maxTokens: number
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
  const timer = setTimeout(() => controller.abort(), OPENROUTER_PRIMARY_TTFT_TIMEOUT_MS * 2)

  try {
    const requestPayload: Record<string, unknown> = {
      model: params.model,
      stream: false,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      frequency_penalty: 0.2,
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

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal, abortMessage: string): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error(abortMessage))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new Error(abortMessage))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

async function streamGeminiCandidateChain(params: {
  apiKey: string
  baseUrl?: string | null
  primaryModel: string
  systemInstruction: string
  prompt: string
  maxOutputTokens: number
  ttftTimeoutMs?: number
  streamTimeoutMs?: number
  clientSignal?: AbortSignal
  hedgeAbortSignal?: AbortSignal
  isAborted: () => boolean
  onToken: (text: string) => void
  shouldAbortOnOutput?: (accumulatedText: string) => { abort: boolean; sanitizedText?: string }
}): Promise<{ text: string; servedModel: string; abortedForDegeneration: boolean }> {
  const client = getGenAiClient(params.apiKey, params.baseUrl)
  const rawCandidates = Array.from(
    new Set([params.primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'])
  )
  const filteredCandidates = rawCandidates.filter((m) => !unavailableGeminiModels.has(m))
  const candidateModels = filteredCandidates.length > 0 ? filteredCandidates : rawCandidates

  let lastModelErr: unknown = null
  for (const modelName of candidateModels) {
    if (params.isAborted() || params.clientSignal?.aborted || params.hedgeAbortSignal?.aborted) {
      throw new Error('Gemini stream aborted')
    }

    const attemptController = new AbortController()
    const onExternalAbort = (): void => attemptController.abort()
    if (params.clientSignal) {
      if (params.clientSignal.aborted) attemptController.abort()
      else params.clientSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    if (params.hedgeAbortSignal) {
      if (params.hedgeAbortSignal.aborted) attemptController.abort()
      else params.hedgeAbortSignal.addEventListener('abort', onExternalAbort, { once: true })
    }

    let receivedFirstToken = false
    const ttftTimer = setTimeout(() => {
      if (!receivedFirstToken) {
        attemptController.abort()
      }
    }, params.ttftTimeoutMs ?? GEMINI_TTFT_TIMEOUT_MS)

    const streamTimer = setTimeout(
      () => attemptController.abort(),
      params.streamTimeoutMs ?? GEMINI_TOTAL_STREAM_TIMEOUT_MS
    )

    let attemptOutput = ''
    let degenerationAborted = false
    try {
      const isGemini3 = modelName.includes('gemini-3')
      const stream = await raceWithAbort(
        client.models.generateContentStream({
          model: modelName,
          contents: params.prompt,
          config: {
            systemInstruction: params.systemInstruction,
            temperature: 0.1,
            maxOutputTokens: params.maxOutputTokens,
            abortSignal: attemptController.signal,
            ...(isGemini3 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } : {})
          }
        }),
        attemptController.signal,
        'Gemini stream timed out or aborted before first chunk'
      )

      const iterator = stream[Symbol.asyncIterator]()
      while (true) {
        if (degenerationAborted || params.isAborted() || attemptController.signal.aborted) {
          break
        }
        const nextStep = await raceWithAbort(
          iterator.next(),
          attemptController.signal,
          'Gemini stream timed out or aborted mid-stream'
        )
        if (nextStep.done) {
          break
        }
        const text = nextStep.value?.text
        if (text) {
          if (!receivedFirstToken) {
            receivedFirstToken = true
            clearTimeout(ttftTimer)
          }
          attemptOutput += text
          if (params.shouldAbortOnOutput) {
            const guard = params.shouldAbortOnOutput(attemptOutput)
            if (guard.abort && guard.sanitizedText && guard.sanitizedText.trim().length > 0) {
              degenerationAborted = true
              attemptOutput = guard.sanitizedText
              attemptController.abort()
              await iterator.return?.(undefined).catch(() => undefined)
              break
            }
          }
          params.onToken(text)
        }
      }

      if (params.hedgeAbortSignal?.aborted) {
        throw new Error('Gemini hedge superseded by primary provider')
      }
      if (
        !degenerationAborted &&
        attemptController.signal.aborted &&
        !params.clientSignal?.aborted &&
        attemptOutput.trim().length === 0
      ) {
        throw new Error('Gemini stream timed out')
      }
      if (attemptOutput.trim().length === 0 && !params.isAborted()) {
        throw new Error('Gemini returned empty translation stream')
      }

      return { text: attemptOutput, servedModel: modelName, abortedForDegeneration: degenerationAborted }
    } catch (modelErr) {
      if (degenerationAborted && attemptOutput.trim().length > 0) {
        return { text: attemptOutput, servedModel: modelName, abortedForDegeneration: true }
      }
      lastModelErr = modelErr
      if (params.hedgeAbortSignal?.aborted || params.clientSignal?.aborted || params.isAborted()) {
        throw modelErr
      }
      if (attemptOutput.length > 0) {
        // Partial tokens were already emitted on this model; let caller handle recovery
        throw modelErr
      }
      const errText = modelErr instanceof Error ? modelErr.message : String(modelErr)
      const isModelDeprecated =
        errText.includes('404') ||
        errText.includes('no longer available') ||
        errText.includes('NOT_FOUND')
      if (isModelDeprecated) {
        unavailableGeminiModels.add(modelName)
      }
      const isRetryableModelErr =
        isModelDeprecated || errText.includes('503') || errText.includes('timed out')
      if (!isRetryableModelErr) {
        throw modelErr
      }
    } finally {
      clearTimeout(ttftTimer)
      clearTimeout(streamTimer)
      params.clientSignal?.removeEventListener('abort', onExternalAbort)
      params.hedgeAbortSignal?.removeEventListener('abort', onExternalAbort)
    }
  }

  throw lastModelErr || new Error('All Gemini candidate models failed')
}

export async function handleGeminiTranslateStream(params: {
  payload: TranslateProxyPayload
  res: ServerResponse
  user: AuthenticatedUser
  config: GatewayConfig
  quotaStore: QuotaStore
  rateLimiter?: GatewayRateLimiter
  bulkhead?: TranslationBulkhead | DualTranslationBulkhead
}): Promise<void> {
  const { payload, res, user, config, quotaStore, rateLimiter, bulkhead } = params
  const activeBulkhead = bulkhead ?? defaultTranslationBulkhead
  const isDualBulkhead = activeBulkhead instanceof DualTranslationBulkhead
  const admissionPool = isDualBulkhead ? activeBulkhead.userAdmission : activeBulkhead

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

  const historyLines = formatDialogueHistoryLines(
    payload.dialogueHistory,
    Boolean(payload.compactPrompt)
  )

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

  const clientAbortController = new AbortController()
  const onResClose = (): void => {
    if (!res.writableEnded) {
      clientAbortController.abort()
    }
  }
  res.on('close', onResClose)
  const isClientDisconnected = (): boolean =>
    clientAbortController.signal.aborted || res.destroyed || res.writableEnded

  // Acquire per-user & global admission slot BEFORE sending SSE headers (+0ms on healthy load)
  let releaseBulkheadSlot: (() => void) | null = null
  try {
    releaseBulkheadSlot = await admissionPool.acquire(user.userId, clientAbortController.signal)
  } catch (bulkheadErr) {
    res.removeListener('close', onResClose)
    if (isClientDisconnected()) {
      return
    }
    if (bulkheadErr instanceof BulkheadRejectedError) {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': String(bulkheadErr.retryAfterSec)
      })
      res.end(
        JSON.stringify({
          code: 'TRANSLATION_CONCURRENCY_LIMIT',
          scope: bulkheadErr.scope,
          message: bulkheadErr.message
        })
      )
      return
    }
    res.writeHead(503, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 'TRANSLATION_UNAVAILABLE',
        message: 'Translation service is temporarily busy. Please retry shortly.'
      })
    )
    return
  }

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
    try {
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
    } finally {
      releaseBulkheadSlot?.()
      res.removeListener('close', onResClose)
    }
  }

  try {
    // 0ms pure non-translatable fast-path: numbers, spelled-out letter sequences, and punctuation
    // with zero Latin prose words and zero non-Latin script bypass the LLM entirely.
    if (isPureNonTranslatableUtterance(cleanSourceText)) {
      if (!isClientDisconnected()) {
        sendSseEvent(res, 'token', { text: cleanSourceText })
        sendSseEvent(res, 'done', {
          provider: 'passthrough-fastpath',
          model: 'verbatim-non-translatable',
          remainingSeconds,
          detectedSourceLang: sourceLang,
          effectiveTargetLang: targetLang
        })
        res.end()
      }
      return
    }

    const dynamicMaxTokens = computeDynamicMaxTokens(
      cleanSourceText,
      Boolean(payload.compactPrompt),
      targetLang
    )
    const shouldAbortStreamOnDegeneration = (
      accumulatedText: string
    ): { abort: boolean; sanitizedText?: string } =>
      checkMidStreamDegeneration(cleanSourceText, accumulatedText)

    let lastError: unknown = null
    let succeeded = false
    let usedBackend: 'openrouter' | 'gemini' = activeTranslator
    let usedModel =
      activeTranslator === 'openrouter' ? config.openRouterModel : config.geminiModel
    let fullOutput = ''
    let streamedText = ''
    let abortedForDegeneration = false
    let emittedAnyPriorTokens = false

    // Primary Path A: OpenRouter 4-Model Multi-Cloud Chain + Sub-2s Hedged Request Router
    // - Healthy path (<750ms TTFT): 0 Gemini calls, +0.00ms added latency.
    // - Slow OpenRouter (>750ms TTFT): fires parallel Gemini hedge; first valid token wins & aborts loser.
    // - Saturated OpenRouter pool (80/80 in flight): skips OpenRouter in 0ms directly to Gemini pool.
    // - Circuit Breaker: 2 consecutive chain failures open circuit for 45s with HALF-OPEN single-probe gate.
    const hasGeminiBackup = Boolean(config.geminiApiKey)
    const openRouterPoolSaturated =
      isDualBulkhead && hasGeminiBackup && activeBulkhead.openRouter.isGlobalSaturated()
    let geminiAlreadyAttemptedAndFailed = false

    if (activeTranslator === 'openrouter' && config.openRouterApiKey && !openRouterPoolSaturated) {
      const circuitDecision = tryEnterOpenRouterCircuit(hasGeminiBackup)
      if (circuitDecision.allowed) {
        let releaseOrSlot: (() => void) | null = null
        let orSlotBypassedToGemini = false
        if (isDualBulkhead) {
          try {
            releaseOrSlot = await activeBulkhead.openRouter.acquire(
              user.userId,
              clientAbortController.signal
            )
          } catch (orBulkheadErr) {
            if (hasGeminiBackup) {
              orSlotBypassedToGemini = true
            } else {
              throw orBulkheadErr
            }
          }
        }

        let openRouterOutcomeRecorded = false
        let hedgeTimer: ReturnType<typeof setTimeout> | null = null
        const orHedgeAbort = new AbortController()
        const geminiHedgeAbort = new AbortController()
        type HedgeOutcome =
          | { ok: true; text: string; model: string; abortedForDegeneration: boolean }
          | { ok: false; error: unknown; emittedPartial: boolean }
        const raceState: {
          winner: 'none' | 'openrouter' | 'gemini'
          geminiHedgePromise: Promise<HedgeOutcome> | null
        } = {
          winner: 'none',
          geminiHedgePromise: null
        }
        const getWinner = (): 'none' | 'openrouter' | 'gemini' => raceState.winner

        try {
          if (!orSlotBypassedToGemini) {
            if (hasGeminiBackup && config.openRouterHedgeDelayMs > 0) {
              hedgeTimer = setTimeout(() => {
                hedgeTimer = null
                if (raceState.winner !== 'none' || isClientDisconnected() || !config.geminiApiKey) {
                  return
                }
                raceState.geminiHedgePromise = (async (): Promise<HedgeOutcome> => {
                  let releaseGemSlot: (() => void) | null = null
                  let hedgeEmitted = false
                  try {
                    if (isDualBulkhead) {
                      releaseGemSlot = await activeBulkhead.gemini.acquire(
                        user.userId,
                        geminiHedgeAbort.signal
                      )
                    }
                    const gemRes = await streamGeminiCandidateChain({
                      apiKey: config.geminiApiKey!,
                      baseUrl: config.geminiBaseUrl,
                      primaryModel: config.geminiModel,
                      systemInstruction,
                      prompt,
                      maxOutputTokens: dynamicMaxTokens,
                      clientSignal: clientAbortController.signal,
                      hedgeAbortSignal: geminiHedgeAbort.signal,
                      isAborted: () => isClientDisconnected() || raceState.winner === 'openrouter',
                      shouldAbortOnOutput: shouldAbortStreamOnDegeneration,
                      onToken: (text) => {
                        if (raceState.winner === 'openrouter' || emittedAnyPriorTokens) return
                        if (raceState.winner === 'none') {
                          raceState.winner = 'gemini'
                          orHedgeAbort.abort()
                        }
                        hedgeEmitted = true
                        streamedText += text
                        sendSseEvent(res, 'token', { text })
                      }
                    })
                    if (gemRes.abortedForDegeneration && raceState.winner === 'none') {
                      raceState.winner = 'gemini'
                      orHedgeAbort.abort()
                    }
                    if (raceState.winner === 'openrouter' || gemRes.text.trim().length === 0) {
                      return {
                        ok: false,
                        error: new Error('Gemini hedge superseded or empty'),
                        emittedPartial: hedgeEmitted
                      }
                    }
                    return {
                      ok: true,
                      text: gemRes.text,
                      model: gemRes.servedModel,
                      abortedForDegeneration: gemRes.abortedForDegeneration
                    }
                  } catch (hedgeErr) {
                    return { ok: false, error: hedgeErr, emittedPartial: hedgeEmitted }
                  } finally {
                    releaseGemSlot?.()
                  }
                })()
              }, config.openRouterHedgeDelayMs)
            }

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
                maxTokens: dynamicMaxTokens,
                ttftTimeoutMs: OPENROUTER_PRIMARY_TTFT_TIMEOUT_MS,
                streamTimeoutMs: OPENROUTER_TOTAL_STREAM_TIMEOUT_MS,
                clientSignal: clientAbortController.signal,
                hedgeAbortSignal: orHedgeAbort.signal,
                isAborted: () => isClientDisconnected() || raceState.winner === 'gemini',
                shouldAbortOnOutput: shouldAbortStreamOnDegeneration,
                onToken: (text) => {
                  if (raceState.winner === 'gemini' || emittedAnyPriorTokens) return
                  if (raceState.winner === 'none') {
                    raceState.winner = 'openrouter'
                    if (hedgeTimer) {
                      clearTimeout(hedgeTimer)
                      hedgeTimer = null
                    }
                    geminiHedgeAbort.abort()
                  }
                  openRouterEmitted = true
                  streamedText += text
                  sendSseEvent(res, 'token', { text })
                }
              })
              if (isClientDisconnected()) {
                return
              }
              if (raceState.winner !== 'gemini' && attemptResult.text.trim().length > 0) {
                if (raceState.winner === 'none') {
                  raceState.winner = 'openrouter'
                }
                if (hedgeTimer) {
                  clearTimeout(hedgeTimer)
                  hedgeTimer = null
                }
                geminiHedgeAbort.abort()
                recordOpenRouterSuccess()
                openRouterOutcomeRecorded = true
                fullOutput = attemptResult.text
                abortedForDegeneration = attemptResult.abortedForDegeneration
                usedBackend = 'openrouter'
                usedModel = attemptResult.servedModel
                succeeded = true
              } else if (raceState.winner === 'gemini') {
                throw new Error('OpenRouter exceeded hedge delay; Gemini won TTFT race')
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

              // Attempt 2: Emergency retry inside OpenRouter (Llama 3.1 8B) ONLY if neither provider
              // has emitted tokens yet and a Gemini hedge has not already taken over.
              if (
                raceState.winner === 'none' &&
                !raceState.geminiHedgePromise &&
                !openRouterEmitted &&
                config.openRouterModel !== OPENROUTER_EMERGENCY_MODEL
              ) {
                if (/429|502|503/.test(primaryErrMsg)) {
                  const jitterMs = 60 + Math.floor(Math.random() * 100)
                  await sleepWithAbort(jitterMs, clientAbortController.signal)
                  if (isClientDisconnected()) {
                    return
                  }
                }
                if (raceState.winner === 'none') {
                  try {
                    const emergencyResult = await streamOpenRouterChat({
                      apiKey: config.openRouterApiKey,
                      baseUrl: config.openRouterBaseUrl,
                      model: OPENROUTER_EMERGENCY_MODEL,
                      systemInstruction,
                      prompt,
                      temperature: 0.1,
                      maxTokens: dynamicMaxTokens,
                      ttftTimeoutMs: OPENROUTER_EMERGENCY_TTFT_TIMEOUT_MS,
                      streamTimeoutMs: OPENROUTER_TOTAL_STREAM_TIMEOUT_MS,
                      clientSignal: clientAbortController.signal,
                      hedgeAbortSignal: orHedgeAbort.signal,
                      isAborted: () => isClientDisconnected() || raceState.winner === 'gemini',
                      shouldAbortOnOutput: shouldAbortStreamOnDegeneration,
                      onToken: (text) => {
                        if (raceState.winner === 'gemini' || emittedAnyPriorTokens) return
                        if (raceState.winner === 'none') {
                          raceState.winner = 'openrouter'
                          if (hedgeTimer) {
                            clearTimeout(hedgeTimer)
                            hedgeTimer = null
                          }
                          geminiHedgeAbort.abort()
                        }
                        openRouterEmitted = true
                        streamedText += text
                        sendSseEvent(res, 'token', { text })
                      }
                    })
                    if (isClientDisconnected()) {
                      return
                    }
                    if (getWinner() !== 'gemini' && emergencyResult.text.trim().length > 0) {
                      if (raceState.winner === 'none') {
                        raceState.winner = 'openrouter'
                      }
                      if (hedgeTimer) {
                        clearTimeout(hedgeTimer)
                        hedgeTimer = null
                      }
                      geminiHedgeAbort.abort()
                      recordOpenRouterSuccess()
                      openRouterOutcomeRecorded = true
                      fullOutput = emergencyResult.text
                      abortedForDegeneration = emergencyResult.abortedForDegeneration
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
              }

              // Release OpenRouter bulkhead slot before awaiting any in-flight Gemini hedge
              releaseOrSlot?.()
              releaseOrSlot = null

              if (!succeeded && raceState.geminiHedgePromise) {
                const hedgeRes = await raceState.geminiHedgePromise
                if (isClientDisconnected()) {
                  return
                }
                if (hedgeRes.ok) {
                  recordOpenRouterFailure(
                    hasGeminiBackup,
                    circuitDecision.isHalfOpenProbe,
                    config.openRouterModel,
                    primaryErrMsg
                  )
                  openRouterOutcomeRecorded = true
                  fullOutput = hedgeRes.text
                  abortedForDegeneration = hedgeRes.abortedForDegeneration
                  usedBackend = 'gemini'
                  usedModel = hedgeRes.model
                  succeeded = true
                } else {
                  if (hedgeRes.emittedPartial) {
                    emittedAnyPriorTokens = true
                  } else {
                    geminiAlreadyAttemptedAndFailed = true
                  }
                  lastError = hedgeRes.error || lastError
                }
              }

              if (!succeeded) {
                recordOpenRouterFailure(
                  hasGeminiBackup,
                  circuitDecision.isHalfOpenProbe,
                  config.openRouterModel,
                  primaryErrMsg
                )
                openRouterOutcomeRecorded = true
                if (!hasGeminiBackup) {
                  throw lastError
                }
              }
            }
          }
        } finally {
          if (hedgeTimer) {
            clearTimeout(hedgeTimer)
            hedgeTimer = null
          }
          if (!succeeded && raceState.winner !== 'gemini') {
            geminiHedgeAbort.abort()
          }
          releaseOrSlot?.()
          if (circuitDecision.isHalfOpenProbe && !openRouterOutcomeRecorded) {
            openRouterHalfOpenProbeInFlight = false
          }
        }
      }
    }

    // Path B: Gemini (Primary when TRANSLATION_PROVIDER=gemini / no OpenRouter key, circuit OPEN, or fallback)
    if (
      !succeeded &&
      !geminiAlreadyAttemptedAndFailed &&
      !isClientDisconnected() &&
      config.geminiApiKey
    ) {
      let releaseGemSlot: (() => void) | null = null
      try {
        if (isDualBulkhead) {
          releaseGemSlot = await activeBulkhead.gemini.acquire(
            user.userId,
            clientAbortController.signal
          )
        }
        const gemResult = await streamGeminiCandidateChain({
          apiKey: config.geminiApiKey,
          baseUrl: config.geminiBaseUrl,
          primaryModel: config.geminiModel,
          systemInstruction,
          prompt,
          maxOutputTokens: dynamicMaxTokens,
          clientSignal: clientAbortController.signal,
          isAborted: isClientDisconnected,
          shouldAbortOnOutput: shouldAbortStreamOnDegeneration,
          onToken: (text) => {
            if (!emittedAnyPriorTokens) {
              streamedText += text
              sendSseEvent(res, 'token', { text })
            }
          }
        })
        if (isClientDisconnected()) return
        fullOutput = gemResult.text
        abortedForDegeneration = gemResult.abortedForDegeneration
        if (emittedAnyPriorTokens) {
          // Force unified post-stream replace to overwrite partial tokens from failed primary provider
          streamedText = ''
        }
        usedBackend = 'gemini'
        usedModel = gemResult.servedModel
        succeeded = true
      } catch (gemErr) {
        lastError = gemErr
      } finally {
        releaseGemSlot?.()
      }
    }

    if (isClientDisconnected()) {
      return
    }

    if (!succeeded) {
      throw lastError || new Error('All configured translation models unavailable.')
    }

    // Post-stream deterministic meta-commentary & repetition loop sanitizer.
    // Emits `event: replace` before `done` whenever output was mid-stream truncated or sanitized.
    const postSanitized = sanitizeTranslationOutput(cleanSourceText, fullOutput)
    if (postSanitized.modified && postSanitized.text.trim().length > 0) {
      fullOutput = postSanitized.text
    }
    if (
      !isClientDisconnected() &&
      fullOutput.trim().length > 0 &&
      (abortedForDegeneration || fullOutput !== streamedText)
    ) {
      sendSseEvent(res, 'replace', { text: fullOutput })
      streamedText = fullOutput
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
            maxTokens: dynamicMaxTokens,
            clientSignal: clientAbortController.signal
          })
        } else if (config.geminiApiKey) {
          const client = getGenAiClient(config.geminiApiKey, config.geminiBaseUrl)
          const isCorrectiveGemini3 = usedModel.includes('gemini-3')
          const correctiveResponse = await client.models.generateContent({
            model: usedModel,
            contents: correctivePrompt,
            config: {
              systemInstruction,
              temperature: 0.05,
              maxOutputTokens: dynamicMaxTokens,
              ...(isCorrectiveGemini3
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : {})
            }
          })
          correctedText = correctiveResponse.text?.trim() || ''
        }

        const sanitizedCorrected = sanitizeTranslationOutput(cleanSourceText, correctedText)
        const finalCorrected = sanitizedCorrected.text.trim()

        if (
          !isClientDisconnected() &&
          finalCorrected.length > 0 &&
          !isLikelyUntranslatedSameLanguage(cleanSourceText, finalCorrected, sourceLang, targetLang)
        ) {
          sendSseEvent(res, 'replace', { text: finalCorrected })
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
    releaseBulkheadSlot?.()
    res.removeListener('close', onResClose)
  }
}
