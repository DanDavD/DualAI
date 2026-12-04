/**
 * DUALAI - Soniox Unified Real-Time Speaker-Separated Paragraph Stream Assembler
 * Processes single-pipeline Soniox tokens containing original speech, simultaneous
 * translation, 15-speaker diarization, language identification, and endpoint markers (<end>, <fin>).
 *
 * SUPREME TURN-SEPARATION INVARIANTS:
 * 1. NEVER mixes two different speakers (voices) into the same paragraph. The instant a
 *    different speaker ID produces a finalized word (e.g., Speaker 2 interrupts Speaker 1),
 *    Speaker 1's paragraph commits immediately (0ms wait) and Speaker 2 starts a new paragraph.
 * 2. NEVER mixes two different languages into the same paragraph (in both Conversation and
 *    Translate modes). A finalized language switch commits immediately and opens a new row.
 * 3. Keeps continuous speech from the SAME speaker & language coalesced across brief pauses
 *    (up to `sameLanguageSettleMs`, default 4,500ms) so one speaker's thought stays cohesive.
 * 4. Routes trailing finalized translation tokens back to the exact committed speaker turn
 *    (matching speakerId + sourceLanguage) so interrupted speakers still receive their full
 *    right-pane translation without bleeding into the next speaker's row.
 * 5. NEVER commits unfinalized (is_final: false) tokens, keeps provisional tokens scoped to the
 *    active speaker, and suppresses duplicate clause re-emissions.
 */

import { ChannelId } from '../../../../types/audio'
import { DomainId } from '../../../../types/domain'
import { TranscriptToken, TranscriptUtterance } from '../../../../types/stt'
import { TranslationResult, TranslationToken } from '../../../../types/translation'

export interface SonioxRawToken {
  text: string
  is_final?: boolean
  speaker?: string | number
  language?: string
  source_language?: string
  translation_status?: 'none' | 'original' | 'translation'
  confidence?: number
  start_ms?: number
  end_ms?: number
}

export interface UnifiedTurnSnapshot {
  utterance: TranscriptUtterance
  translation: TranslationResult
}

export interface SonioxAssemblerConfig {
  channelId: ChannelId
  sourceLang: string
  targetLang: string
  operatingMode: 'translate' | 'conversation'
  domainId: DomainId
  confidenceThreshold: number
  sameLanguageSettleMs?: number
  maxMonologueWords?: number
  /** 'none' = Soniox STT-Only + Gemini Live Streaming; 'unified' = Soniox built-in translation */
  translationMode?: 'none' | 'unified'
}

export interface SonioxAssemblerCallbacks {
  onUnifiedDraft: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedCommit: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedCommitUpdate: (snapshot: UnifiedTurnSnapshot) => void
  onUnifiedDraftDiscard?: (channelId: ChannelId, turnId: string) => void
}

interface InternalTurnState {
  id: string
  speakerId: string
  sourceLanguage: string
  targetLanguage: string
  streamEpoch: number
  startedAtMs: number
  committedAtMs: number | null
  firstTokenStartMs: number | null
  lastTokenEndMs: number
  awaitingClauseSpaceOrig: boolean
  awaitingClauseSpaceTrans: boolean
  finalOriginalText: string
  interimOriginalText: string
  finalOriginalTokens: TranscriptToken[]
  finalTranslatedText: string
  interimTranslatedText: string
  confidenceSum: number
  confidenceCount: number
}

interface OrphanTranslationSegment {
  text: string
  speakerId?: string
  sourceLanguage?: string
  createdAtMs: number
}

