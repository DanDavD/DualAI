/**
 * DUALAI - Consumer-Friendly macOS System Settings Modal
 * Clean, plain-English settings organized strictly around everyday user experience:
 *  - Audio: Call Audio Source, Speakers, Hold Mute Info & Audio Output Check
 *  - Reading & HUD: Layout style, Font family & size, Line spacing, Teleprompter controls
 *  - Shortcuts: Everyday keyboard shortcuts with one-click rebind
 *  - Privacy & Account: Plain-English privacy guarantees (ZDR / HIPAA / GDPR) & Account link
 * Zero developer jargon, zero API key confusion, zero CSV/JSON export clutter.
 */

import React, { useState, useEffect, useMemo } from 'react'
import {
  X,
  Volume2,
  Type,
  Keyboard,
  ShieldCheck,
  RotateCcw,
  Columns2,
  Rows2,
  ArrowDownToLine,
  ArrowUpToLine,
  MousePointerClick,
  ArrowRight,
  ArrowRightLeft,
  Sparkles,
  Check,
  Globe,
  Search
} from 'lucide-react'
import { useSession } from '../../context/SessionContext'
import { useI18n, UiMessageKey } from '../../i18n'
import {
  ShortcutActionId,
  WorkspaceLineSpacing,
  WorkspaceParagraphOrder,
  WorkspaceViewMode
} from '../../../../types/settings'
import { DomainId, DOMAIN_PRESETS } from '../../../../types/domain'
import { SUPPORTED_LANGUAGES, SupportedLanguage } from '../../../../types/language'
import { OperatingMode } from '../../../../types/audio'
import {
  LINE_SPACING_METRICS,
  MAX_WORKSPACE_FONT_SIZE_PX,
  MIN_WORKSPACE_FONT_SIZE_PX,
  PARAGRAPH_ORDER_OPTIONS,
  VIEW_MODE_OPTIONS,
  WORKSPACE_FONT_OPTIONS
} from '../../utils/typographyPreferences'
import { AppleSwitch } from '../UI/AppleSwitch'
import { GlassSegmentedControl } from '../UI/GlassSegmentedControl'
import { formatPlatformShortcut } from '../../utils/platform'

type SettingsTabId = 'audio' | 'interpretation' | 'reading' | 'shortcuts' | 'language' | 'privacy'

const DOMAIN_KEYS: Record<
  DomainId,
  { label: UiMessageKey; desc: UiMessageKey; category: UiMessageKey }
> = {
  general: {
    label: 'domain.generalLabel',
    desc: 'domain.generalDesc',
    category: 'domain.standard'
  },
  medical: {
    label: 'domain.medicalLabel',
    desc: 'domain.medicalDesc',
    category: 'domain.specialized'
  },
  legal: {
    label: 'domain.legalLabel',
    desc: 'domain.legalDesc',
    category: 'domain.specialized'
  },
  technical: {
    label: 'domain.technicalLabel',
    desc: 'domain.technicalDesc',
    category: 'domain.specialized'
  },
  business: {
    label: 'domain.businessLabel',
    desc: 'domain.businessDesc',
    category: 'domain.specialized'
  }
}

const VIEW_MODE_KEYS: Record<WorkspaceViewMode, { short: UiMessageKey; desc: UiMessageKey }> = {
  dual: { short: 'workspace.dualLabel', desc: 'workspace.dualDesc' },
  stacked: { short: 'workspace.stackedLabel', desc: 'workspace.stackedDesc' }
}

const ORDER_KEYS: Record<WorkspaceParagraphOrder, UiMessageKey> = {
  newest_bottom: 'workspace.newestBottom',
  newest_top: 'workspace.newestTop'
}

const SPACING_KEYS: Record<WorkspaceLineSpacing, UiMessageKey> = {
  compact: 'workspace.spacingCompact',
  standard: 'workspace.spacingStandard',
  relaxed: 'workspace.spacingRelaxed'
}

interface EnumeratedDevice {
  deviceId: string
  label: string
  kind: 'audioinput' | 'audiooutput'
}

const VIEW_ICONS: Record<
  WorkspaceViewMode,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  dual: Columns2,
  stacked: Rows2
}

const ORDER_ICONS: Record<
  WorkspaceParagraphOrder,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  newest_bottom: ArrowDownToLine,
  newest_top: ArrowUpToLine
}

const VIRTUAL_LOOPBACK_REGEX =
  /blackhole|loopback|vb-cable|cable output|soundflower|stereo mix|voicemeeter|virtual/i

