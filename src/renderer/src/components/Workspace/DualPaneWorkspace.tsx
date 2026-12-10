/**
 * DUALAI - Zone 3 Clean Boxless Dual-Pane Split Workspace (CARD-15)
 * Maximizes vertical reading real estate with zero developer test clutter,
 * calm borderless flowing transcript rows, persistent scrollable history
 * (phone numbers, emails, clinical figures remain accessible), smart auto-scroll,
 * and a clear plain-English audio source picker when idle.
 */

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Filter,
  CheckCircle2,
  Volume2,
  ArrowRightLeft,
  ArrowRight,
  AppWindow,
  Check,
  ChevronDown,
  Search
} from 'lucide-react'
import { AudioRouteMode, OperatingMode } from '../../../../types/audio'
import { DomainId } from '../../../../types/domain'
import { SUPPORTED_LANGUAGES, SupportedLanguage } from '../../../../types/language'
import { useSession } from '../../context/SessionContext'
import { useI18n, UiMessageKey } from '../../i18n'

import { SplitDivider } from './SplitDivider'
import { UtteranceCard } from './UtteranceCard'
import { TranslationCard } from './TranslationCard'
import { GlassSegmentedControl } from '../UI/GlassSegmentedControl'
import { GlassTooltip } from '../UI/GlassTooltip'
import { AcousticPulse } from '../UI/AcousticPulse'
import { formatPlatformShortcut } from '../../utils/platform'
import { TranslationResult } from '../../../../types/translation'
import {
  resolveAudioRoutingPolicy,
  resolveTranslationTargetForChannel
} from '../../audio/audioRoutingPolicy'
import {
  resolveLineSpacingMetrics,
  resolveTurnPaneColors
} from '../../utils/typographyPreferences'

const STORAGE_KEY_SPLIT = 'dualai_workspace_split_ratio'
const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 36

const EMPTY_STATE_ROUTES: Array<{
  id: AudioRouteMode
  titleKey: UiMessageKey
  subtitleKey: UiMessageKey
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>
}> = [
  {
    id: 'system',
    titleKey: 'audio.systemLabel',
    subtitleKey: 'audio.systemDetail',
    icon: Volume2
  },
  {
    id: 'app',
    titleKey: 'audio.appLabel',
    subtitleKey: 'audio.appDetail',
    icon: AppWindow
  }
]

const DOMAIN_SHORT_KEYS: Record<DomainId, UiMessageKey> = {
  general: 'domain.generalShort',
  medical: 'domain.medicalShort',
  legal: 'domain.legalShort',
  technical: 'domain.technicalShort',
  business: 'domain.businessShort'
}

function getLanguageDisplay(code: string): string {
  const found = SUPPORTED_LANGUAGES.find((l) => l.code === code)
  return found ? found.nativeName : code.toUpperCase()
}

