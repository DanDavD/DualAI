/**
 * DUALAI - Zero-Trust Master Translation Orchestrator
 * Routes live translations strictly through the authenticated DualAI Cloud Gateway
 * (GatewayTranslationEngine), falling back to SimulatedTranslationEngine only when unsigned.
 * ZERO Gemini API keys or Google SDKs are ever present in the desktop renderer.
 */

import { ChannelId } from '../../../types/audio'
import { DomainId } from '../../../types/domain'
import {
  TranslationResult,
  TranslationToken,
  TranslationTelemetry,
  DialogueTurn
} from '../../../types/translation'
import { TranscriptUtterance } from '../../../types/stt'
import { GatewayTranslationEngine } from './GatewayTranslationEngine'
import { SimulatedTranslationEngine, TranslationCallbacks } from './SimulatedTranslationEngine'

export interface TranslationManagerCallbacks {
  onTranslationStart: (result: TranslationResult) => void
  onTranslationToken: (utteranceId: string, token: TranslationToken, accumulatedText: string) => void
  onTranslationComplete: (result: TranslationResult) => void
  onDraftStart?: (result: TranslationResult) => void
  onDraftToken?: (utteranceId: string, token: TranslationToken, accumulatedText: string) => void
  onDraftComplete?: (result: TranslationResult) => void
  onDraftError?: (utteranceId: string, error: Error) => void
  onTelemetry: (telemetry: TranslationTelemetry) => void
  onError: (error: Error, utteranceId?: string) => void
  onQuotaExhausted?: (message: string) => void
  onAuthExpired?: () => Promise<string | null>
}

