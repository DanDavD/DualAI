/**
 * DUALAI - Compact Floating Mini View Overlay (Apple Liquid Glass)
 * Frameless, translucent, alwaysOnTop Electron overlay engineered for pure reading clarity
 * above full-screen Zoom, Microsoft Teams, and Google Meet sessions at any window size.
 * Retains full session translation history (up to 1,000 turns) with fullscreen-parity upward
 * scrolling, automatic scroll-up pause, a floating "Jump to latest" pill, and live hydration.
 */

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import {
  GripHorizontal,
  X,
  Lock,
  Unlock,
  Settings,
  PictureInPicture2,
  Trash2,
  ArrowDownCircle
} from 'lucide-react'
import {
  HudSettings,
  DEFAULT_HUD_SETTINGS,
  DEFAULT_WORKSPACE_DISPLAY_SETTINGS,
  WorkspaceLineSpacing
} from '../../../../types/settings'
import { TranscriptPayload } from '../../../../types/ipc'
import {
  CONVERSATION_COLOR_PRESETS,
  STORAGE_KEY_WORKSPACE_DISPLAY,
  WORKSPACE_FONT_OPTIONS,
  mergeWorkspaceTypographyIntoHud,
  resolveFontFamilyCss,
  resolveLineSpacingMetrics,
  sanitizeWorkspaceDisplaySettings
} from '../../utils/typographyPreferences'
import { highlightCriticalEntities } from '../../utils/entityHighlighter'
import { AppleSwitch } from '../UI/AppleSwitch'
import { DualAiLogoMark } from '../UI/DualAiLogoMark'
import { formatPlatformShortcut, isWindows } from '../../utils/platform'
import { useI18n, UiMessageKey } from '../../i18n'

const STORAGE_KEY_HUD = 'dualai_hud_settings'
const MAX_HUD_HISTORY_LINES = 1000
const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 36

const SHORT_FONT_LABELS: Record<string, string> = {
  system_sans: 'SF Pro',
  inter: 'Avenir',
  geist_mono: 'Mono',
  high_legibility: 'Serif'
}

const SPACING_KEY_MAP: Record<WorkspaceLineSpacing, UiMessageKey> = {
  compact: 'workspace.spacingCompact',
  standard: 'workspace.spacingStandard',
  relaxed: 'workspace.spacingRelaxed'
}

function loadHudSettings(): HudSettings {
  let baseHud: HudSettings = DEFAULT_HUD_SETTINGS
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HUD)
    if (raw) {
      baseHud = { ...DEFAULT_HUD_SETTINGS, ...(JSON.parse(raw) as Partial<HudSettings>) }
    }
  } catch {
    baseHud = DEFAULT_HUD_SETTINGS
  }

  // Always inherit the active Compact Stacked / Dual Pane typography & colors on boot
  try {
    const rawWorkspace = localStorage.getItem(STORAGE_KEY_WORKSPACE_DISPLAY)
    if (rawWorkspace) {
      const workspace = sanitizeWorkspaceDisplaySettings(JSON.parse(rawWorkspace))
      return mergeWorkspaceTypographyIntoHud(baseHud, workspace)
    }
  } catch {
    // Ignore storage errors
  }
  return mergeWorkspaceTypographyIntoHud(baseHud, DEFAULT_WORKSPACE_DISPLAY_SETTINGS)
}

interface HudLine {
  id: string
  speakerLabel: string
  sourceText: string
  translatedText: string
  sourceLang?: string
  targetLang?: string
  originalColor?: string
  translationColor?: string
  isInterim: boolean
  timestampMs: number
}

function payloadToHudLine(payload: TranscriptPayload, prevItem?: HudLine): HudLine | null {
  const id = payload.id || `${payload.speakerId}-${payload.timestampMs}`
  const cleanSource = (payload.sourceText || '').trim()
  const cleanTranslated = (payload.translatedText || '').trim()
  if (!cleanSource && !cleanTranslated) return null

  return {
    id,
    speakerLabel: payload.speakerLabel || prevItem?.speakerLabel || 'Speaker 1',
    sourceText: cleanSource || prevItem?.sourceText || '',
    translatedText: cleanTranslated || prevItem?.translatedText || '',
    sourceLang: payload.sourceLang || prevItem?.sourceLang,
    targetLang: payload.targetLang || prevItem?.targetLang,
    originalColor: payload.originalColor || prevItem?.originalColor,
    translationColor: payload.translationColor || prevItem?.translationColor,
    isInterim: payload.isInterim,
    timestampMs: payload.timestampMs || prevItem?.timestampMs || Date.now()
  }
}

