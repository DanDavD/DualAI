import React, { useState, useRef, useEffect, useMemo } from 'react'
import { ChevronDown, Search, Check } from 'lucide-react'
import { SUPPORTED_LANGUAGES, SupportedLanguage } from '../../../../types/language'
import { useI18n } from '../../i18n'
import { GlassTooltip } from '../UI/GlassTooltip'

interface LanguageSelectorProps {
  label: string
  selectedCode: string
  onSelectLanguage: (code: string) => void
  compact?: boolean
}

export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  label,
  selectedCode,
  onSelectLanguage,
  compact = false
}) => {
  const { t } = useI18n()
  const [isOpen, setIsOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(0)

  const dropdownRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listContainerRef = useRef<HTMLDivElement>(null)

  const currentLanguage =
    SUPPORTED_LANGUAGES.find((l) => l.code === selectedCode) || SUPPORTED_LANGUAGES[0]

  const filteredLanguages = useMemo(() => {
    if (!searchQuery.trim()) return SUPPORTED_LANGUAGES
    const q = searchQuery.toLowerCase()
    return SUPPORTED_LANGUAGES.filter(
      (l) =>
        l.code.toLowerCase().includes(q) ||
        l.isoName.toLowerCase().includes(q) ||
        l.displayName.toLowerCase().includes(q) ||
        l.nativeName.toLowerCase().includes(q)
    )
  }, [searchQuery])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    let focusTimer: ReturnType<typeof setTimeout> | null = null
    if (isOpen) {
      const selectedIdx = SUPPORTED_LANGUAGES.findIndex((l) => l.code === selectedCode)
      setFocusedIndex(selectedIdx >= 0 ? selectedIdx : 0)
      document.addEventListener('mousedown', handleClickOutside)
      focusTimer = setTimeout(() => searchInputRef.current?.focus(), 40)
    } else {
      setSearchQuery('')
    }
    return () => {
      if (focusTimer) clearTimeout(focusTimer)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isOpen, selectedCode])

  useEffect(() => {
    if (!isOpen || !listContainerRef.current) return
    const focusedEl = listContainerRef.current.querySelector<HTMLElement>(
      `[data-option-index="${focusedIndex}"]`
    )
    focusedEl?.scrollIntoView({ block: 'nearest' })
  }, [focusedIndex, isOpen])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === ' ') {
        e.preventDefault()
        setIsOpen(true)
      }
      return
    }

    if (e.key === 'Escape') {
      e.preventDefault()
      setIsOpen(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setFocusedIndex((prev) => (prev + 1) % Math.max(1, filteredLanguages.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setFocusedIndex(
        (prev) => (prev - 1 + Math.max(1, filteredLanguages.length)) % Math.max(1, filteredLanguages.length)
      )
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (filteredLanguages[focusedIndex]) {
        onSelectLanguage(filteredLanguages[focusedIndex].code)
        setIsOpen(false)
      }
    }
  }

  return (
    <div className="relative" ref={dropdownRef}>
      <GlassTooltip
        label={label}
        description={t('language.currently', { language: currentLanguage.displayName })}
        disabled={isOpen}
      >
        <button
          type="button"
          data-toolbar-item="true"
          onClick={() => setIsOpen(!isOpen)}
          onKeyDown={handleKeyDown}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-label={label}
          className={`glass-control-hover flex h-7 min-w-[48px] max-w-[68px] md:max-w-[96px] xl:max-w-[104px] items-center justify-between gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
            isOpen ? 'bg-white/[0.15] text-white' : 'text-white/90 hover:text-white'
          }`}
        >
          <span
            className={
              compact
                ? 'inline font-mono text-[11px] uppercase'
                : 'hidden md:inline truncate text-left'
            }
          >
            {compact ? currentLanguage.code.toUpperCase() : currentLanguage.nativeName}
          </span>
          {!compact && (
            <span className="inline md:hidden font-mono text-[11px] uppercase truncate">
              {currentLanguage.code.toUpperCase()}
            </span>
          )}
          <ChevronDown
            className={`h-3 w-3 shrink-0 text-white/45 transition-transform duration-200 ${
              isOpen ? 'rotate-180' : ''
            }`}
            strokeWidth={1.75}
          />
        </button>
      </GlassTooltip>

      {isOpen && (
        <div
          role="listbox"
          tabIndex={-1}
          className={`glass-sheet animate-glass-pop absolute top-10 z-50 w-[292px] max-w-[calc(100vw-24px)] rounded-[20px] p-2 outline-none ${
            label === 'Source Language' || label === t('language.source')
              ? 'left-0 xl:left-1/2 xl:-translate-x-1/2'
              : 'right-0 sm:left-1/2 sm:right-auto sm:-translate-x-1/2'
          }`}
        >
          {/* Liquid Glass Search Input */}
          <div className="relative mb-2">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
              strokeWidth={1.75}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setFocusedIndex(0)
              }}
              onKeyDown={handleKeyDown}
              placeholder={t('language.searchPlaceholder', { count: SUPPORTED_LANGUAGES.length })}
              className="h-8 w-full rounded-full border border-white/[0.09] bg-white/[0.06] pl-8 pr-3 text-xs text-white placeholder:text-white/35 focus:border-accent-steel/70 focus:bg-white/[0.09] focus:outline-none transition"
            />
          </div>

          {/* Scrollable 2-Line Language List (Zero Truncation Overlap) */}
          <div ref={listContainerRef} className="max-h-64 overflow-y-auto space-y-0.5 pr-1">
            {filteredLanguages.length === 0 ? (
              <div className="py-5 text-center text-xs text-white/40">{t('language.noResults')}</div>
            ) : (
              filteredLanguages.map((lang: SupportedLanguage, idx: number) => {
                const isSelected = lang.code === selectedCode
                const isFocused = idx === focusedIndex
                const showSecondary = lang.nativeName.toLowerCase() !== lang.displayName.toLowerCase()

                return (
                  <button
                    key={lang.code}
                    type="button"
                    role="option"
                    data-option-index={idx}
                    aria-selected={isSelected}
                    onMouseEnter={() => setFocusedIndex(idx)}
                    onClick={() => {
                      onSelectLanguage(lang.code)
                      setIsOpen(false)
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 ${
                      isSelected
                        ? 'bg-accent-steel/22 text-white'
                        : isFocused
                          ? 'bg-white/[0.08] text-white'
                          : 'text-white/80 hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-8 shrink-0 rounded-md bg-white/[0.06] py-0.5 text-center font-mono text-[10px] uppercase text-white/55">
                        {lang.code}
                      </span>
                      <div className="min-w-0 flex-1 leading-tight">
                        <div className="text-xs font-medium text-white truncate">
                          {lang.nativeName}
                        </div>
                        {showSecondary && (
                          <div className="mt-0.5 text-[10px] text-white/45 truncate">
                            {lang.displayName}
                          </div>
                        )}
                      </div>
                    </div>
                    {isSelected && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-accent-steel"
                        strokeWidth={2.25}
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
  )
}
