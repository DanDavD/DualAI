/**
 * DUALAI - Typed 60-Language UI Internationalization Contracts
 * Strict zero-any types derived directly from the canonical English catalog.
 */

import { EN_MESSAGES } from './en'

export type UiMessageKey = keyof typeof EN_MESSAGES

export type UiDictionary = Record<UiMessageKey, string>

export type PartialUiDictionary = Partial<UiDictionary>

export type InterpolationParams = Record<string, string | number>

export const RTL_LANGUAGE_CODES: ReadonlySet<string> = new Set(['ar', 'he', 'fa', 'ur'])

export const STORAGE_KEY_UI_LANGUAGE = 'dualai_ui_language_v1'

export interface I18nContextValue {
  uiLanguage: string
  setUiLanguage: (code: string) => void
  t: (key: UiMessageKey, params?: InterpolationParams) => string
  isRtl: boolean
  isLoadingLocale: boolean
}
