import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  PictureInPicture2,
  Settings,
  MousePointerClick,
  StickyNote
} from 'lucide-react'
import { useSession } from '../../context/SessionContext'
import { useI18n, UiMessageKey } from '../../i18n'
import { SystemPipelineState } from '../../../../types/settings'
import { LanguageSelector } from '../SubHeader/LanguageSelector'
import { WorkspaceLayoutPopover } from '../SubHeader/WorkspaceLayoutPopover'
import { TextPersonalizationPopover } from '../SubHeader/TextPersonalizationPopover'
import { AudioSourcePopover } from './AudioSourcePopover'
import { ModeTopicPopover } from './ModeTopicPopover'
import { QuotaGauge } from './QuotaGauge'
import { AcousticPulse } from '../UI/AcousticPulse'
import { AppleSwitch } from '../UI/AppleSwitch'
import { DualAiLogoMark } from '../UI/DualAiLogoMark'
import { GlassTooltip } from '../UI/GlassTooltip'
import { isMac, isWindows } from '../../utils/platform'

/**
 * DUALAI — Unified Apple macOS Tahoe Liquid Glass Top Command Bar
 * Clean top navigation bar with live status on the left, unified language pair in the center,
 * and single-purpose tool capsules on the right (while Start/Stop & Mute sit cleanly in the dedicated bottom dock).
 */
const PIPELINE_STATUS_KEYS: Record<SystemPipelineState, UiMessageKey> = {
  idle: 'status.idle',
  initializing: 'status.initializing',
  listening: 'status.listening',
  transcribing: 'status.transcribing',
  translating: 'status.translating',
  muted: 'status.muted',
  reconnecting: 'status.reconnecting',
  error: 'status.error'
}

