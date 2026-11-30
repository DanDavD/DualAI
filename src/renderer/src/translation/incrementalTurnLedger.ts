/**
 * DUALAI - Incremental Sentence-Delta Turn Translation Ledger
 * Tracks per-turn finalized source segments and their corresponding translated deltas
 * so multi-sentence paragraphs spoken by the same speaker grow smoothly sentence-by-sentence
 * in O(N) tokens with flat <1s latency and zero rewording flicker.
 */

import { ChannelId } from '../../../types/audio'
import { DomainId } from '../../../types/domain'
import { TranscriptUtterance } from '../../../types/stt'
import { DialogueTurn, TranslationResult } from '../../../types/translation'
import { joinParagraphText } from '../audio/paragraphAccumulator'

export interface DeltaSlot {
  deltaId: string
  startIdx: number
  endIdx: number
  sourceText: string
  translatedText: string | null
  status: 'in_flight' | 'complete' | 'error'
}

export interface TurnDeltaDispatch {
  turnId: string
  deltaId: string
  startIdx: number
  endIdx: number
  sourceDeltaText: string
  effectiveSourceLang: string
  effectiveTargetLang: string
  priorTurnHistory: DialogueTurn[]
}

export interface TurnDeltaLedgerEntry {
  turnId: string
  channelId: ChannelId
  speakerId?: string
  speakerLabel: string
  requestedSourceLang: string
  requestedTargetLang: string
  sourceLang: string
  targetLang: string
  domainId: DomainId
  dispatchedSegmentCount: number
  slots: DeltaSlot[]
  inFlightDeltaIds: Set<string>
  isCommitted: boolean
  committedUtterance: TranscriptUtterance | null
  lastProvider: TranslationResult['provider']
  lastTimeToFirstTokenMs: number
  lastTotalDurationMs: number
  lastEndToEndLatencyMs: number
  timestampMs: number
}

export interface DeltaResolutionOutcome {
  turnId: string
  channelId: ChannelId
  assembledSourceText: string
  assembledTranslatedText: string
  sourceLang: string
  targetLang: string
  isCommitted: boolean
  isFullySettled: boolean
  hasAnyTranslation: boolean
  committedUtterance: TranscriptUtterance | null
  resultSnapshot: TranslationResult
}

function normBaseLang(lang?: string): string {
  return (lang || '').trim().toLowerCase().split(/[-_]/)[0]
}

export class IncrementalTurnLedger {
  private entries: Map<string, TurnDeltaLedgerEntry> = new Map()
  private sequence: number = 0

  public getEntry(turnId: string): TurnDeltaLedgerEntry | undefined {
    return this.entries.get(turnId)
  }

  public hasEntry(turnId: string): boolean {
    return this.entries.has(turnId)
  }