export const TeleprompterHud: React.FC = () => {
  const { t } = useI18n()
  const [settings, setSettings] = useState<HudSettings>(loadHudSettings)
  const [showControls, setShowControls] = useState<boolean>(false)
  const [lines, setLines] = useState<HudLine[]>([])
  const [isAutoScrollActive, setIsAutoScrollActive] = useState<boolean>(true)
  const [unreadCount, setUnreadCount] = useState<number>(0)

  const scrollRef = useRef<HTMLDivElement>(null)
  const feedContentRef = useRef<HTMLDivElement>(null)
  const submenuRef = useRef<HTMLDivElement>(null)
  const settingsBtnRef = useRef<HTMLButtonElement>(null)
  const settingsRef = useRef<HudSettings>(settings)
  const isAutoScrollActiveRef = useRef<boolean>(true)
  const programmaticScrollUntilRef = useRef<number>(0)
  const lastScrollTopRef = useRef<number>(0)
  const knownLineOrderRef = useRef<string[]>([])
  const knownLineIdsRef = useRef<Set<string>>(new Set())

  settingsRef.current = settings

  const setAutoScrollState = useCallback((active: boolean) => {
    isAutoScrollActiveRef.current = active
    setIsAutoScrollActive((prev) => (prev === active ? prev : active))
  }, [])

  const restoreClickThroughIfNeeded = useCallback(() => {
    if (settingsRef.current.isClickThrough) {
      void window.electronAPI?.setHudClickThrough?.(true)
    }
  }, [])

  const pinToBottom = useCallback((smooth: boolean = false) => {
    const el = scrollRef.current
    if (!el) return
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight)
    if (!smooth && Math.abs(el.scrollTop - targetTop) < 1) {
      return
    }
    programmaticScrollUntilRef.current = performance.now() + (smooth ? 550 : 140)
    if (smooth) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else {
      el.scrollTop = targetTop
      lastScrollTopRef.current = el.scrollTop
    }
  }, [])

  const scrollToLatest = useCallback(() => {
    setAutoScrollState(true)
    setUnreadCount(0)
    pinToBottom(true)
    // Button unmounts immediately on click; restore pass-through if click-through is enabled
    restoreClickThroughIfNeeded()
  }, [pinToBottom, restoreClickThroughIfNeeded, setAutoScrollState])

  useEffect(() => {
    document.documentElement.style.backgroundColor = 'transparent'
    document.body.style.backgroundColor = 'transparent'
  }, [])

  // Close compact settings submenu on outside click or Escape (restoring click-through cleanly)
  useEffect(() => {
    if (!showControls) return
    const closePopover = (): void => {
      setShowControls(false)
      restoreClickThroughIfNeeded()
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        submenuRef.current &&
        !submenuRef.current.contains(target) &&
        settingsBtnRef.current &&
        !settingsBtnRef.current.contains(target)
      ) {
        closePopover()
      }
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePopover()
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [showControls, restoreClickThroughIfNeeded])

  const updateSettings = useCallback((partial: Partial<HudSettings>) => {
    setSettings((prev) => {
      const next: HudSettings = {
        ...prev,
        ...partial,
        bounds: partial.bounds ? { ...prev.bounds, ...partial.bounds } : prev.bounds
      }

      try {
        localStorage.setItem(STORAGE_KEY_HUD, JSON.stringify(next))
      } catch {
        // Ignore storage errors
      }

      window.electronAPI?.sendHudConfig?.(next)
      if (typeof partial.isClickThrough === 'boolean') {
        void window.electronAPI?.setHudClickThrough?.(partial.isClickThrough)
      }
      return next
    })
  }, [])

  useEffect(() => {
    const cleanups: Array<() => void> = []

    const resetLocalHistory = (): void => {
      knownLineOrderRef.current = []
      knownLineIdsRef.current.clear()
      setLines([])
      setUnreadCount(0)
      setAutoScrollState(true)
    }

    if (window.electronAPI?.onHudHistorySync) {
      cleanups.push(
        window.electronAPI.onHudHistorySync((items: TranscriptPayload[]) => {
          const hydrated: HudLine[] = []
          const nextIds = new Set<string>()
          const nextOrder: string[] = []
          for (const item of items.slice(-MAX_HUD_HISTORY_LINES)) {
            const line = payloadToHudLine(item)
            if (line && !nextIds.has(line.id)) {
              nextIds.add(line.id)
              nextOrder.push(line.id)
              hydrated.push(line)
            }
          }
          knownLineIdsRef.current = nextIds
          knownLineOrderRef.current = nextOrder
          setLines(hydrated)
          setUnreadCount(0)
          setAutoScrollState(true)
          requestAnimationFrame(() => {
            pinToBottom(false)
          })
        })
      )
    }

    if (window.electronAPI?.onHudTranscript) {
      cleanups.push(
        window.electronAPI.onHudTranscript((payload: TranscriptPayload) => {
          if (payload.discarded && payload.id) {
            const discardId = payload.id
            knownLineIdsRef.current.delete(discardId)
            knownLineOrderRef.current = knownLineOrderRef.current.filter((x) => x !== discardId)
            setLines((prev) => prev.filter((item) => item.id !== discardId))
            return
          }

          const validated = payloadToHudLine(payload)
          if (!validated) return

          const id = validated.id
          const isBrandNewTurn = !knownLineIdsRef.current.has(id)
          if (isBrandNewTurn) {
            knownLineIdsRef.current.add(id)
            knownLineOrderRef.current.push(id)
            while (knownLineOrderRef.current.length > MAX_HUD_HISTORY_LINES) {
              const evicted = knownLineOrderRef.current.shift()
              if (evicted) knownLineIdsRef.current.delete(evicted)
            }
          }

          setLines((prev) => {
            const existingIdx = prev.findIndex((item) => item.id === id)
            const prevItem = existingIdx !== -1 ? prev[existingIdx] : undefined
            const nextLine = payloadToHudLine(payload, prevItem)
            if (!nextLine) return prev

            if (existingIdx !== -1) {
              const copy = [...prev]
              copy[existingIdx] = nextLine
              return copy
            }

            const trimmed =
              prev.length >= MAX_HUD_HISTORY_LINES
                ? prev.slice(-(MAX_HUD_HISTORY_LINES - 1))
                : prev
            return [...trimmed, nextLine]
          })

          if (isBrandNewTurn && !isAutoScrollActiveRef.current) {
            setUnreadCount((count) => count + 1)
          }
        })
      )
    }

    if (window.electronAPI?.onHudConfigUpdate) {
      cleanups.push(
        window.electronAPI.onHudConfigUpdate((remoteConfig: HudSettings) => {
          const prevSettings = settingsRef.current
          const prevA = (prevSettings.languageAColor || '#ffffff').toLowerCase()
          const prevB = (
            prevSettings.languageBColor ||
            prevSettings.textColor ||
            '#ffaa00'
          ).toLowerCase()
          const nextA = remoteConfig.languageAColor || prevSettings.languageAColor || '#ffffff'
          const nextB =
            remoteConfig.languageBColor ||
            remoteConfig.textColor ||
            prevSettings.languageBColor ||
            '#ffaa00'

          setSettings(remoteConfig)
          if (prevA !== nextA.toLowerCase() || prevB !== nextB.toLowerCase()) {
            setLines((prevLines) =>
              prevLines.map((line) => ({
                ...line,
                originalColor: line.originalColor?.toLowerCase() === prevB ? nextB : nextA,
                translationColor: line.translationColor?.toLowerCase() === prevA ? nextA : nextB
              }))
            )
          }

          try {
            localStorage.setItem(STORAGE_KEY_HUD, JSON.stringify(remoteConfig))
          } catch {
            // Ignore
          }
        })
      )
    }

    if (window.electronAPI?.onHudClearTranscripts) {
      cleanups.push(window.electronAPI.onHudClearTranscripts(resetLocalHistory))
    }

    if (window.electronAPI?.onShortcutClearBuffer) {
      cleanups.push(window.electronAPI.onShortcutClearBuffer(resetLocalHistory))
    }

    // Request immediate full history + typography snapshot from main window after listeners mount
    window.electronAPI?.requestHudSync?.()

    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [pinToBottom, setAutoScrollState])

  // Keep live bottom pinned whenever lines stream or typography changes — ONLY while auto-scroll is active
  useLayoutEffect(() => {
    if (isAutoScrollActiveRef.current) {
      pinToBottom(false)
    }
  }, [lines, settings.fontSizePx, settings.lineSpacing, pinToBottom])

  const hasLines = lines.length > 0

  // Dual ResizeObserver on scroll container + feed content keeps bottom pinned on wraps & window resize.
  // Depends on `hasLines` so `feedContentRef` attaches cleanly when lines transition 0 -> 1+ (or after Clear).
  useEffect(() => {
    const scrollEl = scrollRef.current
    const contentEl = feedContentRef.current
    if (!scrollEl || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      if (isAutoScrollActiveRef.current) {
        pinToBottom(false)
      }
    })
    observer.observe(scrollEl)
    if (contentEl) {
      observer.observe(contentEl)
    }
    return () => observer.disconnect()
  }, [pinToBottom, hasLines])

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollRef.current
      if (!el) return
      // Scrolling UP yields auto-scroll immediately so user can read history while live speech streams
      if (e.deltaY < 0 && el.scrollHeight > el.clientHeight + 8) {
        programmaticScrollUntilRef.current = 0
        if (isAutoScrollActiveRef.current) {
          setAutoScrollState(false)
        }
      }
    },
    [setAutoScrollState]
  )

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return

    const currentTop = el.scrollTop
    const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight
    const isNearBottom = distanceFromBottom <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX
    const isProgrammatic = performance.now() < programmaticScrollUntilRef.current

    if (isNearBottom) {
      if (!isAutoScrollActiveRef.current) {
        setAutoScrollState(true)
      }
      setUnreadCount((prev) => (prev === 0 ? prev : 0))
    } else if (!isProgrammatic && currentTop < lastScrollTopRef.current - 3) {
      if (isAutoScrollActiveRef.current) {
        setAutoScrollState(false)
      }
    }

    lastScrollTopRef.current = currentTop
  }, [setAutoScrollState])

  const handleControlStripEnter = () => {
    if (settingsRef.current.isClickThrough) {
      void window.electronAPI?.setHudClickThrough?.(false)
    }
  }

  const handleControlStripLeave = () => {
    if (settingsRef.current.isClickThrough && !showControls) {
      void window.electronAPI?.setHudClickThrough?.(true)
    }
  }

  const zincBackground = `rgba(9, 9, 11, ${settings.opacity})`
  const borderAlpha = Math.max(0.12, settings.opacity * 0.24)
  const fontMetrics = resolveFontFamilyCss(settings.fontFamily || 'inter')
  const lineMetrics = resolveLineSpacingMetrics(settings.lineSpacing || 'standard')
  const isHighContrast = Boolean(settings.highContrast)
  const showSpeakers = settings.showSpeakerLabels ?? false
  const showTimes = Boolean(settings.showTimestamps)
  const defaultOriginalColor = settings.languageAColor || '#ffffff'
  const defaultTranslationColor = settings.languageBColor || settings.textColor || '#ffaa00'
  const activeTextColor = defaultTranslationColor
  const recentFocusStartIdx = Math.max(0, lines.length - settings.lineLimit)

  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-hidden rounded-[22px] select-none font-sans"
      style={{
        backgroundColor:
          isWindows && settings.opacity > 0.04
            ? `rgba(11, 11, 14, ${Math.min(0.96, settings.opacity * 1.15).toFixed(2)})`
            : zincBackground,
        backdropFilter: !isWindows && settings.opacity > 0.04 ? 'blur(34px) saturate(185%)' : 'none',
        WebkitBackdropFilter:
          !isWindows && settings.opacity > 0.04 ? 'blur(34px) saturate(185%)' : 'none',
        border: `1px solid rgba(255, 255, 255, ${borderAlpha})`,
        boxShadow:
          settings.opacity > 0.04
            ? 'inset 0 1px 0.5px rgba(255, 255, 255, 0.16), 0 18px 44px -8px rgba(0, 0, 0, 0.62)'
            : 'none'
      }}
    >
      {/* Permanent Compact Top Control Bar (always visible & interactive; never hides or misses hover) */}
      <div
        onMouseEnter={handleControlStripEnter}
        onMouseLeave={handleControlStripLeave}
        className="relative z-30 flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1.5"
      >
        {/* Left Drag Pill (Apply WebkitAppRegion drag strictly to the pill so clicks on actions always respond) */}
        <div
          className="glass-capsule pointer-events-auto flex h-7 items-center space-x-1.5 rounded-full px-2.5 text-[11px] text-white/85"
          style={{
            // @ts-expect-error Electron WebKit draggable window region
            WebkitAppRegion: 'drag'
          }}
        >
          <GripHorizontal className="h-3.5 w-3.5 text-white/45 shrink-0" />
          <DualAiLogoMark className="h-4 w-4 shrink-0" />
          <span className="font-semibold tracking-tight text-white/90 whitespace-nowrap">
            Dual<span className="text-[#38bdf8]">AI</span>
          </span>
          {lines.length > 0 && (
            <span
              className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] tabular-nums text-white/60"
              title={`${lines.length} transcript turns in Mini View history`}
            >
              {lines.length}
            </span>
          )}
          {settings.isClickThrough && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-accent-steel shrink-0"
              title="Click-through active"
            />
          )}
        </div>

        {/* Right Permanent Action Capsule */}
        <div
          className="glass-capsule pointer-events-auto flex h-7 items-center space-x-0.5 rounded-full p-0.5"
          style={{
            // @ts-expect-error Disable drag on interactive controls
            WebkitAppRegion: 'no-drag'
          }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur()
              updateSettings({ isClickThrough: !settings.isClickThrough })
            }}
            title={
              settings.isClickThrough ? t('hud.passThrough') : t('hud.interactive')
            }
            aria-label={t('hud.clickThrough')}
            className={`glass-control-hover flex h-6 items-center space-x-1 rounded-full px-2 text-[10px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
              settings.isClickThrough
                ? 'bg-accent-steel/22 text-accent-steel border border-accent-steel/45'
                : 'text-white/70 hover:text-white'
            }`}
          >
            {settings.isClickThrough ? (
              <Lock className="h-3 w-3 shrink-0" />
            ) : (
              <Unlock className="h-3 w-3 shrink-0" />
            )}
            <span className="hidden sm:inline max-w-[96px] truncate">
              {settings.isClickThrough ? t('hud.passThrough') : t('hud.interactive')}
            </span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur()
              knownLineOrderRef.current = []
              knownLineIdsRef.current.clear()
              setLines([])
              setUnreadCount(0)
              setAutoScrollState(true)
            }}
            title={t('toolbar.clearScreen')}
            aria-label={t('toolbar.clearScreen')}
            className="glass-control-hover flex h-6 w-6 items-center justify-center rounded-full text-white/65 hover:bg-white/[0.14] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>

          <button
            ref={settingsBtnRef}
            type="button"
            onClick={() => setShowControls((prev) => !prev)}
            title={t('hud.settingsTitle')}
            aria-label={t('hud.settingsTitle')}
            aria-expanded={showControls}
            className={`glass-control-hover flex h-6 w-6 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
              showControls ? 'bg-white/[0.18] text-white' : 'text-white/70 hover:text-white'
            }`}
          >
            <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={() => void window.electronAPI?.closeHud?.()}
            title={`${t('toolbar.closeMiniView')} (${formatPlatformShortcut('CommandOrControl+Shift+H')})`}
            aria-label={t('toolbar.closeMiniView')}
            className="glass-control-hover flex h-6 w-6 items-center justify-center rounded-full text-white/60 hover:bg-accent-crimson/25 hover:text-accent-crimson focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.85} />
          </button>
        </div>
      </div>

      {/* Compact Right-Anchored Settings Submenu Popover (Live Preview Remains Visible!) */}
      {showControls && (
        <div
          ref={submenuRef}
          role="dialog"
          aria-label={t('hud.settingsTitle')}
          onMouseEnter={handleControlStripEnter}
          onMouseLeave={handleControlStripLeave}
          className="glass-sheet animate-glass-pop absolute right-3 top-11 z-30 w-[264px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-54px)] overflow-y-auto rounded-[18px] p-3 text-[11px] space-y-2.5"
          style={{
            // @ts-expect-error Disable drag inside submenu
            WebkitAppRegion: 'no-drag'
          }}
        >
          {/* 1. Text Color Swatches + Custom Color Picker */}
          <div className="glass-grouped-card rounded-xl px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium text-white/60 truncate">
                {t('workspace.textColors')}
              </span>
              <label className="flex items-center space-x-1 cursor-pointer font-mono text-[9px] text-white/50 hover:text-white">
                <span>{activeTextColor}</span>
                <input
                  type="color"
                  value={activeTextColor}
                  onChange={(e) => updateSettings({ textColor: e.target.value })}
                  aria-label="Custom Mini View text color"
                  className="h-3.5 w-3.5 cursor-pointer rounded-full border-0 bg-transparent p-0"
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-1">
              {CONVERSATION_COLOR_PRESETS.map((preset) => {
                const selected = activeTextColor.toLowerCase() === preset.hex.toLowerCase()
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => updateSettings({ textColor: preset.hex })}
                    title={preset.label}
                    aria-label={`Text color ${preset.label}`}
                    aria-pressed={selected}
                    className={`h-4 w-4 rounded-full transition-transform duration-150 hover:scale-110 ${
                      selected
                        ? 'ring-2 ring-white ring-offset-1 ring-offset-[#16161b]'
                        : 'ring-1 ring-white/20'
                    }`}
                    style={{ backgroundColor: preset.hex }}
                  />
                )
              })}
            </div>
          </div>

          {/* 2. Compact Opacity & Font Size Sliders */}
          <div className="glass-grouped-card rounded-xl px-2.5 py-2 space-y-2">
            <div className="space-y-1">
              <div className="flex justify-between gap-2 text-[10px]">
                <span className="text-white/60 truncate">{t('hud.glassOpacity')}</span>
                <span className="font-mono tabular-nums text-white shrink-0">
                  {Math.round(settings.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={settings.opacity}
                onChange={(e) => updateSettings({ opacity: parseFloat(e.target.value) })}
                aria-label={t('hud.glassOpacity')}
                className="apple-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between gap-2 text-[10px]">
                <span className="text-white/60 truncate">{t('workspace.textSize')}</span>
                <span className="font-mono tabular-nums text-white shrink-0">
                  {settings.fontSizePx}px
                </span>
              </div>
              <input
                type="range"
                min="14"
                max="48"
                step="1"
                value={settings.fontSizePx}
                onChange={(e) => updateSettings({ fontSizePx: parseInt(e.target.value, 10) })}
                aria-label={t('workspace.textSize')}
                className="apple-slider w-full"
              />
            </div>
          </div>

          {/* 3. Compact Focus Lines & Spacing Pills */}
          <div className="glass-grouped-card rounded-xl px-2.5 py-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-white/60 truncate">{t('hud.focusLines')}</span>
              <div className="flex items-center space-x-0.5 rounded-full bg-white/[0.07] p-0.5 shrink-0">
                {([2, 4, 6] as const).map((limit) => (
                  <button
                    key={limit}
                    type="button"
                    onClick={() => updateSettings({ lineLimit: limit })}
                    aria-label={`${t('hud.focusLines')} ${limit}`}
                    aria-pressed={settings.lineLimit === limit}
                    className={`h-5 w-6 rounded-full text-[10px] font-medium transition ${
                      settings.lineLimit === limit
                        ? 'bg-white text-zinc-950 font-semibold'
                        : 'text-white/55 hover:text-white'
                    }`}
                  >
                    {limit}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="min-w-0 text-[10px] text-white/60 truncate">
                {t('hud.spacing')}
              </span>
              <div className="flex min-w-0 max-w-full items-center space-x-0.5 rounded-full bg-white/[0.07] p-0.5">
                {(['compact', 'standard', 'relaxed'] as WorkspaceLineSpacing[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateSettings({ lineSpacing: key })}
                    aria-label={t(SPACING_KEY_MAP[key])}
                    aria-pressed={(settings.lineSpacing || 'standard') === key}
                    className={`h-5 max-w-[54px] truncate rounded-full px-1.5 text-[10px] font-medium transition ${
                      (settings.lineSpacing || 'standard') === key
                        ? 'bg-white/[0.2] text-white'
                        : 'text-white/55 hover:text-white'
                    }`}
                  >
                    {t(SPACING_KEY_MAP[key])}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 4. Compact Font Chips */}
          <div className="grid grid-cols-4 gap-1">
            {WORKSPACE_FONT_OPTIONS.map((opt) => {
              const active = (settings.fontFamily || 'inter') === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateSettings({ fontFamily: opt.id })}
                  aria-label={`Font ${opt.label}`}
                  aria-pressed={active}
                  style={{ fontFamily: opt.cssStack }}
                  className={`glass-control-hover rounded-lg border py-1 text-center text-[10px] font-medium ${
                    active
                      ? 'border-accent-steel/55 bg-accent-steel/22 text-white'
                      : 'border-white/[0.08] bg-white/[0.04] text-white/60 hover:text-white'
                  }`}
                >
                  {SHORT_FONT_LABELS[opt.id] || opt.label}
                </button>
              )
            })}
          </div>

          {/* 5. Compact Switches */}
          <div className="glass-grouped-card rounded-xl divide-y divide-white/[0.06] px-2.5">
            <div className="flex items-center justify-between gap-2 py-1.5">
              <span className="text-[10px] text-white/80 truncate">{t('hud.clickThrough')}</span>
              <AppleSwitch
                checked={settings.isClickThrough}
                onChange={(next) => updateSettings({ isClickThrough: next })}
                ariaLabel={t('hud.clickThrough')}
              />
            </div>
            <div className="flex items-center justify-between gap-2 py-1.5">
              <span className="text-[10px] text-white/80 truncate">{t('hud.speakerTags')}</span>
              <AppleSwitch
                checked={showSpeakers}
                onChange={(next) => updateSettings({ showSpeakerLabels: next })}
                ariaLabel={t('hud.speakerTags')}
              />
            </div>
            <div className="flex items-center justify-between gap-2 py-1.5">
              <span className="text-[10px] text-white/80 truncate">{t('hud.timestamps')}</span>
              <AppleSwitch
                checked={showTimes}
                onChange={(next) => updateSettings({ showTimestamps: next })}
                ariaLabel={t('hud.timestamps')}
              />
            </div>
          </div>
        </div>
      )}

      {/* Full-History Scrollable Compact Stacked Reading Canvas (Original above, Translation below) */}
      <div
        ref={scrollRef}
        role="log"
        aria-label="Mini View translation history"
        aria-live="polite"
        onWheel={handleWheel}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto [overflow-anchor:none] px-4 sm:px-6 pt-1.5 pb-5"
        style={{
          // @ts-expect-error Keep scroll canvas interactive for wheel, trackpad, and scrollbar dragging
          WebkitAppRegion: 'no-drag',
          fontFamily: fontMetrics.fontFamily,
          letterSpacing: fontMetrics.letterSpacing,
          fontSize: `${settings.fontSizePx}px`,
          lineHeight: lineMetrics.lineHeight
        }}
      >
        {lines.length === 0 ? (
          <div className="flex min-h-full flex-col items-center justify-center text-center px-3 py-2">
            <div className="my-auto flex flex-col items-center">
              <div className="glass-capsule-subtle mb-2 flex h-8 w-8 items-center justify-center rounded-2xl">
                <PictureInPicture2 className="h-4 w-4 text-accent-steel" strokeWidth={1.75} />
              </div>
              <p
                className="font-medium tracking-tight"
                style={{
                  color: defaultOriginalColor,
                  fontSize: `${Math.min(22, Math.max(13, settings.fontSizePx))}px`
                }}
              >
                {t('hud.readyTitle')}
              </p>
              <p className="mt-1 text-xs text-white/45 max-w-[280px] leading-snug">
                {t('hud.readyDesc')}
              </p>
            </div>
          </div>
        ) : (
          <div ref={feedContentRef} className="space-y-2.5">
            {lines.map((line, index) => {
              const isNewest = index === lines.length - 1
              const isInFocusWindow = index >= recentFocusStartIdx
              const formattedTime = new Date(line.timestampMs).toLocaleTimeString([], {
                hour12: false,
                hour: '2-digit',
                minute: '2-digit'
              })
              const rowOriginalColor = line.originalColor || defaultOriginalColor
              const rowTranslationColor = line.translationColor || defaultTranslationColor

              // When user scrolls up to inspect history, render ALL rows at full crisp readability.
              // When pinned to live bottom, subtly emphasize the newest `lineLimit` focus turns.
              const rowOpacity = !isAutoScrollActive
                ? 0.96
                : isHighContrast
                  ? isNewest
                    ? 1
                    : isInFocusWindow
                      ? 0.92
                      : 0.78
                  : isNewest
                    ? 1
                    : isInFocusWindow
                      ? 0.86
                      : 0.68

              return (
                <div
                  key={line.id}
                  className="animate-utterance border-b border-white/[0.06] pb-2 last:border-b-0 [content-visibility:auto] [contain-intrinsic-size:auto_72px]"
                >
                  {/* Separate inner opacity wrapper so `.animate-utterance` forwards fill never overrides Focus Lines dimming */}
                  <div
                    className="space-y-0.5 transition-opacity duration-200"
                    style={{ opacity: rowOpacity }}
                  >
                    {line.sourceText && (
                      <div
                        className={
                          isHighContrast
                            ? 'font-medium tracking-tight'
                            : 'font-normal tracking-tight'
                        }
                        style={{
                          color: rowOriginalColor,
                          textShadow: '0 1px 4px rgba(0, 0, 0, 0.78)'
                        }}
                      >
                        {showSpeakers && (
                          <span className="mr-2 rounded-full bg-white/[0.1] border border-white/[0.12] px-2 py-0.5 align-middle text-[10px] font-medium text-accent-steel">
                            {line.speakerLabel}
                          </span>
                        )}
                        {showTimes && (
                          <span className="mr-2 align-middle font-mono text-[10px] tabular-nums text-white/45">
                            {formattedTime}
                          </span>
                        )}
                        <span>{highlightCriticalEntities(line.sourceText)}</span>
                        {line.isInterim && !line.translatedText && (
                          <span className="ml-1.5 inline-block h-[0.75em] w-1.5 rounded-full align-middle bg-accent-steel animate-pulse" />
                        )}
                      </div>
                    )}

                    {line.translatedText ? (
                      <div
                        className={
                          isHighContrast
                            ? 'font-semibold tracking-tight'
                            : 'font-medium tracking-tight'
                        }
                        style={{
                          color: rowTranslationColor,
                          textShadow: '0 1px 4px rgba(0, 0, 0, 0.78)'
                        }}
                      >
                        {highlightCriticalEntities(line.translatedText)}
                      </div>
                    ) : line.isInterim ? (
                      <div className="text-[0.82em] italic text-white/35">
                        {t('status.listening')}...
                      </div>
                    ) : (
                      <div className="text-[0.82em] italic text-white/30">
                        {t('workspace.translationUnavailable')}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Floating Liquid Glass "Jump to latest" Pill when browsing Mini View history */}
      {!isAutoScrollActive && lines.length > 0 && (
        <div
          className="animate-glass-pop-up absolute bottom-3 left-1/2 -translate-x-1/2 z-30"
          style={{
            // @ts-expect-error Interactive floating pill
            WebkitAppRegion: 'no-drag'
          }}
        >
          <button
            type="button"
            onClick={scrollToLatest}
            onMouseEnter={handleControlStripEnter}
            onMouseLeave={handleControlStripLeave}
            aria-label={t('workspace.jumpToLatest')}
            className="glass-capsule glass-control-hover flex items-center space-x-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium text-white shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
          >
            <ArrowDownCircle className="h-3.5 w-3.5 text-accent-steel shrink-0" />
            <span className="whitespace-nowrap">
              {unreadCount > 0
                ? t('workspace.jumpToLatestNew', { count: unreadCount })
                : t('workspace.jumpToLatest')}
            </span>
          </button>
        </div>
      )}
    </div>
  )
}