export const Header: React.FC = () => {
  const { t } = useI18n()
  const {
    isAudioActive,
    isSystemAudioMuted,
    pipelineState,
    endToEndLatencyMs,
    sourceLang,
    setSourceLang,
    targetLang,
    setTargetLang,
    swapLanguages,
    openSettingsModal,
    isHudOpen,
    hudSettings,
    toggleHud,
    updateHudSettings,
    isStickyNoteOpen,
    hasStickyNoteContent,
    toggleStickyNote
  } = useSession()

  const toolbarRef = useRef<HTMLElement>(null)
  const hudPopoverRef = useRef<HTMLDivElement>(null)
  const [swapRotation, setSwapRotation] = useState(0)
  const [showHudPopover, setShowHudPopover] = useState(false)
  const isWin = isWindows

  useEffect(() => {
    if (!showHudPopover) return
    const handleOutside = (e: MouseEvent) => {
      if (hudPopoverRef.current && !hudPopoverRef.current.contains(e.target as Node)) {
        setShowHudPopover(false)
      }
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowHudPopover(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [showHudPopover])

  const handleSwapClick = (): void => {
    setSwapRotation((prev) => prev + 180)
    swapLanguages()
  }

  const handleToolbarKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!toolbarRef.current) return
    const buttons = Array.from(
      toolbarRef.current.querySelectorAll<HTMLButtonElement>(
        'button[data-toolbar-item="true"]:not(:disabled)'
      )
    )
    if (buttons.length === 0) return

    const currentIdx = buttons.findIndex((btn) => btn === document.activeElement)
    if (currentIdx === -1) return

    if (e.key === 'ArrowRight') {
      e.preventDefault()
      buttons[(currentIdx + 1) % buttons.length].focus()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      buttons[(currentIdx - 1 + buttons.length) % buttons.length].focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      buttons[0].focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      buttons[buttons.length - 1].focus()
    }
  }

  const isLivePulsing =
    isAudioActive &&
    !isSystemAudioMuted &&
    (pipelineState.state === 'listening' ||
      pipelineState.state === 'transcribing' ||
      pipelineState.state === 'translating')
  const localizedStatusLabel = t(PIPELINE_STATUS_KEYS[pipelineState.state])

  return (
    <header
      ref={toolbarRef}
      role="toolbar"
      aria-label="Master Session Command Bar"
      onKeyDown={handleToolbarKeyDown}
      className={`app-drag-region relative z-40 h-[54px] w-full shrink-0 items-center gap-1.5 px-3 border-b border-white/[0.06] bg-white/[0.02] backdrop-blur-2xl select-none ${
        isWin
          ? 'flex justify-between min-[1080px]:grid min-[1080px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'
          : 'flex justify-between min-[600px]:grid min-[600px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'
      }`}
    >
      {/* LEFT CLUSTER: Traffic-Light Reserve (macOS), Calm Identity, Quick Notes & Live Status */}
      <div
        className={`app-no-drag flex items-center gap-1.5 min-w-0 justify-self-start ${
          isMac ? 'pl-[64px]' : ''
        }`}
      >
        <div className="hidden xl:inline-flex items-center space-x-1.5 shrink-0 pr-0.5">
          <DualAiLogoMark className="h-5 w-5 shrink-0" />
          <span className="text-[13px] font-semibold tracking-tight text-white/90">
            Dual<span className="text-[#38bdf8]">AI</span>
          </span>
        </div>

        {/* Compact Top-Left Interpreter Sticky Note Toggle */}
        <div className="flex items-center shrink-0" data-tour-id="quick-notes">
          <GlassTooltip
            label={t('header.quickNotes')}
            description={t('notes.savedLocally')}
            shortcut="Cmd+B"
            align="left"
          >
            <button
              type="button"
              data-toolbar-item="true"
              onClick={toggleStickyNote}
              aria-pressed={isStickyNoteOpen}
              aria-label={t('header.quickNotes')}
              className={`glass-control-hover relative flex h-7 items-center space-x-1.5 rounded-full px-2 text-[11px] font-medium focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-amber/60 ${
                isStickyNoteOpen
                  ? 'bg-accent-amber/15 text-accent-amber border border-accent-amber/35'
                  : hasStickyNoteContent
                    ? 'bg-white/[0.06] text-white/85 border border-white/[0.1] hover:text-white'
                    : 'text-white/60 border border-transparent hover:text-white'
              }`}
            >
              <StickyNote className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="hidden 2xl:inline max-w-[72px] truncate">{t('header.notes')}</span>
              {hasStickyNoteContent && !isStickyNoteOpen && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-accent-amber"
                />
              )}
            </button>
          </GlassTooltip>
        </div>

        {/* Plain-English Live Status Indicator (dot-only in narrow viewports so center stays unobstructed) */}
        <div
          role="status"
          aria-live="polite"
          title={`${localizedStatusLabel} | ${endToEndLatencyMs > 0 ? `${endToEndLatencyMs}ms` : '--'}`}
          className={`flex items-center space-x-1.5 rounded-full py-1 text-[11px] font-medium transition-all duration-200 min-w-0 ${
            isAudioActive
              ? 'bg-white/[0.07] border border-white/[0.1] px-2 min-[820px]:px-2.5 text-white/90'
              : 'px-1.5 min-[820px]:px-2 text-white/45'
          }`}
        >
          <AcousticPulse active={isLivePulsing} tone={pipelineState.accentToken} />
          <span className="hidden min-[820px]:inline truncate max-w-[88px] lg:max-w-[96px]">
            {localizedStatusLabel}
          </span>
        </div>
      </div>

      {/* CAPSULE 2 (TRUE GEOMETRIC WINDOW CENTER): Unified Language Pair Capsule aligned with 50/50 split axis */}
      <div
        className="app-no-drag flex items-center justify-center justify-self-center shrink-0"
        data-tour-id="languages"
      >
        <div className="glass-capsule flex h-9 items-center space-x-0.5 rounded-full px-1 shrink-0">
          <LanguageSelector
            label={t('language.source')}
            selectedCode={sourceLang}
            onSelectLanguage={setSourceLang}
          />

          <GlassTooltip label={t('language.swap')} shortcut="Cmd+Shift+S">
            <button
              type="button"
              data-toolbar-item="true"
              onClick={handleSwapClick}
              aria-label={t('language.swap')}
              className="glass-control-hover flex h-7 w-7 items-center justify-center rounded-full text-white/60 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
            >
              <ArrowRightLeft
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{
                  transform: `rotate(${swapRotation}deg)`,
                  transition: 'transform 340ms var(--ease-apple-bounce)'
                }}
              />
            </button>
          </GlassTooltip>

          <LanguageSelector
            label={t('language.target')}
            selectedCode={targetLang}
            onSelectLanguage={setTargetLang}
          />
        </div>
      </div>

      {/* CAPSULE 3 & 4 (RIGHT): Single-Purpose Tools + Account & Settings (+ Windows native overlay reserve) */}
      <div
        className={`app-no-drag flex items-center space-x-1 sm:space-x-1.5 justify-self-end shrink-0 ${
          isWin ? 'pr-[132px]' : ''
        }`}
      >
        {/* Capsule 3: 1 Clear Job per Button */}
        <div className="glass-capsule flex h-9 items-center space-x-0.5 rounded-full p-1 shrink-0">
          {/* 1. Audio Source */}
          <AudioSourcePopover />

          {/* 2. Mode & Topic */}
          <ModeTopicPopover />

          <span className="hidden md:block h-3.5 w-px bg-white/[0.1]" />

          {/* 3. Reading Layout & 4. Text & Colors */}
          <div className="hidden md:flex items-center space-x-0.5">
            <WorkspaceLayoutPopover />
            <TextPersonalizationPopover />
          </div>

          <span className="h-3.5 w-px bg-white/[0.1]" />

          {/* 5. Unified Mini View Floating Overlay Control */}
          <div ref={hudPopoverRef} className="relative flex items-center" data-tour-id="teleprompter">
            <GlassTooltip
              label={t('hud.settingsTitle')}
              description={t('settings.floatingTeleprompter')}
              shortcut="Cmd+Shift+H"
              align="right"
              disabled={showHudPopover}
            >
              <button
                type="button"
                data-toolbar-item="true"
                onClick={() => setShowHudPopover((prev) => !prev)}
                aria-expanded={showHudPopover}
                aria-haspopup="dialog"
                aria-label={t('hud.settingsTitle')}
                className={`glass-control-hover relative flex h-7 items-center space-x-1.5 rounded-full px-2 text-[11px] font-medium focus:outline-none focus-visible:ring-1 focus-visible:ring-white/30 ${
                  isHudOpen
                    ? 'bg-accent-emerald/20 text-accent-emerald border border-accent-emerald/40'
                    : showHudPopover
                      ? 'bg-white/[0.15] text-white'
                      : 'text-white/75 hover:text-white'
                }`}
              >
                <PictureInPicture2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                {isHudOpen && (
                  <span className="h-1.5 w-1.5 rounded-full bg-accent-emerald animate-pulse" />
                )}
              </button>
            </GlassTooltip>

            {showHudPopover && (
              <div
                role="dialog"
                aria-label={t('hud.settingsTitle')}
                className="glass-sheet animate-glass-pop absolute right-0 top-10 z-50 w-72 rounded-[22px] p-4 space-y-3.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-white truncate">
                      {t('toolbar.miniView')}
                    </div>
                    <div className="text-[10px] text-white/45 truncate">
                      {t('settings.floatingTeleprompter')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleHud()}
                    className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                      isHudOpen
                        ? 'bg-accent-crimson/20 text-accent-crimson border border-accent-crimson/40 hover:bg-accent-crimson/30'
                        : 'glass-cta-start'
                    }`}
                  >
                    {isHudOpen ? t('common.close') : t('common.open')}
                  </button>
                </div>

                <div className="glass-grouped-card rounded-2xl p-3 space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="text-white/70 truncate">{t('hud.glassOpacity')}</span>
                      <span className="font-mono tabular-nums text-white shrink-0">
                        {Math.round(hudSettings.opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={hudSettings.opacity}
                      onChange={(e) => updateHudSettings({ opacity: parseFloat(e.target.value) })}
                      aria-label={t('hud.glassOpacity')}
                      className="apple-slider w-full"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="text-white/70 truncate">{t('workspace.textSize')}</span>
                      <span className="font-mono tabular-nums text-white shrink-0">
                        {hudSettings.fontSizePx}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min="14"
                      max="48"
                      step="1"
                      value={hudSettings.fontSizePx}
                      onChange={(e) =>
                        updateHudSettings({ fontSizePx: parseInt(e.target.value, 10) })
                      }
                      aria-label={t('workspace.textSize')}
                      className="apple-slider w-full"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px] text-white/70 truncate">
                      {t('hud.visibleLines')}
                    </span>
                    <div className="flex items-center space-x-1 rounded-full bg-white/[0.06] p-0.5 shrink-0">
                      {([2, 4, 6] as const).map((limit) => (
                        <button
                          key={limit}
                          type="button"
                          onClick={() => updateHudSettings({ lineLimit: limit })}
                          className={`h-6 w-7 rounded-full text-[11px] font-medium transition ${
                            hudSettings.lineLimit === limit
                              ? 'bg-white/[0.18] text-white shadow-sm'
                              : 'text-white/50 hover:text-white'
                          }`}
                        >
                          {limit}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="glass-grouped-card flex items-center justify-between gap-2 rounded-2xl px-3 py-2.5">
                  <div className="flex items-center space-x-2 min-w-0">
                    <MousePointerClick
                      className="h-3.5 w-3.5 shrink-0 text-white/60"
                      strokeWidth={1.75}
                    />
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-white/85 truncate">
                        {t('hud.clickThrough')}
                      </div>
                      <div className="text-[10px] text-white/40 truncate">
                        {hudSettings.isClickThrough ? t('hud.passThrough') : t('hud.interactive')}
                      </div>
                    </div>
                  </div>
                  <AppleSwitch
                    checked={hudSettings.isClickThrough}
                    onChange={(next) => updateHudSettings({ isClickThrough: next })}
                    ariaLabel={t('hud.clickThrough')}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Capsule 4: Account Avatar & Settings */}
        <div className="glass-capsule flex h-9 items-center space-x-0.5 rounded-full p-1">
          <QuotaGauge />

          <div data-tour-id="settings" className="inline-flex">
            <GlassTooltip
              label={t('header.settings')}
              description={t('header.settingsDesc')}
              shortcut="Cmd+,"
              align="right"
            >
              <button
                type="button"
                data-toolbar-item="true"
                onClick={openSettingsModal}
                aria-label={t('header.settings')}
                className="glass-control-hover flex h-7 w-7 items-center justify-center rounded-full text-white/70 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
              >
                <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </GlassTooltip>
          </div>
        </div>
      </div>
    </header>
  )
}
