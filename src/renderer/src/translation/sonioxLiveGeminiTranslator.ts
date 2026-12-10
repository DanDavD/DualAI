/**
 * DUALAI - Dedicated Live Real-Time Gemini Streaming Orchestrator for Soniox STT-Only
 * Strictly isolated from the Deepgram + Gemini pipeline (ParagraphTurnAccumulator /
 * IncrementalTurnLedger) so Soniox operates with its native baseline responsiveness:
 * - Trusts Soniox's native 15-speaker diarization, multilingual ID, and clean finalized words.
 * - Translates finalized clauses simultaneously via live Gemini SSE token streaming
 *   (~250-350ms TTFT) WITHOUT re-translating earlier clauses (strictly O(N) cost: ~$0.01/hr).
 * - Protects medical dosages and questions against cross-frame BPE subword/punctuation
 *   mutations ("5" -> "500", "met" -> "metformin", "pills" -> "pills?") by tracking per-slot
 *   word spans and re-translating ONLY a mutated boundary slot in place.
 * - Clears truncated mid-stream text on error, retries failed clauses once, never commits
 *   partial omitted clauses as complete, and strictly prevents stale/discarded draft overwrites.
 */

import { ChannelId } from '../../../types/audio'
import { DomainId } from '../../../types/domain'
import { TranscriptUtterance } from '../../../types/stt'
import { DialogueTurn, TranslationResult } from '../../../types/translation'

export interface SonioxLiveClauseRequest {
  turnId: string
  clauseId: string
  channelId: ChannelId
  speakerId?: string
  speakerLabel: string
  sourceLang: string
  targetLang: string
  operatingMode: 'translate' | 'conversation'
  domainId: DomainId
  sourceClauseText: string
  priorClausesHistory: DialogueTurn[]
  timestampMs: number
  /** True when this request is a non-blocking background full-sentence polish pass spanning >= 2 live slots. */
  isSentencePolish?: boolean
  onToken: (accumulatedClauseText: string) => void
  onComplete: (result: TranslationResult) => void
  onError: (error: Error) => void
}

export interface SonioxLiveUpdateSnapshot {
  turnId: string
  channelId: ChannelId
  isCommitted: boolean
  isFullySettled: boolean
  hasAnyTranslation: boolean
  hasFailedSlot: boolean
  committedUtterance: TranscriptUtterance | null
  result: TranslationResult
  erroredAll: boolean
  lastErrorMessage?: string
}

export interface SonioxLiveTranslatorCallbacks {
  dispatchClause: (request: SonioxLiveClauseRequest) => void
  onLiveUpdate: (snapshot: SonioxLiveUpdateSnapshot) => void
  cancelClause?: (clauseId: string) => void
}

export interface SonioxLiveTranslatorConfig {
  /**
   * 'atomic_on_commit' (default): Silently pre-translates finalized clauses in the background
   * while the speaker talks (zero live draft flicker), reveals the full translation in-place
   * inside the SAME paragraph box after `inPlacePauseRevealMs` (default 450ms) of silence so
   * interpretation is ready in 0.5-0.9s WITHOUT splitting paragraphs, and promotes atomically
   * on commit (0ms when already revealed, ~300ms on instant mid-sentence speaker/language switch).
   * 'live_stream': Streams clause translations live onto the draft row while speaking.
   */
  revealMode?: 'atomic_on_commit' | 'live_stream'
  /** Silence window (ms) with unchanged visible text before fast in-place reveal inside the same box (default 450ms; 0 disables). */
  inPlacePauseRevealMs?: number
  /** Number of unpunctuated finalized words that trigger a background/live clause (default 7 in atomic mode, 4 in live_stream). */
  runOnChunkWords?: number
  /** Fast pause flush before translating remaining finalized words in live_stream mode (default 180ms). */
  breathPauseMs?: number
  /** Longer anti-fragmentation flush window while live interim speech is still streaming (default 900ms in atomic mode, 450ms in live_stream). */
  activeInterimBreathMs?: number
  /** Maximum prior clauses from the same paragraph passed as context (default 2). */
  maxPriorContextClauses?: number
  /** Maximum automatic retries per failed clause before surfacing error (default 1). */
  maxSlotRetries?: number
  /**
   * When true (default in live_stream mode), dispatches a non-blocking background full-sentence
   * polish pass for completed sentences spanning >= 2 live slots, seamlessly replacing fragmented
   * clauses on completion without delaying commit settlement.
   */
  enableSentencePolish?: boolean
  /**
   * When true (default), protects unpunctuated clause boundaries against dangling auxiliaries,
   * prepositions, articles, pronouns, and filler commas. Primarily exposed for A/B benchmarking.
   */
  enableSyntacticGuard?: boolean
}

interface LiveClauseSlot {
  clauseId: string
  activeRequestId: string | null
  attemptId: number
  startWordIdx: number
  endWordIdx: number
  sourceWords: string[]
  sourceText: string
  streamedText: string
  finalText: string | null
  status: 'streaming' | 'complete' | 'error'
  retries: number
}

interface SentencePolishJob {
  polishId: string
  activeRequestId: string | null
  attemptId: number
  startSlotIdx: number
  endSlotIdx: number
  sourceText: string
  polishedText: string | null
  status: 'streaming' | 'complete' | 'error'
}

interface SonioxTurnState {
  turnId: string
  channelId: ChannelId
  speakerId?: string
  speakerLabel: string
  sourceLang: string
  targetLang: string
  operatingMode: 'translate' | 'conversation'
  domainId: DomainId
  timestampMs: number
  latestFullSourceText: string
  lastObservedFullText: string
  claimedWordCount: number
  lastObservedFinalizedCount: number
  lastHasLiveInterim: boolean
  deferredDanglingBreathSinceMs: number | null
  slots: LiveClauseSlot[]
  inFlightClauseIds: Set<string>
  polishJobs: SentencePolishJob[]
  inFlightPolishIds: Set<string>
  breathTimer: ReturnType<typeof setTimeout> | null
  pauseRevealTimer: ReturnType<typeof setTimeout> | null
  pauseRevealSlot: LiveClauseSlot | null
  hasRevealedInPlace: boolean
  lastRevealedText: string
  isCommitted: boolean
  committedAtMs: number | null
  committedUtterance: TranscriptUtterance | null
  lastTimeToFirstTokenMs: number
  lastTotalDurationMs: number
  lastEndToEndLatencyMs: number
  lastErrorMessage?: string
}

const DEFAULT_REVEAL_MODE: 'atomic_on_commit' | 'live_stream' = 'atomic_on_commit'
const DEFAULT_IN_PLACE_PAUSE_REVEAL_MS = 450
const DEFAULT_ATOMIC_RUN_ON_CHUNK_WORDS = 7
const DEFAULT_LIVE_RUN_ON_CHUNK_WORDS = 4
const DEFAULT_BREATH_PAUSE_MS = 180
const DEFAULT_ATOMIC_ACTIVE_INTERIM_BREATH_MS = 900
const DEFAULT_LIVE_ACTIVE_INTERIM_BREATH_MS = 450
const DEFAULT_MAX_PRIOR_CONTEXT_CLAUSES = 2
const DEFAULT_MAX_SLOT_RETRIES = 1
const MAX_TRACKED_TURNS = 40
const STALE_COMMITTED_TURN_MS = 60_000

