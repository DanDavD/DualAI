/**
 * DUALAI - Target Translation Row Component (Right Pane / Translation)
 * Renders clean, boxless flowing paragraphs ("what to say") colored strictly by
 * SPOKEN LANGUAGE so all speakers of the same language share identical typography.
 * Streams immediately at full definitive color and weight with zero opacity activation shift.
 */

import React, { useState } from 'react'
import { Copy, Check, BookmarkPlus, AlertTriangle, X } from 'lucide-react'
import { TranslationResult } from '../../../../types/translation'
import {
  DEFAULT_WORKSPACE_DISPLAY_SETTINGS,
  WorkspaceDisplaySettings
} from '../../../../types/settings'
import { highlightCriticalEntities } from '../../utils/entityHighlighter'
import { useI18n } from '../../i18n'
import {
  resolveFontFamilyCss,
  resolveLineSpacingMetrics
} from '../../utils/typographyPreferences'

interface TranslationCardProps {
  translation?: TranslationResult
  utteranceId: string
  isStreaming?: boolean
  isDraft?: boolean
  isWaitingForPause?: boolean
  isFlagged?: boolean
  textColor?: string
  displaySettings?: WorkspaceDisplaySettings
  onToggleFlag: (utteranceId: string) => void
  onAddToGlossary: (sourceTerm: string, targetTerm: string) => void
}

export const TranslationCard: React.FC<TranslationCardProps> = React.memo(({
  translation,
  utteranceId,
  isStreaming = false,
  isDraft = false,
  isWaitingForPause = false,
  isFlagged = false,
  textColor,
  displaySettings = DEFAULT_WORKSPACE_DISPLAY_SETTINGS,
  onToggleFlag,
  onAddToGlossary
}) => {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [showGlossaryInput, setShowGlossaryInput] = useState(false)
  const [sourceTerm, setSourceTerm] = useState('')
  const [targetTerm, setTargetTerm] = useState('')

  const handleCopy = async () => {
    if (!translation?.translatedText) return
    try {
      await navigator.clipboard.writeText(translation.translatedText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      console.warn('[DUALAI] Clipboard copy error:', err)
    }
  }

  const handleSaveGlossaryTerm = () => {
    if (sourceTerm.trim() && targetTerm.trim()) {
      onAddToGlossary(sourceTerm.trim(), targetTerm.trim())
      setShowGlossaryInput(false)
      setSourceTerm('')
      setTargetTerm('')
    }
  }

  const fontMetrics = resolveFontFamilyCss(displaySettings.fontFamily)
  const lineMetrics = resolveLineSpacingMetrics(displaySettings.lineSpacing)
  const resolvedColor = textColor || displaySettings.languageAColor

  return (
    <div className="group relative text-sm select-none">
      {/* Quiet Hover-Only Liquid Glass Action Pill (Zero Layout Shift) */}
      {!isDraft && !isWaitingForPause && (
        <div
          className={`glass-capsule absolute -top-1 right-0 z-10 flex items-center space-x-0.5 rounded-full p-0.5 transition-opacity duration-200 ${
            isFlagged || copied || showGlossaryInput
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={handleCopy}
            disabled={!translation?.translatedText}
            className={`glass-control-hover flex items-center space-x-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              copied ? 'text-accent-emerald' : 'text-white/75 hover:text-white'
            }`}
            title={copied ? t('common.copied') : t('common.copy')}
            aria-label={copied ? t('common.copied') : t('common.copy')}
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? t('common.copied') : t('common.copy')}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleFlag(utteranceId)}
            className={`glass-control-hover flex items-center space-x-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              isFlagged ? 'text-accent-amber' : 'text-white/65 hover:text-white'
            }`}
            title={t('workspace.flagged')}
            aria-label={t('workspace.flagged')}
          >
            <AlertTriangle className="h-3 w-3" />
            {isFlagged && <span>{t('workspace.flagged')}</span>}
          </button>

          <button
            type="button"
            onClick={() => setShowGlossaryInput((prev) => !prev)}
            className={`glass-control-hover flex items-center justify-center rounded-full p-1 ${
              showGlossaryInput ? 'text-accent-steel bg-white/[0.1]' : 'text-white/65 hover:text-white'
            }`}
            title={t('glossary.title')}
            aria-label={t('glossary.title')}
          >
            <BookmarkPlus className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Flowing Target Translation: Non-Selectable, Full Definitive Color From First Token */}
      <div
        style={{
          fontFamily: fontMetrics.fontFamily,
          letterSpacing: fontMetrics.letterSpacing,
          fontSize: `${displaySettings.fontSizePx}px`,
          lineHeight: lineMetrics.lineHeight,
          color: resolvedColor,
          opacity: 1
        }}
        className="select-none min-h-[22px] font-normal"
      >
        {translation?.translatedText ? (
          highlightCriticalEntities(translation.translatedText)
        ) : isWaitingForPause ? (
          <span className="font-normal text-text-muted text-xs italic">
            {t('status.listening')}...
          </span>
        ) : isStreaming || isDraft ? (
          <span className="font-normal text-text-muted text-xs">{t('status.translating')}...</span>
        ) : (
          <span className="font-normal text-text-muted text-xs italic">
            {t('workspace.translationUnavailable')}
          </span>
        )}
      </div>

      {/* Optional Inline Glossary Quick-Add (Liquid Glass Pill Row) */}
      {showGlossaryInput && (
        <div className="glass-grouped-card animate-glass-pop mt-2 flex items-center space-x-1.5 rounded-2xl p-2 text-xs">
          <input
            type="text"
            placeholder={t('workspace.sourceTerm')}
            value={sourceTerm}
            onChange={(e) => setSourceTerm(e.target.value)}
            className="flex-1 min-w-0 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1 text-[11px] text-white placeholder:text-white/35 outline-none focus:border-accent-steel/70"
          />
          <span className="text-white/40 text-[11px] shrink-0">{'->'}</span>
          <input
            type="text"
            placeholder={t('workspace.targetTerm')}
            value={targetTerm}
            onChange={(e) => setTargetTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveGlossaryTerm()
            }}
            className="flex-1 min-w-0 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1 text-[11px] text-white placeholder:text-white/35 outline-none focus:border-accent-steel/70"
          />
          <button
            type="button"
            onClick={handleSaveGlossaryTerm}
            className="glass-control-hover shrink-0 rounded-full bg-white px-3 py-1 text-[10px] font-semibold text-zinc-950"
          >
            {t('common.save')}
          </button>
          <button
            type="button"
            onClick={() => setShowGlossaryInput(false)}
            className="glass-control-hover shrink-0 rounded-full p-1 text-white/50 hover:text-white"
            aria-label={t('common.close')}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  )
})

TranslationCard.displayName = 'TranslationCard'
