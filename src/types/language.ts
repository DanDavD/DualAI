/**
 * DUALAI - Language Type Definitions & Supported Language Registry
 * Complete 60-language ISO 639-1 catalog officially supported by Soniox Real-Time STT & Translation.
 */

export interface SupportedLanguage {
  code: string
  isoName: string
  displayName: string
  nativeName: string
  isCommonPair: boolean
}

export const SUPPORTED_LANGUAGES: SupportedLanguage[] = [
  // Most frequent live interpretation pairs pinned first
  { code: 'en', isoName: 'EN - English', displayName: 'English', nativeName: 'English', isCommonPair: true },
  { code: 'es', isoName: 'ES - Spanish', displayName: 'Spanish', nativeName: 'Español', isCommonPair: true },
  { code: 'pt', isoName: 'PT - Portuguese', displayName: 'Portuguese', nativeName: 'Português', isCommonPair: true },
  { code: 'fr', isoName: 'FR - French', displayName: 'French', nativeName: 'Français', isCommonPair: true },
  { code: 'de', isoName: 'DE - German', displayName: 'German', nativeName: 'Deutsch', isCommonPair: true },
  { code: 'it', isoName: 'IT - Italian', displayName: 'Italian', nativeName: 'Italiano', isCommonPair: true },
  { code: 'zh', isoName: 'ZH - Chinese', displayName: 'Chinese (Mandarin)', nativeName: '中文', isCommonPair: true },
  { code: 'ja', isoName: 'JA - Japanese', displayName: 'Japanese', nativeName: '日本語', isCommonPair: true },
  { code: 'ko', isoName: 'KO - Korean', displayName: 'Korean', nativeName: '한국어', isCommonPair: true },
  { code: 'ar', isoName: 'AR - Arabic', displayName: 'Arabic', nativeName: 'العربية', isCommonPair: true },
  { code: 'hi', isoName: 'HI - Hindi', displayName: 'Hindi', nativeName: 'हिन्दी', isCommonPair: true },
  { code: 'ru', isoName: 'RU - Russian', displayName: 'Russian', nativeName: 'Русский', isCommonPair: true },

  // Remaining 48 Soniox-supported languages in alphabetical order
  { code: 'af', isoName: 'AF - Afrikaans', displayName: 'Afrikaans', nativeName: 'Afrikaans', isCommonPair: false },
  { code: 'sq', isoName: 'SQ - Albanian', displayName: 'Albanian', nativeName: 'Shqip', isCommonPair: false },
  { code: 'az', isoName: 'AZ - Azerbaijani', displayName: 'Azerbaijani', nativeName: 'Azərbaycan', isCommonPair: false },
  { code: 'eu', isoName: 'EU - Basque', displayName: 'Basque', nativeName: 'Euskara', isCommonPair: false },
  { code: 'be', isoName: 'BE - Belarusian', displayName: 'Belarusian', nativeName: 'Беларуская', isCommonPair: false },
  { code: 'bn', isoName: 'BN - Bengali', displayName: 'Bengali', nativeName: 'বাংলা', isCommonPair: false },
  { code: 'bs', isoName: 'BS - Bosnian', displayName: 'Bosnian', nativeName: 'Bosanski', isCommonPair: false },
  { code: 'bg', isoName: 'BG - Bulgarian', displayName: 'Bulgarian', nativeName: 'Български', isCommonPair: false },
  { code: 'ca', isoName: 'CA - Catalan', displayName: 'Catalan', nativeName: 'Català', isCommonPair: false },
  { code: 'hr', isoName: 'HR - Croatian', displayName: 'Croatian', nativeName: 'Hrvatski', isCommonPair: false },
  { code: 'cs', isoName: 'CS - Czech', displayName: 'Czech', nativeName: 'Čeština', isCommonPair: false },
  { code: 'da', isoName: 'DA - Danish', displayName: 'Danish', nativeName: 'Dansk', isCommonPair: false },
  { code: 'nl', isoName: 'NL - Dutch', displayName: 'Dutch', nativeName: 'Nederlands', isCommonPair: false },
  { code: 'et', isoName: 'ET - Estonian', displayName: 'Estonian', nativeName: 'Eesti', isCommonPair: false },
  { code: 'fi', isoName: 'FI - Finnish', displayName: 'Finnish', nativeName: 'Suomi', isCommonPair: false },
  { code: 'gl', isoName: 'GL - Galician', displayName: 'Galician', nativeName: 'Galego', isCommonPair: false },
  { code: 'el', isoName: 'EL - Greek', displayName: 'Greek', nativeName: 'Ελληνικά', isCommonPair: false },
  { code: 'gu', isoName: 'GU - Gujarati', displayName: 'Gujarati', nativeName: 'ગુજરાતી', isCommonPair: false },
  { code: 'he', isoName: 'HE - Hebrew', displayName: 'Hebrew', nativeName: 'עברית', isCommonPair: false },
  { code: 'hu', isoName: 'HU - Hungarian', displayName: 'Hungarian', nativeName: 'Magyar', isCommonPair: false },
  { code: 'id', isoName: 'ID - Indonesian', displayName: 'Indonesian', nativeName: 'Bahasa Indonesia', isCommonPair: false },
  { code: 'kn', isoName: 'KN - Kannada', displayName: 'Kannada', nativeName: 'ಕನ್ನಡ', isCommonPair: false },
  { code: 'kk', isoName: 'KK - Kazakh', displayName: 'Kazakh', nativeName: 'Қазақша', isCommonPair: false },
  { code: 'lv', isoName: 'LV - Latvian', displayName: 'Latvian', nativeName: 'Latviešu', isCommonPair: false },
  { code: 'lt', isoName: 'LT - Lithuanian', displayName: 'Lithuanian', nativeName: 'Lietuvių', isCommonPair: false },
  { code: 'mk', isoName: 'MK - Macedonian', displayName: 'Macedonian', nativeName: 'Македонски', isCommonPair: false },
  { code: 'ms', isoName: 'MS - Malay', displayName: 'Malay', nativeName: 'Bahasa Melayu', isCommonPair: false },
  { code: 'ml', isoName: 'ML - Malayalam', displayName: 'Malayalam', nativeName: 'മലയാളം', isCommonPair: false },
  { code: 'mr', isoName: 'MR - Marathi', displayName: 'Marathi', nativeName: 'मराठी', isCommonPair: false },
  { code: 'no', isoName: 'NO - Norwegian', displayName: 'Norwegian', nativeName: 'Norsk', isCommonPair: false },
  { code: 'fa', isoName: 'FA - Persian', displayName: 'Persian (Farsi)', nativeName: 'فارسی', isCommonPair: false },
  { code: 'pl', isoName: 'PL - Polish', displayName: 'Polish', nativeName: 'Polski', isCommonPair: false },
  { code: 'pa', isoName: 'PA - Punjabi', displayName: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', isCommonPair: false },
  { code: 'ro', isoName: 'RO - Romanian', displayName: 'Romanian', nativeName: 'Română', isCommonPair: false },
  { code: 'sr', isoName: 'SR - Serbian', displayName: 'Serbian', nativeName: 'Српски', isCommonPair: false },
  { code: 'sk', isoName: 'SK - Slovak', displayName: 'Slovak', nativeName: 'Slovenčina', isCommonPair: false },
  { code: 'sl', isoName: 'SL - Slovenian', displayName: 'Slovenian', nativeName: 'Slovenščina', isCommonPair: false },
  { code: 'sw', isoName: 'SW - Swahili', displayName: 'Swahili', nativeName: 'Kiswahili', isCommonPair: false },
  { code: 'sv', isoName: 'SV - Swedish', displayName: 'Swedish', nativeName: 'Svenska', isCommonPair: false },
  { code: 'tl', isoName: 'TL - Tagalog', displayName: 'Tagalog (Filipino)', nativeName: 'Tagalog', isCommonPair: false },
  { code: 'ta', isoName: 'TA - Tamil', displayName: 'Tamil', nativeName: 'தமிழ்', isCommonPair: false },
  { code: 'te', isoName: 'TE - Telugu', displayName: 'Telugu', nativeName: 'తెలుగు', isCommonPair: false },
  { code: 'th', isoName: 'TH - Thai', displayName: 'Thai', nativeName: 'ไทย', isCommonPair: false },
  { code: 'tr', isoName: 'TR - Turkish', displayName: 'Turkish', nativeName: 'Türkçe', isCommonPair: false },
  { code: 'uk', isoName: 'UK - Ukrainian', displayName: 'Ukrainian', nativeName: 'Українська', isCommonPair: false },
  { code: 'ur', isoName: 'UR - Urdu', displayName: 'Urdu', nativeName: 'اردو', isCommonPair: false },
  { code: 'vi', isoName: 'VI - Vietnamese', displayName: 'Vietnamese', nativeName: 'Tiếng Việt', isCommonPair: false },
  { code: 'cy', isoName: 'CY - Welsh', displayName: 'Welsh', nativeName: 'Cymraeg', isCommonPair: false }
]

export interface LanguagePair {
  sourceLang: string
  targetLang: string
}
