/**
 * DUALAI - 60-Language UI Internationalization Context & Lazy Locale Loader
 * Provides zero-any typed translations, instant English fallback, cross-window
 * localStorage sync (Main Window <-> Teleprompter HUD), module-level dictionary
 * caching, and race-safe monotonic async loading.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { SUPPORTED_LANGUAGES } from '../../../types/language'
import { EN_MESSAGES } from './en'
import {
  I18nContextValue,
  InterpolationParams,
  PartialUiDictionary,
  RTL_LANGUAGE_CODES,
  STORAGE_KEY_UI_LANGUAGE,
  UiMessageKey
} from './types'

type RawLocaleModule = { default?: unknown } | Record<string, unknown>
type LocaleImporter = () => Promise<RawLocaleModule>

const LOCALE_IMPORTERS: Record<string, LocaleImporter> = (() => {
  try {
    return import.meta.glob<RawLocaleModule>('./locales/*.json')
  } catch {
    return {}
  }
})()

const SUPPORTED_LANGUAGE_CODE_SET: ReadonlySet<string> = new Set(
  SUPPORTED_LANGUAGES.map((lang) => lang.code.toLowerCase())
)

const EN_MESSAGE_KEYS: readonly UiMessageKey[] = Object.keys(EN_MESSAGES) as UiMessageKey[]

const EMPTY_DICTIONARY: PartialUiDictionary = {}

const localeDictionaryCache = new Map<string, PartialUiDictionary>()

const INTERPOLATION_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

export function resolveSupportedUiLanguage(candidate: unknown): string {
  if (typeof candidate !== 'string') {
    return 'en'
  }
  const normalized = candidate.trim().toLowerCase()
  if (!normalized) {
    return 'en'
  }
  if (SUPPORTED_LANGUAGE_CODE_SET.has(normalized)) {
    return normalized
  }
  const baseCode = normalized.split(/[-_]/)[0]
  if (baseCode && SUPPORTED_LANGUAGE_CODE_SET.has(baseCode)) {
    return baseCode
  }
  return 'en'
}

export function interpolateMessage(template: string, params?: InterpolationParams): string {
  if (!params) {
    return template
  }
  return template.replace(INTERPOLATION_REGEX, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      return String(params[token])
    }
    return match
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractLocaleDictionary(rawModule: unknown): PartialUiDictionary {
  if (!isPlainRecord(rawModule)) {
    return EMPTY_DICTIONARY
  }
  const sourceRecord = isPlainRecord(rawModule.default) ? rawModule.default : rawModule
  const sanitized: PartialUiDictionary = {}

  for (const key of EN_MESSAGE_KEYS) {
    const value = sourceRecord[key]
    if (typeof value === 'string' && value.length > 0) {
      sanitized[key] = value
    }
  }

  return sanitized
}

function readStoredUiLanguage(): string {
  if (typeof window === 'undefined') {
    return 'en'
  }
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY_UI_LANGUAGE)
    return resolveSupportedUiLanguage(saved)
  } catch {
    return 'en'
  }
}

function persistUiLanguage(code: string): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(STORAGE_KEY_UI_LANGUAGE, code)
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

const DEFAULT_I18N_CONTEXT: I18nContextValue = {
  uiLanguage: 'en',
  setUiLanguage: () => undefined,
  t: (key: UiMessageKey, params?: InterpolationParams): string =>
    interpolateMessage(EN_MESSAGES[key], params),
  isRtl: false,
  isLoadingLocale: false
}

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N_CONTEXT)

export interface I18nProviderProps {
  children: React.ReactNode
}

export const I18nProvider: React.FC<I18nProviderProps> = ({ children }) => {
  const [uiLanguage, setUiLanguageState] = useState<string>(readStoredUiLanguage)
  const [activeDictionary, setActiveDictionary] = useState<PartialUiDictionary>(() =>
    uiLanguage === 'en'
      ? EMPTY_DICTIONARY
      : (localeDictionaryCache.get(uiLanguage) ?? EMPTY_DICTIONARY)
  )
  const [isLoadingLocale, setIsLoadingLocale] = useState<boolean>(false)

  const loadRequestIdRef = useRef<number>(0)
  const isMountedRef = useRef<boolean>(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      loadRequestIdRef.current += 1
    }
  }, [])

  // Keep <html lang="..."> updated without flipping global dir so Left=Source / Right=Target stays fixed
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = uiLanguage
    }
  }, [uiLanguage])

  // Synchronize UI language instantaneously across Main Window and Teleprompter HUD window
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined
    }
    const handleStorage = (event: StorageEvent): void => {
      if (event.key !== STORAGE_KEY_UI_LANGUAGE) {
        return
      }
      const nextLang = resolveSupportedUiLanguage(event.newValue)
      setUiLanguageState((prev) => (prev === nextLang ? prev : nextLang))
    }
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  // Lazy-load non-English dictionary with module cache & monotonic race guard
  useEffect(() => {
    const requestId = ++loadRequestIdRef.current

    if (uiLanguage === 'en') {
      setActiveDictionary(EMPTY_DICTIONARY)
      setIsLoadingLocale(false)
      return
    }

    const cached = localeDictionaryCache.get(uiLanguage)
    if (cached) {
      setActiveDictionary(cached)
      setIsLoadingLocale(false)
      return
    }

    const importer = LOCALE_IMPORTERS[`./locales/${uiLanguage}.json`]
    if (!importer) {
      setActiveDictionary(EMPTY_DICTIONARY)
      setIsLoadingLocale(false)
      return
    }

    setIsLoadingLocale(true)
    void importer()
      .then((rawModule) => {
        const dictionary = extractLocaleDictionary(rawModule)
        localeDictionaryCache.set(uiLanguage, dictionary)
        if (!isMountedRef.current || loadRequestIdRef.current !== requestId) {
          return
        }
        setActiveDictionary(dictionary)
        setIsLoadingLocale(false)
      })
      .catch(() => {
        if (!isMountedRef.current || loadRequestIdRef.current !== requestId) {
          return
        }
        setActiveDictionary(EMPTY_DICTIONARY)
        setIsLoadingLocale(false)
      })
  }, [uiLanguage])

  const setUiLanguage = useCallback((code: string) => {
    const resolved = resolveSupportedUiLanguage(code)
    persistUiLanguage(resolved)
    setUiLanguageState((prev) => (prev === resolved ? prev : resolved))
  }, [])

  const t = useCallback(
    (key: UiMessageKey, params?: InterpolationParams): string => {
      const template = activeDictionary[key] ?? EN_MESSAGES[key]
      return interpolateMessage(template, params)
    },
    [activeDictionary]
  )

  const isRtl = RTL_LANGUAGE_CODES.has(uiLanguage)

  const value = useMemo<I18nContextValue>(
    () => ({
      uiLanguage,
      setUiLanguage,
      t,
      isRtl,
      isLoadingLocale
    }),
    [uiLanguage, setUiLanguage, t, isRtl, isLoadingLocale]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