export const DualPaneWorkspace: React.FC = () => {
  const { t } = useI18n()
  const {
    isAudioActive,
    isInitializingAudio,
    isSystemAudioMuted,
    audioRoute,
    setAudioRoute,
    operatingMode,
    setOperatingMode,
    latencyMode,
    sttProvider,
    domainId,
    sourceLang,
    setSourceLang,
    targetLang,
    setTargetLang,
    swapLanguages,
    loopbackStatus,
    loopbackStatusMessage,
    pipelineErrorMessage,
    openSettingsModal,
    utterances,
    interimTranscriptA,
    interimTranscriptB,
    translations,
    streamingTranslations,
    draftTranslationA,
    draftTranslationB,
    activeTranslation,
    workspaceDisplaySettings,
    addGlossaryEntry
  } = useSession()

  const containerRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  const routingDecision = useMemo(
    () =>
      resolveAudioRoutingPolicy({
        audioRoute,
        operatingMode,
        sourceLang,
        targetLang
      }),
    [audioRoute, operatingMode, sourceLang, targetLang]
  )

  // 1. Resizable Split Ratio with Persistent Width Memory
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_SPLIT)
      if (saved) {
        const parsed = parseFloat(saved)
        if (!isNaN(parsed) && parsed >= 25 && parsed <= 75) {
          return parsed
        }
      }
    } catch {
      // Fallback to 50%
    }
    return 50
  })

  const handleSplitCommit = useCallback((finalRatio: number) => {
    try {
      localStorage.setItem(STORAGE_KEY_SPLIT, finalRatio.toString())
    } catch {
      // Ignore storage errors in restricted sandboxes
    }
  }, [])

  // 2. Speaker Labels & Flagged Utterances State
  const [speakerOverrides, setSpeakerOverrides] = useState<Record<string, string>>({})
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(new Set())
  const [filterFlaggedOnly, setFilterFlaggedOnly] = useState(false)
  const [glossaryNotification, setGlossaryNotification] = useState<string | null>(null)

  // Interactive Empty State Hero Language & Domain Picker State
  const [heroPicker, setHeroPicker] = useState<'source' | 'target' | null>(null)
  const [heroSearch, setHeroSearch] = useState('')
  const [swapRotation, setSwapRotation] = useState(0)
  const heroContainerRef = useRef<HTMLDivElement>(null)
  const heroSearchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!heroPicker) {
      setHeroSearch('')
      return
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (heroContainerRef.current && !heroContainerRef.current.contains(e.target as Node)) {
        setHeroPicker(null)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHeroPicker(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    setTimeout(() => heroSearchInputRef.current?.focus(), 50)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [heroPicker])

  const filteredHeroLanguages = useMemo(() => {
    if (!heroSearch.trim()) return SUPPORTED_LANGUAGES
    const q = heroSearch.toLowerCase()
    return SUPPORTED_LANGUAGES.filter(
      (l) =>
        l.code.toLowerCase().includes(q) ||
        l.isoName.toLowerCase().includes(q) ||
        l.displayName.toLowerCase().includes(q) ||
        l.nativeName.toLowerCase().includes(q)
    )
  }, [heroSearch])

  const handleUpdateSpeakerLabel = useCallback((utteranceId: string, newLabel: string) => {
    setSpeakerOverrides((prev) => ({ ...prev, [utteranceId]: newLabel }))
  }, [])

  const handleToggleFlag = useCallback((utteranceId: string) => {
    setFlaggedIds((prev) => {
      const next = new Set(prev)
      if (next.has(utteranceId)) {
        next.delete(utteranceId)
      } else {
        next.add(utteranceId)
      }
      return next
    })
  }, [])

  const handleAddToGlossary = useCallback(
    (sourceTerm: string, targetTerm: string) => {
      addGlossaryEntry(sourceTerm, targetTerm)
      setGlossaryNotification(`Added "${sourceTerm}" -> "${targetTerm}" to custom glossary`)
      setTimeout(() => setGlossaryNotification(null), 3000)
    },
    [addGlossaryEntry]
  )

  // 3. Paired Dialogue List Assembly
  const pairedItems = useMemo(() => {
    const translationMap = new Map<string, TranslationResult>()
    translations.forEach((t) => {
      translationMap.set(t.utteranceId, t)
    })

    const orderedUtterances = [...utterances].sort(
      (a, b) => (a.timestampMs || 0) - (b.timestampMs || 0)
    )

    const items = orderedUtterances.map((u) => {
      const effectiveUtterance = speakerOverrides[u.id]
        ? { ...u, speakerLabel: speakerOverrides[u.id] }
        : u
      const effectiveTarget = resolveTranslationTargetForChannel(u.channelId, routingDecision)
      const finalTranslation = translationMap.get(u.id)
      const inFlightTranslation = streamingTranslations[u.id]
      const effectiveTranslation = finalTranslation || inFlightTranslation
      const isRowStreaming = !finalTranslation && Boolean(inFlightTranslation)

      const { originalColor, translationColor } = resolveTurnPaneColors({
        spokenLang: u.language || effectiveTranslation?.sourceLang || sourceLang,
        translatedLang: effectiveTranslation?.targetLang,
        sourceLang,
        targetLang,
        operatingMode,
        settings: workspaceDisplaySettings
      })

      return {
        id: u.id,
        utterance: effectiveUtterance,
        translation: effectiveTranslation,
        isRowStreaming,
        isFlagged: flaggedIds.has(u.id),
        effectiveTarget,
        originalColor,
        translationColor
      }
    })

    if (filterFlaggedOnly) {
      return items.filter((item) => item.isFlagged)
    }
    return items
  }, [
    utterances,
    translations,
    streamingTranslations,
    speakerOverrides,
    flaggedIds,
    filterFlaggedOnly,
    routingDecision,
    sourceLang,
    targetLang,
    operatingMode,
    workspaceDisplaySettings
  ])

  // 4. Bulletproof Continuous Auto-Scroll (Chronological & Reverse Flow) & Narrow Viewport Adaptation
  const isReversedFlow = workspaceDisplaySettings.paragraphOrder === 'newest_top'
  const isReversedFlowRef = useRef(isReversedFlow)
  isReversedFlowRef.current = isReversedFlow

  const feedContentRef = useRef<HTMLDivElement>(null)
  const [isAutoScrollActive, setIsAutoScrollActive] = useState(true)
  const isAutoScrollActiveRef = useRef(true)
  const programmaticScrollUntilRef = useRef(0)
  const userScrollIntentUntilRef = useRef(0)
  const isPointerDraggingRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const lastScrollHeightRef = useRef(0)
  const pinRafIdRef = useRef<number | null>(null)
  const [unreadCount, setUnreadCount] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(1000)
  const prevItemsLengthRef = useRef(pairedItems.length)

  const setAutoScrollState = useCallback((next: boolean) => {
    if (isAutoScrollActiveRef.current === next) return
    isAutoScrollActiveRef.current = next
    setIsAutoScrollActive(next)
    if (next) {
      setUnreadCount(0)
    }
  }, [])

  const pinToActiveEdgeImmediate = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const currentScrollHeight = el.scrollHeight
    lastScrollHeightRef.current = currentScrollHeight
    const targetTop = isReversedFlowRef.current
      ? 0
      : Math.max(0, currentScrollHeight - el.clientHeight)
    if (Math.abs(el.scrollTop - targetTop) < 1) {
      lastScrollTopRef.current = el.scrollTop
      return
    }
    programmaticScrollUntilRef.current = performance.now() + 180
    el.scrollTop = targetTop
    lastScrollTopRef.current = el.scrollTop
  }, [])

  // In newest_top mode, when the user is scrolled down reading older history (auto-scroll paused),
  // compensate scrollTop by exact top-prepended height delta so their reading position never jumps.
  const preserveReversedHistoryAnchor = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const currentScrollHeight = el.scrollHeight
    const prevScrollHeight = lastScrollHeightRef.current
    if (
      isReversedFlowRef.current &&
      !isAutoScrollActiveRef.current &&
      prevScrollHeight > 0 &&
      currentScrollHeight !== prevScrollHeight &&
      el.scrollTop > AUTO_SCROLL_BOTTOM_THRESHOLD_PX
    ) {
      const deltaH = currentScrollHeight - prevScrollHeight
      const nextTop = Math.max(0, el.scrollTop + deltaH)
      programmaticScrollUntilRef.current = performance.now() + 140
      el.scrollTop = nextTop
      lastScrollTopRef.current = el.scrollTop
    }
    lastScrollHeightRef.current = currentScrollHeight
  }, [])

  const syncScrollOnContentGrowth = useCallback(() => {
    if (isAutoScrollActiveRef.current) {
      pinToActiveEdgeImmediate()
      if (pinRafIdRef.current !== null) return
      pinRafIdRef.current = requestAnimationFrame(() => {
        pinRafIdRef.current = null
        if (isAutoScrollActiveRef.current) {
          pinToActiveEdgeImmediate()
        } else {
          preserveReversedHistoryAnchor()
        }
      })
    } else {
      preserveReversedHistoryAnchor()
    }
  }, [pinToActiveEdgeImmediate, preserveReversedHistoryAnchor])

  useEffect(() => {
    const handlePointerRelease = () => {
      if (!isPointerDraggingRef.current) return
      isPointerDraggingRef.current = false
      userScrollIntentUntilRef.current = performance.now() + 250
    }
    window.addEventListener('pointerup', handlePointerRelease)
    window.addEventListener('pointercancel', handlePointerRelease)
    return () => {
      window.removeEventListener('pointerup', handlePointerRelease)
      window.removeEventListener('pointercancel', handlePointerRelease)
      if (pinRafIdRef.current !== null) {
        cancelAnimationFrame(pinRafIdRef.current)
        pinRafIdRef.current = null
      }
    }
  }, [])

  // Track viewport width for narrow-window adaptation & keep pinned on window resize
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportWidth(entry.contentRect.width)
      }
      syncScrollOnContentGrowth()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [syncScrollOnContentGrowth])

  const hasTranscriptContent =
    pairedItems.length > 0 ||
    Boolean(interimTranscriptA) ||
    Boolean(interimTranscriptB) ||
    Boolean(draftTranslationA) ||
    Boolean(draftTranslationB) ||
    Boolean(activeTranslation)

  const hasLiveContent = hasTranscriptContent || isAudioActive || isInitializingAudio

  // Observe BOTH rendered height changes (ResizeObserver) AND streaming text/DOM mutations
  // (MutationObserver) so growing paragraphs of arbitrary length stay glued to the active edge
  // (scrollHeight in newest_bottom, scrollTop = 0 in newest_top) without clipping or dropping lock,
  // while paused readers in newest_top stay anchored to their exact historical reading position.
  useEffect(() => {
    if (!hasLiveContent) return
    const contentEl = feedContentRef.current
    if (!contentEl) return

    const resizeObserver = new ResizeObserver(() => {
      syncScrollOnContentGrowth()
    })
    resizeObserver.observe(contentEl)

    const mutationObserver = new MutationObserver(() => {
      syncScrollOnContentGrowth()
    })
    mutationObserver.observe(contentEl, {
      childList: true,
      subtree: true,
      characterData: true
    })

    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [syncScrollOnContentGrowth, hasLiveContent])

  // Immediately yield scroll lock ONLY when the user genuinely scrolls away from the active edge:
  // upward (deltaY < 0) in newest_bottom mode, or downward (deltaY > 0) in newest_top mode.
  // Clear manual-intent guard when scrolling back toward the active edge so re-pinning is instant.
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current
      if (!el || el.scrollHeight <= el.clientHeight + 8) return
      const scrollingAway = isReversedFlowRef.current ? e.deltaY > 0 : e.deltaY < 0
      const scrollingToward = isReversedFlowRef.current ? e.deltaY < 0 : e.deltaY > 0
      if (scrollingAway) {
        userScrollIntentUntilRef.current = performance.now() + 450
        programmaticScrollUntilRef.current = 0
        setAutoScrollState(false)
      } else if (scrollingToward) {
        userScrollIntentUntilRef.current = 0
      }
    },
    [setAutoScrollState]
  )

  const handlePointerDown = useCallback(() => {
    isPointerDraggingRef.current = true
    programmaticScrollUntilRef.current = 0
    userScrollIntentUntilRef.current = performance.now() + 650
  }, [])

  const handleTouchIntent = useCallback(() => {
    programmaticScrollUntilRef.current = 0
    userScrollIntentUntilRef.current = performance.now() + 650
  }, [])

  const handleScrollKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current
      if (!el || el.scrollHeight <= el.clientHeight + 8) return
      const reversed = isReversedFlowRef.current
      const isAwayKey = reversed
        ? e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'End'
        : e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home'
      const isTowardKey = reversed
        ? e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home'
        : e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'End'
      if (isAwayKey) {
        programmaticScrollUntilRef.current = 0
        userScrollIntentUntilRef.current = performance.now() + 450
        setAutoScrollState(false)
      } else if (isTowardKey) {
        userScrollIntentUntilRef.current = 0
      }
    },
    [setAutoScrollState]
  )

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return

    const now = performance.now()
    const currentTop = el.scrollTop
    const currentScrollHeight = el.scrollHeight
    const prevScrollHeight = lastScrollHeightRef.current
    const heightChanged = prevScrollHeight > 0 && currentScrollHeight !== prevScrollHeight
    lastScrollHeightRef.current = currentScrollHeight

    const reversed = isReversedFlowRef.current
    const distanceFromActiveEdge = reversed
      ? currentTop
      : currentScrollHeight - currentTop - el.clientHeight
    const isAtActiveEdge = distanceFromActiveEdge <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX
    const isProgrammatic = now <= programmaticScrollUntilRef.current
    const hasRecentUserIntent =
      isPointerDraggingRef.current || now <= userScrollIntentUntilRef.current
    const movedAwayFromActiveEdge = reversed
      ? currentTop > lastScrollTopRef.current + 3
      : currentTop < lastScrollTopRef.current - 3

    // Only re-engage auto-scroll at the active edge if the user is NOT actively scrolling/dragging away
    if (isAtActiveEdge && (!hasRecentUserIntent || !movedAwayFromActiveEdge)) {
      if (!hasRecentUserIntent) {
        setAutoScrollState(true)
      }
      lastScrollTopRef.current = currentTop
      return
    }

    // If DOM height grew from live text wrapping while auto-scroll is active (and the user is NOT
    // actively dragging/wheeling/keying away), NEVER disengage — immediately re-pin to the active edge.
    if (heightChanged && isAutoScrollActiveRef.current && !hasRecentUserIntent) {
      pinToActiveEdgeImmediate()
      return
    }

    if (!isProgrammatic || hasRecentUserIntent) {
      if (movedAwayFromActiveEdge && (!heightChanged || hasRecentUserIntent)) {
        setAutoScrollState(false)
      }
    }

    lastScrollTopRef.current = currentTop
  }, [pinToActiveEdgeImmediate, setAutoScrollState])

  // Reset to active edge cleanly whenever the user switches paragraph flow direction
  useLayoutEffect(() => {
    userScrollIntentUntilRef.current = 0
    isPointerDraggingRef.current = false
    setAutoScrollState(true)
    pinToActiveEdgeImmediate()
  }, [isReversedFlow, setAutoScrollState, pinToActiveEdgeImmediate])

  useLayoutEffect(() => {
    const delta = pairedItems.length - prevItemsLengthRef.current
    prevItemsLengthRef.current = pairedItems.length

    if (isAutoScrollActiveRef.current) {
      syncScrollOnContentGrowth()
    } else {
      preserveReversedHistoryAnchor()
      if (delta > 0) {
        setUnreadCount((prev) => prev + delta)
      }
    }
  }, [
    pairedItems,
    activeTranslation,
    streamingTranslations,
    draftTranslationA,
    draftTranslationB,
    interimTranscriptA,
    interimTranscriptB,
    syncScrollOnContentGrowth,
    preserveReversedHistoryAnchor
  ])

  const scrollToLatest = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    programmaticScrollUntilRef.current = performance.now() + 550
    setAutoScrollState(true)
    el.scrollTo({
      top: isReversedFlowRef.current ? 0 : el.scrollHeight,
      behavior: 'smooth'
    })
  }, [setAutoScrollState])

  const lineMetrics = resolveLineSpacingMetrics(workspaceDisplaySettings.lineSpacing)
  const isNarrowViewport = viewportWidth < 620
  const viewMode =
    isNarrowViewport && workspaceDisplaySettings.viewMode === 'dual'
      ? 'stacked'
      : workspaceDisplaySettings.viewMode
  const isDualView = viewMode === 'dual'
  const isStackedView = viewMode === 'stacked'
  const rowPaddingClass = lineMetrics.rowPaddingClass
  const dividerBorderClass = workspaceDisplaySettings.highContrast
    ? 'border-white/[0.14]'
    : 'border-white/[0.06]'

  // Chronological (oldest -> newest) or Reverse (newest -> oldest) row order
  const orderedVisibleItems = useMemo(
    () => (isReversedFlow ? [...pairedItems].reverse() : pairedItems),
    [pairedItems, isReversedFlow]
  )

  const sourceDisplayName = getLanguageDisplay(sourceLang)
  const targetDisplayName = getLanguageDisplay(targetLang)
  const isLiveMode = latencyMode === 'sub_second_live' || sttProvider === 'soniox-stt'

  const renderFlagFilterPill = () =>
    flaggedIds.size > 0 ? (
      <button
        type="button"
        onClick={() => setFilterFlaggedOnly(!filterFlaggedOnly)}
        className={`glass-control-hover flex items-center space-x-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium shrink-0 ${
          filterFlaggedOnly
            ? 'border-accent-amber/55 bg-accent-amber/20 text-accent-amber'
            : 'border-white/[0.1] bg-white/[0.05] text-white/65 hover:text-white'
        }`}
        title={t('workspace.flagged')}
      >
        <Filter className="h-3 w-3 shrink-0" />
        <span className="truncate">{t('workspace.flaggedCount', { count: flaggedIds.size })}</span>
      </button>
    ) : null

  return (
    <div
      ref={containerRef}
      className="relative flex-1 flex flex-col h-full bg-transparent text-text-primary overflow-hidden font-sans"
    >
      {/* Actionable System Audio Loopback / Pipeline Error Banner (Shown Only On Error) */}
      {(pipelineErrorMessage || loopbackStatus === 'unavailable') && (
        <div
          role="alert"
          className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-2xl border border-accent-crimson/35 bg-accent-crimson/12 backdrop-blur-xl px-4 py-2.5 text-xs text-white shrink-0 animate-glass-pop"
        >
          <span className="truncate pr-3 min-w-0">
            <strong className="text-accent-crimson font-semibold mr-2">
              {t('workspace.audioNotice')}
            </strong>
            {pipelineErrorMessage || loopbackStatusMessage}
          </span>
          <button
            type="button"
            onClick={openSettingsModal}
            className="glass-control-hover shrink-0 rounded-full border border-accent-crimson/45 bg-white/[0.08] px-3 py-1 text-[11px] font-medium text-white"
          >
            {t('workspace.audioSettings')}
          </button>
        </div>
      )}

      {/* Subtle Optical Pane Indicator Strip: Shown cleanly once live transcripts appear */}
      {hasLiveContent && (
        <div className={`flex h-8 w-full shrink-0 items-center border-b ${dividerBorderClass} bg-white/[0.015] select-none`}>
          {isDualView ? (
            <>
              <div
                style={{ width: `${splitRatio}%` }}
                className={`flex h-full items-center space-x-2 border-r ${dividerBorderClass} px-6 min-w-0`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-accent-steel shrink-0" />
                <span className="text-[11px] font-medium text-white/50 tracking-wide truncate">
                  {t('workspace.original')}
                </span>
              </div>
              <div
                style={{ width: `${100 - splitRatio}%` }}
                className="flex h-full items-center justify-between gap-2 px-6 min-w-0"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent-emerald shrink-0" />
                  <span className="text-[11px] font-medium text-white/50 tracking-wide truncate">
                    {t('workspace.translation')}
                  </span>
                </div>
                {renderFlagFilterPill()}
              </div>
            </>
          ) : (
            <div className="flex h-full w-full items-center justify-between gap-2 px-5 sm:px-6 min-w-0">
              <div className="flex items-center space-x-2 min-w-0">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-steel shrink-0" />
                <span className="text-[11px] font-medium text-white/50 tracking-wide truncate">
                  {t('workspace.original')} {'->'} {t('workspace.translation')}
                </span>
              </div>
              {renderFlagFilterPill()}
            </div>
          )}
        </div>
      )}

      {/* 100% Pure, Full-Height Boxless Transcript Canvas */}
      <div className="relative flex-1 overflow-hidden select-none">
        <div
          ref={scrollContainerRef}
          tabIndex={-1}
          onScroll={handleScroll}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onTouchStart={handleTouchIntent}
          onTouchMove={handleTouchIntent}
          onKeyDown={handleScrollKeyDown}
          className="h-full w-full overflow-y-auto relative [overflow-anchor:none] focus:outline-none"
        >
          {hasLiveContent ? (
            <div
              ref={feedContentRef}
              className={hasTranscriptContent ? 'min-h-full py-3 pb-6' : 'flex h-full w-full flex-col'}
            >
              {/* Instant Live Listening Stage (Shown immediately on Start while awaiting first spoken words) */}
              {!hasTranscriptContent && (
                isDualView ? (
                  <div className="flex flex-1 w-full pb-8 animate-utterance">
                    <div
                      style={{ width: `${splitRatio}%` }}
                      className={`flex flex-col justify-start px-6 pt-8 border-r ${dividerBorderClass}`}
                    >
                      <div className="glass-capsule-subtle inline-flex w-fit items-center space-x-2.5 rounded-full px-3.5 py-2 text-xs text-white/75">
                        <AcousticPulse
                          active={isAudioActive && !isSystemAudioMuted}
                          tone={
                            isInitializingAudio
                              ? 'amber'
                              : isSystemAudioMuted
                                ? 'crimson'
                                : 'emerald'
                          }
                        />
                        <span className="font-medium tracking-tight">
                          {isInitializingAudio
                            ? t('status.initializing')
                            : isSystemAudioMuted
                              ? t('workspace.callAudioPaused')
                              : `${t('status.listening')}...`}
                        </span>
                      </div>
                      <p className="mt-3 max-w-sm text-xs leading-relaxed text-white/38">
                        {t('workspace.listeningPrompt')}
                      </p>
                    </div>

                    <div
                      style={{ width: `${100 - splitRatio}%` }}
                      className="flex flex-col justify-start px-6 pt-8"
                    >
                      <div className="inline-flex w-fit items-center space-x-2 rounded-full border border-white/[0.06] bg-white/[0.025] px-3.5 py-2 text-xs text-white/45">
                        <span className="h-1.5 w-1.5 rounded-full bg-accent-emerald/75 animate-pulse" />
                        <span>{t('workspace.translationReady')}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-1 w-full flex-col items-center justify-center px-6 pb-8 text-center animate-utterance">
                    <div className="glass-capsule-subtle inline-flex items-center space-x-2.5 rounded-full px-4 py-2 text-xs text-white/80">
                      <AcousticPulse
                        active={isAudioActive && !isSystemAudioMuted}
                        tone={
                          isInitializingAudio
                            ? 'amber'
                            : isSystemAudioMuted
                              ? 'crimson'
                              : 'emerald'
                        }
                      />
                      <span className="font-medium tracking-tight">
                        {isInitializingAudio
                          ? t('status.initializing')
                          : isSystemAudioMuted
                            ? t('workspace.callAudioPaused')
                            : `${t('status.listening')}...`}
                      </span>
                    </div>
                    <p className="mt-3 max-w-sm text-xs leading-relaxed text-white/38">
                      {t('workspace.listeningPrompt')}
                    </p>
                  </div>
                )
              )}

              {/* Flowing, Boxless Paired Paragraph Rows + Active Streaming Drafts (Chronological or Reverse) */}
              {(() => {
                const committedRows = orderedVisibleItems.map((item) => {
                  const rowSrcIso = (item.utterance.language || sourceLang).split(/[-_]/)[0].toUpperCase()
                  const rowTgtIso = (
                    item.translation?.targetLang ||
                    (operatingMode === 'conversation' && rowSrcIso === targetLang.split(/[-_]/)[0].toUpperCase()
                      ? sourceLang
                      : targetLang)
                  )
                    .split(/[-_]/)[0]
                    .toUpperCase()
                  const directionBadge = `${rowSrcIso} -> ${rowTgtIso}`

                  if (isStackedView) {
                    return (
                      <div
                        key={item.id}
                        className={`px-5 sm:px-6 ${rowPaddingClass} border-b border-white/[0.05] hover:bg-white/[0.025] transition-colors space-y-1 max-w-4xl mx-auto`}
                      >
                        <div
                          className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-65 select-none"
                          style={{ color: item.translationColor }}
                        >
                          {directionBadge}
                        </div>
                        <UtteranceCard
                          utterance={item.utterance}
                          isInterim={false}
                          isFlagged={item.isFlagged}
                          isStacked={true}
                          textColor={item.originalColor}
                          displaySettings={workspaceDisplaySettings}
                          onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                        />
                        <TranslationCard
                          translation={item.translation}
                          utteranceId={item.id}
                          isStreaming={item.isRowStreaming}
                          isDraft={false}
                          isFlagged={item.isFlagged}
                          textColor={item.translationColor}
                          displaySettings={workspaceDisplaySettings}
                          onToggleFlag={handleToggleFlag}
                          onAddToGlossary={handleAddToGlossary}
                        />
                      </div>
                    )
                  }

                  return (
                    <div
                      key={item.id}
                      className="border-b border-white/[0.04] hover:bg-white/[0.02] transition-colors"
                    >
                      {/* Top-Aligned Side-by-Side Row (Zero vertical dead space in Right Pane) */}
                      <div className="flex items-start">
                        <div
                          style={{ width: `${splitRatio}%` }}
                          className={`px-6 ${rowPaddingClass} border-r ${dividerBorderClass}`}
                        >
                          <div
                            className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-55 mb-1 select-none"
                            style={{ color: item.originalColor }}
                          >
                            {directionBadge}
                          </div>
                          <UtteranceCard
                            utterance={item.utterance}
                            isInterim={false}
                            isFlagged={item.isFlagged}
                            textColor={item.originalColor}
                            displaySettings={workspaceDisplaySettings}
                            onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                          />
                        </div>
                        <div
                          style={{ width: `${100 - splitRatio}%` }}
                          className={`px-6 ${rowPaddingClass}`}
                        >
                          <div
                            className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-70 mb-1 select-none"
                            style={{ color: item.translationColor }}
                          >
                            {directionBadge}
                          </div>
                          <TranslationCard
                            translation={item.translation}
                            utteranceId={item.id}
                            isStreaming={item.isRowStreaming}
                            isDraft={false}
                            isFlagged={item.isFlagged}
                            textColor={item.translationColor}
                            displaySettings={workspaceDisplaySettings}
                            onToggleFlag={handleToggleFlag}
                            onAddToGlossary={handleAddToGlossary}
                          />
                        </div>
                      </div>
                    </div>
                  )
                })

                const activeDraftA =
                  (interimTranscriptA || draftTranslationA) &&
                  (() => {
                    const matchedDraftA =
                      interimTranscriptA &&
                      draftTranslationA &&
                      draftTranslationA.utteranceId === interimTranscriptA.id
                        ? draftTranslationA
                        : null
                    const hasReadyTranslationA = Boolean(
                      matchedDraftA && matchedDraftA.translatedText.trim().length > 0
                    )
                    const {
                      originalColor: draftOriginalColorA,
                      translationColor: draftTranslationColorA
                    } = resolveTurnPaneColors({
                      spokenLang:
                        interimTranscriptA?.language || matchedDraftA?.sourceLang || sourceLang,
                      translatedLang: matchedDraftA?.targetLang,
                      sourceLang,
                      targetLang,
                      operatingMode,
                      settings: workspaceDisplaySettings
                    })

                    if (isStackedView) {
                      return (
                        <div
                          key={interimTranscriptA?.id || matchedDraftA?.utteranceId || 'draft-a'}
                          className={`px-5 sm:px-6 ${rowPaddingClass} border-b border-white/[0.05] space-y-1 max-w-4xl mx-auto`}
                        >
                          {interimTranscriptA && (
                            <UtteranceCard
                              utterance={interimTranscriptA}
                              isInterim={true}
                              isStacked={true}
                              textColor={draftOriginalColorA}
                              displaySettings={workspaceDisplaySettings}
                              onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                            />
                          )}
                          {hasReadyTranslationA || isLiveMode ? (
                            <TranslationCard
                              translation={matchedDraftA || undefined}
                              utteranceId={
                                matchedDraftA?.utteranceId ||
                                interimTranscriptA?.id ||
                                'draft-channel-a'
                              }
                              isStreaming={matchedDraftA ? matchedDraftA.isStreaming : true}
                              isDraft={!hasReadyTranslationA}
                              textColor={draftTranslationColorA}
                              displaySettings={workspaceDisplaySettings}
                              onToggleFlag={handleToggleFlag}
                              onAddToGlossary={handleAddToGlossary}
                            />
                          ) : (
                            <TranslationCard
                              utteranceId={interimTranscriptA?.id || 'accurate-channel-a'}
                              isWaitingForPause={true}
                              isDraft={true}
                              textColor={draftTranslationColorA}
                              displaySettings={workspaceDisplaySettings}
                              onToggleFlag={handleToggleFlag}
                              onAddToGlossary={handleAddToGlossary}
                            />
                          )}
                        </div>
                      )
                    }

                    return (
                      <div
                        key={interimTranscriptA?.id || matchedDraftA?.utteranceId || 'draft-a'}
                        className="border-b border-white/[0.04]"
                      >
                        <div className="flex items-start">
                          <div
                            style={{ width: `${splitRatio}%` }}
                            className={`px-6 ${rowPaddingClass} border-r ${dividerBorderClass}`}
                          >
                            {interimTranscriptA && (
                              <UtteranceCard
                                utterance={interimTranscriptA}
                                isInterim={true}
                                textColor={draftOriginalColorA}
                                displaySettings={workspaceDisplaySettings}
                                onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                              />
                            )}
                          </div>
                          <div
                            style={{ width: `${100 - splitRatio}%` }}
                            className={`px-6 ${rowPaddingClass}`}
                          >
                            {hasReadyTranslationA || isLiveMode ? (
                              <TranslationCard
                                translation={matchedDraftA || undefined}
                                utteranceId={
                                  matchedDraftA?.utteranceId ||
                                  interimTranscriptA?.id ||
                                  'draft-channel-a'
                                }
                                isStreaming={matchedDraftA ? matchedDraftA.isStreaming : true}
                                isDraft={!hasReadyTranslationA}
                                textColor={draftTranslationColorA}
                                displaySettings={workspaceDisplaySettings}
                                onToggleFlag={handleToggleFlag}
                                onAddToGlossary={handleAddToGlossary}
                              />
                            ) : (
                              <TranslationCard
                                utteranceId={interimTranscriptA?.id || 'accurate-channel-a'}
                                isWaitingForPause={true}
                                isDraft={true}
                                textColor={draftTranslationColorA}
                                displaySettings={workspaceDisplaySettings}
                                onToggleFlag={handleToggleFlag}
                                onAddToGlossary={handleAddToGlossary}
                              />
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })()

                const activeDraftB =
                  (interimTranscriptB || draftTranslationB) &&
                  (() => {
                    const matchedDraftB =
                      interimTranscriptB &&
                      draftTranslationB &&
                      draftTranslationB.utteranceId === interimTranscriptB.id
                        ? draftTranslationB
                        : null
                    const {
                      originalColor: draftOriginalColorB,
                      translationColor: draftTranslationColorB
                    } = resolveTurnPaneColors({
                      spokenLang:
                        interimTranscriptB?.language || matchedDraftB?.sourceLang || sourceLang,
                      translatedLang: matchedDraftB?.targetLang,
                      sourceLang,
                      targetLang,
                      operatingMode,
                      settings: workspaceDisplaySettings
                    })

                    const hasReadyTranslationB = Boolean(
                      matchedDraftB && matchedDraftB.translatedText.trim().length > 0
                    )
                    const draftSrcIsoB = (
                      interimTranscriptB?.language ||
                      matchedDraftB?.sourceLang ||
                      sourceLang
                    )
                      .split(/[-_]/)[0]
                      .toUpperCase()
                    const draftTgtIsoB = (
                      matchedDraftB?.targetLang ||
                      (draftSrcIsoB === targetLang.split(/[-_]/)[0].toUpperCase() &&
                      sourceLang.split(/[-_]/)[0].toUpperCase() !== targetLang.split(/[-_]/)[0].toUpperCase()
                        ? sourceLang
                        : targetLang)
                    )
                      .split(/[-_]/)[0]
                      .toUpperCase()
                    const draftDirectionBadgeB = `${draftSrcIsoB} -> ${draftTgtIsoB}`

                    if (isStackedView) {
                      return (
                        <div
                          key={interimTranscriptB?.id || matchedDraftB?.utteranceId || 'draft-b'}
                          className={`px-5 sm:px-6 ${rowPaddingClass} border-b border-white/[0.05] space-y-1 max-w-4xl mx-auto`}
                        >
                          <div
                            className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-65 select-none"
                            style={{ color: draftTranslationColorB }}
                          >
                            {draftDirectionBadgeB}
                          </div>
                          {interimTranscriptB && (
                            <UtteranceCard
                              utterance={interimTranscriptB}
                              isInterim={true}
                              isStacked={true}
                              textColor={draftOriginalColorB}
                              displaySettings={workspaceDisplaySettings}
                              onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                            />
                          )}
                          {hasReadyTranslationB || isLiveMode ? (
                            <TranslationCard
                              translation={matchedDraftB || undefined}
                              utteranceId={
                                matchedDraftB?.utteranceId ||
                                interimTranscriptB?.id ||
                                'draft-channel-b'
                              }
                              isStreaming={matchedDraftB ? matchedDraftB.isStreaming : true}
                              isDraft={!hasReadyTranslationB}
                              textColor={draftTranslationColorB}
                              displaySettings={workspaceDisplaySettings}
                              onToggleFlag={handleToggleFlag}
                              onAddToGlossary={handleAddToGlossary}
                            />
                          ) : (
                            <TranslationCard
                              utteranceId={interimTranscriptB?.id || 'accurate-channel-b'}
                              isWaitingForPause={true}
                              isDraft={true}
                              textColor={draftTranslationColorB}
                              displaySettings={workspaceDisplaySettings}
                              onToggleFlag={handleToggleFlag}
                              onAddToGlossary={handleAddToGlossary}
                            />
                          )}
                        </div>
                      )
                    }

                    return (
                      <div
                        key={interimTranscriptB?.id || matchedDraftB?.utteranceId || 'draft-b'}
                        className="border-b border-white/[0.04]"
                      >
                        <div className="flex items-start">
                          <div
                            style={{ width: `${splitRatio}%` }}
                            className={`px-6 ${rowPaddingClass} border-r ${dividerBorderClass}`}
                          >
                            <div
                              className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-55 mb-1 select-none"
                              style={{ color: draftOriginalColorB }}
                            >
                              {draftDirectionBadgeB}
                            </div>
                            {interimTranscriptB && (
                              <UtteranceCard
                                utterance={interimTranscriptB}
                                isInterim={true}
                                textColor={draftOriginalColorB}
                                displaySettings={workspaceDisplaySettings}
                                onUpdateSpeakerLabel={handleUpdateSpeakerLabel}
                              />
                            )}
                          </div>
                          <div
                            style={{ width: `${100 - splitRatio}%` }}
                            className={`px-6 ${rowPaddingClass}`}
                          >
                            <div
                              className="text-[10px] font-mono font-semibold tracking-wider uppercase opacity-70 mb-1 select-none"
                              style={{ color: draftTranslationColorB }}
                            >
                              {draftDirectionBadgeB}
                            </div>
                            {hasReadyTranslationB || isLiveMode ? (
                              <TranslationCard
                                translation={matchedDraftB || undefined}
                                utteranceId={
                                  matchedDraftB?.utteranceId ||
                                  interimTranscriptB?.id ||
                                  'draft-channel-b'
                                }
                                isStreaming={matchedDraftB ? matchedDraftB.isStreaming : true}
                                isDraft={!hasReadyTranslationB}
                                textColor={draftTranslationColorB}
                                displaySettings={workspaceDisplaySettings}
                                onToggleFlag={handleToggleFlag}
                                onAddToGlossary={handleAddToGlossary}
                              />
                            ) : (
                              <TranslationCard
                                utteranceId={interimTranscriptB?.id || 'accurate-channel-b'}
                                isWaitingForPause={true}
                                isDraft={true}
                                textColor={draftTranslationColorB}
                                displaySettings={workspaceDisplaySettings}
                                onToggleFlag={handleToggleFlag}
                                onAddToGlossary={handleAddToGlossary}
                              />
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })()

                return isReversedFlow ? (
                  <>
                    {activeDraftB}
                    {activeDraftA}
                    {committedRows}
                  </>
                ) : (
                  <>
                    {committedRows}
                    {activeDraftA}
                    {activeDraftB}
                  </>
                )
              })()}

              {/* Clean breathing cushion above the dedicated bottom dock footer */}
              <div className="h-10 shrink-0" aria-hidden="true" />
              {/* End of live conversation feed */}
            </div>
          ) : (
            /* Original Apple-Native Centered Session Stage (Bento Horizontal Tiles + Sliding Mode Pill) */
            <div className="flex min-h-full w-full items-center justify-center px-5 py-6 sm:px-8">
              <div className="w-full max-w-[760px] flex flex-col items-center text-center space-y-7">
                {/* 1. Calm Editorial Hero */}
                <div className="space-y-2.5">
                  <div className="relative inline-flex items-center justify-center" ref={heroContainerRef}>
                    <div className="glass-capsule-subtle inline-flex items-center space-x-1 rounded-full p-1 text-[11px] font-medium text-white/75 shadow-sm">
                      {/* Source Language Picker Trigger */}
                      <GlassTooltip
                        label={t('language.source')}
                        description={t('language.currently', { language: sourceDisplayName })}
                        disabled={Boolean(heroPicker)}
                      >
                        <button
                          type="button"
                          onClick={() => setHeroPicker((prev) => (prev === 'source' ? null : 'source'))}
                          className={`glass-control-hover flex h-6 w-[84px] sm:w-[96px] items-center justify-between rounded-full px-2.5 text-white/85 transition-colors focus:outline-none ${
                            heroPicker === 'source'
                              ? 'bg-white/[0.16] text-white font-semibold'
                              : 'hover:bg-white/[0.08] hover:text-white'
                          }`}
                        >
                          <span className="truncate pr-1 text-left">{sourceDisplayName}</span>
                          <ChevronDown
                            className={`h-2.5 w-2.5 shrink-0 text-white/40 transition-transform ${
                              heroPicker === 'source' ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      </GlassTooltip>

                      {/* Symmetrical Language Swap Button */}
                      <GlassTooltip
                        label={t('language.swap')}
                        shortcut="Cmd+Shift+S"
                        disabled={Boolean(heroPicker)}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSwapRotation((prev) => prev + 180)
                            swapLanguages()
                          }}
                          aria-label={t('language.swap')}
                          className="glass-control-hover flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-accent-steel hover:bg-white/[0.08] hover:text-white focus:outline-none"
                        >
                          {operatingMode === 'conversation' ? (
                            <ArrowRightLeft
                              className="h-3 w-3"
                              strokeWidth={2}
                              style={{
                                transform: `rotate(${swapRotation}deg)`,
                                transition: 'transform 340ms var(--ease-apple-bounce)'
                              }}
                            />
                          ) : (
                            <ArrowRight
                              className="h-3 w-3"
                              strokeWidth={2}
                              style={{
                                transform: `rotate(${swapRotation}deg)`,
                                transition: 'transform 340ms var(--ease-apple-bounce)'
                              }}
                            />
                          )}
                        </button>
                      </GlassTooltip>

                      {/* Target Language Picker Trigger */}
                      <GlassTooltip
                        label={t('language.target')}
                        description={t('language.currently', { language: targetDisplayName })}
                        disabled={Boolean(heroPicker)}
                      >
                        <button
                          type="button"
                          onClick={() => setHeroPicker((prev) => (prev === 'target' ? null : 'target'))}
                          className={`glass-control-hover flex h-6 w-[84px] sm:w-[96px] items-center justify-between rounded-full px-2.5 text-white/85 transition-colors focus:outline-none ${
                            heroPicker === 'target'
                              ? 'bg-white/[0.16] text-white font-semibold'
                              : 'hover:bg-white/[0.08] hover:text-white'
                          }`}
                        >
                          <span className="truncate pr-1 text-left">{targetDisplayName}</span>
                          <ChevronDown
                            className={`h-2.5 w-2.5 shrink-0 text-white/40 transition-transform ${
                              heroPicker === 'target' ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      </GlassTooltip>

                      <span className="h-3 w-px bg-white/[0.14] my-auto" />

                      {/* Domain Topic Trigger -> Opens Settings to Interpretation Tab */}
                      <GlassTooltip
                        label={t('mode.topicLabel')}
                        description={t('settings.specializedField')}
                        disabled={Boolean(heroPicker)}
                      >
                        <button
                          type="button"
                          onClick={() => openSettingsModal('interpretation')}
                          className="glass-control-hover flex max-w-[110px] items-center space-x-1 rounded-full px-2.5 py-1 text-white/60 hover:text-white hover:bg-white/[0.08] focus:outline-none"
                        >
                          <span className="truncate">
                            {t(DOMAIN_SHORT_KEYS[domainId] ?? 'domain.generalShort')}
                          </span>
                        </button>
                      </GlassTooltip>
                    </div>

                    {/* Hero Language Dropdown */}
                    {heroPicker && (
                      <div
                        role="listbox"
                        tabIndex={-1}
                        className="glass-sheet animate-glass-pop absolute top-10 z-50 w-[280px] max-w-[calc(100vw-24px)] rounded-[20px] p-2 text-left shadow-2xl"
                      >
                        <div className="relative mb-2">
                          <Search
                            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
                            strokeWidth={1.75}
                          />
                          <input
                            ref={heroSearchInputRef}
                            type="text"
                            value={heroSearch}
                            onChange={(e) => setHeroSearch(e.target.value)}
                            placeholder={t('language.searchPlaceholder', {
                              count: SUPPORTED_LANGUAGES.length
                            })}
                            className="h-8 w-full rounded-full border border-white/[0.09] bg-white/[0.06] pl-8 pr-3 text-xs text-white placeholder:text-white/35 focus:border-accent-steel/70 focus:bg-white/[0.09] focus:outline-none transition"
                          />
                        </div>

                        <div className="max-h-60 overflow-y-auto space-y-0.5 pr-1">
                          {filteredHeroLanguages.length === 0 ? (
                            <div className="py-5 text-center text-xs text-white/40">
                              {t('language.noResults')}
                            </div>
                          ) : (
                            filteredHeroLanguages.map((lang: SupportedLanguage) => {
                              const isSelected =
                                heroPicker === 'source'
                                  ? lang.code === sourceLang
                                  : lang.code === targetLang
                              return (
                                <button
                                  key={lang.code}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  onClick={() => {
                                    if (heroPicker === 'source') {
                                      setSourceLang(lang.code)
                                    } else {
                                      setTargetLang(lang.code)
                                    }
                                    setHeroPicker(null)
                                  }}
                                  className={`glass-control-hover flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                                    isSelected
                                      ? 'bg-accent-steel/25 text-white font-semibold'
                                      : 'text-white/80 hover:bg-white/[0.07] hover:text-white'
                                  }`}
                                >
                                  <div className="flex flex-col min-w-0 pr-2">
                                    <span className="truncate">{lang.displayName}</span>
                                    <span className="truncate text-[10px] text-white/45">
                                      {lang.nativeName} ({lang.code.toUpperCase()})
                                    </span>
                                  </div>
                                  {isSelected && (
                                    <Check
                                      className="h-3.5 w-3.5 text-accent-steel shrink-0"
                                      strokeWidth={2.5}
                                    />
                                  )}
                                </button>
                              )
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white">
                    {t('workspace.readyTitle')}
                  </h1>

                  <p className="mx-auto max-w-md text-xs leading-relaxed text-white/50">
                    {operatingMode === 'conversation'
                      ? t('workspace.readyDescTwoWay', {
                          source: sourceDisplayName,
                          target: targetDisplayName
                        })
                      : t('workspace.readyDescOneWay', {
                          source: sourceDisplayName,
                          target: targetDisplayName
                        })}
                  </p>
                </div>

                {/* 2. Sliding Liquid Glass Mode Switcher */}
                <div data-tour-id="hero-mode">
                  <GlassSegmentedControl<OperatingMode>
                    ariaLabel={t('settings.interpretationMode')}
                    value={operatingMode}
                    onChange={setOperatingMode}
                    size="md"
                    options={[
                      {
                        id: 'translate',
                        label: t('mode.oneWayFull'),
                        icon: ArrowRight,
                        title: t('mode.oneWayFull')
                      },
                      {
                        id: 'conversation',
                        label: t('mode.twoWayFull'),
                        icon: ArrowRightLeft,
                        title: t('mode.twoWayFull')
                      }
                    ]}
                  />
                </div>

                {/* 3. Listen-Only Call Audio Selector */}
                <div
                  data-tour-id="hero-audio-source"
                  role="radiogroup"
                  aria-label={t('audio.sourceTitle')}
                  className="grid w-full max-w-md grid-cols-2 gap-3"
                >
                  {EMPTY_STATE_ROUTES.map((option, idx) => {
                    const Icon = option.icon
                    const isSelected = audioRoute === option.id
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setAudioRoute(option.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                            e.preventDefault()
                            const next = EMPTY_STATE_ROUTES[(idx + 1) % EMPTY_STATE_ROUTES.length]
                            setAudioRoute(next.id)
                            const siblings = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                            siblings?.[(idx + 1) % EMPTY_STATE_ROUTES.length]?.focus()
                          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                            e.preventDefault()
                            const prevIdx = (idx - 1 + EMPTY_STATE_ROUTES.length) % EMPTY_STATE_ROUTES.length
                            setAudioRoute(EMPTY_STATE_ROUTES[prevIdx].id)
                            const siblings = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                            siblings?.[prevIdx]?.focus()
                          }
                        }}
                        className={`glass-control-hover group relative flex flex-col items-start justify-between rounded-[22px] border p-4 text-left min-h-[112px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
                          isSelected
                            ? 'border-accent-steel/60 bg-accent-steel/14 text-white shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.2),0_12px_28px_-10px_rgba(10,132,255,0.35)]'
                            : 'glass-grouped-card text-white/75 hover:bg-white/[0.08] hover:text-white'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <div
                            className={`flex h-9 w-9 items-center justify-center rounded-2xl transition-colors ${
                              isSelected
                                ? 'bg-accent-steel text-white shadow-sm'
                                : 'bg-white/[0.08] text-white/65 group-hover:text-white'
                            }`}
                          >
                            <Icon className="h-4 w-4" strokeWidth={1.8} />
                          </div>

                          {isSelected && (
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-steel/25 text-accent-steel">
                              <Check className="h-3 w-3" strokeWidth={2.5} />
                            </span>
                          )}
                        </div>

                        <div className="mt-4 space-y-0.5 min-w-0 w-full">
                          <div className="text-[13px] font-semibold tracking-tight text-white leading-tight truncate">
                            {t(option.titleKey)}
                          </div>
                          <div className="text-[11px] text-white/45 leading-snug truncate">
                            {t(option.subtitleKey)}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>

                {/* 4. Whisper-Quiet Keyboard Hint Strip */}
                <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 pt-1 text-[11px] text-white/38">
                  <span className="flex items-center space-x-1.5">
                    <kbd className="rounded-md border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9px] text-white/60">
                      SPACE
                    </kbd>
                    <span>{t('toolbar.muteMic')}</span>
                  </span>
                  <span className="flex items-center space-x-1.5">
                    <kbd className="rounded-md border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9px] text-white/60">
                      {formatPlatformShortcut('CommandOrControl+Shift+S')}
                    </kbd>
                    <span>{t('language.swap')}</span>
                  </span>
                  <span className="flex items-center space-x-1.5">
                    <kbd className="rounded-md border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9px] text-white/60">
                      {formatPlatformShortcut('CommandOrControl+Shift+H')}
                    </kbd>
                    <span>{t('toolbar.miniView')}</span>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Floating Draggable Split Divider Line Overlay (Only in Dual-Pane 50/50 Mode with Live Content) */}
        {isDualView && hasLiveContent && (
          <div
            style={{ left: `${splitRatio}%` }}
            className="absolute top-0 bottom-0 pointer-events-auto"
          >
            <SplitDivider
              splitRatio={splitRatio}
              onSplitChange={setSplitRatio}
              onSplitCommit={handleSplitCommit}
              containerRef={containerRef}
            />
          </div>
        )}

        {/* Floating Liquid Glass Auto-Scroll Resume Pill (Edge-matched to paragraph flow direction) */}
        {!isAutoScrollActive && hasLiveContent && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-30 animate-glass-pop-up ${
              isReversedFlow ? 'top-3' : 'bottom-3'
            }`}
          >
            <button
              type="button"
              onClick={scrollToLatest}
              className="glass-capsule glass-control-hover flex items-center space-x-2 rounded-full px-4 py-2 text-xs font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.55)] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
            >
              {isReversedFlow ? (
                <ArrowUpCircle className="h-3.5 w-3.5 text-accent-steel" strokeWidth={1.85} />
              ) : (
                <ArrowDownCircle className="h-3.5 w-3.5 text-accent-steel" strokeWidth={1.85} />
              )}
              <span>
                {unreadCount > 0
                  ? t('workspace.jumpToLatestNew', { count: unreadCount })
                  : t('workspace.jumpToLatest')}
              </span>
            </button>
          </div>
        )}

        {/* Quiet Liquid Glass Glossary Confirmation Toast (Positioned cleanly inside reading viewport above dock) */}
        {glossaryNotification && (
          <div className="glass-capsule animate-glass-pop-up absolute bottom-3 right-4 z-30 flex items-center space-x-2 rounded-full px-3.5 py-2 text-[11px] font-medium text-accent-emerald">
            <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span>{glossaryNotification}</span>
          </div>
        )}
      </div>
    </div>
  )
}