  /**
   * Claims any newly finalized untranslated source segments for `turnId` and returns a
   * dispatch descriptor containing ONLY the new delta text plus prior translated sentences
   * of this turn as dialogue context for pronoun/anaphora coherence.
   */
  public claimNextDelta(params: {
    turnId: string
    channelId: ChannelId
    speakerId?: string
    speakerLabel: string
    sourceLang: string
    targetLang: string
    domainId: DomainId
    finalizedSegments: string[]
    timestampMs: number
  }): TurnDeltaDispatch | null {
    const {
      turnId,
      channelId,
      speakerId,
      speakerLabel,
      sourceLang,
      targetLang,
      domainId,
      finalizedSegments,
      timestampMs
    } = params

    const cleanSegments = finalizedSegments.map((s) => s.trim()).filter(Boolean)
    if (cleanSegments.length === 0) return null

    let entry = this.entries.get(turnId)
    if (entry) {
      // Match against either the originally requested pair OR the server-adopted pair so
      // server-corrected bilingual turns in Conversation mode stay intact across sentences.
      const reqSrc = normBaseLang(sourceLang)
      const reqTgt = normBaseLang(targetLang)
      const matchesRequested =
        normBaseLang(entry.requestedSourceLang) === reqSrc &&
        normBaseLang(entry.requestedTargetLang) === reqTgt
      const matchesResolved =
        normBaseLang(entry.sourceLang) === reqSrc &&
        normBaseLang(entry.targetLang) === reqTgt
      if (!matchesRequested && !matchesResolved) {
        this.entries.delete(turnId)
        entry = undefined
      }
    }

    if (!entry) {
      entry = {
        turnId,
        channelId,
        speakerId,
        speakerLabel,
        requestedSourceLang: sourceLang,
        requestedTargetLang: targetLang,
        sourceLang,
        targetLang,
        domainId,
        dispatchedSegmentCount: 0,
        slots: [],
        inFlightDeltaIds: new Set(),
        isCommitted: false,
        committedUtterance: null,
        lastProvider: 'gemini-2.0-flash',
        lastTimeToFirstTokenMs: 0,
        lastTotalDurationMs: 0,
        lastEndToEndLatencyMs: 0,
        timestampMs
      }
      this.entries.set(turnId, entry)
    }

    if (cleanSegments.length <= entry.dispatchedSegmentCount) {
      return null
    }

    const startIdx = entry.dispatchedSegmentCount
    const endIdx = cleanSegments.length
    const sourceDeltaText = joinParagraphText(cleanSegments.slice(startIdx, endIdx))
    if (!sourceDeltaText) {
      entry.dispatchedSegmentCount = endIdx
      return null
    }

    // Build compact prior context from already-translated slots of THIS same paragraph
    // so pronouns/references (e.g., "No tiene" -> "She doesn't have") resolve seamlessly.
    const priorSources: string[] = []
    const priorTranslations: string[] = []
    for (const slot of entry.slots) {
      if (slot.status === 'complete' && slot.translatedText && slot.translatedText.trim()) {
        priorSources.push(slot.sourceText)
        priorTranslations.push(slot.translatedText.trim())
      }
    }

    const priorTurnHistory: DialogueTurn[] =
      priorSources.length > 0 && priorTranslations.length > 0
        ? [
            {
              id: `intra-${turnId}`,
              channelId,
              speakerLabel,
              sourceLang: entry.sourceLang,
              targetLang: entry.targetLang,
              sourceText: joinParagraphText(priorSources),
              translatedText: joinParagraphText(priorTranslations),
              domainId,
              timestampMs
            }
          ]
        : []

    this.sequence += 1
    const deltaId = `${turnId}#d${startIdx}-${endIdx}-${this.sequence}`
    entry.dispatchedSegmentCount = endIdx
    entry.inFlightDeltaIds.add(deltaId)
    entry.slots.push({
      deltaId,
      startIdx,
      endIdx,
      sourceText: sourceDeltaText,
      translatedText: null,
      status: 'in_flight'
    })

    return {
      turnId,
      deltaId,
      startIdx,
      endIdx,
      sourceDeltaText,
      effectiveSourceLang: entry.sourceLang,
      effectiveTargetLang: entry.targetLang,
      priorTurnHistory
    }
  }

  /**
   * Marks a paragraph as committed and checks whether all segments are already covered
   * or whether a trailing delta must be dispatched.
   */
  public markCommitted(params: {
    committed: TranscriptUtterance
    sourceLang: string
    targetLang: string
    domainId: DomainId
  }): {
    hasExistingLedger: boolean
    canPromoteImmediately: boolean
    isWaitingForInFlight: boolean
    tailDispatch: TurnDeltaDispatch | null
    currentAssembled: DeltaResolutionOutcome | null
  } {
    const { committed, sourceLang, targetLang, domainId } = params
    const entry = this.entries.get(committed.id)

    const reqSrc = normBaseLang(sourceLang)
    const reqTgt = normBaseLang(targetLang)
    const isCompatibleEntry =
      Boolean(entry) &&
      ((normBaseLang(entry!.requestedSourceLang) === reqSrc &&
        normBaseLang(entry!.requestedTargetLang) === reqTgt) ||
        (normBaseLang(entry!.sourceLang) === reqSrc &&
          normBaseLang(entry!.targetLang) === reqTgt))

    // If no compatible ledger OR any prior slot failed with an error, drop the ledger so the
    // caller runs a clean full-paragraph translation instead of silently truncating failed slots.
    const hasErroredSlot = Boolean(entry?.slots.some((s) => s.status === 'error'))
    if (!entry || !isCompatibleEntry || hasErroredSlot) {
      if (entry) {
        this.entries.delete(committed.id)
      }
      return {
        hasExistingLedger: false,
        canPromoteImmediately: false,
        isWaitingForInFlight: false,
        tailDispatch: null,
        currentAssembled: null
      }
    }

    entry.isCommitted = true
    entry.committedUtterance = committed

    // Collect committed segments including any unfinalized interim tail flushed on Stop
    const baseSegments =
      committed.finalizedSegments && committed.finalizedSegments.length > 0
        ? [...committed.finalizedSegments]
        : [committed.text]
    if (committed.interimText && committed.interimText.trim()) {
      baseSegments.push(committed.interimText.trim())
    }

    const tailDispatch = this.claimNextDelta({
      turnId: committed.id,
      channelId: committed.channelId,
      speakerId: committed.speakerId,
      speakerLabel: committed.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      domainId,
      finalizedSegments: baseSegments,
      timestampMs: committed.timestampMs
    })

    const currentAssembled = this.buildOutcome(entry)

    if (!tailDispatch && entry.inFlightDeltaIds.size === 0 && currentAssembled.hasAnyTranslation) {
      this.entries.delete(committed.id)
      return {
        hasExistingLedger: true,
        canPromoteImmediately: true,
        isWaitingForInFlight: false,
        tailDispatch: null,
        currentAssembled
      }
    }

    if (tailDispatch || entry.inFlightDeltaIds.size > 0) {
      return {
        hasExistingLedger: true,
        canPromoteImmediately: false,
        isWaitingForInFlight: true,
        tailDispatch,
        currentAssembled
      }
    }

    // All prior deltas errored with empty text -> drop ledger so caller runs full fallback
    this.entries.delete(committed.id)
    return {
      hasExistingLedger: false,
      canPromoteImmediately: false,
      isWaitingForInFlight: false,
      tailDispatch: null,
      currentAssembled: null
    }
  }

