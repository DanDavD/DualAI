import React, { useCallback, useEffect, useRef, useState } from 'react'
import { StickyNote, Copy, Check, Trash2, X, RotateCcw } from 'lucide-react'
import { useSession } from '../../context/SessionContext'
import { useI18n } from '../../i18n'
import { MAX_STICKY_NOTE_CHARS } from '../../utils/stickyNoteStorage'

const COPY_FEEDBACK_MS = 1600
const UNDO_WINDOW_MS = 4500

/**
 * DUALAI — Compact Docked Top-Left Interpreter Sticky Note Pad (Plan A)
 * Expands smoothly in a dedicated left rail without ever overlapping or blocking
 * the dual-pane live transcript and translation workspace.
 */
export const StickyNotePad: React.FC = () => {
  const { t } = useI18n()
  const {
    isStickyNoteOpen,
    stickyNoteText,
    hasStickyNoteContent,
    setStickyNoteOpen,
    setStickyNoteText,
    clearStickyNote
  } = useSession()

  const asideRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef<boolean>(isStickyNoteOpen)
  const isMountedRef = useRef<boolean>(true)
  const copyTimerRef = useRef<number | null>(null)
  const undoTimerRef = useRef<number | null>(null)
  const [copied, setCopied] = useState(false)
  const [undoSnapshot, setUndoSnapshot] = useState<string | null>(null)

  // Clear timers on unmount to prevent memory leaks
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    }
  }, [])

  // Auto-focus textarea on open; restore previous focus or blur any descendant on close
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isStickyNoteOpen

    if (isStickyNoteOpen) {
      if (!wasOpen) {
        const active = document.activeElement
        if (active instanceof HTMLElement && !asideRef.current?.contains(active)) {
          previousFocusRef.current = active
        }
      }

      const el = textareaRef.current
      if (!el) return undefined

      const frame = window.requestAnimationFrame(() => {
        el.focus()
        const endPos = el.value.length
        el.setSelectionRange(endPos, endPos)
      })
      return () => window.cancelAnimationFrame(frame)
    }

    if (wasOpen) {
      const active = document.activeElement
      const focusInsideAside =
        active instanceof HTMLElement && Boolean(asideRef.current?.contains(active))

      if (focusInsideAside) {
        const prev = previousFocusRef.current
        if (prev && prev.isConnected && !asideRef.current?.contains(prev)) {
          prev.focus()
        } else {
          active.blur()
        }
      }
      previousFocusRef.current = null
    }
    return undefined
  }, [isStickyNoteOpen])

  const handleCopy = useCallback(async () => {
    if (!hasStickyNoteContent) return
    const markCopied = (): void => {
      if (!isMountedRef.current) return
      setCopied(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        if (!isMountedRef.current) return
        setCopied(false)
        copyTimerRef.current = null
      }, COPY_FEEDBACK_MS)
    }

    try {
      await navigator.clipboard.writeText(stickyNoteText)
      markCopied()
    } catch {
      if (!isMountedRef.current) return
      // Fallback for restricted clipboard contexts
      const el = textareaRef.current
      if (el) {
        el.select()
        document.execCommand('copy')
        el.setSelectionRange(el.value.length, el.value.length)
        markCopied()
      }
    }
  }, [hasStickyNoteContent, stickyNoteText])

  const handleClear = useCallback(() => {
    if (!hasStickyNoteContent) return
    const previous = stickyNoteText
    clearStickyNote()
    setUndoSnapshot(previous)
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current)
    undoTimerRef.current = window.setTimeout(() => {
      setUndoSnapshot(null)
      undoTimerRef.current = null
    }, UNDO_WINDOW_MS)
    textareaRef.current?.focus()
  }, [hasStickyNoteContent, stickyNoteText, clearStickyNote])

  const handleUndoClear = useCallback(() => {
    if (undoSnapshot === null) return
    setStickyNoteText(undoSnapshot)
    setUndoSnapshot(null)
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    textareaRef.current?.focus()
  }, [undoSnapshot, setStickyNoteText])

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      if (undoSnapshot !== null) {
        setUndoSnapshot(null)
        if (undoTimerRef.current !== null) {
          window.clearTimeout(undoTimerRef.current)
          undoTimerRef.current = null
        }
      }
      setStickyNoteText(e.target.value)
    },
    [undoSnapshot, setStickyNoteText]
  )

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape' && isStickyNoteOpen) {
        e.preventDefault()
        e.stopPropagation()
        setStickyNoteOpen(false)
      }
    },
    [isStickyNoteOpen, setStickyNoteOpen]
  )

  const interactiveTabIndex = isStickyNoteOpen ? 0 : -1

  return (
    <aside
      ref={asideRef}
      aria-label={t('header.quickNotes')}
      aria-hidden={!isStickyNoteOpen}
      onKeyDown={handleContainerKeyDown}
      className={`sticky-note-rail shrink-0 overflow-hidden select-none ${
        isStickyNoteOpen ? 'sticky-note-rail-open' : 'sticky-note-rail-closed pointer-events-none'
      }`}
    >
      <div
        className={`sticky-note-card-shell w-[min(264px,44vw)] p-3 ${
          isStickyNoteOpen ? 'sticky-note-card-open' : 'sticky-note-card-closed'
        }`}
      >
        <div className="sticky-note-surface flex h-[296px] max-h-[calc(100vh-148px)] flex-col rounded-[16px] overflow-hidden">
          {/* Compact Top Bar */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-3">
            <div className="flex items-center space-x-1.5 min-w-0">
              <StickyNote className="h-3.5 w-3.5 shrink-0 text-accent-amber/90" strokeWidth={1.8} />
              <span className="text-[11px] font-semibold tracking-wide text-white/85 uppercase truncate">
                {t('header.quickNotes')}
              </span>
              {hasStickyNoteContent && (
                <span className="text-[10px] tabular-nums text-white/35 shrink-0">
                  {stickyNoteText.length}
                </span>
              )}
            </div>

            <div className="flex items-center space-x-0.5 shrink-0">
              <button
                type="button"
                tabIndex={interactiveTabIndex}
                disabled={!hasStickyNoteContent}
                onClick={() => void handleCopy()}
                aria-label={copied ? t('common.copied') : t('notes.copyAll')}
                title={copied ? t('common.copied') : t('notes.copyAll')}
                className="glass-control-hover flex h-6 w-6 items-center justify-center rounded-full text-white/55 hover:text-white disabled:opacity-30 disabled:pointer-events-none focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-amber/60"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-accent-emerald" strokeWidth={2.2} />
                ) : (
                  <Copy className="h-3 w-3" strokeWidth={1.8} />
                )}
              </button>

              <button
                type="button"
                tabIndex={interactiveTabIndex}
                disabled={!hasStickyNoteContent}
                onClick={handleClear}
                aria-label={t('common.clear')}
                title={t('common.clear')}
                className="glass-control-hover flex h-6 w-6 items-center justify-center rounded-full text-white/55 hover:text-accent-crimson disabled:opacity-30 disabled:pointer-events-none focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-crimson/60"
              >
                <Trash2 className="h-3 w-3" strokeWidth={1.8} />
              </button>

              <button
                type="button"
                tabIndex={interactiveTabIndex}
                onClick={() => setStickyNoteOpen(false)}
                aria-label={t('common.close')}
                title={t('notes.escToHide')}
                className="glass-control-hover flex h-6 w-6 items-center justify-center rounded-full text-white/55 hover:text-white focus:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            </div>
          </div>

          {/* Distraction-Free Scratchpad Body */}
          <textarea
            ref={textareaRef}
            tabIndex={interactiveTabIndex}
            value={stickyNoteText}
            onChange={handleChange}
            maxLength={MAX_STICKY_NOTE_CHARS}
            spellCheck={false}
            aria-label={t('header.quickNotes')}
            placeholder={t('notes.placeholder')}
            className="sticky-note-textarea flex-1 w-full resize-none bg-transparent px-3 py-2.5 text-[13px] leading-[1.55] tabular-nums text-white/92 placeholder:text-white/28 select-text focus:outline-none"
          />

          {/* Whisper-Quiet Status & Undo Footer */}
          <div
            aria-live="polite"
            className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-white/[0.06] px-3 text-[10px] text-white/38"
          >
            {undoSnapshot !== null ? (
              <button
                type="button"
                tabIndex={interactiveTabIndex}
                onClick={handleUndoClear}
                className="inline-flex min-w-0 items-center space-x-1 rounded-full bg-accent-amber/15 px-2 py-0.5 text-[10px] font-medium text-accent-amber hover:bg-accent-amber/25 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-amber/60"
              >
                <RotateCcw className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                <span className="truncate">{t('notes.clearedUndo')}</span>
              </button>
            ) : (
              <span className="truncate">{t('notes.savedLocally')}</span>
            )}
            <span className="font-mono text-[9.5px] text-white/30 shrink-0">
              {t('notes.escToHide')}
            </span>
          </div>
        </div>
      </div>
    </aside>
  )
}
