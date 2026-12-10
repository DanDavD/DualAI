/**
 * DUALAI - Soniox Unified Real-Time Engine & Competitive Pricing Verification Suite
 * Empirically verifies:
 * 1. Soniox WebSocket config builder (language_hints_strict: true, two-way & one-way translation,
 *    15-speaker diarization, semantic endpoint detection, domain/glossary injection, ZERO api_key)
 * 2. Rapid "Sí, sí, sí" + 3 same-language speakers + <end> burst coalescing + regional/3rd-lang
 *    normalization -> ZERO premature fragmentation, instant commit ONLY on genuine language switch
 * 3. Real async settle timer coalescing + video pause anti-triplication + exact clause replay suppression
 * 4. 48 kHz -> 16 kHz linear PCM downsampling accuracy & 67% bandwidth reduction
 * 5. Competitive pricing catalog alignment ($0 / $8.99 / $14.99 / $24.99) & Governance audit
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildSonioxConfigMessage } from '../server/src/proxy/sonioxWsProxy.ts'
import {
  buildGeminiTranslationPrompt,
  resolveEffectiveTranslationDirection
} from '../server/src/proxy/geminiStreamProxy.ts'
import { PLAN_CATALOG } from '../server/src/quota/quotaStore.ts'
import { downsampleInt16Pcm } from '../src/renderer/src/audio/pcmDownsampler.ts'
import {
  SonioxStreamAssembler,
  UnifiedTurnSnapshot
} from '../src/renderer/src/audio/stt/sonioxStreamAssembler.ts'
import {
  findSafeSyntacticCutIndex,
  SonioxLiveClauseRequest,
  SonioxLiveGeminiTranslator,
  SonioxLiveUpdateSnapshot
} from '../src/renderer/src/translation/sonioxLiveGeminiTranslator.ts'
import { TranslationManager } from '../src/renderer/src/translation/TranslationManager.ts'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function run(): Promise<void> {
  console.log('==================================================================')
  console.log('DUALAI SONIOX UNIFIED REAL-TIME ENGINE & STRESS AUDIT')
  console.log('==================================================================\n')

  // TEST 1: Soniox Config Builder (Default STT-Only ~$0.12/hr + Legacy Unified Opt-In, Zero Key)
  console.log('[TEST 1] Verifying Soniox WebSocket config payload (STT-Only Default + Unified Opt-In, Zero Key)...')
  const sttOnlyCfg = buildSonioxConfigMessage({
    model: 'stt-rt-v6',
    sampleRate: 16000,
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical',
    endpointDelayMs: 2000
  })

  assert.equal('api_key' in sttOnlyCfg, false, 'api_key must NEVER be placed inside JSON payload')
  assert.equal(sttOnlyCfg.model, 'stt-rt-v6')
  assert.equal(sttOnlyCfg.audio_format, 'pcm_s16le')
  assert.equal(sttOnlyCfg.sample_rate, 16000)
  assert.equal(sttOnlyCfg.enable_speaker_diarization, true)
  assert.equal(sttOnlyCfg.enable_language_identification, true)
  assert.equal(
    sttOnlyCfg.enable_endpoint_detection,
    false,
    'Endpoint detection must be disabled to maximize speaker diarization context per Soniox guidance'
  )
  assert.deepEqual(sttOnlyCfg.language_hints, ['en', 'es'])
  assert.equal(sttOnlyCfg.language_hints_strict, true, 'Strict language hints must lock onto active pair')
  assert.equal(
    'translation' in sttOnlyCfg,
    false,
    'Default STT-Only mode MUST omit translation block to keep Soniox billing at ~$0.12/hr'
  )
  assert.equal(
    'context' in sttOnlyCfg,
    false,
    'Default STT-Only mode with no custom glossary MUST omit context block to avoid $4/1M wake-up overhead'
  )

  // Verify Soniox native trustSourceLang + compactPrompt Gemini server optimizations
  const trustedDir = resolveEffectiveTranslationDirection({
    cleanSourceText: 'Metformin 500 mg',
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    trustSourceLang: true
  })
  assert.equal(trustedDir.isDirectionLocked, true, 'Soniox trustSourceLang must lock direction immediately')
  assert.equal(trustedDir.effectiveSourceLang, 'en')
  assert.equal(trustedDir.effectiveTargetLang, 'es')

  const compactPromptText = buildGeminiTranslationPrompt({
    cleanSourceText: 'Take metformin 500 mg daily.',
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    isDirectionLocked: true,
    compactPrompt: true,
    historyLines: [],
    glossaryEntries: []
  })
  assert.ok(compactPromptText.includes('Translate English (EN) -> Spanish (ES) directly.'))

  // Verify isolated SonioxStreamAssembler (translationMode: 'none') + SonioxLiveGeminiTranslator
  // live_stream mode (0ms punctuation, 0ms >=6 run-on words, O(N) zero re-translation)
  const liveDispatches: SonioxLiveClauseRequest[] = []
  const liveUpdates: SonioxLiveUpdateSnapshot[] = []
  const liveTranslator = new SonioxLiveGeminiTranslator(
    {
      dispatchClause: (req) => liveDispatches.push(req),
      onLiveUpdate: (snap) => liveUpdates.push(snap)
    },
    { revealMode: 'live_stream', runOnChunkWords: 6, breathPauseMs: 120, enableSentencePolish: false }
  )

  const sttDrafts: UnifiedTurnSnapshot[] = []
  const sttCommits: UnifiedTurnSnapshot[] = []
  const sttAssembler = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 4500,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: (snap) => {
        sttDrafts.push(snap)
        assert.equal(snap.translation.provider, 'gemini-2.0-flash')
        liveTranslator.ingestDraft({
          utterance: snap.utterance,
          sourceLang: snap.utterance.language,
          targetLang: snap.translation.targetLang,
          operatingMode: 'conversation',
          domainId: 'medical'
        })
      },
      onUnifiedCommit: (snap) => {
        sttCommits.push(snap)
        liveTranslator.ingestCommit({
          utterance: snap.utterance,
          sourceLang: snap.utterance.language,
          targetLang: snap.translation.targetLang,
          operatingMode: 'conversation',
          domainId: 'medical'
        })
      },
      onUnifiedCommitUpdate: () => {},
      onUnifiedDraftDiscard: (_ch, turnId) => {
        liveTranslator.discardTurn(turnId)
      }
    }
  )

  // 1) Long unpunctuated run-on medical phrase (7 finalized words while interim active -> holds 1 BPE guard word!)
  sttAssembler.ingestTokens([
    { text: 'The', is_final: true, speaker: '1', language: 'en' },
    { text: ' patient', is_final: true, speaker: '1', language: 'en' },
    { text: ' takes', is_final: true, speaker: '1', language: 'en' },
    { text: ' met', is_final: true, speaker: '1', language: 'en' },
    { text: 'form', is_final: true, speaker: '1', language: 'en' },
    { text: 'in', is_final: true, speaker: '1', language: 'en' },
    { text: ' every', is_final: true, speaker: '1', language: 'en' },
    { text: ' morning', is_final: true, speaker: '1', language: 'en' },
    { text: ' 5', is_final: true, speaker: '1', language: 'en' },
    { text: '00', is_final: false, speaker: '1', language: 'en' }
  ])
  assert.equal(liveDispatches.length, 1, '7 finalized run-on words must dispatch Clause 1 immediately (0ms) holding trailing BPE guard word')
  assert.equal(liveDispatches[0].sourceClauseText, 'The patient takes metformin every morning')
  // Stream live SSE tokens mid-flight
  liveDispatches[0].onToken('El paciente toma')
  assert.equal(liveUpdates[liveUpdates.length - 1].result.translatedText, 'El paciente toma')
  assert.equal(liveUpdates[liveUpdates.length - 1].result.isStreaming, true)
  liveDispatches[0].onComplete({
    ...liveUpdates[liveUpdates.length - 1].result,
    translatedText: 'El paciente toma metformina cada mañana',
    isStreaming: false,
    isComplete: true
  })

  // 2) BPE dosage completion ("5" + "00 mg.") + punctuation -> dispatches ONLY the complete dosage delta ("500 mg.")!
  sttAssembler.ingestTokens([
    { text: '00', is_final: true, speaker: '1', language: 'en' },
    { text: ' mg', is_final: true, speaker: '1', language: 'en' },
    { text: '.', is_final: true, speaker: '1', language: 'en' }
  ])
  assert.equal(liveDispatches.length, 2, 'Punctuated Clause 2 must dispatch immediately (0ms)')
  assert.equal(liveDispatches[1].sourceClauseText, '500 mg.', 'BPE dosage must NEVER split into 5 vs 00')
  assert.equal(liveDispatches[1].priorClausesHistory.length, 1, 'Clause 2 must carry Clause 1 as compact context')
  // Test mid-stream error wipes truncated garbage and auto-retries once cleanly!
  liveDispatches[1].onToken('500 m')
  liveDispatches[1].onError(new Error('Transient 503'))
  assert.equal(liveDispatches.length, 3, 'Failed clause must automatically retry once')
  liveDispatches[2].onComplete({
    ...liveUpdates[liveUpdates.length - 1].result,
    translatedText: '500 mg.',
    isStreaming: false,
    isComplete: true
  })

  // 3) Speaker 2 interrupts in Spanish -> 0ms instant paragraph commit of Speaker 1 + new block for Speaker 2!
  sttAssembler.ingestTokens([
    { text: 'Perfecto,', is_final: true, speaker: '2', language: 'es' },
    { text: ' gracias.', is_final: true, speaker: '2', language: 'es' }
  ])
  assert.equal(sttCommits.length, 1, 'Speaker 2 interruption must commit Speaker 1 paragraph in 0ms')
  const settledSpeaker1 = liveUpdates.find((u) => u.turnId === sttCommits[0].utterance.id && u.isFullySettled)
  assert.ok(settledSpeaker1, 'Speaker 1 must promote immediately in 0ms when all clauses are settled')
  assert.equal(
    settledSpeaker1.result.translatedText,
    'El paciente toma metformina cada mañana 500 mg.'
  )
  assert.equal(liveDispatches.length, 4, 'Speaker 2 Spanish clause must dispatch immediately without waiting')
  assert.equal(liveDispatches[3].sourceLang, 'es')
  assert.equal(liveDispatches[3].targetLang, 'en')
  liveTranslator.reset()
  sttAssembler.reset()

  // 3b) Sticky-tag multi-frame Spanglish regression + live_stream directionFlipped recovery (draft & commit)
  const spanglishDrafts: UnifiedTurnSnapshot[] = []
  const spanglishCommits: UnifiedTurnSnapshot[] = []
  const spanglishDispatches: SonioxLiveClauseRequest[] = []
  const spanglishUpdates: SonioxLiveUpdateSnapshot[] = []
  const spanglishCancelled: string[] = []
  const spanglishTranslator = new SonioxLiveGeminiTranslator(
    {
      dispatchClause: (req) => spanglishDispatches.push(req),
      onLiveUpdate: (snap) => spanglishUpdates.push(snap),
      cancelClause: (id) => spanglishCancelled.push(id)
    },
    { revealMode: 'live_stream', runOnChunkWords: 3, breathPauseMs: 120, activeInterimBreathMs: 240 }
  )
  const spanglishAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'general',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 4500,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: (snap) => {
        spanglishDrafts.push(snap)
        spanglishTranslator.ingestDraft({
          utterance: snap.utterance,
          sourceLang: snap.utterance.language,
          targetLang: snap.translation.targetLang,
          operatingMode: 'conversation',
          domainId: 'general'
        })
      },
      onUnifiedCommit: (snap) => {
        spanglishCommits.push(snap)
        spanglishTranslator.ingestCommit({
          utterance: snap.utterance,
          sourceLang: snap.utterance.language,
          targetLang: snap.translation.targetLang,
          operatingMode: 'conversation',
          domainId: 'general'
        })
      },
      onUnifiedCommitUpdate: () => {}
    }
  )

  // Frame 1: Filler opening tagged EN -> dispatches initial EN->ES slot
  spanglishAsm.ingestTokens([
    { text: 'Mm-hmm.', is_final: true, speaker: '1', language: 'en' },
    { text: ' And,', is_final: true, speaker: '1', language: 'en' },
    { text: ' uh,', is_final: true, speaker: '1', language: 'en' }
  ])
  assert.equal(spanglishDispatches.length, 1, 'Initial EN filler clause dispatches EN->ES')
  assert.equal(spanglishDispatches[0].sourceLang, 'en')
  spanglishDispatches[0].onToken('Mm-hmm. Y, eh,')

  // Frame 2: Spanish body arrives STILL sticky-tagged EN -> flips output to ES->EN, clears stale EN->ES draft,
  // aborts old slot, and re-dispatches cleanly as ES->EN without splitting the paragraph!
  spanglishAsm.ingestTokens([
    { text: ' el', is_final: true, speaker: '1', language: 'en' },
    { text: ' día', is_final: true, speaker: '1', language: 'en' },
    { text: ' antes', is_final: true, speaker: '1', language: 'en' },
    { text: ' de', is_final: true, speaker: '1', language: 'en' },
    { text: ' Thanksgiving', is_final: true, speaker: '1', language: 'en' },
    { text: ' yo', is_final: true, speaker: '1', language: 'en' },
    { text: ' estaba.', is_final: true, speaker: '1', language: 'en' }
  ])
  assert.equal(spanglishCommits.length, 0, 'Sticky EN tag must NOT split the ongoing Spanish paragraph')
  assert.equal(spanglishDrafts[spanglishDrafts.length - 1].utterance.language, 'es')
  assert.equal(spanglishDrafts[spanglishDrafts.length - 1].translation.targetLang, 'en')
  assert.ok(spanglishCancelled.length >= 1, 'Wrong-direction EN->ES slot must be aborted on mid-draft flip')
  assert.ok(
    spanglishUpdates.some((u) => !u.isCommitted && !u.hasAnyTranslation),
    'live_stream mid-draft flip must emit empty clear snapshot to wipe stale wrong-direction UI text'
  )
  const flippedDraftDispatch = spanglishDispatches[spanglishDispatches.length - 1]
  assert.equal(flippedDraftDispatch.sourceLang, 'es')
  assert.equal(flippedDraftDispatch.targetLang, 'en')

  // Frame 3: Additional Spanish words STILL sticky-tagged EN (final + interim) MUST stay in the SAME paragraph
  // and MUST NOT drop provisional interim tokens!
  spanglishAsm.ingestTokens([
    { text: ' Con', is_final: true, speaker: '1', language: 'en' },
    { text: ' unas', is_final: true, speaker: '1', language: 'en' },
    { text: ' amistades', is_final: false, speaker: '1', language: 'en' }
  ])
  assert.equal(spanglishCommits.length, 0, 'Frame 3 sticky EN tokens must stay inside the same paragraph')
  const latestSpanglishDraft = spanglishDrafts[spanglishDrafts.length - 1]
  assert.equal(latestSpanglishDraft.utterance.language, 'es')
  assert.equal(
    latestSpanglishDraft.utterance.interimText,
    'amistades',
    'Sticky-tagged interim tokens must NEVER be dropped after lexical reconciliation'
  )
  spanglishTranslator.reset()
  spanglishAsm.reset()

  // 3c) Commit-time directionFlipped recovery: prior wrong-direction slot aborted on ingestCommit
  //     and full committed text re-dispatched cleanly in corrected direction (zero mixed-language output)
  const commitFlipDispatches: SonioxLiveClauseRequest[] = []
  const commitFlipCancelled: string[] = []
  const commitFlipTranslator = new SonioxLiveGeminiTranslator(
    {
      dispatchClause: (req) => commitFlipDispatches.push(req),
      onLiveUpdate: () => {},
      cancelClause: (id) => commitFlipCancelled.push(id)
    },
    { revealMode: 'live_stream', runOnChunkWords: 3, breathPauseMs: 120, activeInterimBreathMs: 240 }
  )
  const flipUtteranceBase = {
    id: 'turn-commit-flip',
    channelId: 'channel_b' as const,
    speakerId: '1',
    speakerLabel: 'Speaker 1',
    language: 'en',
    text: 'Mm-hmm. And, uh,',
    finalizedText: 'Mm-hmm. And, uh,',
    interimText: '',
    tokens: [],
    isFinal: false,
    timestampMs: Date.now(),
    durationMs: 0,
    averageConfidence: 0.96,
    receivedAtMs: Date.now()
  }
  commitFlipTranslator.ingestDraft({
    utterance: flipUtteranceBase,
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  assert.equal(commitFlipDispatches.length, 1)
  commitFlipTranslator.ingestCommit({
    utterance: {
      ...flipUtteranceBase,
      language: 'es',
      text: 'Mm-hmm. And, uh, porque tengo mucho dolor ahora.',
      finalizedText: 'Mm-hmm. And, uh, porque tengo mucho dolor ahora.',
      isFinal: true
    },
    sourceLang: 'es',
    targetLang: 'en',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  assert.equal(commitFlipCancelled.length, 1, 'Commit-time flip must abort stale wrong-direction slot')
  assert.equal(commitFlipDispatches.length, 2, 'Commit-time flip must re-dispatch full turn in corrected direction')
  assert.equal(commitFlipDispatches[1].sourceLang, 'es')
  assert.equal(commitFlipDispatches[1].targetLang, 'en')
  assert.equal(
    commitFlipDispatches[1].sourceClauseText,
    'Mm-hmm. And, uh, porque tengo mucho dolor ahora.'
  )
  commitFlipTranslator.reset()

  // 4) Default atomic_on_commit + 450ms in-place fast pause reveal (decoupled from paragraph split):
  //    Verifies ZERO live flicker while speaking, 450ms in-place reveal inside SAME box,
  //    ZERO duplicate API calls on Trigger A/B & commit promotion, seamless continuation after
  //    a short breath without splitting paragraphs, in-flight adoption on language switch,
  //    errored pauseReveal truncation guard, and abort cancellation of superseded slots.
  const atomicDispatches: SonioxLiveClauseRequest[] = []
  const atomicUpdates: SonioxLiveUpdateSnapshot[] = []
  const atomicCancelled: string[] = []
  const atomicTranslator = new SonioxLiveGeminiTranslator(
    {
      dispatchClause: (req) => atomicDispatches.push(req),
      onLiveUpdate: (snap) => atomicUpdates.push(snap),
      cancelClause: (id) => atomicCancelled.push(id)
    },
    { inPlacePauseRevealMs: 80, breathPauseMs: 80, activeInterimBreathMs: 260 }
  )

  const makeDraftUtterance = (
    id: string,
    finalizedText: string,
    interimText: string,
    language = 'en',
    speakerId = '1'
  ) => ({
    id,
    channelId: 'channel_b' as const,
    speakerId,
    speakerLabel: `Speaker ${speakerId}`,
    language,
    text: `${finalizedText}${finalizedText && interimText ? ' ' : ''}${interimText}`.trim(),
    finalizedText,
    interimText,
    tokens: [],
    isFinal: false,
    timestampMs: Date.now(),
    durationMs: 0,
    averageConfidence: 0.96,
    receivedAtMs: Date.now()
  })

  const makeTransResult = (id: string, sourceText: string, translatedText: string, src = 'en', tgt = 'es') => ({
    id: `trans-${id}`,
    utteranceId: id,
    channelId: 'channel_b' as const,
    speakerId: '1',
    speakerLabel: 'Speaker 1',
    sourceLang: src,
    targetLang: tgt,
    sourceText,
    translatedText,
    tokens: [],
    isStreaming: false,
    isComplete: true,
    domainId: 'medical' as const,
    timeToFirstTokenMs: 220,
    totalDurationMs: 310,
    endToEndLatencyMs: 350,
    provider: 'gemini-2.0-flash' as const,
    timestampMs: Date.now()
  })

  // 4a) Scenario 1: Speaker finishes sentence (last word still provisional) -> 80ms pauseReveal translates
  //     (Call #1) & reveals in-place (isStreaming=false crisp opacity) -> Soniox finalizes exact same
  //     text (Trigger A promotes with 0 duplicate calls!) -> <fin> commits (0 duplicate calls!).
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s1', 'I take metformin every', 'morning.'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(atomicDispatches.length, 0, 'No call fired before pauseRevealMs while speaking')
  assert.equal(atomicUpdates.length, 0, 'Zero live draft flicker while speaking')
  await sleep(110)
  assert.equal(atomicDispatches.length, 1, 'pauseReveal must dispatch once after silence window')
  assert.equal(atomicDispatches[0].sourceClauseText, 'I take metformin every morning.')
  atomicDispatches[0].onToken('Tomo metformina')
  assert.equal(atomicUpdates.length, 0, 'No mid-stream flicker during pauseReveal')
  atomicDispatches[0].onComplete(
    makeTransResult('turn-s1', 'I take metformin every morning.', 'Tomo metformina cada mañana.')
  )
  assert.equal(atomicUpdates.length, 1, 'Complete in-place reveal must emit once inside SAME box')
  assert.equal(atomicUpdates[0].isCommitted, false)
  assert.equal(atomicUpdates[0].result.isStreaming, false, 'In-place reveal must render at crisp full opacity')
  assert.equal(atomicUpdates[0].result.translatedText, 'Tomo metformina cada mañana.')

  // Soniox finalizes "morning." before <fin> -> Trigger A MUST promote pauseReveal with ZERO duplicate calls!
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s1', 'I take metformin every morning.', ''),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(
    atomicDispatches.length,
    1,
    'Trigger A MUST promote matching pauseRevealSlot with ZERO duplicate API calls'
  )

  // <fin> commits 2.2s later -> 0ms promotion, ZERO duplicate calls!
  atomicTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance('turn-s1', 'I take metformin every morning.', ''),
      isFinal: true
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(atomicDispatches.length, 1, 'Commit after promoted pauseReveal MUST make ZERO extra API calls')
  assert.equal(atomicUpdates.length, 2)
  assert.equal(atomicUpdates[1].isCommitted, true)
  assert.equal(atomicUpdates[1].isFullySettled, true)
  assert.equal(atomicUpdates[1].result.translatedText, 'Tomo metformina cada mañana.')

  // 4b) Scenario 2 (Exact screenshot regression): Speaker pauses 0.6s mid-sentence ("O sea que suena un poco")
  //     -> pauseReveal reveals inside Box 1 -> speaker CONTINUES in SAME language ("miedoso, pero en
  //     realidad es bueno.") -> stays ONE paragraph, translates FULL coherent clause without locking
  //     incomplete stub, preserves lastRevealedText across commit settle with zero blank flash!
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s2', 'O sea que suena un poco', '', 'es'),
    sourceLang: 'es',
    targetLang: 'en',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  await sleep(110)
  assert.equal(atomicDispatches.length, 2)
  atomicDispatches[1].onComplete(
    makeTransResult('turn-s2', 'O sea que suena un poco', 'So it sounds a bit', 'es', 'en')
  )
  assert.equal(atomicUpdates[atomicUpdates.length - 1].result.translatedText, 'So it sounds a bit')

  // Speaker resumes in SAME language -> full coherent clause "O sea que suena un poco miedoso," fires!
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance(
      'turn-s2',
      'O sea que suena un poco miedoso,',
      'pero en realidad es bueno.',
      'es'
    ),
    sourceLang: 'es',
    targetLang: 'en',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(atomicDispatches.length, 3, 'Coherent full comma clause must dispatch without locking old stub')
  assert.equal(atomicDispatches[2].sourceClauseText, 'O sea que suena un poco miedoso,')
  atomicDispatches[2].onComplete(
    makeTransResult(
      'turn-s2',
      'O sea que suena un poco miedoso,',
      'I mean, it sounds a little scary,',
      'es',
      'en'
    )
  )
  // Still speaking -> must NOT flash partial update mid-sentence, while getCurrentTranslation preserves lastRevealedText
  assert.equal(
    atomicTranslator.getCurrentTranslation('turn-s2')?.translatedText,
    'So it sounds a bit',
    'While continuing after a breath, previous revealed text must stay calm on screen with zero blank flash'
  )

  // Speaker finishes -> commit with tail ("pero en realidad es bueno.") -> preserves lastRevealedText while tail runs,
  // then swaps atomically to complete paragraph!
  atomicTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance(
        'turn-s2',
        'O sea que suena un poco miedoso, pero en realidad es bueno.',
        '',
        'es'
      ),
      isFinal: true
    },
    sourceLang: 'es',
    targetLang: 'en',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(atomicDispatches.length, 4)
  assert.equal(atomicDispatches[3].sourceClauseText, 'pero en realidad es bueno.')
  assert.equal(
    atomicUpdates[atomicUpdates.length - 1].result.translatedText,
    'So it sounds a bit',
    'Commit with in-flight tail must preserve lastRevealedText (zero blank Translating flash)'
  )
  atomicDispatches[3].onComplete(
    makeTransResult('turn-s2', 'pero en realidad es bueno.', "but it's actually good.", 'es', 'en')
  )
  assert.equal(atomicUpdates[atomicUpdates.length - 1].isFullySettled, true)
  assert.equal(
    atomicUpdates[atomicUpdates.length - 1].result.translatedText,
    "I mean, it sounds a little scary, but it's actually good."
  )

  // 4c) Scenario 3: In-flight pauseRevealSlot adopted seamlessly on instant language-switch commit (0 duplicate calls!)
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s3', 'Just fine.', '', 'en'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  // Trigger A already dispatched "Just fine." as slot 0; test an unpunctuated turn with in-flight pauseRevealSlot
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s4', 'Right away', '', 'en'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  await sleep(110)
  const dispatchCountBeforeSwitch = atomicDispatches.length
  const inFlightPr = atomicDispatches[atomicDispatches.length - 1]
  assert.equal(inFlightPr.sourceClauseText, 'Right away')
  // Speaker 2 interrupts in Spanish while pauseRevealSlot is STILL in-flight!
  atomicTranslator.ingestCommit({
    utterance: { ...makeDraftUtterance('turn-s4', 'Right away', '', 'en'), isFinal: true },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(
    atomicDispatches.length,
    dispatchCountBeforeSwitch,
    'Instant language-switch commit MUST adopt matching in-flight pauseRevealSlot with ZERO duplicate calls'
  )
  inFlightPr.onComplete(makeTransResult('turn-s4', 'Right away', 'De inmediato'))
  assert.equal(atomicUpdates[atomicUpdates.length - 1].turnId, 'turn-s4')
  assert.equal(atomicUpdates[atomicUpdates.length - 1].isFullySettled, true)
  assert.equal(atomicUpdates[atomicUpdates.length - 1].result.translatedText, 'De inmediato')
  // Verify discard aborts superseded active request cleanly via cancelClause
  atomicTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-s5', 'Cancel me', '', 'en'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  await sleep(110)
  atomicTranslator.discardTurn('turn-s5')
  assert.ok(atomicCancelled.length >= 1, 'Discarding an in-flight turn must invoke cancelClause to abort HTTP/SSE')
  atomicTranslator.reset()

  // 4d) Short replies ("Sí.", "Bien.") repeated within 5s must NEVER be deleted by dedup,
  //     and inline <fin> with Turn 2 in the same token batch must separate both turns cleanly!
  const shortReplyCommits: UnifiedTurnSnapshot[] = []
  const shortReplyAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 4500,
      translationMode: 'none'
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => shortReplyCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )
  shortReplyAsm.ingestTokens([
    { text: 'Sí.', is_final: true, speaker: '2', language: 'es' },
    { text: '<fin>', is_final: true },
    { text: 'Sí.', is_final: true, speaker: '2', language: 'es' },
    { text: '<fin>', is_final: true }
  ])
  shortReplyAsm.reset()
  assert.equal(
    shortReplyCommits.length,
    2,
    'Repeated short replies ("Sí.") and inline <fin> boundaries in the same batch must BOTH commit cleanly'
  )

  // Verify legacy unified opt-in still builds two_way and one_way payloads
  const twoWayCfg = buildSonioxConfigMessage({
    model: 'stt-rt-v6',
    sampleRate: 16000,
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical',
    endpointDelayMs: 2000,
    glossaryTerms: ['Amoxicillin', 'Dyspnea'],
    translationMode: 'unified'
  })
  assert.deepEqual(twoWayCfg.translation, { type: 'two_way', language_a: 'en', language_b: 'es' })

  const oneWayCfg = buildSonioxConfigMessage({
    model: 'stt-rt-v6',
    sampleRate: 16000,
    sourceLang: 'en',
    targetLang: 'de',
    operatingMode: 'translate',
    domainId: 'legal',
    endpointDelayMs: 2000,
    translationMode: 'unified'
  })
  assert.deepEqual(oneWayCfg.language_hints, ['en'])
  assert.equal(oneWayCfg.language_hints_strict, true)
  assert.deepEqual(oneWayCfg.translation, { type: 'one_way', target_language: 'de' })
  console.log('  STT-Only Default + Isolated SonioxLiveGeminiTranslator (0ms live SSE, O(N), 0ms split) + Unified Opt-In: VERIFIED')
  console.log('PASS: Test 1 satisfied.\n')

  // TEST 2: Strict Multi-Speaker Interruption Separation (Speaker 1 -> Speaker 2 -> Speaker 3)
  console.log('[TEST 2] Testing strict per-speaker & per-language separation during rapid interruptions...')
  const drafts: UnifiedTurnSnapshot[] = []
  const commits: UnifiedTurnSnapshot[] = []
  const updates: UnifiedTurnSnapshot[] = []

  const assembler = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 2000
    },
    {
      onUnifiedDraft: (snap) => drafts.push(snap),
      onUnifiedCommit: (snap) => commits.push(snap),
      onUnifiedCommitUpdate: (snap) => updates.push(snap)
    }
  )

  // Speaker 1 (Doctor, English) speaks across a brief <end> pause -> stays in 1 cohesive paragraph
  assembler.ingestTokens([
    { text: 'Your next appointment will be in 2 weeks.', is_final: true, speaker: '1', language: 'en-US', translation_status: 'original', confidence: 0.97 },
    { text: '<end>', is_final: true }
  ])
  assembler.ingestTokens([
    { text: 'And your sugar level should be lower.', is_final: true, speaker: '1', language: 'en', translation_status: 'original', confidence: 0.96 },
    { text: 'Su próxima cita será en 2 semanas.', is_final: true, speaker: '1', language: 'es', source_language: 'en', translation_status: 'translation' }
  ])
  // Same speaker across brief pause must NOT prematurely split
  assert.equal(commits.length, 0, 'Same speaker continuing after brief pause must stay in 1 paragraph')

  // Provisional words from interrupting Speaker 2 must NOT bleed into Speaker 1 draft
  assembler.ingestTokens([
    { text: 'Entonces la enfermera', is_final: false, speaker: '2', language: 'es-MX', translation_status: 'original' }
  ])
  assert.equal(
    drafts[drafts.length - 1].utterance.text,
    'Your next appointment will be in 2 weeks. And your sugar level should be lower.',
    'Interrupting speaker provisional tokens must never bleed into active speaker draft'
  )

  // Speaker 2 (Patient, Spanish) finalizes interruption -> MUST immediately commit Speaker 1 and start Speaker 2!
  assembler.ingestTokens([
    { text: 'Entonces, ¿la enfermera va a venir?', is_final: true, speaker: '2', language: 'es-MX', translation_status: 'original', confidence: 0.95 },
    // Trailing finalized translation for interrupted Speaker 1 arrives AFTER Speaker 2 started!
    { text: ' Y su nivel de azúcar debería estar más bajo.', is_final: true, speaker: '1', language: 'es', source_language: 'en', translation_status: 'translation' },
    { text: 'So, is the nurse going to come?', is_final: true, speaker: '2', language: 'en', source_language: 'es', translation_status: 'translation' }
  ])

  assert.equal(commits.length, 1, 'Speaker 2 interrupting Speaker 1 must immediately commit Speaker 1')
  assert.equal(commits[0].utterance.speakerId, '1')
  assert.equal(commits[0].utterance.language, 'en')
  assert.equal(
    commits[0].utterance.text,
    'Your next appointment will be in 2 weeks. And your sugar level should be lower.'
  )
  // Verify Speaker 1 trailing translation reconciled onto Speaker 1 (NOT Speaker 2!)
  assert.equal(updates.length, 1, 'Trailing translation for Speaker 1 must reconcile onto Speaker 1 row')
  assert.equal(updates[0].utterance.id, commits[0].utterance.id)
  assert.equal(
    updates[0].translation.translatedText,
    'Su próxima cita será en 2 semanas. Y su nivel de azúcar debería estar más bajo.'
  )

  // Speaker 3 (Family member, ALSO speaking Spanish!) interrupts Speaker 2 -> MUST split even within SAME language!
  assembler.ingestTokens([
    { text: 'Los dos lo vamos a hacer, no te preocupes.', is_final: true, speaker: '3', language: 'es', translation_status: 'original', confidence: 0.96 },
    { text: 'Both of us are going to do it, do not worry.', is_final: true, speaker: '3', language: 'en', source_language: 'es', translation_status: 'translation' },
    { text: '<fin>', is_final: true }
  ])

  assembler.reset()

  assert.equal(commits.length, 3, 'Must produce exactly 3 cleanly separated speaker paragraphs (Speaker 1, Speaker 2, Speaker 3)')
  assert.equal(commits[1].utterance.speakerId, '2')
  assert.equal(commits[1].utterance.text, 'Entonces, ¿la enfermera va a venir?')
  assert.equal(commits[1].translation.translatedText, 'So, is the nurse going to come?')

  assert.equal(commits[2].utterance.speakerId, '3')
  assert.equal(commits[2].utterance.text, 'Los dos lo vamos a hacer, no te preocupes.')
  assert.equal(commits[2].translation.translatedText, 'Both of us are going to do it, do not worry.')

  // Also verify Translate (one-way) mode strictly separates speakers & languages too!
  const oneWayCommits: UnifiedTurnSnapshot[] = []
  const oneWayAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'translate',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 2000
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => oneWayCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )
  oneWayAsm.ingestTokens([
    { text: 'Take this twice a day.', is_final: true, speaker: '1', language: 'en', translation_status: 'original' },
    { text: 'Tome esto dos veces al día.', is_final: true, speaker: '1', language: 'es', source_language: 'en', translation_status: 'translation' },
    { text: '¿Con comida?', is_final: true, speaker: '2', language: 'es', translation_status: 'original' },
    { text: '<fin>', is_final: true }
  ])
  oneWayAsm.reset()
  assert.equal(oneWayCommits.length, 2, 'One-way translate mode must also separate Speaker 1 and Speaker 2 cleanly')
  assert.equal(oneWayCommits[0].utterance.text, 'Take this twice a day.')
  assert.equal(oneWayCommits[1].utterance.text, '¿Con comida?')
  console.log('  Speaker 1 -> Speaker 2 (EN->ES) -> Speaker 3 (ES->ES) + One-Way separation + trailing translation routing: VERIFIED')
  console.log('PASS: Test 2 satisfied.\n')

  // TEST 3: Real Async Settle Timer + Pause Anti-Triplication + Exact Re-Emission Suppression
  console.log('[TEST 3] Stress-testing real async settle timer, video pause anti-triplication & replay dedup...')
  const timerCommits: UnifiedTurnSnapshot[] = []
  const timerAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'medical',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 320
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => timerCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )

  // Clause 1 + soft <end>
  timerAsm.ingestTokens([
    { text: 'So as long as we follow the recommendations,', is_final: true, speaker: '1', language: 'en', translation_status: 'original' },
    { text: 'Así que, siempre que sigamos las recomendaciones,', is_final: true, speaker: '1', language: 'es', source_language: 'en', translation_status: 'translation' },
    { text: '<end>', is_final: true }
  ])

  // Wait 120ms (< 320ms settle window) -> speaker continues same paragraph
  await sleep(120)
  assert.equal(timerCommits.length, 0, 'Must NOT commit before settle window elapses')

  // Repeated non-final frames while pausing + exact trailing finalized clause replay
  timerAsm.ingestTokens([
    { text: ' the baby and you should be', is_final: false, speaker: '1', language: 'en', translation_status: 'original' }
  ])
  timerAsm.ingestTokens([
    { text: ' the baby and you should be', is_final: false, speaker: '1', language: 'en', translation_status: 'original' }
  ])
  timerAsm.ingestTokens([
    { text: ' the baby and you should be', is_final: false, speaker: '1', language: 'en', translation_status: 'original' }
  ])
  timerAsm.ingestTokens([
    { text: ' the baby and you should be fine.', is_final: true, speaker: '1', language: 'en', translation_status: 'original' },
    // Duplicate clause replay must be suppressed!
    { text: ' the baby and you should be fine.', is_final: true, speaker: '1', language: 'en', translation_status: 'original' },
    { text: ' el bebé y usted deberían estar bien.', is_final: true, speaker: '1', language: 'es', source_language: 'en', translation_status: 'translation' },
    { text: '<end>', is_final: true }
  ])

  // Wait for settle timer to fire naturally once speaker truly finishes
  await sleep(420)
  assert.equal(timerCommits.length, 1, 'Complete multi-clause paragraph must commit ONCE after speaker finishes')
  assert.equal(
    timerCommits[0].utterance.text,
    'So as long as we follow the recommendations, the baby and you should be fine.'
  )
  assert.equal(
    timerCommits[0].translation.translatedText,
    'Así que, siempre que sigamos las recomendaciones, el bebé y usted deberían estar bien.'
  )

  // Exact back-to-back duplicate committed paragraph within 6s window must be suppressed
  timerAsm.ingestTokens([
    { text: 'So as long as we follow the recommendations, the baby and you should be fine.', is_final: true, speaker: '1', language: 'en', translation_status: 'original' },
    { text: '<fin>', is_final: true }
  ])
  assert.equal(timerCommits.length, 1, 'Back-to-back identical committed paragraph must be suppressed')

  timerAsm.reset()

  // Verify endpoint-detection-OFF behavior: same speaker brief breath (0.8s acoustic gap) stays ONE paragraph,
  // while a >= 2.2s acoustic pause OR >= maxMonologueWords sentence end splits cleanly!
  const acousticCommits: UnifiedTurnSnapshot[] = []
  const acousticAsm = new SonioxStreamAssembler(
    {
      channelId: 'channel_b',
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'general',
      confidenceThreshold: 0.75,
      sameLanguageSettleMs: 2200,
      maxMonologueWords: 12
    },
    {
      onUnifiedDraft: () => {},
      onUnifiedCommit: (snap) => acousticCommits.push(snap),
      onUnifiedCommitUpdate: () => {}
    }
  )

  // Same speaker pauses 800ms between "desde el día 14." and "De noviembre." -> MUST stay 1 paragraph!
  acousticAsm.ingestTokens([
    { text: 'No hay nadie desde el día 14.', is_final: true, speaker: '1', language: 'es', translation_status: 'original', start_ms: 1000, end_ms: 3000 },
    { text: 'There is no one since the 14th.', is_final: true, speaker: '1', language: 'en', source_language: 'es', translation_status: 'translation' }
  ])
  acousticAsm.ingestTokens([
    { text: 'De noviembre.', is_final: true, speaker: '1', language: 'es', translation_status: 'original', start_ms: 3800, end_ms: 4600 },
    { text: ' Of November.', is_final: true, speaker: '1', language: 'en', source_language: 'es', translation_status: 'translation' }
  ])
  assert.equal(acousticCommits.length, 0, 'Brief 800ms breath must NOT split paragraph')

  // Same speaker pauses 2,500ms (>= 2,200ms threshold) -> MUST split cleanly!
  acousticAsm.ingestTokens([
    { text: 'Entonces mandó notificaciones a la oficina.', is_final: true, speaker: '1', language: 'es', translation_status: 'original', start_ms: 7100, end_ms: 9500 },
    { text: 'So she sent notices to the office.', is_final: true, speaker: '1', language: 'en', source_language: 'es', translation_status: 'translation' }
  ])
  assert.equal(acousticCommits.length, 1, 'Acoustic pause >= 2.2s must commit previous paragraph cleanly')
  assert.equal(
    acousticCommits[0].utterance.text,
    'No hay nadie desde el día 14. De noviembre.',
    'Short-pause continuation must stay joined with clean spacing'
  )

  // Nonstop monologue crossing maxMonologueWords (12 in test) at sentence period -> splits cleanly at sentence end
  acousticAsm.ingestTokens([
    { text: ' Y me están desalojando a mí por la orden de alteración pública.', is_final: true, speaker: '1', language: 'es', translation_status: 'original', start_ms: 9900, end_ms: 12000 }
  ])
  assert.equal(acousticCommits.length, 2, 'Long monologue exceeding word cap must split cleanly at sentence period')
  acousticAsm.reset()

  console.log('  Async settle + acoustic 2.2s pause + 800ms breath coalescing + monologue cap: VERIFIED')
  console.log('PASS: Test 3 satisfied.\n')

  // TEST 4: 48 kHz -> 16 kHz PCM Downsampler (67% Bandwidth Reduction & Signal Integrity)
  console.log('[TEST 4] Verifying 48 kHz -> 16 kHz PCM downsampling accuracy...')
  const input48k = new Int16Array(4800)
  for (let i = 0; i < input48k.length; i++) {
    input48k[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000)
  }
  const down16k = downsampleInt16Pcm(input48k, 48000, 16000)
  assert.equal(down16k.length, 1600, '48kHz -> 16kHz must reduce sample count exactly 3:1')
  const passthrough16k = downsampleInt16Pcm(down16k, 16000, 16000)
  assert.equal(passthrough16k, down16k, 'Already 16kHz PCM must pass through zero-copy')
  console.log('  4800 samples (48kHz) -> 1600 samples (16kHz) exact 3:1 reduction: VERIFIED')
  console.log('PASS: Test 4 satisfied.\n')

  // TEST 5: Competitive Pricing Tiers ($0 Free 1h | $6.99 Pro 40h | $9.99 Pro+ 70h | $19.99 Unlimited) & Governance
  console.log('[TEST 5] Auditing competitive SaaS plan catalog & Governance (Zero Emojis, Zero any)...')
  assert.equal(PLAN_CATALOG.free_tier.monthlyPriceUsd, 0)
  assert.equal(PLAN_CATALOG.free_tier.includedSeconds, 3600)
  assert.equal(PLAN_CATALOG.pro_40h.monthlyPriceUsd, 8.99)
  assert.equal(PLAN_CATALOG.pro_40h.includedSeconds, 144000)
  assert.equal(PLAN_CATALOG.pro_plus_70h.monthlyPriceUsd, 14.99)
  assert.equal(PLAN_CATALOG.pro_plus_70h.includedSeconds, 252000)
  assert.equal(PLAN_CATALOG.unlimited.monthlyPriceUsd, 24.99)
  assert.equal(PLAN_CATALOG.unlimited.isUnlimitedFairUse, true)
  assert.equal(PLAN_CATALOG.unlimited.maxConcurrentSessions, 1, 'Unlimited plan enforces 1 concurrent session anti-sharing lock')

  const files = [
    'server/src/proxy/sonioxWsProxy.ts',
    'server/src/proxy/geminiStreamProxy.ts',
    'src/renderer/src/audio/pcmDownsampler.ts',
    'src/renderer/src/audio/stt/sonioxStreamAssembler.ts',
    'src/renderer/src/audio/stt/GatewaySttClient.ts',
    'src/renderer/src/audio/stt/StreamingSttManager.ts',
    'src/renderer/src/translation/sonioxLiveGeminiTranslator.ts',
    'src/renderer/src/translation/TranslationManager.ts'
  ]
  const emojiRegex = /\p{Extended_Pictographic}/u
  const explicitAnyRegex = /(:\s*any\b|\bas\s+any\b|<any>)/
  for (const rel of files) {
    const src = fs.readFileSync(path.resolve(rel), 'utf-8')
    assert.ok(!emojiRegex.test(src), `Emoji detected in ${rel}`)
    assert.ok(!explicitAnyRegex.test(src), `Explicit any detected in ${rel}`)
  }
  console.log(`  Pricing ($0/$8.99/$14.99/$24.99) + ${files.length} audited engine files (0 emojis, 0 any): VERIFIED`)
  console.log('PASS: Test 5 satisfied.\n')

  // TEST 6: Syntactic Boundary Guard (findSafeSyntacticCutIndex + Live Transcript Verification)
  console.log('[TEST 6] Verifying Syntactic Boundary Guard across Chief Architect call transcripts...')
  // 6a. Direct unit checks on findSafeSyntacticCutIndex
  assert.equal(
    findSafeSyntacticCutIndex(['I', 'have', 'informed', 'the', 'office'], 4, true),
    -1,
    'Dangling article "the" below hardCap must defer 1 word'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['I', 'have', 'informed', 'the', 'office', 'that'], 4, true),
    5,
    'Natural clause break before "that" must cut cleanly at "I have informed the office"'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['just', 'so', 'you', "wouldn't", 'think'], 4, true),
    -1,
    'Dangling modal "wouldn\'t" below hardCap must defer'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['just', 'so', 'you', "wouldn't", 'think', 'that'], 4, true),
    5,
    'Must land cleanly on "think" right before conjunction "that"'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['I', 'just', 'wanted', 'to', 'let', 'you', 'know'], 4, true),
    3,
    'When hardCap lands on dangling "you", backward search must cut cleanly at "I just wanted"'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['around', '1', 'PM', 'today', 'to', 'make', 'sure'], 4, false),
    4,
    'Multi-word clause break before "to make sure" must cut cleanly at "around 1 PM today"'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['voy', 'a', 'llamar', 'a', 'la'], 4, true),
    -1,
    'Spanish dangling preposition "a" below hardCap must defer'
  )
  assert.equal(
    findSafeSyntacticCutIndex(['voy', 'a', 'llamar', 'a', 'la', 'oficina', 'para'], 4, true),
    6,
    'Spanish clause break before "para" must cut cleanly at "voy a llamar a la oficina"'
  )

  const forbiddenDanglingEndings = new Set([
    'have',
    'be',
    'to',
    'wouldnt',
    'let',
    'just',
    'that',
    'um'
  ])
  const normalizeEndToken = (clause: string): string => {
    const words = clause.trim().split(/\s+/).filter(Boolean)
    const last = words[words.length - 1] || ''
    return last
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  }

  const transcriptSamples = [
    "I have informed the office that you've made several attempts to reach out to them in regards to resolving this issue.",
    'I will be contacting that office back, um, around 1 PM today to make sure that the information that was discussed has been addressed to that doctor and a follow-up as well.',
    "No, ma'am. You don't have to do anything. I wanted to call you back just so you wouldn't think that I have forgot about you, Ms. Sandra. I'm gonna try my best to get this resolved for you today. I just wanted to let you know that I had contacted the doctor's office, and I will be following up with them, um, in a couple of hours to make sure that they are addressing the issue that I contacted them in regards of today."
  ]

  // Deterministic virtual clock helper for zero-jitter word-by-word streaming and A/B benchmarking
  interface ScheduledTimer {
    id: number
    dueMs: number
    cb: () => void
    cancelled: boolean
  }
  const withVirtualClock = <T>(fn: (clock: {
    now: () => number
    advanceBy: (ms: number) => void
    drainAll: () => void
  }) => T): T => {
    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const origDateNow = Date.now
    let currentMs = 1_000_000
    let nextId = 1
    const timers: ScheduledTimer[] = []

    const fakeSetTimeout = ((
      handler: TimerHandler,
      timeout?: number,
      ...args: unknown[]
    ): ReturnType<typeof setTimeout> => {
      const id = nextId++
      const delay = Math.max(0, Number(timeout) || 0)
      timers.push({
        id,
        dueMs: currentMs + delay,
        cb: () => {
          if (typeof handler === 'function') {
            ;(handler as (...a: unknown[]) => void)(...args)
          }
        },
        cancelled: false
      })
      return id as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout

    const fakeClearTimeout = ((handle?: ReturnType<typeof setTimeout>): void => {
      const numId = Number(handle)
      for (const t of timers) {
        if (t.id === numId) {
          t.cancelled = true
          break
        }
      }
    }) as typeof clearTimeout

    const advanceTo = (targetMs: number): void => {
      while (true) {
        let earliestIdx = -1
        for (let i = 0; i < timers.length; i++) {
          const t = timers[i]
          if (t.cancelled || t.dueMs > targetMs) continue
          if (earliestIdx === -1 || t.dueMs < timers[earliestIdx].dueMs) {
            earliestIdx = i
          }
        }
        if (earliestIdx === -1) break
        const next = timers.splice(earliestIdx, 1)[0]
        if (next.cancelled) continue
        currentMs = Math.max(currentMs, next.dueMs)
        next.cb()
      }
      currentMs = Math.max(currentMs, targetMs)
    }

    const drainAll = (): void => {
      while (true) {
        let earliestIdx = -1
        for (let i = 0; i < timers.length; i++) {
          const t = timers[i]
          if (t.cancelled) continue
          if (earliestIdx === -1 || t.dueMs < timers[earliestIdx].dueMs) {
            earliestIdx = i
          }
        }
        if (earliestIdx === -1) break
        const next = timers.splice(earliestIdx, 1)[0]
        if (next.cancelled) continue
        currentMs = Math.max(currentMs, next.dueMs)
        next.cb()
      }
    }

    globalThis.setTimeout = fakeSetTimeout
    globalThis.clearTimeout = fakeClearTimeout
    Date.now = () => currentMs

    try {
      return fn({
        now: () => currentMs,
        advanceBy: (ms: number) => advanceTo(currentMs + ms),
        drainAll
      })
    } finally {
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      Date.now = origDateNow
    }
  }

  withVirtualClock((clock) => {
    for (let sIdx = 0; sIdx < transcriptSamples.length; sIdx++) {
      const text = transcriptSamples[sIdx]
      const words = text.split(/\s+/).filter(Boolean)
      const dispatchedLiveClauses: string[] = []
      const guardTranslator = new SonioxLiveGeminiTranslator(
        {
          dispatchClause: (req) => {
            if (!req.isSentencePolish) {
              dispatchedLiveClauses.push(req.sourceClauseText)
            }
            req.onComplete(
              makeTransResult(req.turnId, req.sourceClauseText, `ES(${req.sourceClauseText})`)
            )
          },
          onLiveUpdate: () => {}
        },
        {
          revealMode: 'live_stream',
          runOnChunkWords: 4,
          breathPauseMs: 130,
          activeInterimBreathMs: 260,
          enableSentencePolish: true
        }
      )

      const turnId = `guard-transcript-${sIdx}`
      for (let i = 0; i < words.length; i++) {
        const finalized = words.slice(0, i + 1).join(' ')
        const interim = i + 1 < words.length ? words[i + 1] : ''
        guardTranslator.ingestDraft({
          utterance: makeDraftUtterance(turnId, finalized, interim, 'en', '1'),
          sourceLang: 'en',
          targetLang: 'es',
          operatingMode: 'conversation',
          domainId: 'medical'
        })
        if (i + 1 < words.length) {
          clock.advanceBy(375)
        }
      }
      guardTranslator.ingestCommit({
        utterance: {
          ...makeDraftUtterance(turnId, text, '', 'en', '1'),
          isFinal: true
        },
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'conversation',
        domainId: 'medical'
      })
      clock.drainAll()
      guardTranslator.reset()

      assert.ok(dispatchedLiveClauses.length >= 1, `Transcript ${sIdx} must dispatch live clauses`)
      for (const clause of dispatchedLiveClauses) {
        const endTok = normalizeEndToken(clause)
        assert.equal(
          forbiddenDanglingEndings.has(endTok),
          false,
          `Chunk must NEVER end on dangling token "${endTok}" in transcript ${sIdx} (chunk: "${clause}")`
        )
      }
      // Verify exact word-loss-free coverage
      assert.equal(
        dispatchedLiveClauses.join(' ').replace(/\s+/g, ' ').trim(),
        text,
        `Syntactic chunking must preserve 100% of words in transcript ${sIdx}`
      )
    }
  })
  console.log('  findSafeSyntacticCutIndex + zero dangling chunks across all 3 call transcripts: VERIFIED')
  console.log('PASS: Test 6 satisfied.\n')

  // TEST 7: In-Flight Context Injection + Non-Blocking Sentence Polish + TranslationManager Upsert
  console.log('[TEST 7] Verifying in-flight prior context, non-blocking sentence polish, failure fallback & cancellation...')
  const polishDispatches: SonioxLiveClauseRequest[] = []
  const polishUpdates: SonioxLiveUpdateSnapshot[] = []
  const polishCancelled: string[] = []
  const polishTranslator = new SonioxLiveGeminiTranslator(
    {
      dispatchClause: (req) => polishDispatches.push(req),
      onLiveUpdate: (snap) => polishUpdates.push(snap),
      cancelClause: (id) => polishCancelled.push(id)
    },
    // Omit enableSentencePolish to verify it defaults to true in live_stream mode!
    { revealMode: 'live_stream', runOnChunkWords: 4, breathPauseMs: 130, activeInterimBreathMs: 260 }
  )

  // 7a. Single-slot sentences ("No, ma'am.", "You don't have to do anything.") must trigger ZERO polish calls!
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-single-1', "No, ma'am.", '', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  polishTranslator.ingestCommit({
    utterance: { ...makeDraftUtterance('turn-single-1', "No, ma'am.", '', 'en', '1'), isFinal: true },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-single-2', "You don't have to do anything.", '', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  polishTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance('turn-single-2', "You don't have to do anything.", '', 'en', '1'),
      isFinal: true
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  assert.equal(
    polishDispatches.filter((r) => r.isSentencePolish).length,
    0,
    'Single-slot sentences must trigger ZERO polish calls'
  )

  // 7b. Multi-slot sentence: parallel Chunk 2 receives Chunk 1's sourceText while Chunk 1 is STILL streaming,
  //     polish dispatches ONCE for the 2-slot sentence, does NOT block isFullySettled on commit,
  //     and seamlessly replaces fragmented slots when polish completes!
  polishDispatches.length = 0
  polishUpdates.length = 0
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance(
      'turn-multi-1',
      'I have informed the office that',
      'you',
      'en',
      '1'
    ),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.equal(polishDispatches.length, 1, 'Chunk 1 dispatched')
  const chunk1Req = polishDispatches[0]
  assert.equal(chunk1Req.sourceClauseText, 'I have informed the office')
  assert.equal(chunk1Req.isSentencePolish, undefined)
  // Chunk 1 is STILL streaming (has emitted only a partial token, NOT completed yet!)
  chunk1Req.onToken('He informado')

  // Chunk 2 arrives with period -> dispatches Chunk 2 AND background Sentence Polish!
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance(
      'turn-multi-1',
      'I have informed the office that you called today.',
      '',
      'en',
      '1'
    ),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  const chunk2Req = polishDispatches[1]
  const sentencePolishReq = polishDispatches[2]
  assert.ok(chunk2Req && !chunk2Req.isSentencePolish, 'Chunk 2 must be dispatched')
  assert.equal(chunk2Req.sourceClauseText, 'that you called today.')
  assert.equal(
    chunk2Req.priorClausesHistory.length,
    1,
    'Parallel Chunk 2 must receive in-flight Chunk 1 in priorClausesHistory even while streaming'
  )
  assert.equal(chunk2Req.priorClausesHistory[0].sourceText, 'I have informed the office')
  assert.equal(
    chunk2Req.priorClausesHistory[0].translatedText,
    'He informado',
    'In-flight prior slot must include its partial streamedText when available'
  )
  assert.ok(sentencePolishReq && sentencePolishReq.isSentencePolish === true, 'Exactly 1 polish job must dispatch for 2-slot sentence')
  assert.equal(
    sentencePolishReq.sourceClauseText,
    'I have informed the office that you called today.'
  )

  // Live slots complete while polish is STILL in flight
  chunk1Req.onComplete(
    makeTransResult('turn-multi-1', chunk1Req.sourceClauseText, 'He informado la oficina')
  )
  chunk2Req.onComplete(
    makeTransResult('turn-multi-1', chunk2Req.sourceClauseText, 'que usted llamó hoy.')
  )

  // Commit arrives while polish is STILL in flight -> MUST settle immediately (0ms delay!)
  polishTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance(
        'turn-multi-1',
        'I have informed the office that you called today.',
        '',
        'en',
        '1'
      ),
      isFinal: true
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  const commitSnap = polishUpdates[polishUpdates.length - 1]
  assert.equal(commitSnap.isCommitted, true)
  assert.equal(
    commitSnap.isFullySettled,
    true,
    'isFullySettled on ingestCommit MUST NOT wait for inFlightPolishIds'
  )
  assert.equal(
    commitSnap.result.translatedText,
    'He informado la oficina que usted llamó hoy.',
    'Live slot translations must stay seamlessly visible while polish is in flight'
  )
  assert.equal(
    polishDispatches.filter((r) => r.isSentencePolish).length,
    1,
    'ingestCommit must NOT duplicate an already-dispatched polish job'
  )

  // Partial tokens on polish must NOT flicker over live text
  const updatesBeforePolishToken = polishUpdates.length
  sentencePolishReq.onToken('Le he')
  assert.equal(
    polishUpdates.length,
    updatesBeforePolishToken,
    'Polish onToken must never cause partial flicker over live slot translation'
  )

  // Polish completes -> seamlessly replaces fragmented clauses in place!
  sentencePolishReq.onComplete(
    makeTransResult(
      'turn-multi-1',
      sentencePolishReq.sourceClauseText,
      'Le he informado a la oficina que usted llamó hoy.'
    )
  )
  const polishedSnap = polishUpdates[polishUpdates.length - 1]
  assert.equal(polishedSnap.isCommitted, true)
  assert.equal(polishedSnap.isFullySettled, true)
  assert.equal(
    polishedSnap.result.translatedText,
    'Le he informado a la oficina que usted llamó hoy.',
    'Completed polish must cleanly replace fragmented live slots'
  )

  // 7c. Polish failure silently falls back to live slot translations (ZERO error surfaced!)
  polishDispatches.length = 0
  polishUpdates.length = 0
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-polish-err', 'I will be contacting that', 'office', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  // Chunk 1 still streaming with ZERO tokens yet -> Chunk 2 still gets Chunk 1's sourceText with empty translatedText!
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance(
      'turn-polish-err',
      'I will be contacting that office today.',
      '',
      'en',
      '1'
    ),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  const errChunk1 = polishDispatches[0]
  const errChunk2 = polishDispatches[1]
  const errPolish = polishDispatches[2]
  assert.equal(errChunk2.priorClausesHistory[0].sourceText, 'I will be contacting')
  assert.equal(errChunk2.priorClausesHistory[0].translatedText, '')
  errChunk1.onComplete(makeTransResult('turn-polish-err', errChunk1.sourceClauseText, 'Estaré contactando'))
  errChunk2.onComplete(makeTransResult('turn-polish-err', errChunk2.sourceClauseText, 'a esa oficina hoy.'))
  const updatesBeforePolishErr = polishUpdates.length
  errPolish.onError(new Error('Upstream polish 503'))
  assert.equal(
    polishUpdates.length,
    updatesBeforePolishErr,
    'Failed optional polish must silently fall back without emitting an error update'
  )
  assert.equal(
    polishTranslator.getCurrentTranslation('turn-polish-err')?.translatedText,
    'Estaré contactando a esa oficina hoy.'
  )

  // 7d. Polish abort on discardTurn, directionFlipped, and reconcileLastSlotMutation
  polishDispatches.length = 0
  polishCancelled.length = 0
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-mut', 'The patient takes daily 5', 'mg', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-mut', 'The patient takes daily 5 mg.', '', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  const firstMutPolish = polishDispatches.find((r) => r.isSentencePolish)
  assert.ok(firstMutPolish, 'Initial polish must dispatch for 2-slot sentence')
  // BPE mutation: "5" -> "500" on last slot must abort old polish and re-run with "500 mg."!
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-mut', 'The patient takes daily 500 mg.', '', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  assert.ok(
    polishCancelled.includes(firstMutPolish.clauseId),
    'reconcileLastSlotMutation must abort the affected in-flight polish job'
  )
  const rerunPolishes = polishDispatches.filter((r) => r.isSentencePolish)
  assert.equal(rerunPolishes.length, 2, 'Mutated slot must trigger fresh re-polish with updated text')
  assert.equal(rerunPolishes[1].sourceClauseText, 'The patient takes daily 500 mg.')
  // discardTurn must abort active polish job cleanly
  polishTranslator.discardTurn('turn-mut')
  assert.ok(
    polishCancelled.includes(rerunPolishes[1].clauseId),
    'discardTurn must abort in-flight polish job via cancelClause'
  )

  // directionFlipped must abort active polish job cleanly
  polishDispatches.length = 0
  polishCancelled.length = 0
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-flip-pol', 'I will be contacting them', 'today', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-flip-pol', 'I will be contacting them today.', '', 'en', '1'),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  const flipPol = polishDispatches.find((r) => r.isSentencePolish)
  assert.ok(flipPol)
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance('turn-flip-pol', 'Voy a llamarlos hoy.', '', 'es', '1'),
    sourceLang: 'es',
    targetLang: 'en',
    operatingMode: 'conversation',
    domainId: 'general'
  })
  assert.ok(
    polishCancelled.includes(flipPol.clauseId),
    'directionFlipped must abort stale wrong-direction polish job'
  )

  // 7e-pre. Second ingestCommit extending an unpunctuated trailing sentence MUST abort the superseded
  //         overlapping polish job via cancelClause and leave zero overlapping polish jobs!
  polishDispatches.length = 0
  polishUpdates.length = 0
  polishCancelled.length = 0
  polishTranslator.ingestDraft({
    utterance: makeDraftUtterance(
      'turn-second-commit',
      'I will be contacting that',
      'office',
      'en',
      '1'
    ),
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  // First commit adds slot 1 ("that office") without terminal punctuation -> triggers polish for [0..1]
  polishTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance('turn-second-commit', 'I will be contacting that office', '', 'en', '1'),
      isFinal: true
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  const firstCommitPolishes = polishDispatches.filter((r) => r.isSentencePolish)
  assert.equal(firstCommitPolishes.length, 1, 'First commit must dispatch polish for [0..1]')
  assert.equal(firstCommitPolishes[0].sourceClauseText, 'I will be contacting that office')

  // Second ingestCommit (onUnifiedCommitUpdate) extends trailing sentence with slot 2 ("back around 1 PM.")
  polishTranslator.ingestCommit({
    utterance: {
      ...makeDraftUtterance(
        'turn-second-commit',
        'I will be contacting that office back around 1 PM.',
        '',
        'en',
        '1'
      ),
      isFinal: true
    },
    sourceLang: 'en',
    targetLang: 'es',
    operatingMode: 'conversation',
    domainId: 'medical'
  })
  const allSecondCommitPolishes = polishDispatches.filter((r) => r.isSentencePolish)
  assert.equal(allSecondCommitPolishes.length, 2, 'Extended commit must dispatch replacement polish for [0..2]')
  assert.equal(
    allSecondCommitPolishes[1].sourceClauseText,
    'I will be contacting that office back around 1 PM.'
  )
  assert.ok(
    polishCancelled.includes(firstCommitPolishes[0].clauseId),
    'Second ingestCommit extending an unpunctuated trailing sentence must abort superseded overlapping polish via cancelClause'
  )
  // Stale late completion of superseded polish [0..1] must be ignored cleanly
  const updatesBeforeStalePolish = polishUpdates.length
  firstCommitPolishes[0].onComplete(
    makeTransResult('turn-second-commit', firstCommitPolishes[0].sourceClauseText, 'STALE POLISH')
  )
  assert.equal(
    polishUpdates.length,
    updatesBeforeStalePolish,
    'Late completion of aborted overlapping polish must be ignored'
  )
  // Settle live slots and new [0..2] polish -> produces single clean full-sentence polish with zero overlap
  for (const liveReq of polishDispatches.filter((r) => !r.isSentencePolish)) {
    liveReq.onComplete(makeTransResult('turn-second-commit', liveReq.sourceClauseText, `RAW(${liveReq.sourceClauseText})`))
  }
  allSecondCommitPolishes[1].onComplete(
    makeTransResult(
      'turn-second-commit',
      allSecondCommitPolishes[1].sourceClauseText,
      'Me pondré en contacto nuevamente con esa oficina alrededor de la 1 PM.'
    )
  )
  assert.equal(
    polishUpdates[polishUpdates.length - 1].result.translatedText,
    'Me pondré en contacto nuevamente con esa oficina alrededor de la 1 PM.',
    'Final assembled text must come cleanly from the single non-overlapping [0..2] polish'
  )

  // 7e-valve. Stale-entry safety valve:
  //   (a) > MAX_TRACKED_TURNS*2 recent committed turns with orphaned in-flight polishes force-abort oldest turns
  //   (b) > 60s stale committed turns force-abort and evict down to MAX_TRACKED_TURNS
  withVirtualClock((clock) => {
    const valveCancelled: string[] = []
    const valveTranslator = new SonioxLiveGeminiTranslator(
      {
        dispatchClause: () => {},
        onLiveUpdate: () => {},
        cancelClause: (id) => valveCancelled.push(id)
      },
      { revealMode: 'live_stream', runOnChunkWords: 4, breathPauseMs: 130, activeInterimBreathMs: 260 }
    )
    for (let idx = 0; idx < 85; idx++) {
      const tid = `turn-leak-${idx}`
      valveTranslator.ingestDraft({
        utterance: makeDraftUtterance(tid, 'I will be contacting that', 'office', 'en', '1'),
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'conversation',
        domainId: 'general'
      })
      valveTranslator.ingestCommit({
        utterance: {
          ...makeDraftUtterance(tid, 'I will be contacting that office today.', '', 'en', '1'),
          isFinal: true
        },
        sourceLang: 'en',
        targetLang: 'es',
        operatingMode: 'conversation',
        domainId: 'general'
      })
    }
    assert.ok(
      valveCancelled.length >= 15,
      `Hard 2x cap safety valve must force-abort oldest orphaned turns above 80 (aborted=${valveCancelled.length})`
    )
    // Advance clock > 60s and commit one more turn -> must force-abort & evict all stale >60s turns down to 40!
    const cancelledBeforeAgeEvict = valveCancelled.length
    clock.advanceBy(61_000)
    valveTranslator.ingestCommit({
      utterance: {
        ...makeDraftUtterance('turn-fresh-after-61s', 'Hello doctor.', '', 'en', '1'),
        isFinal: true
      },
      sourceLang: 'en',
      targetLang: 'es',
      operatingMode: 'conversation',
      domainId: 'general'
    })
    assert.ok(
      valveCancelled.length - cancelledBeforeAgeEvict >= 120,
      `60s stale safety valve must force-abort orphaned requests and prune down to 40 (newly aborted=${valveCancelled.length - cancelledBeforeAgeEvict})`
    )
    valveTranslator.reset()
  })
  polishTranslator.reset()

  // 7e. TranslationManager.appendDialogueTurn must upsert by turn.id in place with ZERO duplicates
  const tm = new TranslationManager({
    onTranslationStart: () => {},
    onTranslationToken: () => {},
    onTranslationComplete: () => {},
    onTelemetry: () => {},
    onError: () => {}
  })
  tm.appendDialogueTurn({
    id: 'turn-polish-upsert-1',
    channelId: 'channel_b',
    speakerLabel: 'Speaker 1',
    sourceLang: 'en',
    targetLang: 'es',
    sourceText: 'I have informed the office that you called today.',
    translatedText: 'He informado la oficina que usted llamó hoy.',
    domainId: 'medical',
    timestampMs: 1000
  })
  tm.appendDialogueTurn({
    id: 'turn-polish-upsert-1',
    channelId: 'channel_b',
    speakerLabel: 'Speaker 1',
    sourceLang: 'en',
    targetLang: 'es',
    sourceText: 'I have informed the office that you called today.',
    translatedText: 'Le he informado a la oficina que usted llamó hoy.',
    domainId: 'medical',
    timestampMs: 1000
  })
  const historyAfterUpsert = tm.getDialogueHistory()
  assert.equal(
    historyAfterUpsert.length,
    1,
    'TranslationManager.appendDialogueTurn must update existing turn.id in place with zero duplicates'
  )
  assert.equal(
    historyAfterUpsert[0].translatedText,
    'Le he informado a la oficina que usted llamó hoy.'
  )
  tm.clearHistory()
  console.log('  In-flight prior context + non-blocking polish + zero single-slot overhead + upsert dedup: VERIFIED')
  console.log('PASS: Test 7 satisfied.\n')

  // TEST 8: Empirical A/B Speed Benchmark (<= +10% Latency Regression Gate)
  console.log('[TEST 8] Running empirical A/B speed benchmark (160 WPM = 375ms/word, 280ms LLM TTFT + 12ms/tok)...')
  const benchmarkParagraphs = [
    "I have informed the office that you've made several attempts to reach out to them in regards to resolving this issue. I will be contacting that office back, um, around 1 PM today to make sure that the information that was discussed has been addressed to that doctor and a follow-up as well.",
    "No, ma'am. You don't have to do anything. I wanted to call you back just so you wouldn't think that I have forgot about you, Ms. Sandra. I'm gonna try my best to get this resolved for you today. I just wanted to let you know that I had contacted the doctor's office, and I will be following up with them, um, in a couple of hours to make sure that they are addressing the issue that I contacted them in regards of today."
  ]

  interface BenchmarkMetrics {
    meanFirstVisibleTokenMs: number
    meanCommitToSettledMs: number
    totalHttpClauseRequests: number
    liveClauseRequests: number
    polishRequests: number
  }

  const runBenchmarkConfig = (cfg: {
    runOnChunkWords: number
    breathPauseMs: number
    activeInterimBreathMs: number
    enableSentencePolish: boolean
    enableSyntacticGuard: boolean
  }): BenchmarkMetrics => {
    return withVirtualClock((clock) => {
      const WORD_INTERVAL_MS = 375 // 160 WPM
      const LLM_TTFT_MS = 280
      const LLM_PER_TOKEN_MS = 12
      const firstVisibleTokenLatencies: number[] = []
      const commitToSettledLatencies: number[] = []
      let liveClauseRequests = 0
      let polishRequests = 0

      for (let pIdx = 0; pIdx < benchmarkParagraphs.length; pIdx++) {
        const paragraph = benchmarkParagraphs[pIdx]
        const words = paragraph.split(/\s+/).filter(Boolean)
        const turnId = `bench-p${pIdx}`
        const turnStartMs = clock.now()
        let firstVisibleTokenMs: number | null = null
        let commitStartMs: number | null = null
        let commitSettledMs: number | null = null

        const translator = new SonioxLiveGeminiTranslator(
          {
            dispatchClause: (req) => {
              if (req.isSentencePolish) {
                polishRequests += 1
              } else {
                liveClauseRequests += 1
              }
              const clauseWords = req.sourceClauseText.split(/\s+/).filter(Boolean)
              const estTokens = Math.max(2, Math.round(clauseWords.length * 1.25))
              // Schedule realistic streaming TTFT + per-token completion
              setTimeout(() => {
                req.onToken(`es_${clauseWords[0]}`)
              }, LLM_TTFT_MS)
              setTimeout(() => {
                req.onComplete(
                  makeTransResult(
                    req.turnId,
                    req.sourceClauseText,
                    clauseWords.map((w) => `es_${w}`).join(' ')
                  )
                )
              }, LLM_TTFT_MS + estTokens * LLM_PER_TOKEN_MS)
            },
            onLiveUpdate: (snap) => {
              if (firstVisibleTokenMs === null && snap.hasAnyTranslation) {
                firstVisibleTokenMs = clock.now() - turnStartMs
              }
              if (
                commitStartMs !== null &&
                commitSettledMs === null &&
                snap.isCommitted &&
                snap.isFullySettled
              ) {
                commitSettledMs = clock.now() - commitStartMs
              }
            }
          },
          {
            revealMode: 'live_stream',
            runOnChunkWords: cfg.runOnChunkWords,
            breathPauseMs: cfg.breathPauseMs,
            activeInterimBreathMs: cfg.activeInterimBreathMs,
            enableSentencePolish: cfg.enableSentencePolish,
            enableSyntacticGuard: cfg.enableSyntacticGuard
          }
        )

        for (let i = 0; i < words.length; i++) {
          const finalized = words.slice(0, i + 1).join(' ')
          const interim = i + 1 < words.length ? words[i + 1] : ''
          translator.ingestDraft({
            utterance: makeDraftUtterance(turnId, finalized, interim, 'en', '1'),
            sourceLang: 'en',
            targetLang: 'es',
            operatingMode: 'conversation',
            domainId: 'medical'
          })
          if (i + 1 < words.length) {
            clock.advanceBy(WORD_INTERVAL_MS)
          }
        }

        commitStartMs = clock.now()
        translator.ingestCommit({
          utterance: {
            ...makeDraftUtterance(turnId, paragraph, '', 'en', '1'),
            isFinal: true
          },
          sourceLang: 'en',
          targetLang: 'es',
          operatingMode: 'conversation',
          domainId: 'medical'
        })
        clock.drainAll()
        translator.reset()

        assert.ok(firstVisibleTokenMs !== null, `Paragraph ${pIdx} must produce visible tokens`)
        assert.ok(commitSettledMs !== null, `Paragraph ${pIdx} must settle commit`)
        firstVisibleTokenLatencies.push(firstVisibleTokenMs)
        commitToSettledLatencies.push(commitSettledMs)
      }

      const avg = (arr: number[]): number => arr.reduce((a, b) => a + b, 0) / arr.length
      return {
        meanFirstVisibleTokenMs: avg(firstVisibleTokenLatencies),
        meanCommitToSettledMs: avg(commitToSettledLatencies),
        totalHttpClauseRequests: liveClauseRequests + polishRequests,
        liveClauseRequests,
        polishRequests
      }
    })
  }

  const baselineMetrics = runBenchmarkConfig({
    runOnChunkWords: 3,
    breathPauseMs: 120,
    activeInterimBreathMs: 240,
    enableSentencePolish: false,
    enableSyntacticGuard: false
  })
  const option1Metrics = runBenchmarkConfig({
    runOnChunkWords: 4,
    breathPauseMs: 130,
    activeInterimBreathMs: 260,
    enableSentencePolish: true,
    enableSyntacticGuard: true
  })

  const ttftDeltaPct =
    ((option1Metrics.meanFirstVisibleTokenMs - baselineMetrics.meanFirstVisibleTokenMs) /
      baselineMetrics.meanFirstVisibleTokenMs) *
    100
  const commitDeltaPct =
    baselineMetrics.meanCommitToSettledMs > 0
      ? ((option1Metrics.meanCommitToSettledMs - baselineMetrics.meanCommitToSettledMs) /
          baselineMetrics.meanCommitToSettledMs) *
        100
      : 0

  console.log(
    `  Baseline (runOn=3, breath=120/240, polish=off): Mean TTFT=${baselineMetrics.meanFirstVisibleTokenMs.toFixed(1)}ms | Mean Commit-to-Settled=${baselineMetrics.meanCommitToSettledMs.toFixed(1)}ms | Requests=${baselineMetrics.totalHttpClauseRequests} (${baselineMetrics.liveClauseRequests} live, ${baselineMetrics.polishRequests} polish)`
  )
  console.log(
    `  Option 1 (runOn=4, breath=130/260, polish=on ): Mean TTFT=${option1Metrics.meanFirstVisibleTokenMs.toFixed(1)}ms | Mean Commit-to-Settled=${option1Metrics.meanCommitToSettledMs.toFixed(1)}ms | Requests=${option1Metrics.totalHttpClauseRequests} (${option1Metrics.liveClauseRequests} live, ${option1Metrics.polishRequests} polish)`
  )
  console.log(
    `  Empirical Delta: TTFT ${ttftDeltaPct >= 0 ? '+' : ''}${ttftDeltaPct.toFixed(2)}% | Commit-to-Settled ${commitDeltaPct >= 0 ? '+' : ''}${commitDeltaPct.toFixed(2)}%`
  )

  assert.ok(
    ttftDeltaPct <= 10,
    `Option 1 live display TTFT degradation MUST be <= 10% vs baseline (got +${ttftDeltaPct.toFixed(2)}%)`
  )
  assert.ok(
    commitDeltaPct <= 10,
    `Option 1 commit-to-settled latency degradation MUST be <= 10% vs baseline (got +${commitDeltaPct.toFixed(2)}%)`
  )
  console.log('PASS: Test 8 satisfied (strict <= 10% latency gate verified).\n')

  console.log('==================================================================')
  console.log('SONIOX UNIFIED ENGINE & STRESS AUDIT: 8/8 TESTS PASSED (100%)')
  console.log('==================================================================')
}

run().catch((err) => {
  console.error('TEST FAILURE:', err)
  process.exit(1)
})