export const SettingsModal: React.FC = () => {
  const { t, uiLanguage, setUiLanguage, isLoadingLocale } = useI18n()
  const {
    isSettingsModalOpen,
    closeSettingsModal,
    gainChannelB,
    selectedLoopbackDeviceId,
    selectedOutputDeviceId,
    setSelectedLoopbackDeviceId,
    setSelectedOutputDeviceId,
    playHardwareCalibrationTone,
    workspaceDisplaySettings,
    updateWorkspaceDisplaySettings,
    resetWorkspaceDisplaySettings,
    hudSettings,
    updateHudSettings,
    shortcutBindings,
    updateShortcutBinding,
    resetShortcutBindings,
    accountQuota,
    quotaRemainingHours,
    isAuthHydrating,
    authDisplayHint,
    authSession,
    isGatewayAuthenticated,
    openAccountModal,
    domainId,
    setDomainId,
    operatingMode,
    setOperatingMode,
    settingsInitialTab,
    startProductTour
  } = useSession()

  const [activeTab, setActiveTab] = useState<SettingsTabId>(settingsInitialTab || 'audio')
  const [devices, setDevices] = useState<EnumeratedDevice[]>([])
  const [recordingActionId, setRecordingActionId] = useState<ShortcutActionId | null>(null)
  const [shortcutFeedback, setShortcutFeedback] = useState<string | null>(null)
  const [uiLangSearch, setUiLangSearch] = useState<string>('')
  const [focusedLangIdx, setFocusedLangIdx] = useState<number>(0)

  useEffect(() => {
    if (!isSettingsModalOpen) {
      setUiLangSearch('')
    }
  }, [isSettingsModalOpen])

  const currentUiLanguageMeta = useMemo<SupportedLanguage>(
    () => SUPPORTED_LANGUAGES.find((lang) => lang.code === uiLanguage) || SUPPORTED_LANGUAGES[0],
    [uiLanguage]
  )

  const filteredUiLanguages = useMemo<SupportedLanguage[]>(() => {
    const q = uiLangSearch.trim().toLowerCase()
    if (!q) return SUPPORTED_LANGUAGES
    return SUPPORTED_LANGUAGES.filter(
      (lang) =>
        lang.code.toLowerCase().includes(q) ||
        lang.displayName.toLowerCase().includes(q) ||
        lang.nativeName.toLowerCase().includes(q) ||
        lang.isoName.toLowerCase().includes(q)
    )
  }, [uiLangSearch])

  useEffect(() => {
    const selectedIdx = filteredUiLanguages.findIndex((lang) => lang.code === uiLanguage)
    setFocusedLangIdx(selectedIdx >= 0 ? selectedIdx : 0)
  }, [filteredUiLanguages, uiLanguage])

  useEffect(() => {
    if (isSettingsModalOpen && settingsInitialTab) {
      setActiveTab(settingsInitialTab)
    }
  }, [isSettingsModalOpen, settingsInitialTab])

  useEffect(() => {
    if (!isSettingsModalOpen) return
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return

    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const filtered: EnumeratedDevice[] = list
          .filter((d) => d.kind === 'audioinput' || d.kind === 'audiooutput')
          .map((d, idx) => ({
            deviceId: d.deviceId || `dev-${idx}`,
            label:
              d.label ||
              (d.kind === 'audioinput' ? `Audio Input ${idx + 1}` : `Speaker ${idx + 1}`),
            kind: d.kind as 'audioinput' | 'audiooutput'
          }))
        setDevices(filtered)

        // Auto-sanitize stale localStorage loopback device IDs that are not valid virtual loopbacks
        if (selectedLoopbackDeviceId !== 'system_loopback') {
          const validVirtualLoopbacks = filtered.filter(
            (d) => d.kind === 'audioinput' && VIRTUAL_LOOPBACK_REGEX.test(d.label)
          )
          if (!validVirtualLoopbacks.some((d) => d.deviceId === selectedLoopbackDeviceId)) {
            setSelectedLoopbackDeviceId('system_loopback')
          }
        }
      })
      .catch(() => setDevices([]))
  }, [isSettingsModalOpen, selectedLoopbackDeviceId, setSelectedLoopbackDeviceId])

  useEffect(() => {
    if (!isSettingsModalOpen) return
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !recordingActionId) {
        closeSettingsModal()
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [isSettingsModalOpen, recordingActionId, closeSettingsModal])

  useEffect(() => {
    if (!recordingActionId) return

    const handleCaptureShortcut = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return

      const parts: string[] = []
      if (e.metaKey || e.ctrlKey) parts.push('CommandOrControl')
      if (e.altKey) parts.push('Alt')
      if (e.shiftKey) parts.push('Shift')

      const normalizedKey =
        e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key
      parts.push(normalizedKey)

      const accelerator = parts.join('+')
      void updateShortcutBinding(recordingActionId, accelerator).then((ok) => {
        const formatted = formatPlatformShortcut(accelerator)
        if (!ok) {
          setShortcutFeedback(`Shortcut "${formatted}" is already in use by another app.`)
        } else {
          setShortcutFeedback(`Shortcut updated to ${formatted}.`)
        }
        setTimeout(() => setShortcutFeedback(null), 3000)
      })
      setRecordingActionId(null)
    }

    window.addEventListener('keydown', handleCaptureShortcut, { capture: true })
    return () => window.removeEventListener('keydown', handleCaptureShortcut, { capture: true })
  }, [recordingActionId, updateShortcutBinding])

  if (!isSettingsModalOpen) return null

  const inputDevices = devices.filter((d) => d.kind === 'audioinput')
  const outputDevices = devices.filter((d) => d.kind === 'audiooutput')

  const tabs: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
    {
      id: 'audio',
      label: t('settings.tabAudio'),
      icon: <Volume2 className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    },
    {
      id: 'interpretation',
      label: t('settings.tabInterpretation'),
      icon: <Sparkles className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    },
    {
      id: 'reading',
      label: t('settings.tabReading'),
      icon: <Type className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    },
    {
      id: 'shortcuts',
      label: t('settings.tabShortcuts'),
      icon: <Keyboard className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    },
    {
      id: 'language',
      label: t('language.appLanguage'),
      icon: <Globe className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    },
    {
      id: 'privacy',
      label: t('settings.tabPrivacy'),
      icon: <ShieldCheck className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    }
  ]

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="animate-glass-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-md p-4 select-none"
    >
      <div className="glass-sheet animate-glass-modal flex h-[600px] max-h-[88vh] w-full max-w-[840px] flex-col overflow-hidden rounded-[26px]">
        {/* Clean macOS Settings Title Bar */}
        <div className="flex h-13 shrink-0 items-center justify-between border-b border-white/[0.07] px-5">
          <h2
            id="settings-modal-title"
            className="text-sm font-semibold tracking-tight text-white truncate"
          >
            {t('header.settings')}
          </h2>
          <button
            type="button"
            onClick={closeSettingsModal}
            aria-label={t('common.close')}
            className="glass-control-hover flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.07] text-white/60 hover:text-white"
            title={t('common.close')}
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* macOS System Settings Split Body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Left Navigation Rail */}
          <nav
            role="tablist"
            aria-orientation="vertical"
            aria-label={t('header.settings')}
            className="w-48 shrink-0 border-r border-white/[0.07] bg-white/[0.02] p-3 space-y-1 text-xs"
          >
            {tabs.map((tab, tabIdx) => {
              const isSelected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  aria-controls={`settings-panel-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      const nextIdx =
                        e.key === 'ArrowDown'
                          ? (tabIdx + 1) % tabs.length
                          : (tabIdx - 1 + tabs.length) % tabs.length
                      setActiveTab(tabs[nextIdx].id)
                      const tabButtons =
                        e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      tabButtons?.[nextIdx]?.focus()
                    } else if (e.key === 'Home') {
                      e.preventDefault()
                      setActiveTab(tabs[0].id)
                      const tabButtons =
                        e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      tabButtons?.[0]?.focus()
                    } else if (e.key === 'End') {
                      e.preventDefault()
                      const lastIdx = tabs.length - 1
                      setActiveTab(tabs[lastIdx].id)
                      const tabButtons =
                        e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      tabButtons?.[lastIdx]?.focus()
                    }
                  }}
                  className={`glass-control-hover flex w-full min-w-0 items-center space-x-2.5 rounded-xl px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
                    isSelected
                      ? 'bg-accent-steel/22 text-white font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                      : 'text-white/65 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <span className={`shrink-0 ${isSelected ? 'text-accent-steel' : 'text-white/45'}`}>
                    {tab.icon}
                  </span>
                  <span className="min-w-0 truncate">{tab.label}</span>
                </button>
              )
            })}
          </nav>

          {/* Right Grouped Settings Viewport */}
          <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-5 text-xs">
            {/* ============================================================
             * TAB 1: AUDIO (Plain-English Everyday Audio Controls)
             * ============================================================ */}
            {activeTab === 'audio' && (
              <div id="settings-panel-audio" role="tabpanel" aria-labelledby="settings-tab-audio" className="space-y-5">
                <div>
                  <h3 className="text-base font-semibold tracking-tight text-white">
                    {t('settings.tabAudio')}
                  </h3>
                  <p className="mt-0.5 text-white/50">{t('settings.audioDesc')}</p>
                </div>

                {/* Devices Grouped Card */}
                <div className="glass-grouped-card rounded-2xl divide-y divide-white/[0.06]">
                  <label className="flex items-center justify-between gap-4 px-4 py-3">
                    <span className="font-medium text-white/85 min-w-0 truncate">
                      {t('audio.sourceTitle')}
                    </span>
                    <select
                      value={selectedLoopbackDeviceId}
                      onChange={(e) => setSelectedLoopbackDeviceId(e.target.value)}
                      className="max-w-[260px] shrink-0 rounded-xl border border-white/[0.1] bg-[#1a1a1f] px-3 py-1.5 text-xs text-white outline-none focus:border-accent-steel"
                    >
                      <option value="system_loopback" className="bg-[#1a1a1f] text-white">
                        {t('audio.autoSystemRecommended')}
                      </option>
                      {inputDevices
                        .filter((d) => VIRTUAL_LOOPBACK_REGEX.test(d.label))
                        .map((d) => (
                          <option
                            key={`lb-${d.deviceId}`}
                            value={d.deviceId}
                            className="bg-[#1a1a1f] text-white"
                          >
                            {d.label}
                          </option>
                        ))}
                    </select>
                  </label>

                  <label className="flex items-center justify-between gap-4 px-4 py-3">
                    <span className="font-medium text-white/85 min-w-0 truncate">
                      {t('settings.speakersHeadphones')}
                    </span>
                    <select
                      value={selectedOutputDeviceId}
                      onChange={(e) => setSelectedOutputDeviceId(e.target.value)}
                      className="max-w-[260px] shrink-0 rounded-xl border border-white/[0.1] bg-[#1a1a1f] px-3 py-1.5 text-xs text-white outline-none focus:border-accent-steel"
                    >
                      <option value="default" className="bg-[#1a1a1f] text-white">
                        {t('audio.systemDefault')}
                      </option>
                      {outputDevices.map((d) => (
                        <option
                          key={d.deviceId}
                          value={d.deviceId}
                          className="bg-[#1a1a1f] text-white"
                        >
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <div className="font-medium text-white/85 truncate">
                        {t('settings.audioOutputCheck')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void playHardwareCalibrationTone(gainChannelB)}
                      aria-label={t('settings.testSound')}
                      className="glass-control-hover flex shrink-0 items-center space-x-1.5 rounded-full border border-white/[0.12] bg-white/[0.08] px-3.5 py-1.5 text-[11px] font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
                    >
                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-accent-steel" />
                      <span>{t('settings.testSound')}</span>
                    </button>
                  </div>
                </div>

                {/* Hold Mute Info */}
                <div className="glass-grouped-card rounded-2xl">
                  <div className="px-4 py-3 text-[11px] leading-relaxed text-white/60">
                    {t('settings.audioDesc')}
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================
             * TAB: INTERPRETATION & DOMAIN PRESETS
             * ============================================================ */}
            {activeTab === 'interpretation' && (
              <div
                id="settings-panel-interpretation"
                role="tabpanel"
                aria-labelledby="settings-tab-interpretation"
                className="space-y-5"
              >
                <div>
                  <h3 className="text-base font-semibold tracking-tight text-white">
                    {t('settings.interpretationTitle')}
                  </h3>
                  <p className="mt-0.5 text-white/50">{t('mode.subtitle')}</p>
                </div>

                {/* Mode & Speed Grouped Card */}
                <div className="glass-grouped-card rounded-2xl divide-y divide-white/[0.06]">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-4 py-3.5">
                    <div className="pr-2 min-w-0">
                      <p className="font-semibold text-white text-xs truncate">
                        {t('settings.interpretationMode')}
                      </p>
                      <p className="text-[11px] text-white/45 leading-normal">
                        {operatingMode === 'conversation'
                          ? t('mode.twoWayFull')
                          : t('mode.oneWayFull')}
                      </p>
                    </div>
                    <div className="shrink-0">
                      <GlassSegmentedControl<OperatingMode>
                        ariaLabel={t('settings.interpretationMode')}
                        value={operatingMode}
                        onChange={setOperatingMode}
                        options={[
                          { id: 'translate', label: t('mode.oneWay'), icon: ArrowRight },
                          { id: 'conversation', label: t('mode.twoWay'), icon: ArrowRightLeft }
                        ]}
                      />
                    </div>
                  </div>
                </div>

                {/* Domain & Vocabulary Presets */}
                <div className="space-y-2">
                  <span className="font-semibold text-white">{t('settings.specializedField')}</span>
                  <div className="grid grid-cols-1 gap-2 pt-1">
                    {(Object.keys(DOMAIN_PRESETS) as DomainId[]).map((dId) => {
                      const keys = DOMAIN_KEYS[dId]
                      const isSelected = domainId === dId
                      return (
                        <button
                          key={dId}
                          type="button"
                          onClick={() => setDomainId(dId)}
                          className={`glass-control-hover flex items-start justify-between rounded-2xl border p-3.5 text-left transition-all ${
                            isSelected
                              ? 'border-accent-steel/60 bg-accent-steel/14 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]'
                              : 'glass-grouped-card text-white/70 hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          <div className="space-y-1 pr-3 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-xs text-white">
                                {t(keys.label)}
                              </span>
                              <span className="rounded-full border border-white/[0.1] bg-white/[0.06] px-2 py-0.5 text-[9px] font-mono text-white/60 uppercase">
                                {t(keys.category)}
                              </span>
                            </div>
                            <p className="text-[11px] leading-relaxed text-white/55">
                              {t(keys.desc)}
                            </p>
                          </div>
                          {isSelected && (
                            <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-steel text-white">
                              <Check className="h-3 w-3" strokeWidth={2.5} />
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================
             * TAB 2: READING & HUD (Pure Reading Comfort Controls)
             * ============================================================ */}
            {activeTab === 'reading' && (
              <div
                id="settings-panel-reading"
                role="tabpanel"
                aria-labelledby="settings-tab-reading"
                className="space-y-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold tracking-tight text-white truncate">
                      {t('settings.readingTitle')}
                    </h3>
                    <p className="mt-0.5 text-white/50 truncate">{t('workspace.layoutTitle')}</p>
                  </div>
                  <button
                    type="button"
                    onClick={resetWorkspaceDisplaySettings}
                    className="glass-control-hover shrink-0 flex items-center space-x-1 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1 text-[11px] text-white/75 hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3 shrink-0" />
                    <span>{t('common.reset')}</span>
                  </button>
                </div>

                {/* Layout Picker */}
                <div className="space-y-2">
                  <span className="text-[11px] font-medium text-white/55">
                    {t('workspace.layoutTitle')}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {VIEW_MODE_OPTIONS.map((opt) => {
                      const Icon = VIEW_ICONS[opt.id]
                      const active = workspaceDisplaySettings.viewMode === opt.id
                      const keys = VIEW_MODE_KEYS[opt.id]
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => updateWorkspaceDisplaySettings({ viewMode: opt.id })}
                          className={`glass-control-hover flex flex-col items-start rounded-2xl border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
                            active
                              ? 'border-accent-steel/55 bg-accent-steel/18 text-white'
                              : 'border-white/[0.07] bg-white/[0.04] text-white/70 hover:text-white'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 mb-2 ${active ? 'text-accent-steel' : 'text-white/50'}`}
                            strokeWidth={1.75}
                          />
                          <span className="text-xs font-semibold leading-tight">
                            {t(keys.short)}
                          </span>
                          <span className="mt-0.5 text-[10px] text-white/45 leading-snug">
                            {t(keys.desc)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Paragraph Flow Direction */}
                <div className="space-y-2">
                  <span className="text-[11px] font-medium text-white/55">
                    {t('workspace.flowSection')}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {PARAGRAPH_ORDER_OPTIONS.map((opt) => {
                      const Icon = ORDER_ICONS[opt.id]
                      const active = workspaceDisplaySettings.paragraphOrder === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => updateWorkspaceDisplaySettings({ paragraphOrder: opt.id })}
                          className={`glass-control-hover flex flex-col items-start rounded-2xl border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
                            active
                              ? 'border-accent-steel/55 bg-accent-steel/18 text-white'
                              : 'border-white/[0.07] bg-white/[0.04] text-white/70 hover:text-white'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 mb-2 ${active ? 'text-accent-steel' : 'text-white/50'}`}
                            strokeWidth={1.75}
                          />
                          <span className="text-xs font-semibold leading-tight">
                            {t(ORDER_KEYS[opt.id])}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Typography Card */}
                <div className="glass-grouped-card rounded-2xl p-4 space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    {WORKSPACE_FONT_OPTIONS.map((opt) => {
                      const active = workspaceDisplaySettings.fontFamily === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateWorkspaceDisplaySettings({ fontFamily: opt.id })}
                          className={`glass-control-hover flex items-center justify-between rounded-xl border px-3 py-2 text-left ${
                            active
                              ? 'border-accent-steel/55 bg-accent-steel/18 text-white'
                              : 'border-white/[0.07] bg-white/[0.04] text-white/70 hover:text-white'
                          }`}
                        >
                          <span
                            className="text-xs font-medium truncate pr-2"
                            style={{ fontFamily: opt.cssStack }}
                          >
                            {opt.label}
                          </span>
                          <span
                            className="text-[10px] text-white/40 shrink-0"
                            style={{ fontFamily: opt.cssStack }}
                          >
                            Aa
                          </span>
                        </button>
                      )
                    })}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="text-white/70 truncate">{t('workspace.textSize')}</span>
                      <span className="font-mono tabular-nums text-white shrink-0">
                        {workspaceDisplaySettings.fontSizePx}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={MIN_WORKSPACE_FONT_SIZE_PX}
                      max={MAX_WORKSPACE_FONT_SIZE_PX}
                      step={1}
                      value={workspaceDisplaySettings.fontSizePx}
                      onChange={(e) =>
                        updateWorkspaceDisplaySettings({ fontSizePx: parseInt(e.target.value, 10) })
                      }
                      aria-label={t('workspace.textSize')}
                      className="apple-slider w-full"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-white/70 truncate">
                      {t('workspace.lineSpacing')}
                    </span>
                    <GlassSegmentedControl<WorkspaceLineSpacing>
                      ariaLabel={t('workspace.lineSpacing')}
                      value={workspaceDisplaySettings.lineSpacing}
                      onChange={(val) => updateWorkspaceDisplaySettings({ lineSpacing: val })}
                      options={(Object.keys(LINE_SPACING_METRICS) as WorkspaceLineSpacing[]).map(
                        (key) => ({ id: key, label: t(SPACING_KEYS[key]) })
                      )}
                    />
                  </div>
                </div>

                {/* Floating Teleprompter Preferences */}
                <div className="glass-grouped-card rounded-2xl p-4 space-y-3.5">
                  <span className="block text-xs font-semibold text-white">
                    {t('settings.floatingTeleprompter')}
                  </span>

                  <div className="space-y-1.5">
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="text-white/70 truncate">{t('settings.bgTransparency')}</span>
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
                      aria-label={t('settings.bgTransparency')}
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

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
                    <div className="flex items-center space-x-2 min-w-0">
                      <MousePointerClick className="h-3.5 w-3.5 shrink-0 text-white/55" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">
                          {t('hud.clickThrough')}
                        </p>
                        <p className="text-[10px] text-white/45 truncate">
                          {hudSettings.isClickThrough ? t('hud.passThrough') : t('hud.interactive')}
                        </p>
                      </div>
                    </div>
                    <AppleSwitch
                      checked={hudSettings.isClickThrough}
                      onChange={(next) => updateHudSettings({ isClickThrough: next })}
                      ariaLabel={t('hud.clickThrough')}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================
             * TAB 3: KEYBOARD SHORTCUTS
             * ============================================================ */}
            {activeTab === 'shortcuts' && (
              <div
                id="settings-panel-shortcuts"
                role="tabpanel"
                aria-labelledby="settings-tab-shortcuts"
                className="space-y-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold tracking-tight text-white truncate">
                      {t('settings.shortcutsTitle')}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => void resetShortcutBindings()}
                    className="glass-control-hover shrink-0 flex items-center space-x-1.5 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1 text-[11px] text-white/75 hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3 shrink-0" />
                    <span>{t('common.resetDefaults')}</span>
                  </button>
                </div>

                {shortcutFeedback && (
                  <div className="rounded-2xl border border-accent-emerald/40 bg-accent-emerald/12 px-4 py-2.5 text-xs text-accent-emerald">
                    {shortcutFeedback}
                  </div>
                )}

                {/* Toggle Bottom-Left Live Shortcut Hints */}
                <div className="glass-grouped-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3">
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">
                      {t('settings.showShortcutHints')}
                    </div>
                  </div>
                  <AppleSwitch
                    checked={workspaceDisplaySettings.showShortcutHints}
                    onChange={(next) =>
                      updateWorkspaceDisplaySettings({ showShortcutHints: next })
                    }
                    ariaLabel={t('settings.showShortcutHints')}
                  />
                </div>

                <div className="glass-grouped-card divide-y divide-white/[0.06] rounded-2xl">
                  {shortcutBindings.map((binding) => {
                    const isRecording = recordingActionId === binding.id
                    return (
                      <div
                        key={binding.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 pr-2">
                          <div className="font-medium text-white truncate">{binding.label}</div>
                          <p className="text-[11px] text-white/45 truncate">
                            {binding.description}
                          </p>
                        </div>

                        <div className="flex items-center space-x-2 shrink-0">
                          <kbd className="rounded-lg border border-white/[0.1] bg-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-white/90">
                            {isRecording
                              ? t('settings.pressKeys')
                              : formatPlatformShortcut(binding.accelerator)}
                          </kbd>
                          <button
                            type="button"
                            onClick={() => setRecordingActionId(isRecording ? null : binding.id)}
                            className={`glass-control-hover rounded-full border px-3 py-1 text-[11px] font-medium ${
                              isRecording
                                ? 'border-accent-amber/55 bg-accent-amber/20 text-accent-amber'
                                : 'border-white/[0.1] bg-white/[0.06] text-white/75 hover:text-white'
                            }`}
                          >
                            {isRecording ? t('common.cancel') : t('common.change')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* ============================================================
             * TAB 4: APP INTERFACE LANGUAGE (60-Language Compact Searchable Grid)
             * ============================================================ */}
            {activeTab === 'language' && (
              <div
                id="settings-panel-language"
                role="tabpanel"
                aria-labelledby="settings-tab-language"
                className="space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold tracking-tight text-white">
                      {t('language.appLanguage')}
                    </h3>
                    <p className="mt-0.5 text-white/50">{t('language.appLanguageDesc')}</p>
                  </div>

                  {/* Active Language Summary Badge */}
                  <div
                    role="status"
                    aria-live="polite"
                    aria-busy={isLoadingLocale ? true : undefined}
                    className="inline-flex max-w-full items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-900/90 px-3 py-1.5 text-[11px]"
                  >
                    <Globe
                      className="h-3.5 w-3.5 shrink-0 text-accent-steel"
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-white truncate">
                      {currentUiLanguageMeta.nativeName}
                    </span>
                    {currentUiLanguageMeta.nativeName.toLowerCase() !==
                      currentUiLanguageMeta.displayName.toLowerCase() && (
                      <span className="text-zinc-400 truncate">
                        ({currentUiLanguageMeta.displayName})
                      </span>
                    )}
                    <span className="shrink-0 rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                      {currentUiLanguageMeta.code}
                    </span>
                  </div>
                </div>

                {/* Compact Search Input */}
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={uiLangSearch}
                    onChange={(e) => setUiLangSearch(e.target.value)}
                    aria-label={t('language.searchPlaceholder', {
                      count: SUPPORTED_LANGUAGES.length
                    })}
                    placeholder={t('language.searchPlaceholder', {
                      count: SUPPORTED_LANGUAGES.length
                    })}
                    className="h-9 w-full rounded-xl border border-zinc-700/80 bg-zinc-900/90 pl-9 pr-8 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-accent-steel focus:ring-1 focus:ring-accent-steel/50 transition-colors"
                  />
                  {uiLangSearch && (
                    <button
                      type="button"
                      onClick={() => setUiLangSearch('')}
                      aria-label={t('common.clear')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70"
                    >
                      <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Scrollable Compact 2-Column 60-Language Grid */}
                <div className="max-h-[340px] overflow-y-auto pr-1">
                  {filteredUiLanguages.length === 0 ? (
                    <div
                      role="status"
                      className="rounded-2xl border border-zinc-800 bg-zinc-900/70 py-10 text-center text-xs text-zinc-400"
                    >
                      {t('language.noResults')}
                    </div>
                  ) : (
                    <div
                      role="listbox"
                      aria-label={t('language.appLanguage')}
                      aria-busy={isLoadingLocale ? true : undefined}
                      className="grid grid-cols-1 sm:grid-cols-2 gap-1.5"
                    >
                      {filteredUiLanguages.map((lang, idx) => {
                        const isSelected = lang.code === uiLanguage
                        const effectiveFocusedIdx = Math.min(
                          focusedLangIdx,
                          filteredUiLanguages.length - 1
                        )
                        const isRovingActive = idx === effectiveFocusedIdx
                        const showDisplayName =
                          lang.nativeName.toLowerCase() !== lang.displayName.toLowerCase()
                        return (
                          <button
                            key={lang.code}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            tabIndex={isRovingActive ? 0 : -1}
                            onFocus={() => setFocusedLangIdx(idx)}
                            onClick={() => {
                              setFocusedLangIdx(idx)
                              setUiLanguage(lang.code)
                            }}
                            onKeyDown={(e) => {
                              const total = filteredUiLanguages.length
                              if (total === 0) return
                              const isTwoCol =
                                typeof window !== 'undefined' &&
                                window.matchMedia('(min-width: 640px)').matches
                              const step = isTwoCol ? 2 : 1
                              let nextIdx: number | null = null

                              if (e.key === 'ArrowRight') {
                                nextIdx = (idx + 1) % total
                              } else if (e.key === 'ArrowLeft') {
                                nextIdx = (idx - 1 + total) % total
                              } else if (e.key === 'ArrowDown') {
                                nextIdx = idx + step < total ? idx + step : idx % step
                              } else if (e.key === 'ArrowUp') {
                                if (idx - step >= 0) {
                                  nextIdx = idx - step
                                } else {
                                  const col = idx % step
                                  const lastRowCol =
                                    Math.floor((total - 1 - col) / step) * step + col
                                  nextIdx = Math.max(0, Math.min(total - 1, lastRowCol))
                                }
                              } else if (e.key === 'Home') {
                                nextIdx = 0
                              } else if (e.key === 'End') {
                                nextIdx = total - 1
                              }

                              if (nextIdx !== null) {
                                e.preventDefault()
                                setFocusedLangIdx(nextIdx)
                                const optionButtons =
                                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                                    '[role="option"]'
                                  )
                                optionButtons?.[nextIdx]?.focus()
                              }
                            }}
                            className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/75 ${
                              isSelected
                                ? 'border-accent-steel/65 bg-zinc-800/95 text-white'
                                : 'border-zinc-800/90 bg-zinc-900/70 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800/75 hover:text-white'
                            }`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <span
                                className={`w-8 shrink-0 rounded-md py-0.5 text-center font-mono text-[10px] uppercase ${
                                  isSelected
                                    ? 'bg-accent-steel/25 text-accent-steel font-semibold'
                                    : 'bg-zinc-800 text-zinc-400'
                                }`}
                              >
                                {lang.code}
                              </span>
                              <div className="min-w-0 flex-1 leading-tight">
                                <div className="truncate text-xs font-medium text-white">
                                  {lang.nativeName}
                                </div>
                                {showDisplayName && (
                                  <div className="mt-0.5 truncate text-[10px] text-zinc-400">
                                    {lang.displayName}
                                  </div>
                                )}
                              </div>
                            </div>
                            {isSelected && (
                              <Check
                                className="h-3.5 w-3.5 shrink-0 text-accent-steel"
                                strokeWidth={2.4}
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================
             * TAB 5: PRIVACY & ACCOUNT
             * ============================================================ */}
            {activeTab === 'privacy' && (
              <div
                id="settings-panel-privacy"
                role="tabpanel"
                aria-labelledby="settings-tab-privacy"
                className="space-y-5"
              >
                <div>
                  <h3 className="text-base font-semibold tracking-tight text-white">
                    {t('settings.privacyTitle')}
                  </h3>
                  <p className="mt-0.5 text-white/50">{t('settings.privacyDesc')}</p>
                </div>

                {/* Clean Account Link Card */}
                {(() => {
                  const displayEmail =
                    authSession?.user?.email ??
                    (isAuthHydrating ? authDisplayHint?.email : undefined)
                  const hasDisplayIdentity =
                    isGatewayAuthenticated || Boolean(isAuthHydrating && authDisplayHint)
                  const isPendingUnknownSession = isAuthHydrating && !hasDisplayIdentity

                  return (
                    <div className="glass-grouped-card flex items-center justify-between gap-3 rounded-2xl p-4">
                      <div
                        className="min-w-0"
                        role={isPendingUnknownSession ? 'status' : undefined}
                        aria-live={isPendingUnknownSession ? 'polite' : undefined}
                        aria-busy={
                          isPendingUnknownSession || (hasDisplayIdentity && !accountQuota)
                            ? true
                            : undefined
                        }
                      >
                        <p
                          className={`text-xs font-semibold truncate ${
                            isPendingUnknownSession ? 'text-zinc-300' : 'text-white'
                          }`}
                        >
                          {hasDisplayIdentity
                            ? displayEmail || t('header.account')
                            : isPendingUnknownSession
                              ? t('status.restoringSession')
                              : t('account.notSignedIn')}
                        </p>
                        <p
                          className={`mt-0.5 text-[11px] truncate ${
                            isPendingUnknownSession ? 'text-zinc-400' : 'text-white/50'
                          }`}
                        >
                          {hasDisplayIdentity
                            ? accountQuota
                              ? t('account.hoursRemaining', {
                                  hours: quotaRemainingHours.toFixed(1)
                                })
                              : t('status.restoringSession')
                            : isPendingUnknownSession
                              ? t('status.restoringSession')
                              : t('header.signInTrialDesc')}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          closeSettingsModal()
                          openAccountModal()
                        }}
                        className={`shrink-0 flex items-center space-x-1.5 rounded-full px-4 py-1.5 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
                          isPendingUnknownSession
                            ? 'border border-zinc-700/80 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700/80 transition-colors'
                            : 'glass-cta-start'
                        }`}
                      >
                        <span>
                          {hasDisplayIdentity
                            ? t('account.managePlan')
                            : isPendingUnknownSession
                              ? t('header.account')
                              : t('header.signIn')}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    </div>
                  )
                })()}

                {/* Reassuring Privacy Guarantee (Preserves Compliance Clauses Cleanly) */}
                <div className="glass-grouped-card rounded-2xl border-accent-emerald/25 p-4 space-y-3">
                  <div className="flex items-center space-x-2">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-accent-emerald" strokeWidth={1.85} />
                    <h4 className="text-xs font-semibold text-white">
                      {t('settings.zdrHeading')}
                    </h4>
                  </div>

                  <p className="leading-relaxed text-white/60">{t('settings.zdrBody')}</p>

                  <ul className="space-y-2 text-[11px] text-white/65">
                    <li>
                      <strong className="text-white/90 font-medium">
                        VOLATILE AUDIO BUFFERS ONLY:
                      </strong>{' '}
                      Audio is processed strictly in temporary memory and never written to disk.
                    </li>
                    <li>
                      <strong className="text-white/90 font-medium">
                        ZERO MODEL TRAINING GUARANTEE:
                      </strong>{' '}
                      Your speech and translations are never stored or reused to train AI models.
                    </li>
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Clean Footer */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-t border-white/[0.07] px-5 text-[11px] text-white/45">
          <button
            type="button"
            onClick={startProductTour}
            className="glass-control-hover flex min-w-0 items-center space-x-1.5 rounded-full border border-white/[0.1] bg-white/[0.05] px-3 py-1 text-[11px] font-medium text-white/75 hover:text-white"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-accent-steel" strokeWidth={1.85} />
            <span className="truncate">{t('settings.replayTour')}</span>
          </button>
          <button
            type="button"
            onClick={closeSettingsModal}
            className="glass-control-hover shrink-0 rounded-full border border-white/[0.12] bg-white/[0.08] px-4 py-1.5 text-xs font-medium text-white"
          >
            {t('common.done')}
          </button>
        </div>
      </div>
    </div>
  )
}
