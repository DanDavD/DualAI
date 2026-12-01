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
}

export interface SonioxLiveTranslatorConfig {
  /** Number of unpunctuated finalized words that immediately trigger a live clause stream (default 6). */
  runOnChunkWords?: number
  /** Short breath pause before translating a partial phrase of 1-5 finalized words (default 260ms). */
  breathPauseMs?: number
  /** Maximum prior clauses from the same paragraph passed as Gemini context (default 2). */
  maxPriorContextClauses?: number
  /** Maximum automatic retries per failed clause before surfacing error (default 1). */
  maxSlotRetries?: number
}

interface LiveClauseSlot {
  clauseId: string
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
  claimedWordCount: number
  slots: LiveClauseSlot[]
  inFlightClauseIds: Set<string>
  breathTimer: ReturnType<typeof setTimeout> | null
  isCommitted: boolean
  committedUtterance: TranscriptUtterance | null
  lastTimeToFirstTokenMs: number
  lastTotalDurationMs: number
  lastEndToEndLatencyMs: number
  lastErrorMessage?: string
}

const DEFAULT_RUN_ON_CHUNK_WORDS = 6
const DEFAULT_BREATH_PAUSE_MS = 260
const DEFAULT_MAX_PRIOR_CONTEXT_CLAUSES = 2
const DEFAULT_MAX_SLOT_RETRIES = 1
const MAX_TRACKED_TURNS = 40

