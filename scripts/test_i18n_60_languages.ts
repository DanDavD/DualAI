/**
 * DUALAI - Automated 60-Language Desktop UI Localization Verification Suite
 * Empirically audits:
 * 1. Complete 60/60 coverage of SUPPORTED_LANGUAGES (en.ts + 59 lazy JSON bundles)
 * 2. 100% key parity (218/218 exact keys, 0 missing, 0 extra, 0 empty/whitespace values)
 * 3. 100% {{placeholder}} token parity across all 59 JSON locale catalogs
 * 4. Strict Zero Emojis policy across all 60 catalogs (13,080 localized strings)
 * 5. Unit tests for resolveSupportedUiLanguage and interpolateMessage
 * 6. Structural UI verification for SettingsModal.tsx and Header.tsx
 * Zero Emojis Policy & Zero-Any Policy Enforced.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { SUPPORTED_LANGUAGES } from '../src/types/language'
import { EN_MESSAGES } from '../src/renderer/src/i18n/en'
import {
  interpolateMessage,
  resolveSupportedUiLanguage
} from '../src/renderer/src/i18n/I18nContext'
import { RTL_LANGUAGE_CODES, STORAGE_KEY_UI_LANGUAGE } from '../src/renderer/src/i18n/types'

const EMOJI_REGEX = /\p{Extended_Pictographic}/u
const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g
const EXPECTED_LANGUAGE_COUNT = 60
const EXPECTED_LOCALE_JSON_COUNT = 59
const EXPECTED_KEY_COUNT = 218

const LOCALES_DIR = path.resolve('src/renderer/src/i18n/locales')
const SETTINGS_MODAL_PATH = path.resolve('src/renderer/src/components/Modals/SettingsModal.tsx')
const HEADER_PATH = path.resolve('src/renderer/src/components/Header/Header.tsx')

function extractPlaceholders(template: string): string[] {
  const tokens: string[] = []
  const matches = template.matchAll(PLACEHOLDER_REGEX)
  for (const match of matches) {
    if (match[1]) {
      tokens.push(match[1])
    }
  }
  return tokens.sort()
}

function isPlainStringRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

let passedTests = 0
function runTest(name: string, fn: () => void): void {
  fn()
  passedTests += 1
  console.log(`PASS [${passedTests}]: ${name}`)
}

console.log('==================================================================')
console.log('DUALAI 60-LANGUAGE I18N VERIFICATION SUITE')
console.log('==================================================================\n')

const enKeys = Object.keys(EN_MESSAGES) as Array<keyof typeof EN_MESSAGES>
const enKeySet = new Set<string>(enKeys)
const enPlaceholdersByKey = new Map<string, string[]>()
for (const key of enKeys) {
  enPlaceholdersByKey.set(key, extractPlaceholders(EN_MESSAGES[key]))
}

const loadedLocales = new Map<string, Record<string, string>>()

runTest('1. 60/60 SUPPORTED_LANGUAGES coverage (en.ts + 59 JSON bundles)', () => {
  assert.equal(
    SUPPORTED_LANGUAGES.length,
    EXPECTED_LANGUAGE_COUNT,
    `Expected ${EXPECTED_LANGUAGE_COUNT} languages in SUPPORTED_LANGUAGES, found ${SUPPORTED_LANGUAGES.length}`
  )

  const supportedCodes = SUPPORTED_LANGUAGES.map((lang) => lang.code)
  const uniqueCodes = new Set(supportedCodes)
  assert.equal(
    uniqueCodes.size,
    EXPECTED_LANGUAGE_COUNT,
    'SUPPORTED_LANGUAGES must not contain duplicate ISO codes'
  )
  assert.ok(uniqueCodes.has('en'), 'Canonical English ("en") must be in SUPPORTED_LANGUAGES')

  const jsonFiles = fs
    .readdirSync(LOCALES_DIR)
    .filter((file) => file.endsWith('.json'))
    .sort()

  assert.equal(
    jsonFiles.length,
    EXPECTED_LOCALE_JSON_COUNT,
    `Expected exactly ${EXPECTED_LOCALE_JSON_COUNT} JSON files in locales/, found ${jsonFiles.length}`
  )

  const expectedNonEnCodes = supportedCodes.filter((code) => code !== 'en').sort()
  const actualJsonCodes = jsonFiles.map((file) => file.slice(0, -'.json'.length)).sort()

  assert.deepEqual(
    actualJsonCodes,
    expectedNonEnCodes,
    'Locale JSON filenames must match the exact 59 non-English codes in SUPPORTED_LANGUAGES'
  )

  for (const code of expectedNonEnCodes) {
    const filePath = path.join(LOCALES_DIR, `${code}.json`)
    const rawContent = fs.readFileSync(filePath, 'utf-8')
    const parsed: unknown = JSON.parse(rawContent)
    assert.ok(isPlainStringRecord(parsed), `${code}.json must contain a flat JSON object`)

    const validatedRecord: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) {
      assert.equal(
        typeof v,
        'string',
        `${code}.json key "${k}" must be a string, received ${typeof v}`
      )
      validatedRecord[k] = v as string
    }
    loadedLocales.set(code, validatedRecord)
  }
})

runTest('2. 100% key parity (218/218 exact keys, 0 missing, 0 extra, 0 empty values)', () => {
  assert.equal(
    enKeys.length,
    EXPECTED_KEY_COUNT,
    `Expected ${EXPECTED_KEY_COUNT} keys in EN_MESSAGES, found ${enKeys.length}`
  )

  for (const key of enKeys) {
    const val = EN_MESSAGES[key]
    assert.equal(typeof val, 'string', `EN_MESSAGES["${key}"] must be a string`)
    assert.ok(val.trim().length > 0, `EN_MESSAGES["${key}"] must not be empty or whitespace`)
  }

  for (const [code, dict] of loadedLocales.entries()) {
    const localeKeys = Object.keys(dict)
    const localeKeySet = new Set(localeKeys)

    const missingKeys = enKeys.filter((k) => !localeKeySet.has(k))
    const extraKeys = localeKeys.filter((k) => !enKeySet.has(k))
    const emptyKeys = localeKeys.filter((k) => dict[k].trim().length === 0)

    assert.deepEqual(missingKeys, [], `${code}.json is missing keys: ${missingKeys.join(', ')}`)
    assert.deepEqual(extraKeys, [], `${code}.json has extra keys: ${extraKeys.join(', ')}`)
    assert.deepEqual(
      emptyKeys,
      [],
      `${code}.json has empty/whitespace values for keys: ${emptyKeys.join(', ')}`
    )
    assert.equal(
      localeKeys.length,
      EXPECTED_KEY_COUNT,
      `${code}.json expected ${EXPECTED_KEY_COUNT} keys, found ${localeKeys.length}`
    )
  }
})

runTest('3. 100% {{placeholder}} token parity across all 59 JSON locale catalogs', () => {
  for (const [code, dict] of loadedLocales.entries()) {
    for (const key of enKeys) {
      const expectedTokens = enPlaceholdersByKey.get(key) ?? []
      const actualTokens = extractPlaceholders(dict[key])
      assert.deepEqual(
        actualTokens,
        expectedTokens,
        `${code}.json key "${key}" placeholder mismatch: expected [${expectedTokens.join(', ')}], got [${actualTokens.join(', ')}]`
      )
    }
  }
})

runTest('4. Strict Zero Emojis across all 60 catalogs (13,080 strings)', () => {
  let inspectedStrings = 0
  const violations: string[] = []

  for (const key of enKeys) {
    inspectedStrings += 1
    if (EMOJI_REGEX.test(EN_MESSAGES[key])) {
      violations.push(`en:${key}`)
    }
  }

  for (const [code, dict] of loadedLocales.entries()) {
    for (const key of enKeys) {
      inspectedStrings += 1
      if (EMOJI_REGEX.test(dict[key])) {
        violations.push(`${code}:${key}`)
      }
    }
  }

  assert.equal(
    inspectedStrings,
    EXPECTED_LANGUAGE_COUNT * EXPECTED_KEY_COUNT,
    `Expected to inspect ${EXPECTED_LANGUAGE_COUNT * EXPECTED_KEY_COUNT} strings, inspected ${inspectedStrings}`
  )
  assert.deepEqual(
    violations,
    [],
    `Detected prohibited emoji characters in locale entries: ${violations.join(', ')}`
  )
})

runTest('5. Unit tests for resolveSupportedUiLanguage (BCP-47, normalization & fallback)', () => {
  // All 60 supported ISO 639-1 codes resolve directly
  for (const lang of SUPPORTED_LANGUAGES) {
    assert.equal(resolveSupportedUiLanguage(lang.code), lang.code)
    assert.equal(resolveSupportedUiLanguage(lang.code.toUpperCase()), lang.code)
  }

  // BCP-47 hyphen and underscore regional tags resolve to supported base language
  assert.equal(resolveSupportedUiLanguage('es-MX'), 'es')
  assert.equal(resolveSupportedUiLanguage('es-419'), 'es')
  assert.equal(resolveSupportedUiLanguage('pt-BR'), 'pt')
  assert.equal(resolveSupportedUiLanguage('zh_CN'), 'zh')
  assert.equal(resolveSupportedUiLanguage('zh-Hant-TW'), 'zh')
  assert.equal(resolveSupportedUiLanguage('  fr-CA  '), 'fr')
  assert.equal(resolveSupportedUiLanguage('AR_EG'), 'ar')
  assert.equal(resolveSupportedUiLanguage('he-IL'), 'he')

  // Unknown, empty, and non-string inputs safely fall back to canonical English ('en')
  assert.equal(resolveSupportedUiLanguage(''), 'en')
  assert.equal(resolveSupportedUiLanguage('   '), 'en')
  assert.equal(resolveSupportedUiLanguage('xx'), 'en')
  assert.equal(resolveSupportedUiLanguage('xx-YY'), 'en')
  assert.equal(resolveSupportedUiLanguage('klingon'), 'en')
  assert.equal(resolveSupportedUiLanguage(null), 'en')
  assert.equal(resolveSupportedUiLanguage(undefined), 'en')
  assert.equal(resolveSupportedUiLanguage(42), 'en')
  assert.equal(resolveSupportedUiLanguage({}), 'en')

  // Verify RTL metadata & storage key contract
  assert.deepEqual([...RTL_LANGUAGE_CODES].sort(), ['ar', 'fa', 'he', 'ur'])
  assert.equal(STORAGE_KEY_UI_LANGUAGE, 'dualai_ui_language_v1')
})

runTest(
  '6. Unit tests for interpolateMessage (numeric 0, missing tokens & prototype safety)',
  () => {
    // Standard substitution & numeric zero handling
    assert.equal(interpolateMessage('{{count}} available', { count: 0 }), '0 available')
    assert.equal(
      interpolateMessage('Jump to latest ({{count}} new)', { count: 0 }),
      'Jump to latest (0 new)'
    )
    assert.equal(
      interpolateMessage('Translating {{source}} into {{target}}', {
        source: 'English',
        target: 'Spanish'
      }),
      'Translating English into Spanish'
    )
    assert.equal(interpolateMessage('Padded {{ count }} value', { count: 60 }), 'Padded 60 value')

    // Missing token preservation and undefined params pass-through
    assert.equal(interpolateMessage('Currently {{language}}'), 'Currently {{language}}')
    assert.equal(
      interpolateMessage('{{time}} remaining ({{extra}})', { time: '12m' }),
      '12m remaining ({{extra}})'
    )

    // Prototype-property safety (must NEVER resolve Object.prototype methods)
    assert.equal(
      interpolateMessage('Safe {{toString}} {{constructor}} {{valueOf}} {{hasOwnProperty}}', {
        count: 1
      }),
      'Safe {{toString}} {{constructor}} {{valueOf}} {{hasOwnProperty}}'
    )
    assert.equal(
      interpolateMessage('Proto {{__proto__}} check', {}),
      'Proto {{__proto__}} check'
    )
  }
)

runTest('7. UI structural audit: SettingsModal.tsx Language tab & Header.tsx purity', () => {
  const settingsSrc = fs.readFileSync(SETTINGS_MODAL_PATH, 'utf-8')
  const headerSrc = fs.readFileSync(HEADER_PATH, 'utf-8')

  assert.ok(
    settingsSrc.includes('role="listbox"'),
    'SettingsModal.tsx must render role="listbox" for the 60-language selector'
  )
  assert.ok(
    settingsSrc.includes('language.appLanguage'),
    'SettingsModal.tsx must reference the language.appLanguage localization key'
  )
  assert.ok(
    !headerSrc.includes('setUiLanguage'),
    'Header.tsx must NOT render a UI language switcher (setUiLanguage must remain absent)'
  )
})

console.log('\n==================================================================')
console.log(
  `ALL ${passedTests} I18N VERIFICATION SUITES PASSED (60 languages x ${EXPECTED_KEY_COUNT} keys = ${EXPECTED_LANGUAGE_COUNT * EXPECTED_KEY_COUNT} strings)`
)
console.log('==================================================================')