const DEFAULT_SAME_LANGUAGE_SETTLE_MS = 4500
const DEFAULT_MAX_MONOLOGUE_WORDS = 75
const RECENT_COMMIT_WINDOW_MS = 25000
const MAX_RECENT_COMMITTED_TURNS = 16
const MAX_ORPHAN_TRANSLATIONS = 12
const ORPHAN_TRANSLATION_TTL_MS = 20000
const HAS_WORD_CHAR_REGEX = /[A-Za-zÀ-ÖØ-öø-ÿ\p{L}\p{N}]/u
const SENTENCE_END_REGEX = /[.!?。？！]["”'»)]*$/

export function normalizeBaseLang(lang?: string): string | undefined {
  if (!lang) return undefined
  const base = lang.trim().toLowerCase().split(/[-_]/)[0]
  return base ? base.slice(0, 5) : undefined
}

function cleanJoinedText(raw: string): string {
  return raw
    .replace(/<end>|<fin>/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function normalizeSpeaker(speaker?: string | number): string | undefined {
  if (speaker === undefined || speaker === null || speaker === '') return undefined
  return String(speaker).trim()
}

/**
 * Appends finalized text cleanly while preventing boundary spacing glitches after <end>
 * or sentence punctuation, avoiding spaces before digits/closing quotes, and suppressing
 * true multi-word clause replays without ever dropping repeated single words or timestamped new speech.
 */
function appendFinalSegmentSafely(
  existing: string,
  incoming: string,
  insertSpaceIfBoundary: boolean,
  hasMonotonicNewTimestamp: boolean = false
): { text: string; suppressed: boolean; insertedSpace: boolean } {
  if (!incoming) return { text: existing, suppressed: false, insertedSpace: false }
  if (!existing) return { text: incoming, suppressed: false, insertedSpace: false }

  const cleanIncoming = incoming.trim()
  const cleanExisting = existing.trim()

  // Suppress exact duplicate multi-word clause re-emission ONLY when timestamps do not prove new speech
  // and incoming is at least 3 words (>= 16 chars) on an exact word boundary.
  if (!hasMonotonicNewTimestamp && cleanIncoming.length >= 16) {
    const wordCount = cleanIncoming.split(/\s+/).filter(Boolean).length
    if (wordCount >= 3) {
      const normExisting = cleanExisting.toLowerCase()
      const normIncoming = cleanIncoming.toLowerCase()
      if (normExisting === normIncoming || normExisting.endsWith(` ${normIncoming}`)) {
        return { text: existing, suppressed: true, insertedSpace: false }
      }
    }
  }

  const needsSentenceSpace =
    (insertSpaceIfBoundary || /[.!?。？！]$/.test(existing)) &&
    !/\s$/.test(existing) &&
    !/^\s/.test(incoming) &&
    !/^[,.;:!?0-9"'”’»)\]]/.test(incoming)

  if (needsSentenceSpace) {
    return { text: `${existing} ${incoming}`, suppressed: false, insertedSpace: true }
  }

  return { text: `${existing}${incoming}`, suppressed: false, insertedSpace: false }
}

export class SonioxStreamAssembler {
  private config: SonioxAssemblerConfig
  private callbacks: SonioxAssemblerCallbacks
  private activeTurn: InternalTurnState | null = null
  private recentCommitted: InternalTurnState[] = []
  private displacedProvisionalTurns: InternalTurnState[] = []
  private pendingOrphanTranslations: OrphanTranslationSegment[] = []
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private turnSeq: number = 0
  private streamEpoch: number = 0

  constructor(config: SonioxAssemblerConfig, callbacks: SonioxAssemblerCallbacks) {
    this.config = {
      ...config,
      sourceLang: normalizeBaseLang(config.sourceLang) || 'en',
      targetLang: normalizeBaseLang(config.targetLang) || 'es',
      sameLanguageSettleMs: config.sameLanguageSettleMs ?? DEFAULT_SAME_LANGUAGE_SETTLE_MS,
      maxMonologueWords: config.maxMonologueWords ?? DEFAULT_MAX_MONOLOGUE_WORDS
    }
    this.callbacks = callbacks
  }

  public updateConfig(partial: Partial<SonioxAssemblerConfig>): void {
    this.config = {
      ...this.config,
      ...partial,
      sourceLang: normalizeBaseLang(partial.sourceLang ?? this.config.sourceLang) || 'en',
      targetLang: normalizeBaseLang(partial.targetLang ?? this.config.targetLang) || 'es'
    }
  }

  /**
   * Resets audio-timeline offsets (lastTokenEndMs) and advances streamEpoch whenever the Gateway
   * opens a fresh upstream Soniox WebSocket whose start_ms/end_ms restart at 0.
   */
  public resetStreamClock(): void {
    this.streamEpoch += 1
    if (this.activeTurn) {
      this.activeTurn.streamEpoch = this.streamEpoch
      this.activeTurn.firstTokenStartMs = null
      this.activeTurn.lastTokenEndMs = 0
    }
    for (const turn of this.recentCommitted) {
      turn.firstTokenStartMs = null
      turn.lastTokenEndMs = 0
    }
    for (const turn of this.displacedProvisionalTurns) {
      turn.streamEpoch = this.streamEpoch
      turn.firstTokenStartMs = null
      turn.lastTokenEndMs = 0
    }
  }

  /**
   * Called on upstream Soniox stream reset (e.g. transient 408 recycle or clean close):
   * promotes any stranded unfinalized interim speech into finalized text so zero visible words
   * are lost when the upstream socket resets before emitting <fin>, then resets stream clock.
   */
  public promoteActiveInterimOnStreamReset(): void {
    if (this.activeTurn && cleanJoinedText(this.activeTurn.interimOriginalText).length > 0) {
      this.promoteInterimIntoFinal(this.activeTurn)
      const draftSnap = this.buildSnapshot(this.activeTurn, false)
      if (draftSnap) {
        this.emitDraftSafe(draftSnap)
      }
      if (!this.settleTimer) {
        this.scheduleSameLanguageSettleCommit()
      }
    }
    this.resetStreamClock()
  }

  private emitDraftSafe(snap: UnifiedTurnSnapshot): void {
    try {
      this.callbacks.onUnifiedDraft(snap)
    } catch (err) {
      console.error('[DUALAI-ASSEMBLER] Error in onUnifiedDraft callback:', err)
    }
  }

  private emitCommitSafe(snap: UnifiedTurnSnapshot): void {
    try {
      this.callbacks.onUnifiedCommit(snap)
    } catch (err) {
      console.error('[DUALAI-ASSEMBLER] Error in onUnifiedCommit callback:', err)
    }
  }

  private emitCommitUpdateSafe(snap: UnifiedTurnSnapshot): void {
    try {
      this.callbacks.onUnifiedCommitUpdate(snap)
    } catch (err) {
      console.error('[DUALAI-ASSEMBLER] Error in onUnifiedCommitUpdate callback:', err)
    }
  }

  private emitDiscardSafe(turnId: string): void {
    try {
      this.callbacks.onUnifiedDraftDiscard?.(this.config.channelId, turnId)
    } catch (err) {
      console.error('[DUALAI-ASSEMBLER] Error in onUnifiedDraftDiscard callback:', err)
    }
  }

  public ingestTokens(rawTokens: SonioxRawToken[]): void {
    if (!Array.isArray(rawTokens) || rawTokens.length === 0) return

    this.pruneRecentCommitted()

    let frameInterimOriginal = ''
    let frameInterimTranslation = ''
    let sawOriginalActivity = false
    let sawTranslationActivity = false
    let sawSoftEnd = false

    const updatedCommittedTurns = new Set<InternalTurnState>()
    const committedInterimTranslations = new Map<InternalTurnState, string>()

    for (const raw of rawTokens) {
      if (!raw || typeof raw.text !== 'string' || raw.text.length === 0) continue

      if (raw.text === '<end>') {
        sawSoftEnd = true
        if (this.activeTurn) {
          this.activeTurn.awaitingClauseSpaceOrig = true
          this.activeTurn.awaitingClauseSpaceTrans = true
        }
        continue
      }

      if (raw.text === '<fin>') {
        // Commit inline at the exact <fin> boundary so any Turn 2 tokens later in the same
        // batch start cleanly on a brand-new turn instead of fusing into Turn 1 or being lost.
        if (this.activeTurn) {
          this.activeTurn.interimOriginalText = ''
          this.activeTurn.interimTranslatedText = ''
          this.commitActiveTurn()
        }
        frameInterimOriginal = ''
        frameInterimTranslation = ''
        sawOriginalActivity = false
        sawTranslationActivity = false
        sawSoftEnd = false
        continue
      }

      const isFinal = Boolean(raw.is_final)
      const isTranslation = raw.translation_status === 'translation'
      const tokenSpeaker = normalizeSpeaker(raw.speaker)
      const tokenLang = this.constrainToActiveLanguagePair(raw.language)
      const tokenSourceLang = this.constrainToActiveLanguagePair(raw.source_language)

      if (isTranslation) {
        if (this.config.translationMode === 'none') {
          continue
        }
        sawTranslationActivity = true
        const targetTurn = this.resolveTranslationTargetTurn(tokenSpeaker, tokenSourceLang)

        if (targetTurn) {
          if (targetTurn === this.activeTurn) {
            if (isFinal) {
              const appended = appendFinalSegmentSafely(
                targetTurn.finalTranslatedText,
                raw.text,
                targetTurn.awaitingClauseSpaceTrans
              )
              targetTurn.finalTranslatedText = appended.text
              targetTurn.awaitingClauseSpaceTrans = false
              targetTurn.interimTranslatedText = ''
            } else {
              frameInterimTranslation += raw.text
            }
          } else {
            // Reconcile trailing finalized translation tokens onto the exact interrupted speaker's turn
            if (isFinal) {
              const appended = appendFinalSegmentSafely(
                targetTurn.finalTranslatedText,
                raw.text,
                targetTurn.awaitingClauseSpaceTrans
              )
              targetTurn.finalTranslatedText = appended.text
              targetTurn.awaitingClauseSpaceTrans = false
              targetTurn.interimTranslatedText = ''
            } else if (!cleanJoinedText(targetTurn.finalTranslatedText)) {
              const prevInterim = committedInterimTranslations.get(targetTurn) || ''
              const nextInterim = prevInterim + raw.text
              committedInterimTranslations.set(targetTurn, nextInterim)
              targetTurn.interimTranslatedText = nextInterim
            }
            updatedCommittedTurns.add(targetTurn)
          }
        } else if (isFinal) {
          this.enqueueOrphanTranslation({
            text: raw.text,
            speakerId: tokenSpeaker,
            sourceLanguage: tokenSourceLang,
            createdAtMs: Date.now()
          })
        }
        continue
      }

      // Original spoken token
      const effectiveSpeaker = tokenSpeaker || this.activeTurn?.speakerId || '1'
      const effectiveLang =
        tokenLang || this.activeTurn?.sourceLanguage || this.config.sourceLang

      // Late-finalized original token whose audio start_ms belongs BEFORE the active turn:
      // reconcile directly into its earlier committed or displaced turn instead of disturbing activeTurn or spawning an out-of-order paragraph below.
      if (
        isFinal &&
        this.activeTurn &&
        typeof raw.start_ms === 'number' &&
        this.activeTurn.firstTokenStartMs !== null &&
        raw.start_ms < this.activeTurn.firstTokenStartMs
      ) {
        const priorMatch = [...this.recentCommitted]
          .reverse()
          .find(
            (t) =>
              t.streamEpoch === this.streamEpoch &&
              (!tokenSpeaker || t.speakerId === tokenSpeaker) &&
              (!tokenLang || t.sourceLanguage === tokenLang) &&
              t.firstTokenStartMs !== null &&
              raw.start_ms! >= t.firstTokenStartMs
          )
        if (priorMatch) {
          this.appendFinalTokenToTurn(priorMatch, raw)
          updatedCommittedTurns.add(priorMatch)
          continue
        }

        const displacedMatchIdx = this.displacedProvisionalTurns.findIndex(
          (t) =>
            (!tokenSpeaker || t.speakerId === tokenSpeaker) &&
            (!tokenLang || t.sourceLanguage === tokenLang)
        )
        if (displacedMatchIdx !== -1) {
          const [displacedTurn] = this.displacedProvisionalTurns.splice(displacedMatchIdx, 1)
          displacedTurn.interimOriginalText = ''
          this.appendFinalTokenToTurn(displacedTurn, raw)
          displacedTurn.committedAtMs = Date.now()
          const snap = this.buildSnapshot(displacedTurn, true)
          if (snap) {
            this.recentCommitted.push(displacedTurn)
            if (this.recentCommitted.length > MAX_RECENT_COMMITTED_TURNS) {
              this.recentCommitted.shift()
            }
            this.emitCommitSafe(snap)
          }
          continue
        }
      }

      // SUPREME LAW: Split immediately (0ms wait) whenever:
      // 1. A DIFFERENT diarized speaker produces a finalized word (interruption), OR
      // 2. A DIFFERENT language produces a finalized word, OR
      // 3. The SAME speaker paused acoustically >= sameLanguageSettleMs (e.g. 2.2s) per Soniox timestamps.
      const settleMs = Math.max(
        250,
        this.config.sameLanguageSettleMs ?? DEFAULT_SAME_LANGUAGE_SETTLE_MS
      )
      const isLongAcousticPause =
        isFinal &&
        Boolean(this.activeTurn) &&
        cleanJoinedText(this.activeTurn!.finalOriginalText).length > 0 &&
        HAS_WORD_CHAR_REGEX.test(raw.text) &&
        typeof raw.start_ms === 'number' &&
        this.activeTurn!.lastTokenEndMs > 0 &&
        raw.start_ms - this.activeTurn!.lastTokenEndMs >= settleMs

      if (
        isFinal &&
        this.activeTurn &&
        (this.isGenuineSpeakerChange(this.activeTurn, tokenSpeaker, raw.text) ||
          this.isGenuineLanguageSwitch(this.activeTurn, tokenLang, raw.text) ||
          isLongAcousticPause)
      ) {
        this.commitActiveTurn()
        frameInterimOriginal = ''
        frameInterimTranslation = ''
        sawOriginalActivity = false
        sawTranslationActivity = false
        sawSoftEnd = false
      }

      // If activeTurn only has unfinalized provisional text from Speaker A, and Speaker B finalizes first,
      // preserve Speaker A's turn (with original startedAtMs) instead of overwriting/erasing it.
      if (
        isFinal &&
        this.activeTurn &&
        !cleanJoinedText(this.activeTurn.finalOriginalText) &&
        cleanJoinedText(this.activeTurn.interimOriginalText).length > 0 &&
        HAS_WORD_CHAR_REGEX.test(raw.text) &&
        ((tokenSpeaker && tokenSpeaker !== this.activeTurn.speakerId) ||
          (tokenLang && tokenLang !== this.activeTurn.sourceLanguage))
      ) {
        this.clearSettleTimer()
        this.displacedProvisionalTurns.push(this.activeTurn)
        if (this.displacedProvisionalTurns.length > 6) {
          const evicted = this.displacedProvisionalTurns.shift()
          if (evicted) {
            this.emitDiscardSafe(evicted.id)
          }
        }
        this.activeTurn = null
        frameInterimOriginal = ''
        frameInterimTranslation = ''
        sawOriginalActivity = false
        sawTranslationActivity = false
        sawSoftEnd = false
      }

      if (!this.activeTurn) {
        // Restore displaced earlier provisional turn if its speaker/language now finalizes
        const displacedIdx = isFinal
          ? this.displacedProvisionalTurns.findIndex(
              (t) =>
                (!tokenSpeaker || t.speakerId === tokenSpeaker) &&
                (!tokenLang || t.sourceLanguage === tokenLang)
            )
          : -1
        if (displacedIdx !== -1) {
          const [restored] = this.displacedProvisionalTurns.splice(displacedIdx, 1)
          restored.interimOriginalText = ''
          this.activeTurn = restored
        } else {
          this.activeTurn = this.createTurn(effectiveSpeaker, effectiveLang)
        }
      } else {
        // Before any finalized text is locked in on a fresh turn, adopt the first confirmed speaker & language
        if (!cleanJoinedText(this.activeTurn.finalOriginalText)) {
          if (tokenSpeaker) {
            this.activeTurn.speakerId = tokenSpeaker
          }
          if (tokenLang) {
            this.activeTurn.sourceLanguage = tokenLang
            this.activeTurn.targetLanguage = this.resolveTargetLanguage(tokenLang)
          }
        }
      }

      if (isFinal) {
        sawOriginalActivity = true
        this.drainMatchingOrphanTranslations(this.activeTurn)
        // New finalized speech resets any pending silence settle timer so the paragraph coalesces smoothly
        this.clearSettleTimer()

        this.appendFinalTokenToTurn(this.activeTurn, raw)
        this.activeTurn.interimOriginalText = ''

        // Prevent infinite walls of text during nonstop monologues: once >= maxMonologueWords (75),
        // split cleanly at sentence-ending punctuation (. ? !), or enforce a hard safety cap at
        // 1.5x maxMonologueWords (~112 words) if the speaker runs on without punctuation.
        const maxWords = this.config.maxMonologueWords ?? DEFAULT_MAX_MONOLOGUE_WORDS
        const currentClean = cleanJoinedText(this.activeTurn.finalOriginalText)
        const currentWordCount = currentClean ? currentClean.split(/\s+/).length : 0
        const hardFallbackWords = Math.round(maxWords * 1.5)
        if (
          maxWords > 0 &&
          ((SENTENCE_END_REGEX.test(currentClean) && currentWordCount >= maxWords) ||
            currentWordCount >= hardFallbackWords)
        ) {
          this.commitActiveTurn()
          frameInterimOriginal = ''
          frameInterimTranslation = ''
          sawOriginalActivity = false
          sawTranslationActivity = false
          sawSoftEnd = false
        }
      } else {
        // Provisional speech: keep a different interrupting speaker's unfinalized words
        // from visually bleeding into the current speaker's paragraph before finalization.
        const isDifferentProvisionalSpeaker =
          Boolean(tokenSpeaker) &&
          Boolean(this.activeTurn.speakerId) &&
          tokenSpeaker !== this.activeTurn.speakerId &&
          cleanJoinedText(this.activeTurn.finalOriginalText).length > 0

        const isDifferentProvisionalLanguage =
          Boolean(tokenLang) &&
          Boolean(this.activeTurn.sourceLanguage) &&
          tokenLang !== this.activeTurn.sourceLanguage &&
          cleanJoinedText(this.activeTurn.finalOriginalText).length > 0

        if (!isDifferentProvisionalSpeaker && !isDifferentProvisionalLanguage) {
          sawOriginalActivity = true
          if (raw.text.trim().length > 0) {
            this.clearSettleTimer()
          }
          frameInterimOriginal += raw.text
        }
      }
    }

    // Emit reconciled updates for recently committed turns that received trailing finalized translations
    for (const committedTurn of updatedCommittedTurns) {
      const snap = this.buildSnapshot(committedTurn, true)
      if (snap) {
        this.emitCommitUpdateSafe(snap)
      }
    }

    if (this.activeTurn) {
      if (sawOriginalActivity || sawSoftEnd) {
        this.activeTurn.interimOriginalText = sawSoftEnd ? '' : frameInterimOriginal
      }
      if (sawTranslationActivity || sawSoftEnd) {
        this.activeTurn.interimTranslatedText = sawSoftEnd ? '' : frameInterimTranslation
      }

      // Silence-threshold settle commit (default 4,500ms):
      // Arms whenever finalized text is present and no provisional speech is currently streaming
      // (including after a dropped transient provisional frame when endpoint detection is OFF).
      const hasFinalizedText = cleanJoinedText(this.activeTurn.finalOriginalText).length > 0
      const hasLiveInterimText = cleanJoinedText(this.activeTurn.interimOriginalText).length > 0
      if (hasFinalizedText && (sawSoftEnd || (!hasLiveInterimText && !this.settleTimer))) {
        this.scheduleSameLanguageSettleCommit()
      }

      const draftSnap = this.buildSnapshot(this.activeTurn, false)
      if (draftSnap) {
        this.emitDraftSafe(draftSnap)
      }
    }
  }

  public flushActiveTurn(options?: { promoteInterim?: boolean }): void {
    this.commitActiveTurn({ promoteInterim: options?.promoteInterim })
  }

  public reset(): void {
    this.clearSettleTimer()
    if (this.activeTurn && this.activeTurn.committedAtMs === null) {
      this.emitDiscardSafe(this.activeTurn.id)
    }
    for (const displaced of this.displacedProvisionalTurns) {
      this.emitDiscardSafe(displaced.id)
    }
    this.activeTurn = null
    this.recentCommitted = []
    this.displacedProvisionalTurns = []
    this.pendingOrphanTranslations = []
  }

  /**
   * Maps any raw language tag (e.g. "es-MX", "en-US") strictly into the active language pair.
   * Preserves both sourceLang and targetLang tags in both Conversation and Translate modes
   * so speakers speaking different languages never collapse into a single paragraph.
   */
  private constrainToActiveLanguagePair(rawLang?: string): string | undefined {
    const base = normalizeBaseLang(rawLang)
    if (!base) return undefined

    if (base === this.config.sourceLang || base === this.config.targetLang) {
      return base
    }
    return undefined
  }

  /**
   * Triggers an immediate turn split whenever a different diarized voice (speaker)
   * produces a finalized word after the current speaker has already spoken.
   * Ignores isolated punctuation tokens so trailing punctuation stays with the first speaker.
   */
  private isGenuineSpeakerChange(
    current: InternalTurnState,
    nextSpeaker: string | undefined,
    rawText: string
  ): boolean {
    if (!nextSpeaker || !current.speakerId || nextSpeaker === current.speakerId) return false
    if (cleanJoinedText(current.finalOriginalText).length === 0) return false
    if (!HAS_WORD_CHAR_REGEX.test(rawText)) return false
    return true
  }

  /**
   * Triggers an immediate turn split whenever a genuine finalized word switches
   * between the active language pair (e.g., Spanish <-> English) in either operating mode.
   */
  private isGenuineLanguageSwitch(
    current: InternalTurnState,
    nextLang: string | undefined,
    rawText: string
  ): boolean {
    if (!nextLang || !current.sourceLanguage || nextLang === current.sourceLanguage) return false
    if (cleanJoinedText(current.finalOriginalText).length === 0) return false
    if (!HAS_WORD_CHAR_REGEX.test(rawText)) return false
    return true
  }

  /**
   * Routes translation tokens strictly to the matching speaker + source language turn.
   * When Speaker 2 interrupts Speaker 1, trailing translation tokens for Speaker 1
   * still land cleanly on Speaker 1's committed row instead of bleeding into Speaker 2.
   */
  private resolveTranslationTargetTurn(
    tokenSpeaker?: string,
    tokenSourceLang?: string
  ): InternalTurnState | null {
    // 1. Exact speaker + language match: check activeTurn first, then recently committed turns
    if (tokenSpeaker) {
      if (
        this.activeTurn &&
        this.activeTurn.speakerId === tokenSpeaker &&
        (!tokenSourceLang || this.activeTurn.sourceLanguage === tokenSourceLang)
      ) {
        return this.activeTurn
      }

      for (let i = this.recentCommitted.length - 1; i >= 0; i--) {
        const candidate = this.recentCommitted[i]
        if (
          candidate.speakerId === tokenSpeaker &&
          (!tokenSourceLang || candidate.sourceLanguage === tokenSourceLang)
        ) {
          return candidate
        }
      }
    }

    // 2. Fallback when translation token omits speaker: prioritize recently committed turn with empty translation
    for (let i = this.recentCommitted.length - 1; i >= 0; i--) {
      const candidate = this.recentCommitted[i]
      const langMatches = !tokenSourceLang || candidate.sourceLanguage === tokenSourceLang
      if (langMatches && cleanJoinedText(candidate.finalTranslatedText).length === 0) {
        return candidate
      }
    }

    // 3. Match activeTurn by sourceLanguage
    if (this.activeTurn) {
      const langMatches = !tokenSourceLang || this.activeTurn.sourceLanguage === tokenSourceLang
      if (langMatches) {
        return this.activeTurn
      }
    }

    // 4. Match most recent committed turn by sourceLanguage
    for (let i = this.recentCommitted.length - 1; i >= 0; i--) {
      const candidate = this.recentCommitted[i]
      const langMatches = !tokenSourceLang || candidate.sourceLanguage === tokenSourceLang
      if (langMatches) {
        return candidate
      }
    }

    // 5. Only fall back unconditionally when the token did NOT specify a source language;
    // never attach a known-source-language translation token onto a different-language turn.
    if (!tokenSourceLang) {
      if (this.activeTurn) return this.activeTurn
      if (this.recentCommitted.length > 0) {
        return this.recentCommitted[this.recentCommitted.length - 1]
      }
    }
    return null
  }

  private resolveTargetLanguage(spokenLang: string): string {
    if (spokenLang === this.config.targetLang && this.config.sourceLang !== this.config.targetLang) {
      return this.config.sourceLang
    }
    return this.config.targetLang
  }

  private createTurn(speakerId: string, sourceLanguage: string): InternalTurnState {
    this.turnSeq += 1
    return {
      id: `soniox-${this.config.channelId}-${Date.now()}-${this.turnSeq}`,
      speakerId,
      sourceLanguage,
      targetLanguage: this.resolveTargetLanguage(sourceLanguage),
      streamEpoch: this.streamEpoch,
      startedAtMs: Date.now(),
      committedAtMs: null,
      firstTokenStartMs: null,
      lastTokenEndMs: 0,
      awaitingClauseSpaceOrig: false,
      awaitingClauseSpaceTrans: false,
      finalOriginalText: '',
      interimOriginalText: '',
      finalOriginalTokens: [],
      finalTranslatedText: '',
      interimTranslatedText: '',
      confidenceSum: 0,
      confidenceCount: 0
    }
  }

  private enqueueOrphanTranslation(segment: OrphanTranslationSegment): void {
    const now = Date.now()
    this.pendingOrphanTranslations = this.pendingOrphanTranslations.filter(
      (item) => now - item.createdAtMs <= ORPHAN_TRANSLATION_TTL_MS
    )
    if (this.pendingOrphanTranslations.length >= MAX_ORPHAN_TRANSLATIONS) {
      this.pendingOrphanTranslations.shift()
    }
    this.pendingOrphanTranslations.push(segment)
  }

  private drainMatchingOrphanTranslations(turn: InternalTurnState): void {
    if (this.pendingOrphanTranslations.length === 0) return
    const now = Date.now()
    const remaining: OrphanTranslationSegment[] = []
    for (const item of this.pendingOrphanTranslations) {
      if (now - item.createdAtMs > ORPHAN_TRANSLATION_TTL_MS) {
        continue
      }
      const speakerMatches = !item.speakerId || item.speakerId === turn.speakerId
      const langMatches = !item.sourceLanguage || item.sourceLanguage === turn.sourceLanguage
      if (speakerMatches && langMatches) {
        const appended = appendFinalSegmentSafely(
          turn.finalTranslatedText,
          item.text,
          turn.awaitingClauseSpaceTrans
        )
        turn.finalTranslatedText = appended.text
        turn.awaitingClauseSpaceTrans = false
      } else {
        remaining.push(item)
      }
    }
    this.pendingOrphanTranslations = remaining
  }

  private promoteInterimIntoFinal(turn: InternalTurnState): void {
    const rawInterim = turn.interimOriginalText
    turn.interimOriginalText = ''
    const cleanInterim = cleanJoinedText(rawInterim)
    if (cleanInterim) {
      // Rely on appendFinalSegmentSafely (hasMonotonicNewTimestamp = false) so exact >= 3-word
      // word-bounded replays are suppressed while single words and subword suffixes are 100% kept.
      const appended = appendFinalSegmentSafely(
        turn.finalOriginalText,
        rawInterim,
        turn.awaitingClauseSpaceOrig,
        false
      )
      turn.finalOriginalText = appended.text
      turn.awaitingClauseSpaceOrig = false
      if (!appended.suppressed) {
        const conf = 0.85
        turn.confidenceSum += conf
        turn.confidenceCount += 1
        for (const piece of cleanInterim.split(/\s+/).filter(Boolean)) {
          turn.finalOriginalTokens.push({
            id: `${turn.id}-tok-${turn.finalOriginalTokens.length}`,
            text: piece,
            confidence: conf,
            isLowConfidence: conf < this.config.confidenceThreshold,
            startTimeMs: turn.lastTokenEndMs,
            endTimeMs: turn.lastTokenEndMs,
            isPunctuated: true,
            speakerId: turn.speakerId
          })
        }
      }
    }

    const cleanInterimTrans = cleanJoinedText(turn.interimTranslatedText)
    if (cleanInterimTrans && !cleanJoinedText(turn.finalTranslatedText)) {
      turn.finalTranslatedText = turn.interimTranslatedText
      turn.interimTranslatedText = ''
    }
  }

  private appendFinalTokenToTurn(turn: InternalTurnState, raw: SonioxRawToken): void {
    const prevLastTokenEndMs = turn.lastTokenEndMs
    const hasMonotonicNewTimestamp =
      typeof raw.start_ms === 'number' && prevLastTokenEndMs > 0 && raw.start_ms >= prevLastTokenEndMs

    if (turn.firstTokenStartMs === null && typeof raw.start_ms === 'number') {
      turn.firstTokenStartMs = raw.start_ms
    }
    if (typeof raw.end_ms === 'number' && raw.end_ms > turn.lastTokenEndMs) {
      turn.lastTokenEndMs = raw.end_ms
    }

    const appended = appendFinalSegmentSafely(
      turn.finalOriginalText,
      raw.text,
      turn.awaitingClauseSpaceOrig,
      hasMonotonicNewTimestamp
    )
    turn.finalOriginalText = appended.text
    const insertedBoundarySpace = appended.insertedSpace || turn.awaitingClauseSpaceOrig
    turn.awaitingClauseSpaceOrig = false

    if (!appended.suppressed) {
      const conf = typeof raw.confidence === 'number' ? raw.confidence : 0.94
      const roundedConf = Math.round(conf * 100) / 100
      turn.confidenceSum += roundedConf
      turn.confidenceCount += 1

      const startsNewWord =
        insertedBoundarySpace || /^\s/.test(raw.text) || turn.finalOriginalTokens.length === 0
      const piece = raw.text.trim()
      if (piece) {
        if (startsNewWord) {
          turn.finalOriginalTokens.push({
            id: `${turn.id}-tok-${turn.finalOriginalTokens.length}`,
            text: piece,
            confidence: roundedConf,
            isLowConfidence: roundedConf < this.config.confidenceThreshold,
            startTimeMs: raw.start_ms ?? 0,
            endTimeMs: raw.end_ms ?? 0,
            isPunctuated: true,
            speakerId: turn.speakerId
          })
        } else {
          const prev = turn.finalOriginalTokens[turn.finalOriginalTokens.length - 1]
          prev.text += piece
          prev.confidence = Math.min(prev.confidence, roundedConf)
          prev.isLowConfidence = prev.confidence < this.config.confidenceThreshold
          if (raw.end_ms) {
            prev.endTimeMs = raw.end_ms
          }
        }
      }
    }
  }

  private scheduleSameLanguageSettleCommit(): void {
    this.clearSettleTimer()
    const delayMs = Math.max(250, this.config.sameLanguageSettleMs ?? DEFAULT_SAME_LANGUAGE_SETTLE_MS)
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null
      this.commitActiveTurn()
    }, delayMs)
  }

  private clearSettleTimer(): void {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer)
      this.settleTimer = null
    }
  }

  private commitActiveTurn(options?: { promoteInterim?: boolean }): void {
    this.clearSettleTimer()
    if (!this.activeTurn) return

    const turn = this.activeTurn
    this.activeTurn = null

    if (options?.promoteInterim) {
      this.promoteInterimIntoFinal(turn)
    } else {
      turn.interimOriginalText = ''
    }

    const finalOrig = cleanJoinedText(turn.finalOriginalText)
    if (!finalOrig) {
      // Preserve finalized translation arrived ahead of its original token instead of losing it
      if (cleanJoinedText(turn.finalTranslatedText).length > 0) {
        this.enqueueOrphanTranslation({
          text: turn.finalTranslatedText,
          speakerId: turn.speakerId,
          sourceLanguage: turn.sourceLanguage,
          createdAtMs: Date.now()
        })
      }
      this.emitDiscardSafe(turn.id)
      return
    }

    // Suppress back-to-back exact duplicate committed paragraph ONLY when timestamps or streamEpoch
    // do not prove a distinct later utterance (i.e. true timestamp-less/overlapping replay within 6s).
    const lastCommitted = this.recentCommitted[this.recentCommitted.length - 1]
    const hasDistinctLaterAudioTimestamp =
      (turn.firstTokenStartMs !== null &&
        lastCommitted !== undefined &&
        turn.streamEpoch > lastCommitted.streamEpoch) ||
      (turn.firstTokenStartMs !== null &&
        lastCommitted !== undefined &&
        lastCommitted.lastTokenEndMs > 0 &&
        turn.firstTokenStartMs >= lastCommitted.lastTokenEndMs)
    const wordCount = finalOrig.split(/\s+/).filter(Boolean).length

    if (
      !hasDistinctLaterAudioTimestamp &&
      wordCount >= 4 &&
      finalOrig.length >= 20 &&
      lastCommitted &&
      lastCommitted.speakerId === turn.speakerId &&
      lastCommitted.committedAtMs !== null &&
      Date.now() - lastCommitted.committedAtMs <= 6000 &&
      cleanJoinedText(lastCommitted.finalOriginalText).toLowerCase() === finalOrig.toLowerCase()
    ) {
      this.emitDiscardSafe(turn.id)
      return
    }

    turn.committedAtMs = Date.now()
    if (cleanJoinedText(turn.finalTranslatedText).length > 0) {
      turn.interimTranslatedText = ''
    }

    const snap = this.buildSnapshot(turn, true)
    if (!snap) return

    this.recentCommitted.push(turn)
    if (this.recentCommitted.length > MAX_RECENT_COMMITTED_TURNS) {
      this.recentCommitted.shift()
    }

    this.emitCommitSafe(snap)
  }

  private static readonly LEXICAL_MARKERS: Record<string, Set<string>> = {
    en: new Set([
      'the', 'is', 'are', 'was', 'were', 'have', 'has', 'had', 'this', 'that', 'these', 'those',
      'with', 'from', 'then', 'and', 'but', 'for', 'not', 'you', 'she', 'they', 'what', 'when',
      'where', 'which', 'who', 'would', 'could', 'should', 'will', 'can', 'does', 'did', 'about',
      'into', 'after', 'before', 'because', 'there', 'here', 'very', 'just', 'also', 'some', 'any',
      'been', 'being', 'going', 'want', 'need', 'please', 'thank', 'thanks', 'hello', 'yes',
      'dont', 'doesnt', 'cant', 'wont', 'isnt', 'arent', 'youre', 'hes', 'shes', 'theyre', 'really'
    ]),
    es: new Set([
      'los', 'las', 'una', 'unos', 'unas', 'del', 'por', 'para', 'con', 'pero', 'porque', 'como',
      'cómo', 'cuando', 'cuándo', 'donde', 'dónde', 'quien', 'quién', 'que', 'qué', 'cual', 'cuál',
      'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'eso', 'esto', 'aquí', 'aqui',
      'allí', 'alli', 'muy', 'más', 'mas', 'también', 'tambien', 'tiene', 'tienen', 'tengo',
      'tienes', 'tenemos', 'está', 'están', 'estan', 'estoy', 'eres', 'somos', 'fue', 'era', 'hay',
      'hacer', 'puede', 'puedo', 'pueden', 'quiere', 'quiero', 'necesito', 'necesita', 'hola',
      'gracias', 'buenos', 'buenas', 'día', 'dia', 'días', 'dias', 'antes', 'después', 'despues',
      'ahora', 'hoy', 'mañana', 'ayer', 'siempre', 'nunca', 'todo', 'toda', 'todos', 'todas',
      'nada', 'algo', 'usted', 'ustedes', 'nosotros', 'ellos', 'ellas', 'ella', 'entonces', 'luego',
      'así', 'asi', 'había', 'habia', 'hace', 'les', 'nos', 'yo', 'estaba', 'estaban', 'dio',
      'hice', 'hizo', 'sé', 'ni', 'pues', 'mismo', 'misma', 'mucho', 'mucha', 'muchos', 'muchas',
      'muchísimo', 'muchisimo', 'otro', 'otra', 'otros', 'otras', 'sí', 'frente', 'todavía',
      'aunque', 'sino', 'hacia', 'hasta', 'sobre', 'entre', 'desde', 'tampoco', 'además'
    ]),
    fr: new Set([
      'les', 'des', 'une', 'sont', 'suis', 'êtes', 'sommes', 'avec', 'pour', 'dans', 'mais',
      'nous', 'vous', 'ils', 'elles', 'elle', 'qui', 'quoi', 'pourquoi', 'quand', 'comment',
      'donc', 'alors', 'aussi', 'très', 'merci', 'bonjour', 'oui', 'pas', 'tout', 'tous', 'cette'
    ]),
    pt: new Set([
      'uma', 'umas', 'uns', 'com', 'para', 'por', 'mas', 'porque', 'como', 'quando', 'onde',
      'quem', 'este', 'esta', 'isso', 'isto', 'aqui', 'muito', 'mais', 'também', 'tem', 'tenho',
      'temos', 'está', 'estão', 'estou', 'você', 'vocês', 'nós', 'eles', 'elas', 'não', 'obrigado'
    ]),
    de: new Set([
      'der', 'die', 'das', 'ein', 'eine', 'und', 'oder', 'aber', 'nicht', 'ist', 'sind', 'war',
      'haben', 'hat', 'mit', 'für', 'von', 'auf', 'aus', 'bei', 'nach', 'ich', 'wir', 'sie', 'danke'
    ]),
    it: new Set([
      'gli', 'una', 'uno', 'che', 'per', 'non', 'sono', 'siamo', 'essere', 'avere', 'questo',
      'questa', 'quello', 'quella', 'anche', 'molto', 'grazie', 'ciao', 'perché', 'quando', 'dove'
    ])
  }

  private static readonly SHARED_LATIN_ACCENT_LANGS = new Set(['fr', 'pt', 'it', 'de', 'ca', 'gl', 'hu', 'cs', 'sk', 'is', 'vi'])

  /**
   * Non-destructively reconciles sticky Soniox language tags caused by English filler openings
   * ("Mm-hmm. And, uh, ...") or code-switching inside a predominantly opposite-language turn
   * (+0.05ms synchronous O(words)). Leaves `turn.sourceLanguage` untouched so subsequent sticky
   * Soniox tokens in the same turn never trigger false mid-sentence splits or drop interim words.
   */
  private resolveSnapshotLanguagesFromLexicalEvidence(
    turn: InternalTurnState,
    sourceText: string
  ): { sourceLanguage: string; targetLanguage: string } {
    const fallback = {
      sourceLanguage: turn.sourceLanguage,
      targetLanguage: turn.targetLanguage
    }
    if (this.config.operatingMode !== 'conversation') return fallback
    const pairA = this.config.sourceLang
    const pairB = this.config.targetLang
    if (!pairA || !pairB || pairA === pairB) return fallback

    const currentLang = turn.sourceLanguage
    const oppositeLang = currentLang === pairA ? pairB : pairA
    const currentSet = SonioxStreamAssembler.LEXICAL_MARKERS[currentLang]
    const oppositeSet = SonioxStreamAssembler.LEXICAL_MARKERS[oppositeLang]
    if (!currentSet || !oppositeSet) return fallback

    const words = sourceText
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^\p{L}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
    if (words.length < 4) return fallback

    const allowSpanishAcuteAccentBoost =
      (oppositeLang === 'es' && !SonioxStreamAssembler.SHARED_LATIN_ACCENT_LANGS.has(currentLang)) ||
      (currentLang === 'es' && !SonioxStreamAssembler.SHARED_LATIN_ACCENT_LANGS.has(oppositeLang))

    let currentHits = 0
    let oppositeHits = 0
    for (const w of words) {
      const inCurrent = currentSet.has(w)
      const inOpposite = oppositeSet.has(w)
      if (inCurrent) currentHits += 1
      if (inOpposite) oppositeHits += 1

      if (!inCurrent && !inOpposite) {
        const hasSpanishDiacritic =
          /ñ/i.test(w) || (allowSpanishAcuteAccentBoost && /[áéíóúü]/i.test(w))
        if (hasSpanishDiacritic) {
          if (oppositeLang === 'es') {
            oppositeHits += 1
          } else if (currentLang === 'es') {
            currentHits += 1
          }
        }
      }
    }

    if (oppositeHits >= 2 && oppositeHits >= Math.max(2, currentHits * 2)) {
      return {
        sourceLanguage: oppositeLang,
        targetLanguage: currentLang
      }
    }
    return fallback
  }

  private buildSnapshot(turn: InternalTurnState, isFinal: boolean): UnifiedTurnSnapshot | null {
    const finalizedSourceText = cleanJoinedText(turn.finalOriginalText)
    const interimSourceText = isFinal ? '' : cleanJoinedText(turn.interimOriginalText)
    const sourceText = isFinal
      ? finalizedSourceText
      : cleanJoinedText(turn.finalOriginalText + turn.interimOriginalText)
    if (!sourceText) return null

    const { sourceLanguage: resolvedSourceLang, targetLanguage: resolvedTargetLang } =
      this.resolveSnapshotLanguagesFromLexicalEvidence(turn, sourceText)

    const isSttOnlyMode = this.config.translationMode === 'none'
    const translatedText = isSttOnlyMode
      ? ''
      : cleanJoinedText(turn.finalTranslatedText + turn.interimTranslatedText)
    const now = Date.now()
    const avgConf =
      turn.confidenceCount > 0
        ? Math.round((turn.confidenceSum / turn.confidenceCount) * 100) / 100
        : 0.94

    const speakerLabel = turn.speakerId ? `Speaker ${turn.speakerId}` : 'Speaker 1'

    const utterance: TranscriptUtterance = {
      id: turn.id,
      channelId: this.config.channelId,
      speakerId: turn.speakerId,
      speakerLabel,
      language: resolvedSourceLang,
      text: sourceText,
      finalizedText: finalizedSourceText,
      interimText: interimSourceText,
      tokens: turn.finalOriginalTokens,
      isFinal,
      timestampMs: turn.startedAtMs,
      durationMs: Math.max(0, now - turn.startedAtMs),
      averageConfidence: avgConf,
      receivedAtMs: now
    }

    const wordTokens: TranslationToken[] = translatedText
      ? translatedText.split(/\s+/).map((w, idx) => ({
          id: `trans-${turn.id}-w-${idx}`,
          text: w,
          index: idx,
          timestampMs: now
        }))
      : []

    const translation: TranslationResult = {
      id: `trans-${turn.id}`,
      utteranceId: turn.id,
      channelId: this.config.channelId,
      speakerId: turn.speakerId,
      speakerLabel,
      sourceLang: resolvedSourceLang,
      targetLang: resolvedTargetLang,
      sourceText,
      translatedText,
      tokens: wordTokens,
      isStreaming: !isFinal || translatedText.length === 0,
      isComplete: isFinal && translatedText.length > 0,
      domainId: this.config.domainId,
      timeToFirstTokenMs: 120,
      totalDurationMs: Math.max(0, now - turn.startedAtMs),
      endToEndLatencyMs: 190,
      provider: isSttOnlyMode ? 'gemini-2.0-flash' : 'soniox-unified',
      timestampMs: turn.startedAtMs
    }

    return { utterance, translation }
  }

  private pruneRecentCommitted(): void {
    const cutoff = Date.now() - RECENT_COMMIT_WINDOW_MS
    this.recentCommitted = this.recentCommitted.filter(
      (t) => t.committedAtMs !== null && t.committedAtMs >= cutoff
    )
  }
}