const CLAUSE_PUNCT_REGEX = /[.!?。？！,;:]["”'»)]*$/
const SENTENCE_END_PUNCT_REGEX = /[.!?。？！]["”'»)]*$/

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
  private runOnChunkWords: number
  private breathPauseMs: number
  private maxPriorContextClauses: number
  private maxSlotRetries: number
  private turns: Map<string, SonioxTurnState> = new Map()
  private activeDraftTurnByChannel: Map<ChannelId, string> = new Map()
  private clauseSeq: number = 0

  constructor(callbacks: SonioxLiveTranslatorCallbacks, config?: SonioxLiveTranslatorConfig) {
    this.callbacks = callbacks
    this.runOnChunkWords = Math.max(3, config?.runOnChunkWords ?? DEFAULT_RUN_ON_CHUNK_WORDS)
    this.breathPauseMs = Math.max(80, config?.breathPauseMs ?? DEFAULT_BREATH_PAUSE_MS)
    this.maxPriorContextClauses = Math.max(
      1,
      config?.maxPriorContextClauses ?? DEFAULT_MAX_PRIOR_CONTEXT_CLAUSES
    )
    this.maxSlotRetries = Math.max(0, config?.maxSlotRetries ?? DEFAULT_MAX_SLOT_RETRIES)
  }

  public getCurrentTranslation(turnId: string): TranslationResult | null {
    const entry = this.turns.get(turnId)
    if (!entry) return null
    const assembled = this.assembleTranslatedText(entry)
    if (!assembled) return null
    return this.buildResult(entry, assembled, this.hasFailedSlot(entry))
  }

  /**
   * Explicitly discards an uncommitted draft turn (e.g. provisional-only or duplicate-suppressed
   * turn dropped by SonioxStreamAssembler) so its breathTimer and state cannot leak or overwrite.
   */
  public discardTurn(turnId: string): void {
    const entry = this.turns.get(turnId)
    if (!entry || entry.isCommitted) return
    this.clearBreathTimer(entry)
    if (this.activeDraftTurnByChannel.get(entry.channelId) === turnId) {
      this.activeDraftTurnByChannel.delete(entry.channelId)
    }
    this.turns.delete(turnId)
  }

  /**
   * Ingests a live Soniox draft snapshot from SonioxStreamAssembler.
   * Claims newly finalized words into O(N) live-streaming Gemini clause requests
   * immediately on clause punctuation, >= 6 run-on words (holding back 1 trailing word
   * while live interim speech is active to prevent mid-word BPE splits), or a 260ms breath pause.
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

    entry.latestFullSourceText = utterance.text
    entry.speakerId = utterance.speakerId ?? entry.speakerId
    entry.speakerLabel = utterance.speakerLabel || entry.speakerLabel
    entry.sourceLang = sourceLang
    entry.targetLang = targetLang
    entry.domainId = domainId

    const finalizedSource = (utterance.finalizedText ?? '').trim()
    const finalizedWords = splitWords(finalizedSource)
    const hasLiveInterim = Boolean(utterance.interimText?.trim())

    // Reconcile last claimed slot if BPE suffix ("5"->"500", "met"->"metformin") or "?"/"!" mutated it
    this.reconcileLastSlotMutation(entry, finalizedWords)

    if (finalizedWords.length <= entry.claimedWordCount) {
      return
    }

    this.clearBreathTimer(entry)

    // Loop so multiple ready clauses arriving in one Soniox batch dispatch cleanly in order
    while (finalizedWords.length > entry.claimedWordCount) {
      const unclaimed = finalizedWords.slice(entry.claimedWordCount)

      // Trigger A (0ms): Clause or sentence punctuation boundary
      let punctCutIdx = -1
      for (let i = unclaimed.length - 1; i >= 0; i--) {
        if (CLAUSE_PUNCT_REGEX.test(unclaimed[i])) {
          const isSentenceEnd = SENTENCE_END_PUNCT_REGEX.test(unclaimed[i])
          if (i + 1 >= 2 || isSentenceEnd) {
            punctCutIdx = i
            break
          }
        }
      }

      if (punctCutIdx >= 0) {
        const startIdx = entry.claimedWordCount
        const chunkWords = unclaimed.slice(0, punctCutIdx + 1)
        entry.claimedWordCount = startIdx + chunkWords.length
        this.dispatchNewSlot(entry, startIdx, entry.claimedWordCount, chunkWords)
        continue
      }

      // Trigger B (0ms): Long unpunctuated run-on speech (>= runOnChunkWords)
      // When live interim speech is still streaming, hold back the final word as a BPE boundary guard
      // unless unclaimed exceeds runOnChunkWords so we never split an unfinished medical dosage/term.
      const effectiveRunOnThreshold = hasLiveInterim
        ? this.runOnChunkWords + 1
        : this.runOnChunkWords
      if (unclaimed.length >= effectiveRunOnThreshold) {
        const startIdx = entry.claimedWordCount
        const maxTake = hasLiveInterim ? unclaimed.length - 1 : unclaimed.length
        const takeCount = Math.max(this.runOnChunkWords, Math.min(maxTake, this.runOnChunkWords + 2))
        const chunkWords = unclaimed.slice(0, takeCount)
        entry.claimedWordCount = startIdx + chunkWords.length
        this.dispatchNewSlot(entry, startIdx, entry.claimedWordCount, chunkWords)
        continue
      }

      // Trigger C (260ms micro-timer): Short phrase or valid single-word answer without punctuation
      const isMeaningfulShortPhrase =
        unclaimed.length >= 2 ||
        (unclaimed.length === 1 && unclaimed[0].replace(/[^\p{L}\p{N}]/gu, '').length >= 2)

      if (isMeaningfulShortPhrase) {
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
          this.dispatchNewSlot(entry, actualStart, entry.claimedWordCount, sliceToSend)
        }, this.breathPauseMs)
      }
      break
    }
  }

  /**
   * Commits a Soniox paragraph block (triggered by speaker interruption, language switch,
   * long silence pause, <fin>, or monologue cap). Reconciles any BPE/punctuation mutation,
   * retries any previously failed clause once, and dispatches ONLY untranslated trailing tail words
   * (or promotes in 0ms if all clauses are already settled).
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

    entry.isCommitted = true
    entry.committedUtterance = utterance
    entry.latestFullSourceText = utterance.text
    entry.speakerId = utterance.speakerId ?? entry.speakerId
    entry.speakerLabel = utterance.speakerLabel || entry.speakerLabel
    entry.sourceLang = sourceLang
    entry.targetLang = targetLang
    entry.domainId = domainId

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

    // 3. Dispatch ONLY any unclaimed trailing tail words
    if (committedWords.length > entry.claimedWordCount) {
      const startIdx = entry.claimedWordCount
      const tailWords = committedWords.slice(startIdx)
      entry.claimedWordCount = committedWords.length
      this.dispatchNewSlot(entry, startIdx, entry.claimedWordCount, tailWords)
    }

    this.emitUpdate(entry)
    this.pruneSettledTurns()
  }

  public reset(): void {
    for (const entry of this.turns.values()) {
      this.clearBreathTimer(entry)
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
      claimedWordCount: 0,
      slots: [],
      inFlightClauseIds: new Set(),
      breathTimer: null,
      isCommitted: false,
      committedUtterance: null,
      lastTimeToFirstTokenMs: 0,
      lastTotalDurationMs: 0,
      lastEndToEndLatencyMs: 0
    }
    this.turns.set(utterance.id, created)
    return created
  }

  /**
   * Detects when the most recently claimed slot's boundary word mutated in a subsequent
   * Soniox frame (e.g. BPE suffix "5" -> "500" or "met" -> "metformin", or trailing "?" / "!"),
   * and re-dispatches ONLY that slot in place so clinical values and questions are never corrupted.
   */
  private reconcileLastSlotMutation(entry: SonioxTurnState, currentFinalizedWords: string[]): void {
    if (entry.slots.length === 0) return
    const lastSlot = entry.slots[entry.slots.length - 1]
    if (currentFinalizedWords.length < lastSlot.endWordIdx) return

    const latestSpan = currentFinalizedWords.slice(lastSlot.startWordIdx, lastSlot.endWordIdx)
    if (wordsEqual(latestSpan, lastSlot.sourceWords)) return

    lastSlot.sourceWords = latestSpan
    lastSlot.sourceText = latestSpan.join(' ')
    this.executeSlotRequest(entry, lastSlot)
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
  }

  private executeSlotRequest(entry: SonioxTurnState, slot: LiveClauseSlot): void {
    slot.attemptId += 1
    const activeAttempt = slot.attemptId
    const requestId =
      activeAttempt === 1 ? slot.clauseId : `${slot.clauseId}-r${activeAttempt}`

    slot.status = 'streaming'
    slot.streamedText = ''
    slot.finalText = null
    entry.inFlightClauseIds.add(slot.clauseId)

    // Compact prior-clause context: only completed slots strictly before this slot
    const slotIdx = entry.slots.indexOf(slot)
    const priorClausesHistory: DialogueTurn[] = entry.slots
      .slice(0, slotIdx >= 0 ? slotIdx : entry.slots.length)
      .filter((s) => s.status === 'complete' && Boolean(s.finalText?.trim()))
      .slice(-this.maxPriorContextClauses)
      .map((s) => ({
        id: `ctx-${s.clauseId}`,
        channelId: entry.channelId,
        speakerLabel: entry.speakerLabel,
        sourceLang: entry.sourceLang,
        targetLang: entry.targetLang,
        sourceText: s.sourceText,
        translatedText: s.finalText || '',
        domainId: entry.domainId,
        timestampMs: entry.timestampMs
      }))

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
        this.emitUpdate(entry)
      },
      onComplete: (result) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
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
        this.emitUpdate(entry)
        this.pruneSettledTurns()
      },
      onError: (error) => {
        if (this.turns.get(entry.turnId) !== entry) return
        if (slot.attemptId !== activeAttempt) return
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
        this.emitUpdate(entry)
        this.pruneSettledTurns()
      }
    })
  }

  private hasFailedSlot(entry: SonioxTurnState): boolean {
    return entry.slots.some((s) => s.status === 'error')
  }

  /**
   * Assembles translated clauses strictly in source order.
   * Never includes errored slots, and while streaming waits to reveal slot i+1 until slot i
   * has emitted at least its first token so text always flows monotonically left-to-right.
   */
  private assembleTranslatedText(entry: SonioxTurnState): string {
    const parts: string[] = []
    for (const slot of entry.slots) {
      if (slot.status === 'error') continue
      const txt = (slot.finalText !== null ? slot.finalText : slot.streamedText).trim()
      if (!txt) {
        // Hold display of later concurrent slots until this earlier in-flight slot starts streaming
        if (slot.status === 'streaming') break
        continue
      }
      parts.push(txt)
    }
    return joinClauseTranslations(parts)
  }

  private buildResult(
    entry: SonioxTurnState,
    assembledText: string,
    hasFailedSlot: boolean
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
      isStreaming: !isFullySettled,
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
    const assembled = this.assembleTranslatedText(entry)
    const isFullySettled = entry.isCommitted && entry.inFlightClauseIds.size === 0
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

  private clearBreathTimer(entry: SonioxTurnState): void {
    if (entry.breathTimer) {
      clearTimeout(entry.breathTimer)
      entry.breathTimer = null
    }
  }

  private pruneSettledTurns(): void {
    if (this.turns.size <= MAX_TRACKED_TURNS) return
    for (const [id, entry] of this.turns.entries()) {
      if (entry.isCommitted && entry.inFlightClauseIds.size === 0) {
        this.clearBreathTimer(entry)
        this.turns.delete(id)
        if (this.turns.size <= MAX_TRACKED_TURNS) break
      }
    }
  }
}