  public recordDeltaComplete(
    turnId: string,
    deltaId: string,
    result: TranslationResult
  ): DeltaResolutionOutcome | null {
    const entry = this.entries.get(turnId)
    if (!entry) return null

    const slot = entry.slots.find((s) => s.deltaId === deltaId)
    if (!slot) return null

    slot.translatedText = result.translatedText.trim()
    slot.status = 'complete'
    entry.inFlightDeltaIds.delete(deltaId)
    entry.lastProvider = result.provider
    entry.lastTimeToFirstTokenMs = result.timeToFirstTokenMs
    entry.lastTotalDurationMs = result.totalDurationMs
    entry.lastEndToEndLatencyMs = result.endToEndLatencyMs

    // If the server corrected bilingual direction on slot 0, adopt it cleanly
    if (slot.startIdx === 0 && result.sourceLang && result.targetLang) {
      entry.sourceLang = result.sourceLang
      entry.targetLang = result.targetLang
    }

    const outcome = this.buildOutcome(entry)
    if (outcome.isCommitted && outcome.isFullySettled) {
      this.entries.delete(turnId)
    }
    return outcome
  }

  public recordDeltaError(turnId: string, deltaId: string): DeltaResolutionOutcome | null {
    const entry = this.entries.get(turnId)
    if (!entry) return null

    const slot = entry.slots.find((s) => s.deltaId === deltaId)
    if (slot) {
      slot.status = 'error'
    }
    entry.inFlightDeltaIds.delete(deltaId)

    const outcome = this.buildOutcome(entry)
    if (outcome.isCommitted && outcome.isFullySettled) {
      this.entries.delete(turnId)
    }
    return outcome
  }

  public clearChannel(channelId?: ChannelId): void {
    if (!channelId) {
      this.entries.clear()
      return
    }
    for (const [key, entry] of this.entries.entries()) {
      if (entry.channelId === channelId) {
        this.entries.delete(key)
      }
    }
  }

  private buildOutcome(entry: TurnDeltaLedgerEntry): DeltaResolutionOutcome {
    const orderedSlots = [...entry.slots].sort((a, b) => a.startIdx - b.startIdx)
    const translatedPieces: string[] = []
    const sourcePieces: string[] = []

    for (const slot of orderedSlots) {
      sourcePieces.push(slot.sourceText)
      if (slot.status === 'complete' && slot.translatedText) {
        translatedPieces.push(slot.translatedText)
      }
    }

    const assembledSourceText =
      entry.committedUtterance?.text || joinParagraphText(sourcePieces)
    const assembledTranslatedText = joinParagraphText(translatedPieces)
    const isFullySettled = entry.inFlightDeltaIds.size === 0
    const hasAnyTranslation = assembledTranslatedText.length > 0

    const words = assembledTranslatedText
      ? assembledTranslatedText.split(/\s+/).map((w, idx) => ({
          id: `delta-${entry.turnId}-w-${idx}`,
          text: w,
          index: idx,
          timestampMs: Date.now()
        }))
      : []

    const resultSnapshot: TranslationResult = {
      id: entry.isCommitted ? `trans-${entry.turnId}` : `draft-${entry.turnId}`,
      utteranceId: entry.turnId,
      channelId: entry.channelId,
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      sourceText: assembledSourceText,
      translatedText: assembledTranslatedText,
      tokens: words,
      isStreaming: !isFullySettled,
      isComplete: isFullySettled && hasAnyTranslation,
      domainId: entry.domainId,
      timeToFirstTokenMs: entry.lastTimeToFirstTokenMs,
      totalDurationMs: entry.lastTotalDurationMs,
      endToEndLatencyMs: entry.lastEndToEndLatencyMs,
      provider: entry.lastProvider,
      timestampMs: entry.timestampMs
    }

    return {
      turnId: entry.turnId,
      channelId: entry.channelId,
      assembledSourceText,
      assembledTranslatedText,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      isCommitted: entry.isCommitted,
      isFullySettled,
      hasAnyTranslation,
      committedUtterance: entry.committedUtterance,
      resultSnapshot
    }
  }
}