function isLikelySameLanguagePoisoning(
  sourceText: string,
  translatedText: string,
  sourceLang: string,
  targetLang: string
): boolean {
  const srcBase = sourceLang.trim().toLowerCase().split(/[-_]/)[0]
  const tgtBase = targetLang.trim().toLowerCase().split(/[-_]/)[0]
  if (!srcBase || !tgtBase || srcBase === tgtBase) return false

  const extractWords = (txt: string): string[] =>
    txt
      .replace(/\b[a-z](?:-[a-z]){1,}\b/gi, ' ')
      .toLowerCase()
      .replace(/[^\p{L}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)

  const srcWords = extractWords(sourceText)
  const outWords = extractWords(translatedText)
  if (srcWords.length < 4 || outWords.length < 4) return false

  const srcSet = new Set(srcWords)
  let shared = 0
  for (const w of outWords) {
    if (srcSet.has(w)) shared += 1
  }
  return shared / outWords.length >= 0.75
}

export class TranslationManager {
  private callbacks: TranslationManagerCallbacks
  private gatewayEngine: GatewayTranslationEngine | null = null
  private simulatedEngine: SimulatedTranslationEngine
  private dialogueHistory: DialogueTurn[] = []
  private maxHistoryTurns: number = 20
  private customGlossary: Record<string, string> = {}

  constructor(
    callbacks: TranslationManagerCallbacks,
    options?: { accessToken?: string | null; customGlossary?: Record<string, string> }
  ) {
    this.callbacks = callbacks
    this.simulatedEngine = new SimulatedTranslationEngine()

    if (options?.customGlossary) {
      this.customGlossary = { ...options.customGlossary }
      this.simulatedEngine.setCustomGlossary(this.customGlossary)
    }

    if (options?.accessToken && options.accessToken.trim().length > 20) {
      this.gatewayEngine = new GatewayTranslationEngine(
        options.accessToken.trim(),
        this.customGlossary,
        callbacks.onQuotaExhausted,
        callbacks.onAuthExpired
      )
    }
  }

  public setCustomGlossary(glossary: Record<string, string>): void {
    this.customGlossary = { ...glossary }
    this.gatewayEngine?.setCustomGlossary(this.customGlossary)
    this.simulatedEngine.setCustomGlossary(this.customGlossary)
  }

  public getCustomGlossary(): Record<string, string> {
    return { ...this.customGlossary }
  }

  public setAccessToken(token: string | null): void {
    const cleaned = token?.trim()
    if (cleaned && cleaned.length > 20) {
      if (this.gatewayEngine) {
        this.gatewayEngine.setAccessToken(cleaned)
      } else {
        this.gatewayEngine = new GatewayTranslationEngine(
          cleaned,
          this.customGlossary,
          this.callbacks.onQuotaExhausted,
          this.callbacks.onAuthExpired
        )
      }
    } else {
      this.gatewayEngine?.cancelActiveStream()
      this.gatewayEngine = null
    }
  }

  /**
   * Streams a progressive live draft translation while the speaker is still talking.
   * Never cancels committed paragraphs and never mutates dialogueHistory until commit.
   */
  public async translateDraftPreview(
    utterance: TranscriptUtterance,
    domainId: DomainId,
    targetLang: string,
    operatingMode?: 'translate' | 'conversation',
    sourceLangOverride?: string
  ): Promise<void> {
    const draftCallbacks: TranslationCallbacks = {
      onStart: (result) => this.callbacks.onDraftStart?.(result),
      onToken: (token, accumulatedText) =>
        this.callbacks.onDraftToken?.(utterance.id, token, accumulatedText),
      onComplete: (result) => this.callbacks.onDraftComplete?.(result),
      onTelemetry: (telemetry) => this.callbacks.onTelemetry(telemetry),
      onError: (err) => {
        console.warn('[DUALAI] Background translation warning:', err.message)
        this.callbacks.onDraftError?.(utterance.id, err)
      }
    }

    if (this.gatewayEngine) {
      await this.gatewayEngine.translateStream(
        utterance,
        domainId,
        targetLang,
        this.dialogueHistory,
        draftCallbacks,
        { isDraft: true, operatingMode, sourceLangOverride }
      )
      return
    }

    await this.simulatedEngine.translateStream(utterance, domainId, targetLang, draftCallbacks)
  }

  /**
   * Translates a finalized committed paragraph without aborting any other committed paragraph.
   */
  public async translateUtterance(
    utterance: TranscriptUtterance,
    domainId: DomainId,
    targetLang: string,
    operatingMode?: 'translate' | 'conversation',
    sourceLangOverride?: string
  ): Promise<void> {
    const effectiveSourceLang = sourceLangOverride || utterance.language || 'en'
    const internalCallbacks: TranslationCallbacks = {
      onStart: (result) => this.callbacks.onTranslationStart(result),
      onToken: (token, accumulatedText) =>
        this.callbacks.onTranslationToken(utterance.id, token, accumulatedText),
      onComplete: (result) => {
        this.appendDialogueTurn({
          id: `turn-${utterance.id}`,
          channelId: utterance.channelId,
          speakerLabel: utterance.speakerLabel,
          sourceLang: result.sourceLang || effectiveSourceLang,
          targetLang: result.targetLang || targetLang,
          sourceText: utterance.text,
          translatedText: result.translatedText,
          domainId,
          timestampMs: utterance.timestampMs || Date.now()
        })
        this.callbacks.onTranslationComplete(result)
      },
      onTelemetry: (telemetry) => this.callbacks.onTelemetry(telemetry),
      onError: (err) => this.callbacks.onError(err, utterance.id)
    }

    if (this.gatewayEngine) {
      await this.gatewayEngine.translateStream(
        utterance,
        domainId,
        targetLang,
        this.dialogueHistory,
        internalCallbacks,
        { isDraft: false, operatingMode, sourceLangOverride: effectiveSourceLang }
      )
      return
    }

    await this.simulatedEngine.translateStream(
      utterance,
      domainId,
      targetLang,
      internalCallbacks
    )
  }

  /**
   * Translates a newly finalized sentence delta within an open paragraph without cancelling
   * earlier in-flight sentence deltas for the same paragraph (O(N) token scaling, flat <1s latency).
   */
  public async translateSentenceDelta(params: {
    deltaUtterance: TranscriptUtterance
    domainId: DomainId
    targetLang: string
    operatingMode?: 'translate' | 'conversation'
    sourceLangOverride?: string
    extraContextTurns?: DialogueTurn[]
    trustSourceLang?: boolean
    compactPrompt?: boolean
    onToken?: (token: TranslationToken, accumulatedText: string) => void
    onComplete: (result: TranslationResult) => void
    onError: (err: Error) => void
  }): Promise<void> {
    const {
      deltaUtterance,
      domainId,
      targetLang,
      operatingMode,
      sourceLangOverride,
      extraContextTurns,
      trustSourceLang,
      compactPrompt,
      onToken,
      onComplete,
      onError
    } = params

    const deltaCallbacks: TranslationCallbacks = {
      onStart: () => {},
      onToken: (token, accumulatedText) => {
        onToken?.(token, accumulatedText)
      },
      onComplete: (result) => onComplete(result),
      onTelemetry: (telemetry) => this.callbacks.onTelemetry(telemetry),
      onError: (err) => {
        console.warn('[DUALAI] Sentence-delta translation warning:', err.message)
        onError(err)
      }
    }

    const combinedHistory =
      extraContextTurns && extraContextTurns.length > 0
        ? [...this.dialogueHistory, ...extraContextTurns]
        : this.dialogueHistory

    if (this.gatewayEngine) {
      await this.gatewayEngine.translateStream(
        deltaUtterance,
        domainId,
        targetLang,
        combinedHistory,
        deltaCallbacks,
        {
          isDraft: true,
          nonCancellingDelta: true,
          operatingMode,
          sourceLangOverride,
          trustSourceLang,
          compactPrompt
        }
      )
      return
    }

    await this.simulatedEngine.translateStream(deltaUtterance, domainId, targetLang, deltaCallbacks)
  }

  public promoteDraftToFinal(channelId: ChannelId, utteranceId: string): boolean {
    return this.gatewayEngine?.promoteDraftToFinal(channelId, utteranceId) ?? false
  }

  public cancelDraftPreview(channelId?: ChannelId): void {
    this.gatewayEngine?.cancelDraftPreview(channelId)
  }

  public appendDialogueTurn(turn: DialogueTurn): void {
    if (
      isLikelySameLanguagePoisoning(
        turn.sourceText,
        turn.translatedText,
        turn.sourceLang,
        turn.targetLang
      )
    ) {
      // Prevent untranslated same-language echoes from poisoning future few-shot context
      return
    }
    const existingIdx = this.dialogueHistory.findIndex((t) => t.id === turn.id)
    if (existingIdx !== -1) {
      this.dialogueHistory[existingIdx] = turn
    } else {
      this.dialogueHistory.push(turn)
    }
    this.dialogueHistory.sort((a, b) => a.timestampMs - b.timestampMs)
    if (this.dialogueHistory.length > this.maxHistoryTurns) {
      this.dialogueHistory.shift()
    }
  }

  public getDialogueHistory(): DialogueTurn[] {
    return [...this.dialogueHistory]
  }

  public clearHistory(): void {
    this.dialogueHistory = []
    this.cancelActive()
  }

  public cancelRequest(utteranceId: string): void {
    this.gatewayEngine?.cancelRequest(utteranceId)
  }

  public cancelActive(): void {
    this.gatewayEngine?.cancelActiveStream()
    this.simulatedEngine.cancelActiveStream()
  }

  public isGatewayAuthenticated(): boolean {
    return Boolean(this.gatewayEngine)
  }
}