const CLAUSE_PUNCT_REGEX = /[.!?。？！,;:]["”'»)]*$/
const SENTENCE_END_PUNCT_REGEX = /[.!?。？！]["”'»)]*$/

const FILLER_WORDS = new Set<string>(['um', 'uh', 'er', 'eh', 'em'])

const DANGLING_END_WORDS = new Set<string>([
  // English auxiliaries, modals, prepositions, articles, conjunctions, pronouns, determiners, fillers
  'i', 'you', 'he', 'she', 'we', 'they',
  'a', 'an', 'the', 'this', 'these', 'those', 'my', 'your', 'his', 'her', 'our', 'their', 'its',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'about', 'into', 'as', 'than',
  'that', 'which', 'who', 'and', 'or', 'but', 'so', 'if', 'because', 'when', 'where', 'while',
  'have', 'has', 'had', 'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'do', 'does', 'did',
  'dont', 'doesnt', 'didnt', 'wont', 'wouldnt', 'cant', 'couldnt', 'shouldnt',
  'ive', 'youve', 'weve', 'theyve', 'im', 'youre', 'hes', 'shes', 'theyre',
  'gonna', 'wanna', 'gotta',
  'just', 'very', 'really', 'not', 'no', 'let', 'make', 'get',
  'um', 'uh', 'er',
  // Spanish equivalents
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'de', 'del', 'al', 'a', 'en', 'con', 'por', 'para', 'sin', 'sobre', 'entre',
  'que', 'y', 'o', 'pero', 'porque', 'si', 'como',
  'me', 'te', 'se', 'le', 'les', 'nos', 'lo',
  'he', 'has', 'ha', 'hemos', 'han', 'habia', 'había',
  'estoy', 'esta', 'está', 'estan', 'están',
  'voy', 'va', 'van', 'quiero', 'quiere', 'puedo', 'puede', 'ser', 'estar',
  'muy', 'tan', 'eh', 'em',
  'mi', 'tu', 'su', 'sus', 'mis', 'tus', 'este', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas'
])

const CLAUSE_BREAK_BEFORE_WORDS = new Set<string>([
  'and', 'but', 'so', 'because', 'that', 'which', 'while', 'when', 'where',
  'y', 'pero', 'porque', 'que', 'para', 'cuando'
])

function normalizeGuardWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

function isDanglingWord(word: string): boolean {
  const norm = normalizeGuardWord(word)
  return norm.length > 0 && DANGLING_END_WORDS.has(norm)
}

function isFillerWord(word: string): boolean {
  const norm = normalizeGuardWord(word)
  return norm.length > 0 && FILLER_WORDS.has(norm)
}

function isClauseBreakStart(words: string[], idx: number): boolean {
  if (idx < 0 || idx >= words.length) return false
  const norm = normalizeGuardWord(words[idx])
  if (CLAUSE_BREAK_BEFORE_WORDS.has(norm)) return true
  if (
    norm === 'to' &&
    idx + 2 < words.length &&
    normalizeGuardWord(words[idx + 1]) === 'make' &&
    normalizeGuardWord(words[idx + 2]) === 'sure'
  ) {
    return true
  }
  return false
}

/**
 * Selects a syntactically safe exclusive cut index (`takeCount`) for `unclaimed.slice(0, takeCount)`
 * during Trigger B (unpunctuated run-on speech), or returns `-1` to defer claiming by at most
 * 1-2 words (strictly bounded by `hardCap = runOnChunkWords + 2`) when the candidate ending word
 * is a dangling auxiliary, modal, preposition, article, pronoun, or filler.
 */
export function findSafeSyntacticCutIndex(
  unclaimed: string[],
  runOnChunkWords: number,
  hasLiveInterim: boolean
): number {
  const safeRunOn = Math.max(3, runOnChunkWords)
  const effectiveThreshold = hasLiveInterim ? safeRunOn + 1 : safeRunOn
  if (unclaimed.length < effectiveThreshold) {
    return -1
  }

  const maxTake = hasLiveInterim ? unclaimed.length - 1 : unclaimed.length
  const hardCap = safeRunOn + 2
  const searchMax = Math.min(maxTake, hardCap)
  const minTake = Math.max(3, safeRunOn - 1)

  // 1. Prefer a natural clause break right before a conjunction or "to make sure" within [minTake .. searchMax]
  for (let cut = minTake; cut <= searchMax; cut++) {
    if (isClauseBreakStart(unclaimed, cut) && !isDanglingWord(unclaimed[cut - 1])) {
      return cut
    }
  }

  // 2. Check the preferred candidate cut (up to hardCap when a multi-word batch arrived)
  const preferred = Math.min(maxTake, hardCap)
  if (!isDanglingWord(unclaimed[preferred - 1])) {
    return preferred
  }

  // 3. Candidate ending word is dangling:
  //    If below hardCap (runOnChunkWords + 2), defer 1-2 words so the next content word finishes the phrase.
  if (maxTake < hardCap) {
    return -1
  }

  // 4. Hard cap reached: never hold beyond runOnChunkWords + 2 words.
  //    Walk backward inside [minTake .. hardCap] to land on the nearest clean content word.
  for (let cut = searchMax; cut >= minTake; cut--) {
    if (!isDanglingWord(unclaimed[cut - 1])) {
      return cut
    }
  }

  return searchMax
}

function splitWords(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  return trimmed.split(/\s+/).filter(Boolean)
}

function wordsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function joinClauseTranslations(parts: string[]): string {
  let out = ''
  for (const raw of parts) {
    const clean = raw.trim()
    if (!clean) continue
    if (!out) {
      out = clean
    } else if (/^[,.;:!?。？！)\]"”'»]/.test(clean)) {
      out += clean
    } else {
      out += ` ${clean}`
    }
  }
  return out
}

export class SonioxLiveGeminiTranslator {
  private callbacks: SonioxLiveTranslatorCallbacks
  private revealMode: 'atomic_on_commit' | 'live_stream'
  private inPlacePauseRevealMs: number
  private runOnChunkWords: number
  private breathPauseMs: number
  private activeInterimBreathMs: number
  private maxPriorContextClauses: number
  private maxSlotRetries: number
  private enableSentencePolish: boolean
  private enableSyntacticGuard: boolean
  private turns: Map<string, SonioxTurnState> = new Map()
  private activeDraftTurnByChannel: Map<ChannelId, string> = new Map()
  private clauseSeq: number = 0

  constructor(callbacks: SonioxLiveTranslatorCallbacks, config?: SonioxLiveTranslatorConfig) {
    this.callbacks = callbacks
    this.revealMode = config?.revealMode ?? DEFAULT_REVEAL_MODE
    this.inPlacePauseRevealMs =
      this.revealMode === 'atomic_on_commit'
        ? Math.max(0, config?.inPlacePauseRevealMs ?? DEFAULT_IN_PLACE_PAUSE_REVEAL_MS)
        : 0
    const defaultRunOn =
      this.revealMode === 'atomic_on_commit'
        ? DEFAULT_ATOMIC_RUN_ON_CHUNK_WORDS
        : DEFAULT_LIVE_RUN_ON_CHUNK_WORDS
    const defaultActiveInterim =
      this.revealMode === 'atomic_on_commit'
        ? DEFAULT_ATOMIC_ACTIVE_INTERIM_BREATH_MS
        : DEFAULT_LIVE_ACTIVE_INTERIM_BREATH_MS
    this.runOnChunkWords = Math.max(3, config?.runOnChunkWords ?? defaultRunOn)
    this.breathPauseMs = Math.max(80, config?.breathPauseMs ?? DEFAULT_BREATH_PAUSE_MS)
    this.activeInterimBreathMs = Math.max(
      this.breathPauseMs,
      config?.activeInterimBreathMs ?? Math.max(this.breathPauseMs * 2, defaultActiveInterim)
    )
    this.maxPriorContextClauses = Math.max(
      1,
      config?.maxPriorContextClauses ?? DEFAULT_MAX_PRIOR_CONTEXT_CLAUSES
    )
    this.maxSlotRetries = Math.max(0, config?.maxSlotRetries ?? DEFAULT_MAX_SLOT_RETRIES)
    this.enableSentencePolish =
      config?.enableSentencePolish ?? (this.revealMode === 'live_stream')
    this.enableSyntacticGuard = config?.enableSyntacticGuard ?? true
  }

  public getCurrentTranslation(turnId: string): TranslationResult | null {
    const entry = this.turns.get(turnId)
    if (!entry) return null
    if (this.revealMode === 'atomic_on_commit') {
      if (entry.isCommitted) {
        if (entry.inFlightClauseIds.size > 0) return null
        const assembled = this.assembleTranslatedText(entry)
        if (!assembled) return null
        return this.buildResult(entry, assembled, this.hasFailedSlot(entry))
      }
      if (!entry.lastRevealedText) {
        return null
      }
      return this.buildResult(entry, entry.lastRevealedText, this.hasFailedSlot(entry), true)
    }
    const assembled = this.assembleTranslatedText(entry)
    if (!assembled) return null
    return this.buildResult(entry, assembled, this.hasFailedSlot(entry))
  }

  /**
   * Explicitly discards an uncommitted draft turn (e.g. provisional-only or duplicate-suppressed
   * turn dropped by SonioxStreamAssembler) so its timers and state cannot leak or overwrite.
   */
  public discardTurn(turnId: string): void {
    const entry = this.turns.get(turnId)
    if (!entry || entry.isCommitted) return
    this.clearBreathTimer(entry)
    this.clearPauseRevealTimer(entry)
    this.abortTurnPolishes(entry)
    for (const slot of entry.slots) {
      this.abortSlot(slot)
    }
    if (entry.pauseRevealSlot) {
      this.abortSlot(entry.pauseRevealSlot)
      entry.pauseRevealSlot = null
    }
    if (this.activeDraftTurnByChannel.get(entry.channelId) === turnId) {
      this.activeDraftTurnByChannel.delete(entry.channelId)
    }
    this.turns.delete(turnId)
  }

  /**
   * Ingests a live Soniox draft snapshot from SonioxStreamAssembler.
   * Claims newly finalized words into O(N) live-streaming clause requests immediately on
   * clause punctuation, >= 4 run-on words (holding back 1 trailing word while live interim
   * speech is active to prevent mid-word BPE splits), a fast 180ms pause breath when live
   * speech stops, or a 450ms anti-fragmentation flush window for 2-3 word phrases mid-speech.
   */
  public ingestDraft(params: {
    utterance: TranscriptUtterance
    sourceLang: string
    targetLang: string
    operatingMode: 'translate' | 'conversation'
    domainId: DomainId
  }): void {
    const { utterance, sourceLang, targetLang, operatingMode, domainId } = params

    // Auto-discard any orphaned earlier uncommitted draft on the same channel (prevents timer/memory leak)
    const prevDraftId = this.activeDraftTurnByChannel.get(utterance.channelId)
    if (prevDraftId && prevDraftId !== utterance.id) {
      this.discardTurn(prevDraftId)
    }
    this.activeDraftTurnByChannel.set(utterance.channelId, utterance.id)

    const entry = this.getOrCreateTurn({
      utterance,
      sourceLang,
      targetLang,
      operatingMode,
      domainId
    })
    if (entry.isCommitted) return

    const directionFlipped =
      entry.sourceLang !== sourceLang || entry.targetLang !== targetLang

    entry.latestFullSourceText = utterance.text
    entry.speakerId = utterance.speakerId ?? entry.speakerId
    entry.speakerLabel = utterance.speakerLabel || entry.speakerLabel
    entry.sourceLang = sourceLang
    entry.targetLang = targetLang
    entry.domainId = domainId

    // If SonioxStreamAssembler corrected a sticky filler-induced language tag mid-turn (e.g. EN -> ES
    // flipped to ES -> EN once Spanish clauses arrived), abort prior wrong-direction clauses, notify
    // live_stream UI to clear stale wrong-direction text, and re-translate cleanly in the new direction.
    if (directionFlipped && (entry.slots.length > 0 || entry.pauseRevealSlot)) {
      this.resetTurnSlotsForDirectionFlip(entry)
      if (this.revealMode === 'live_stream') {
        this.emitUpdate(entry)
      }
    }

    const normalizedFullText = utterance.text.trim()
    const fullTextChanged = normalizedFullText !== entry.lastObservedFullText
    entry.lastObservedFullText = normalizedFullText

    // Whenever new speech arrives on an already-revealed draft, pause further in-place
    // emissions until the speaker pauses again (450ms) or commits, while preserving
    // entry.lastRevealedText on screen so there is zero blank flash.
    if (this.revealMode === 'atomic_on_commit' && this.inPlacePauseRevealMs > 0) {
      if (fullTextChanged) {
        entry.hasRevealedInPlace = false
        this.scheduleInPlacePauseReveal(entry, normalizedFullText)
      } else if (!entry.pauseRevealTimer && !entry.hasRevealedInPlace && normalizedFullText) {
        this.scheduleInPlacePauseReveal(entry, normalizedFullText)
      }
    }

    const finalizedSource = (utterance.finalizedText ?? '').trim()
    const finalizedWords = splitWords(finalizedSource)
    const hasLiveInterim = Boolean(utterance.interimText?.trim())
    const finalizedChanged = finalizedWords.length !== entry.lastObservedFinalizedCount
    const interimStateChanged = hasLiveInterim !== entry.lastHasLiveInterim
    entry.lastObservedFinalizedCount = finalizedWords.length
    entry.lastHasLiveInterim = hasLiveInterim

    // Reconcile last claimed slot if BPE suffix ("5"->"500", "met"->"metformin") or "?"/"!" mutated it
    this.reconcileLastSlotMutation(entry, finalizedWords)

    if (finalizedWords.length <= entry.claimedWordCount) {
      this.clearBreathTimer(entry)
      return
    }

    // If neither the finalized word count nor the active-interim state changed, keep any
    // armed breath timer running undisturbed so interim frame noise cannot starve or thrash it.
    if (!finalizedChanged && !interimStateChanged && entry.breathTimer) {
      return
    }

    this.clearBreathTimer(entry)

    // Loop so multiple ready clauses arriving in one Soniox batch dispatch cleanly in order
    while (finalizedWords.length > entry.claimedWordCount) {
      const unclaimed = finalizedWords.slice(entry.claimedWordCount)

      // Trigger A (0ms): Clause or sentence punctuation boundary
      // Always honor sentence-ending punctuation (.!?); when syntactic guard is enabled, skip
      // dangling/filler words on soft commas (,;:) so chunks never terminate on "um," / "uh," / "And,".
      const minSoftPunctWords = this.revealMode === 'atomic_on_commit' ? 3 : 2
      let punctCutIdx = -1
      for (let i = unclaimed.length - 1; i >= 0; i--) {
        if (CLAUSE_PUNCT_REGEX.test(unclaimed[i])) {
          const isSentenceEnd = SENTENCE_END_PUNCT_REGEX.test(unclaimed[i])
          if (isSentenceEnd) {
            punctCutIdx = i
            break
          }
          if (
            i + 1 >= minSoftPunctWords &&
            (!this.enableSyntacticGuard ||
              (!isFillerWord(unclaimed[i]) && !isDanglingWord(unclaimed[i])))
          ) {
            punctCutIdx = i
            break
          }
        }
      }

      if (punctCutIdx >= 0) {
        const startIdx = entry.claimedWordCount
        const chunkWords = unclaimed.slice(0, punctCutIdx + 1)
        entry.claimedWordCount = startIdx + chunkWords.length
        entry.deferredDanglingBreathSinceMs = null
        this.promoteOrDispatchSlot(entry, startIdx, entry.claimedWordCount, chunkWords)
        continue
      }

      // Trigger B (0ms): Long unpunctuated run-on speech (>= runOnChunkWords) with syntactic boundary guard
      let safeCutCount = -1
      if (this.enableSyntacticGuard) {
        safeCutCount = findSafeSyntacticCutIndex(unclaimed, this.runOnChunkWords, hasLiveInterim)
      } else {
        const effectiveRunOnThreshold = hasLiveInterim
          ? this.runOnChunkWords + 1
          : this.runOnChunkWords
        if (unclaimed.length >= effectiveRunOnThreshold) {
          const maxTake = hasLiveInterim ? unclaimed.length - 1 : unclaimed.length
          safeCutCount = Math.max(
            this.runOnChunkWords,
            Math.min(maxTake, this.runOnChunkWords + 2)
          )
        }
      }
      if (safeCutCount > 0) {
        const startIdx = entry.claimedWordCount
        const chunkWords = unclaimed.slice(0, safeCutCount)
        entry.claimedWordCount = startIdx + chunkWords.length
        entry.deferredDanglingBreathSinceMs = null
        this.promoteOrDispatchSlot(entry, startIdx, entry.claimedWordCount, chunkWords)
        continue
      }

      // Trigger C: In atomic_on_commit with in-place pause reveal enabled, do NOT permanently lock
      // short unpunctuated stubs into entry.slots (so if the speaker continues after a 0.6s breath,
      // the full grammatical phrase translates cleanly together!). Ephemeral pauseReveal handles
      // the 450ms fast reveal and promotes cleanly on commit with 0 duplicate calls.
      if (this.revealMode === 'atomic_on_commit' && this.inPlacePauseRevealMs > 0) {
        break
      }

      // Breath/pause micro-timer (for live_stream or commit-only mode with inPlacePauseRevealMs=0)
      const minActiveInterimWords = this.revealMode === 'atomic_on_commit' ? 3 : 2
      const isMeaningfulShortPhrase = hasLiveInterim
        ? unclaimed.length >= minActiveInterimWords
        : unclaimed.length >= 2 ||
          (unclaimed.length === 1 && unclaimed[0].replace(/[^\p{L}\p{N}]/gu, '').length >= 2)

      if (isMeaningfulShortPhrase) {
        const lastWord = unclaimed[unclaimed.length - 1]
        const endsOnDangling = this.enableSyntacticGuard && isDanglingWord(lastWord)
        const now = Date.now()

        // While live interim speech is still active, never fire the short activeInterimBreathMs timer
        // on a dangling function word ("I have", "I will be", "to let", "wouldn't"). Instead defer
        // until the next content word arrives; once a clean content word arrives after >= activeInterimBreathMs
        // elapsed since deferral, dispatch immediately with zero double-wait!
        if (this.enableSyntacticGuard && hasLiveInterim && endsOnDangling) {
          if (entry.deferredDanglingBreathSinceMs === null) {
            entry.deferredDanglingBreathSinceMs = now
          }
          const perWordStallMs = Math.max(520, this.activeInterimBreathMs * 2)
          const maxTotalDeferralMs = Math.max(1600, this.activeInterimBreathMs * 6)
          const remainingFallbackMs = Math.min(
            perWordStallMs,
            Math.max(0, maxTotalDeferralMs - (now - entry.deferredDanglingBreathSinceMs))
          )
          const snapshotStartIdx = entry.claimedWordCount
          const snapshotEndIdx = finalizedWords.length
          const pendingWords = [...unclaimed]
          entry.breathTimer = setTimeout(() => {
            entry.breathTimer = null
            if (this.turns.get(entry.turnId) !== entry || entry.isCommitted) return
            if (entry.claimedWordCount >= snapshotEndIdx) return
            const sliceOffset = entry.claimedWordCount - snapshotStartIdx
            const sliceToSend = pendingWords.slice(Math.max(0, sliceOffset))
            if (sliceToSend.length === 0) return
            const actualStart = entry.claimedWordCount
            entry.claimedWordCount = actualStart + sliceToSend.length
            entry.deferredDanglingBreathSinceMs = null
            this.dispatchNewSlot(entry, actualStart, entry.claimedWordCount, sliceToSend)
          }, remainingFallbackMs)
          break
        }

        if (
          this.enableSyntacticGuard &&
          hasLiveInterim &&
          !endsOnDangling &&
          entry.deferredDanglingBreathSinceMs !== null &&
          now - entry.deferredDanglingBreathSinceMs >= this.activeInterimBreathMs
        ) {
          const startIdx = entry.claimedWordCount
          const chunkWords = [...unclaimed]
          entry.claimedWordCount = startIdx + chunkWords.length
          entry.deferredDanglingBreathSinceMs = null
          this.dispatchNewSlot(entry, startIdx, entry.claimedWordCount, chunkWords)
          continue
        }

        const timerDelayMs = hasLiveInterim ? this.activeInterimBreathMs : this.breathPauseMs
        const snapshotStartIdx = entry.claimedWordCount
        const snapshotEndIdx = finalizedWords.length
        const pendingWords = [...unclaimed]
        entry.breathTimer = setTimeout(() => {
          entry.breathTimer = null
          if (this.turns.get(entry.turnId) !== entry || entry.isCommitted) return
          if (entry.claimedWordCount >= snapshotEndIdx) return
          const sliceOffset = entry.claimedWordCount - snapshotStartIdx
          const sliceToSend = pendingWords.slice(Math.max(0, sliceOffset))
          if (sliceToSend.length === 0) return
          const actualStart = entry.claimedWordCount
          entry.claimedWordCount = actualStart + sliceToSend.length
          entry.deferredDanglingBreathSinceMs = null
          this.dispatchNewSlot(entry, actualStart, entry.claimedWordCount, sliceToSend)
        }, timerDelayMs)
      }
      break
    }
  }

  /**
   * Commits a Soniox paragraph block (triggered by speaker interruption, language switch,
   * long silence pause, <fin>, or monologue cap). Reconciles any BPE/punctuation mutation,
   * promotes matching in-place pause reveal with ZERO duplicate API calls, retries any failed
   * clause once, and dispatches ONLY untranslated trailing tail words.
   */
  public ingestCommit(params: {
    utterance: TranscriptUtterance
    sourceLang: string
    targetLang: string
    operatingMode: 'translate' | 'conversation'
    domainId: DomainId
  }): void {
    const { utterance, sourceLang, targetLang, operatingMode, domainId } = params
    if (this.activeDraftTurnByChannel.get(utterance.channelId) === utterance.id) {
      this.activeDraftTurnByChannel.delete(utterance.channelId)
    }

    const entry = this.getOrCreateTurn({
      utterance,
      sourceLang,
      targetLang,
      operatingMode,
      domainId
    })
    this.clearBreathTimer(entry)
    this.clearPauseRevealTimer(entry)

    const directionFlipped =
      entry.sourceLang !== sourceLang || entry.targetLang !== targetLang

    entry.isCommitted = true
    if (entry.committedAtMs === null) {
      entry.committedAtMs = Date.now()
    }
    entry.committedUtterance = utterance
    entry.latestFullSourceText = utterance.text
    entry.lastObservedFullText = utterance.text.trim()
    entry.speakerId = utterance.speakerId ?? entry.speakerId
    entry.speakerLabel = utterance.speakerLabel || entry.speakerLabel
    entry.sourceLang = sourceLang
    entry.targetLang = targetLang
    entry.domainId = domainId

    if (directionFlipped && (entry.slots.length > 0 || entry.pauseRevealSlot)) {
      this.resetTurnSlotsForDirectionFlip(entry)
    }

    const committedWords = splitWords(utterance.text)

    // 1. Reconcile any BPE suffix or trailing '?'/'!' mutation on the last claimed slot
    this.reconcileLastSlotMutation(entry, committedWords)

    // 2. Retry any failed slot once on commit so transient errors never drop medical clauses
    for (const slot of entry.slots) {
      if (slot.status === 'error' && slot.retries <= this.maxSlotRetries) {
        slot.retries += 1
        this.executeSlotRequest(entry, slot)
      }
    }

    // 3. Promote matching ephemeral pauseReveal (0 duplicate API calls!) or dispatch ONLY unclaimed tail
    if (committedWords.length > entry.claimedWordCount) {
      const startIdx = entry.claimedWordCount
      const tailWords = committedWords.slice(startIdx)
      entry.claimedWordCount = committedWords.length
      entry.deferredDanglingBreathSinceMs = null
      this.promoteOrDispatchSlot(entry, startIdx, entry.claimedWordCount, tailWords)
    } else if (entry.pauseRevealSlot) {
      this.abortSlot(entry.pauseRevealSlot)
      entry.pauseRevealSlot = null
    }

    // 4. Schedule non-blocking sentence polish for any multi-slot completed/trailing sentence
    //    (NEVER blocks isFullySettled so commit settlement latency stays +0ms!)
    this.scheduleCompletedSentencePolishes(entry, true)

    this.emitUpdate(entry)
    this.pruneSettledTurns()
  }

  public discardUncommittedDrafts(): void {
    for (const [turnId, entry] of this.turns.entries()) {
      if (entry.isCommitted) continue
      this.clearBreathTimer(entry)
      this.clearPauseRevealTimer(entry)
      this.abortTurnPolishes(entry)
      for (const slot of entry.slots) {
        this.abortSlot(slot)
      }
      if (entry.pauseRevealSlot) {
        this.abortSlot(entry.pauseRevealSlot)
        entry.pauseRevealSlot = null
      }
      this.turns.delete(turnId)
    }
    this.activeDraftTurnByChannel.clear()
  }

  public reset(): void {
    for (const entry of this.turns.values()) {
      this.clearBreathTimer(entry)
      this.clearPauseRevealTimer(entry)
      this.abortTurnPolishes(entry)
      for (const slot of entry.slots) {
        this.abortSlot(slot)
      }
      if (entry.pauseRevealSlot) {
        this.abortSlot(entry.pauseRevealSlot)
        entry.pauseRevealSlot = null
      }
    }
    this.turns.clear()
    this.activeDraftTurnByChannel.clear()
  }

  private getOrCreateTurn(params: {
    utterance: TranscriptUtterance
    sourceLang: string
    targetLang: string
    operatingMode: 'translate' | 'conversation'
    domainId: DomainId
  }): SonioxTurnState {
    const { utterance, sourceLang, targetLang, operatingMode, domainId } = params
    const existing = this.turns.get(utterance.id)
    if (existing) return existing

    const created: SonioxTurnState = {
      turnId: utterance.id,
      channelId: utterance.channelId,
      speakerId: utterance.speakerId,
      speakerLabel: utterance.speakerLabel,
      sourceLang,
      targetLang,
      operatingMode,
      domainId,
      timestampMs: utterance.timestampMs,
      latestFullSourceText: utterance.text,
      lastObservedFullText: '',
      claimedWordCount: 0,
      lastObservedFinalizedCount: 0,
      lastHasLiveInterim: false,
      deferredDanglingBreathSinceMs: null,
      slots: [],
      inFlightClauseIds: new Set(),
      polishJobs: [],
      inFlightPolishIds: new Set(),
      breathTimer: null,
      pauseRevealTimer: null,
      pauseRevealSlot: null,
      hasRevealedInPlace: false,
      lastRevealedText: '',
      isCommitted: false,
      committedAtMs: null,
      committedUtterance: null,
      lastTimeToFirstTokenMs: 0,
      lastTotalDurationMs: 0,
      lastEndToEndLatencyMs: 0
    }
    this.turns.set(utterance.id, created)
    return created
  }

  private abortSlot(slot: LiveClauseSlot): void {
    slot.attemptId += 1
    if (slot.activeRequestId) {
      const reqId = slot.activeRequestId
      slot.activeRequestId = null
      this.callbacks.cancelClause?.(reqId)
    }
  }

  private promoteOrDispatchSlot(
    entry: SonioxTurnState,
    startWordIdx: number,
    endWordIdx: number,
    chunkWords: string[]
  ): void {
    const pr = entry.pauseRevealSlot
    if (
      pr &&
      pr.status !== 'error' &&
      pr.startWordIdx === startWordIdx &&
      wordsEqual(pr.sourceWords, chunkWords)
    ) {
      entry.pauseRevealSlot = null
      pr.endWordIdx = endWordIdx
      entry.slots.push(pr)
      if (pr.status === 'streaming') {
        entry.inFlightClauseIds.add(pr.clauseId)
      }
      if (!entry.isCommitted) {
        this.scheduleCompletedSentencePolishes(entry, false)
      }
      return
    }
    this.invalidateSupersededPauseReveal(entry)
    this.dispatchNewSlot(entry, startWordIdx, endWordIdx, chunkWords)
  }

  /**
   * Detects when the most recently claimed slot's boundary word mutated in a subsequent
   * Soniox frame (e.g. BPE suffix "5" -> "500" or "met" -> "metformin", or trailing "?" / "!"),
   * and re-dispatches ONLY that slot in place so clinical values and questions are never corrupted.
   */
  private reconcileLastSlotMutation(entry: SonioxTurnState, currentFinalizedWords: string[]): void {
    if (entry.slots.length === 0) return
    const lastSlotIdx = entry.slots.length - 1
    const lastSlot = entry.slots[lastSlotIdx]
    if (currentFinalizedWords.length < lastSlot.endWordIdx) return

    const latestSpan = currentFinalizedWords.slice(lastSlot.startWordIdx, lastSlot.endWordIdx)
    if (wordsEqual(latestSpan, lastSlot.sourceWords)) return

    // Cancel and drop only any polish job whose range includes this mutated slot
    const remainingPolishes: SentencePolishJob[] = []
    for (const job of entry.polishJobs) {
      if (lastSlotIdx >= job.startSlotIdx && lastSlotIdx <= job.endSlotIdx) {
        this.abortPolishJob(entry, job)
      } else {
        remainingPolishes.push(job)
      }
    }
    entry.polishJobs = remainingPolishes

    this.abortSlot(lastSlot)
    lastSlot.retries = 0
    lastSlot.sourceWords = latestSpan
    lastSlot.sourceText = latestSpan.join(' ')
    this.executeSlotRequest(entry, lastSlot)
    if (!entry.isCommitted) {
      this.scheduleCompletedSentencePolishes(entry, false)
    }
  }

  private dispatchNewSlot(
    entry: SonioxTurnState,
    startWordIdx: number,
    endWordIdx: number,
    words: string[]
  ): void {
    const cleanClause = words.join(' ').trim()
    if (!cleanClause) return

    this.clauseSeq += 1
    const slot: LiveClauseSlot = {
      clauseId: `${entry.turnId}-sc-${this.clauseSeq}`,
      activeRequestId: null,
      attemptId: 0,
      startWordIdx,
      endWordIdx,
      sourceWords: [...words],
      sourceText: cleanClause,
      streamedText: '',
      finalText: null,
      status: 'streaming',
      retries: 0
    }

    entry.slots.push(slot)
    this.executeSlotRequest(entry, slot)
    if (!entry.isCommitted) {
      this.scheduleCompletedSentencePolishes(entry, false)
    }
  }

  private buildPriorClausesHistory(entry: SonioxTurnState, beforeSlotIdx: number): DialogueTurn[] {
    const sliceEnd = beforeSlotIdx >= 0 ? beforeSlotIdx : entry.slots.length
    return entry.slots
      .slice(0, sliceEnd)
      .filter(
        (s) =>
          s.status !== 'error' &&
          Boolean(s.sourceText.trim()) &&
          (s.status === 'streaming' || Boolean(s.finalText?.trim()))
      )
      .slice(-this.maxPriorContextClauses)
      .map((s) => ({
        id: `ctx-${s.clauseId}`,
        channelId: entry.channelId,
        speakerLabel: entry.speakerLabel,
        sourceLang: entry.sourceLang,
        targetLang: entry.targetLang,
        sourceText: s.sourceText,
        translatedText: s.status === 'complete' ? s.finalText || '' : s.streamedText.trim(),
        domainId: entry.domainId,
        timestampMs: entry.timestampMs
      }))
  }

  private executeSlotRequest(entry: SonioxTurnState, slot: LiveClauseSlot): void {
    if (slot.activeRequestId) {
      const prevReqId = slot.activeRequestId
      slot.activeRequestId = null
      this.callbacks.cancelClause?.(prevReqId)
    }
    slot.attemptId += 1
    const activeAttempt = slot.attemptId
    const requestId =
      activeAttempt === 1 ? slot.clauseId : `${slot.clauseId}-r${activeAttempt}`
    slot.activeRequestId = requestId

    slot.status = 'streaming'
    slot.streamedText = ''
    slot.finalText = null
    entry.inFlightClauseIds.add(slot.clauseId)

    // In-flight prior-clause context: include immediately preceding non-error slots even while
    // still streaming so parallel chunks see prior grammatical subject/verb tense at +0ms cost.
    const slotIdx = entry.slots.indexOf(slot)
    const priorClausesHistory = this.buildPriorClausesHistory(entry, slotIdx)

    this.callbacks.dispatchClause({
      turnId: entry.turnId,
      clauseId: requestId,
      channelId: entry.channelId,
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      operatingMode: entry.operatingMode,
      domainId: entry.domainId,
      sourceClauseText: slot.sourceText,
      priorClausesHistory,
      timestampMs: entry.timestampMs,
      onToken: (accumulatedClauseText) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt || slot.status !== 'streaming') return
        slot.streamedText = accumulatedClauseText
        if (this.revealMode === 'live_stream') {
          this.emitUpdate(entry)
        }
      },
      onComplete: (result) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
        slot.activeRequestId = null
        slot.finalText = result.translatedText.trim()
        slot.streamedText = slot.finalText
        slot.status = 'complete'
        entry.inFlightClauseIds.delete(slot.clauseId)
        if (result.timeToFirstTokenMs > 0) {
          entry.lastTimeToFirstTokenMs = result.timeToFirstTokenMs
        }
        if (result.totalDurationMs > 0) {
          entry.lastTotalDurationMs = result.totalDurationMs
        }
        if (result.endToEndLatencyMs > 0) {
          entry.lastEndToEndLatencyMs = result.endToEndLatencyMs
        }
        if (
          this.revealMode === 'live_stream' ||
          (entry.isCommitted && entry.inFlightClauseIds.size === 0) ||
          (!entry.isCommitted &&
            entry.hasRevealedInPlace &&
            entry.inFlightClauseIds.size === 0 &&
            (!entry.pauseRevealSlot || entry.pauseRevealSlot.status === 'complete'))
        ) {
          this.emitUpdate(entry)
        }
        this.pruneSettledTurns()
      },
      onError: (error) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
        slot.activeRequestId = null
        // Immediately wipe any truncated partial tokens so mid-stream errors never leak garbage
        slot.streamedText = ''
        slot.finalText = null
        entry.lastErrorMessage = error.message

        if (slot.retries < this.maxSlotRetries) {
          slot.retries += 1
          this.executeSlotRequest(entry, slot)
          return
        }

        slot.status = 'error'
        entry.inFlightClauseIds.delete(slot.clauseId)
        if (
          this.revealMode === 'live_stream' ||
          (entry.isCommitted && entry.inFlightClauseIds.size === 0)
        ) {
          this.emitUpdate(entry)
        }
        this.pruneSettledTurns()
      }
    })
  }

  private scheduleInPlacePauseReveal(entry: SonioxTurnState, normalizedFullText: string): void {
    this.clearPauseRevealTimer(entry)
    const fullWords = splitWords(normalizedFullText)
    const isMeaningful =
      fullWords.length >= 2 ||
      (fullWords.length === 1 && fullWords[0].replace(/[^\p{L}\p{N}]/gu, '').length >= 2)
    if (!isMeaningful) return

    entry.pauseRevealTimer = setTimeout(() => {
      entry.pauseRevealTimer = null
      this.triggerInPlacePauseReveal(entry)
    }, this.inPlacePauseRevealMs)
  }

  private invalidateSupersededPauseReveal(entry: SonioxTurnState): void {
    if (entry.pauseRevealSlot && entry.claimedWordCount > entry.pauseRevealSlot.startWordIdx) {
      this.abortSlot(entry.pauseRevealSlot)
      entry.pauseRevealSlot = null
    }
  }

  /**
   * Fires after `inPlacePauseRevealMs` (default 450ms) of unchanged visible text on an open turn.
   * Translates any remaining unclaimed tail (including stable provisional Soniox words) silently
   * and reveals the complete paragraph inside the SAME box in 0.5-0.9s WITHOUT splitting it.
   */
  private triggerInPlacePauseReveal(entry: SonioxTurnState): void {
    if (this.turns.get(entry.turnId) !== entry || entry.isCommitted) return

    const fullWords = splitWords(entry.latestFullSourceText)
    if (fullWords.length === 0) return

    const tailStartIdx = Math.min(entry.claimedWordCount, fullWords.length)
    const tailWords = fullWords.slice(tailStartIdx)

    if (tailWords.length === 0) {
      if (entry.pauseRevealSlot) {
        this.abortSlot(entry.pauseRevealSlot)
        entry.pauseRevealSlot = null
      }
      entry.hasRevealedInPlace = true
      if (entry.inFlightClauseIds.size === 0) {
        this.emitUpdate(entry)
      }
      return
    }

    const existing = entry.pauseRevealSlot
    if (
      existing &&
      existing.status !== 'error' &&
      existing.startWordIdx === tailStartIdx &&
      wordsEqual(existing.sourceWords, tailWords)
    ) {
      entry.hasRevealedInPlace = true
      if (existing.status === 'complete' && entry.inFlightClauseIds.size === 0) {
        this.emitUpdate(entry)
      }
      return
    }

    if (existing) {
      this.abortSlot(existing)
    }

    const cleanTail = tailWords.join(' ').trim()
    if (!cleanTail) return

    this.clauseSeq += 1
    const pauseSlot: LiveClauseSlot = {
      clauseId: `${entry.turnId}-pr-${this.clauseSeq}`,
      activeRequestId: null,
      attemptId: 0,
      startWordIdx: tailStartIdx,
      endWordIdx: fullWords.length,
      sourceWords: [...tailWords],
      sourceText: cleanTail,
      streamedText: '',
      finalText: null,
      status: 'streaming',
      retries: 0
    }
    entry.pauseRevealSlot = pauseSlot
    entry.hasRevealedInPlace = true
    this.executePauseRevealSlot(entry, pauseSlot)
  }

  private executePauseRevealSlot(entry: SonioxTurnState, slot: LiveClauseSlot): void {
    if (slot.activeRequestId) {
      const prevReqId = slot.activeRequestId
      slot.activeRequestId = null
      this.callbacks.cancelClause?.(prevReqId)
    }
    slot.attemptId += 1
    const activeAttempt = slot.attemptId
    const requestId =
      activeAttempt === 1 ? slot.clauseId : `${slot.clauseId}-r${activeAttempt}`
    slot.activeRequestId = requestId

    slot.status = 'streaming'
    slot.streamedText = ''
    slot.finalText = null

    const priorClausesHistory = this.buildPriorClausesHistory(entry, entry.slots.length)

    this.callbacks.dispatchClause({
      turnId: entry.turnId,
      clauseId: requestId,
      channelId: entry.channelId,
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      operatingMode: entry.operatingMode,
      domainId: entry.domainId,
      sourceClauseText: slot.sourceText,
      priorClausesHistory,
      timestampMs: entry.timestampMs,
      onToken: (accumulatedClauseText) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt || slot.status !== 'streaming') return
        slot.streamedText = accumulatedClauseText
      },
      onComplete: (result) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
        slot.activeRequestId = null
        slot.finalText = result.translatedText.trim()
        slot.streamedText = slot.finalText
        slot.status = 'complete'
        if (result.timeToFirstTokenMs > 0) {
          entry.lastTimeToFirstTokenMs = result.timeToFirstTokenMs
        }
        if (result.totalDurationMs > 0) {
          entry.lastTotalDurationMs = result.totalDurationMs
        }
        if (result.endToEndLatencyMs > 0) {
          entry.lastEndToEndLatencyMs = result.endToEndLatencyMs
        }

        // If Trigger A/B or ingestCommit promoted this in-flight pauseRevealSlot directly into
        // entry.slots, settle cleanly with zero duplicate API calls.
        if (entry.slots.includes(slot)) {
          entry.inFlightClauseIds.delete(slot.clauseId)
          if (
            (entry.isCommitted && entry.inFlightClauseIds.size === 0) ||
            (!entry.isCommitted &&
              entry.hasRevealedInPlace &&
              entry.inFlightClauseIds.size === 0 &&
              (!entry.pauseRevealSlot || entry.pauseRevealSlot.status === 'complete'))
          ) {
            this.emitUpdate(entry)
          }
          this.pruneSettledTurns()
          return
        }

        if (
          entry.pauseRevealSlot === slot &&
          !entry.isCommitted &&
          entry.hasRevealedInPlace &&
          entry.inFlightClauseIds.size === 0
        ) {
          this.emitUpdate(entry)
        }
      },
      onError: (error) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
        slot.activeRequestId = null
        slot.streamedText = ''
        slot.finalText = null
        entry.lastErrorMessage = error.message

        if (slot.retries < this.maxSlotRetries) {
          slot.retries += 1
          this.executePauseRevealSlot(entry, slot)
          return
        }

        slot.status = 'error'
        if (entry.slots.includes(slot)) {
          entry.inFlightClauseIds.delete(slot.clauseId)
          if (entry.isCommitted && entry.inFlightClauseIds.size === 0) {
            this.emitUpdate(entry)
          }
          this.pruneSettledTurns()
        }
      }
    })
  }

  private scheduleCompletedSentencePolishes(
    entry: SonioxTurnState,
    includeTrailingUnpunctuated: boolean
  ): void {
    if (!this.enableSentencePolish) return
    if (entry.slots.length < 2) return

    let sentenceStart = 0
    for (let i = 0; i < entry.slots.length; i++) {
      const slot = entry.slots[i]
      const isSentenceEnd = SENTENCE_END_PUNCT_REGEX.test(slot.sourceText)
      const isTrailingCommitSentence = includeTrailingUnpunctuated && i === entry.slots.length - 1
      if (!isSentenceEnd && !isTrailingCommitSentence) {
        continue
      }

      const spanLen = i - sentenceStart + 1
      if (spanLen >= 2) {
        const alreadyTracked = entry.polishJobs.some(
          (job) => job.startSlotIdx === sentenceStart && job.endSlotIdx === i
        )
        if (!alreadyTracked) {
          // Abort and remove any superseded polish job whose slot range overlaps [sentenceStart..i]
          // (e.g. a second ingestCommit extending an unpunctuated trailing sentence).
          const nonOverlapping: SentencePolishJob[] = []
          for (const existingJob of entry.polishJobs) {
            if (existingJob.startSlotIdx <= i && existingJob.endSlotIdx >= sentenceStart) {
              this.abortPolishJob(entry, existingJob)
            } else {
              nonOverlapping.push(existingJob)
            }
          }
          entry.polishJobs = nonOverlapping

          const fullSentenceSource = entry.slots
            .slice(sentenceStart, i + 1)
            .map((s) => s.sourceText)
            .join(' ')
            .trim()
          if (fullSentenceSource) {
            this.clauseSeq += 1
            const polishJob: SentencePolishJob = {
              polishId: `${entry.turnId}-polish-${this.clauseSeq}`,
              activeRequestId: null,
              attemptId: 0,
              startSlotIdx: sentenceStart,
              endSlotIdx: i,
              sourceText: fullSentenceSource,
              polishedText: null,
              status: 'streaming'
            }
            entry.polishJobs.push(polishJob)
            this.executePolishJob(entry, polishJob)
          }
        }
      }
      sentenceStart = i + 1
    }
  }

  private executePolishJob(entry: SonioxTurnState, job: SentencePolishJob): void {
    if (job.activeRequestId) {
      const prevReqId = job.activeRequestId
      job.activeRequestId = null
      this.callbacks.cancelClause?.(prevReqId)
    }
    job.attemptId += 1
    const activeAttempt = job.attemptId
    const requestId = activeAttempt === 1 ? job.polishId : `${job.polishId}-r${activeAttempt}`
    job.activeRequestId = requestId
    job.status = 'streaming'
    job.polishedText = null
    entry.inFlightPolishIds.add(job.polishId)

    const priorClausesHistory = this.buildPriorClausesHistory(entry, job.startSlotIdx)

    this.callbacks.dispatchClause({
      turnId: entry.turnId,
      clauseId: requestId,
      channelId: entry.channelId,
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      operatingMode: entry.operatingMode,
      domainId: entry.domainId,
      sourceClauseText: job.sourceText,
      priorClausesHistory,
      timestampMs: entry.timestampMs,
      isSentencePolish: true,
      onToken: () => {
        // Keep already-visible live slot translations calm on screen until the full polish finishes
      },
      onComplete: (result) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (job.attemptId !== activeAttempt) return
        job.activeRequestId = null
        entry.inFlightPolishIds.delete(job.polishId)

        const polished = result.translatedText.trim()
        if (polished) {
          job.polishedText = polished
          job.status = 'complete'
          if (
            this.revealMode === 'live_stream' ||
            (entry.isCommitted && entry.inFlightClauseIds.size === 0)
          ) {
            this.emitUpdate(entry)
          }
        } else {
          job.status = 'error'
        }
        this.pruneSettledTurns()
      },
      onError: () => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (job.attemptId !== activeAttempt) return
        job.activeRequestId = null
        job.status = 'error'
        entry.inFlightPolishIds.delete(job.polishId)
        // Silently fall back to live slot translations; optional polish must never surface errors
        this.pruneSettledTurns()
      }
    })
  }

  private abortPolishJob(entry: SonioxTurnState, job: SentencePolishJob): void {
    job.attemptId += 1
    if (job.activeRequestId) {
      const reqId = job.activeRequestId
      job.activeRequestId = null
      this.callbacks.cancelClause?.(reqId)
    }
    entry.inFlightPolishIds.delete(job.polishId)
  }

  private abortTurnPolishes(entry: SonioxTurnState): void {
    for (const job of entry.polishJobs) {
      this.abortPolishJob(entry, job)
    }
    entry.polishJobs = []
    entry.inFlightPolishIds.clear()
  }

  private hasFailedSlot(entry: SonioxTurnState): boolean {
    return entry.slots.some((s, idx) => {
      if (s.status !== 'error') return false
      return !entry.polishJobs.some(
        (j) =>
          j.status === 'complete' &&
          Boolean(j.polishedText) &&
          idx >= j.startSlotIdx &&
          idx <= j.endSlotIdx
      )
    })
  }

  /**
   * Assembles translated clauses strictly in source order.
   * Any completed SentencePolishJob seamlessly replaces its covered live slot span [start..end].
   * Never includes errored slots, and while streaming waits to reveal slot i+1 until slot i
   * has emitted at least its first token so text always flows monotonically left-to-right.
   */
  private assembleTranslatedText(entry: SonioxTurnState): string {
    const completedPolishByStart = new Map<number, SentencePolishJob>()
    for (const job of entry.polishJobs) {
      if (job.status === 'complete' && job.polishedText) {
        completedPolishByStart.set(job.startSlotIdx, job)
      }
    }

    const parts: string[] = []
    let i = 0
    while (i < entry.slots.length) {
      const polishJob = completedPolishByStart.get(i)
      if (polishJob && polishJob.endSlotIdx < entry.slots.length && polishJob.polishedText) {
        parts.push(polishJob.polishedText)
        i = polishJob.endSlotIdx + 1
        continue
      }

      const slot = entry.slots[i]
      i += 1
      if (slot.status === 'error') continue
      const txt = (slot.finalText !== null ? slot.finalText : slot.streamedText).trim()
      if (!txt) {
        // Hold display of later concurrent slots until this earlier in-flight slot starts streaming
        if (slot.status === 'streaming') break
        continue
      }
      parts.push(txt)
    }

    if (
      !entry.isCommitted &&
      entry.pauseRevealSlot &&
      entry.pauseRevealSlot.status === 'complete' &&
      entry.pauseRevealSlot.startWordIdx === entry.claimedWordCount &&
      entry.pauseRevealSlot.finalText
    ) {
      parts.push(entry.pauseRevealSlot.finalText)
    }

    return joinClauseTranslations(parts)
  }

  private buildResult(
    entry: SonioxTurnState,
    assembledText: string,
    hasFailedSlot: boolean,
    isInPlaceSettledReveal: boolean = false
  ): TranslationResult {
    const isFullySettled = entry.isCommitted && entry.inFlightClauseIds.size === 0
    const now = Date.now()
    return {
      id: entry.isCommitted ? `trans-${entry.turnId}` : `draft-${entry.turnId}`,
      utteranceId: entry.turnId,
      channelId: entry.channelId,
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      sourceText: entry.committedUtterance?.text || entry.latestFullSourceText,
      translatedText: assembledText,
      tokens: assembledText
        ? assembledText.split(/\s+/).map((w, idx) => ({
            id: `soniox-gem-${entry.turnId}-${idx}`,
            text: w,
            index: idx,
            timestampMs: now
          }))
        : [],
      isStreaming: isInPlaceSettledReveal ? false : !isFullySettled,
      isComplete: isFullySettled && assembledText.length > 0 && !hasFailedSlot,
      domainId: entry.domainId,
      timeToFirstTokenMs: entry.lastTimeToFirstTokenMs,
      totalDurationMs: entry.lastTotalDurationMs,
      endToEndLatencyMs: entry.lastEndToEndLatencyMs,
      provider: 'gemini-2.0-flash',
      timestampMs: entry.timestampMs
    }
  }

  private emitUpdate(entry: SonioxTurnState): void {
    if (this.revealMode === 'atomic_on_commit' && !entry.isCommitted) {
      if (!entry.hasRevealedInPlace) {
        return
      }
      if (
        entry.inFlightClauseIds.size > 0 ||
        (entry.pauseRevealSlot && entry.pauseRevealSlot.status === 'streaming')
      ) {
        return
      }
      const assembled = this.assembleTranslatedText(entry)
      if (!assembled) return
      entry.lastRevealedText = assembled
      const hasFailedSlot = this.hasFailedSlot(entry)
      this.callbacks.onLiveUpdate({
        turnId: entry.turnId,
        channelId: entry.channelId,
        isCommitted: false,
        isFullySettled: false,
        hasAnyTranslation: true,
        hasFailedSlot,
        committedUtterance: null,
        result: this.buildResult(entry, assembled, hasFailedSlot, true),
        erroredAll: false,
        lastErrorMessage: entry.lastErrorMessage
      })
      return
    }

    const isFullySettled = entry.isCommitted && entry.inFlightClauseIds.size === 0
    const assembledSlots = this.assembleTranslatedText(entry)
    // Preserve lastRevealedText while in-flight in atomic_on_commit, but if lastRevealedText is empty
    // on commit, reveal already-translated clauses immediately instead of flashing "Translating...".
    const assembled =
      this.revealMode === 'atomic_on_commit' && !isFullySettled
        ? entry.lastRevealedText || (entry.isCommitted ? assembledSlots : '')
        : assembledSlots || entry.lastRevealedText
    if (assembled && isFullySettled) {
      entry.lastRevealedText = assembled
    }
    const hasAnyTranslation = assembled.length > 0
    const hasFailedSlot = this.hasFailedSlot(entry)
    const erroredAll =
      isFullySettled &&
      !hasAnyTranslation &&
      entry.slots.length > 0 &&
      entry.slots.every((s) => s.status === 'error')

    this.callbacks.onLiveUpdate({
      turnId: entry.turnId,
      channelId: entry.channelId,
      isCommitted: entry.isCommitted,
      isFullySettled,
      hasAnyTranslation,
      hasFailedSlot,
      committedUtterance: entry.committedUtterance,
      result: this.buildResult(entry, assembled, hasFailedSlot),
      erroredAll,
      lastErrorMessage: entry.lastErrorMessage
    })
  }

  private resetTurnSlotsForDirectionFlip(entry: SonioxTurnState): void {
    this.clearBreathTimer(entry)
    this.clearPauseRevealTimer(entry)
    this.abortTurnPolishes(entry)
    for (const slot of entry.slots) {
      this.abortSlot(slot)
    }
    entry.slots = []
    if (entry.pauseRevealSlot) {
      this.abortSlot(entry.pauseRevealSlot)
      entry.pauseRevealSlot = null
    }
    entry.inFlightClauseIds.clear()
    entry.claimedWordCount = 0
    entry.deferredDanglingBreathSinceMs = null
    entry.lastRevealedText = ''
    entry.hasRevealedInPlace = false
  }

  private clearBreathTimer(entry: SonioxTurnState): void {
    if (entry.breathTimer) {
      clearTimeout(entry.breathTimer)
      entry.breathTimer = null
    }
  }

  private clearPauseRevealTimer(entry: SonioxTurnState): void {
    if (entry.pauseRevealTimer) {
      clearTimeout(entry.pauseRevealTimer)
      entry.pauseRevealTimer = null
    }
  }

  private evictTurnEntry(id: string, entry: SonioxTurnState, abortActiveRequests: boolean): void {
    this.clearBreathTimer(entry)
    this.clearPauseRevealTimer(entry)
    if (abortActiveRequests) {
      this.abortTurnPolishes(entry)
      for (const slot of entry.slots) {
        this.abortSlot(slot)
      }
      if (entry.pauseRevealSlot) {
        this.abortSlot(entry.pauseRevealSlot)
        entry.pauseRevealSlot = null
      }
      entry.inFlightClauseIds.clear()
    }
    this.turns.delete(id)
  }

  private pruneSettledTurns(): void {
    if (this.turns.size <= MAX_TRACKED_TURNS) return
    for (const [id, entry] of this.turns.entries()) {
      if (
        entry.isCommitted &&
        entry.inFlightClauseIds.size === 0 &&
        entry.inFlightPolishIds.size === 0
      ) {
        this.evictTurnEntry(id, entry, false)
        if (this.turns.size <= MAX_TRACKED_TURNS) return
      }
    }

    // Stale-entry safety valve: if external stream cancellation dropped callbacks without settling
    // in-flight sets, force-abort and evict committed turns older than 60s (or oldest committed turns
    // if total tracked turns exceed MAX_TRACKED_TURNS * 2).
    const now = Date.now()
    for (const [id, entry] of this.turns.entries()) {
      if (!entry.isCommitted) continue
      const ageMs = now - (entry.committedAtMs ?? entry.timestampMs)
      if (ageMs >= STALE_COMMITTED_TURN_MS || this.turns.size > MAX_TRACKED_TURNS * 2) {
        this.evictTurnEntry(id, entry, true)
        if (this.turns.size <= MAX_TRACKED_TURNS) return
      }
    }
  }
}
