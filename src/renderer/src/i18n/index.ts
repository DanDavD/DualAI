/**
 * DUALAI - i18n Barrel Exports
 */

export { EN_MESSAGES } from './en'
export {
  I18nProvider,
  useI18n,
  interpolateMessage,
  resolveSupportedUiLanguage
} from './I18nContext'
export type { I18nProviderProps } from './I18nContext'
export { RTL_LANGUAGE_CODES, STORAGE_KEY_UI_LANGUAGE } from './types'
export type {
  I18nContextValue,
  InterpolationParams,
  PartialUiDictionary,
  UiDictionary,
  UiMessageKey
} from './types'
