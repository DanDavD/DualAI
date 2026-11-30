/**
 * DUALAI — Local-Only Interpreter Sticky Note Storage & Shortcut Helpers
 * Strictly on-device persistence (Zero-Trust: never transmitted to cloud APIs or telemetry).
 */

export const STORAGE_KEY_STICKY_NOTE_TEXT = 'dualai_interpreter_sticky_note_v1'
export const STORAGE_KEY_STICKY_NOTE_OPEN = 'dualai_interpreter_sticky_note_open_v1'
export const MAX_STICKY_NOTE_CHARS = 8000

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface ShortcutKeyEventLike {
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  key: string
  code: string
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null
  }
  return window.localStorage
}

export function sanitizeStickyNoteText(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n')
  if (normalized.length <= MAX_STICKY_NOTE_CHARS) {
    return normalized
  }
  return normalized.slice(0, MAX_STICKY_NOTE_CHARS)
}

export function hasNonEmptyStickyNote(text: string): boolean {
  return text.trim().length > 0
}

export function loadStickyNoteText(storage?: StorageLike | null): string {
  const target = storage === undefined ? getDefaultStorage() : storage
  if (!target) return ''
  try {
    const raw = target.getItem(STORAGE_KEY_STICKY_NOTE_TEXT)
    if (typeof raw !== 'string') return ''
    return sanitizeStickyNoteText(raw)
  } catch {
    return ''
  }
}

export function saveStickyNoteText(text: string, storage?: StorageLike | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage
  if (!target) return
  try {
    const sanitized = sanitizeStickyNoteText(text)
    if (sanitized.length === 0) {
      target.removeItem(STORAGE_KEY_STICKY_NOTE_TEXT)
    } else {
      target.setItem(STORAGE_KEY_STICKY_NOTE_TEXT, sanitized)
    }
  } catch {
    // Ignore storage quota or restricted sandbox errors
  }
}

export function loadStickyNoteOpen(storage?: StorageLike | null): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage
  if (!target) return false
  try {
    return target.getItem(STORAGE_KEY_STICKY_NOTE_OPEN) === '1'
  } catch {
    return false
  }
}

export function saveStickyNoteOpen(open: boolean, storage?: StorageLike | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage
  if (!target) return
  try {
    target.setItem(STORAGE_KEY_STICKY_NOTE_OPEN, open ? '1' : '0')
  } catch {
    // Ignore storage quota or restricted sandbox errors
  }
}

/**
 * Matches Cmd+B (macOS) or Ctrl+B (Windows/Linux) without Shift or Alt modifiers.
 */
export function isStickyNoteShortcut(e: ShortcutKeyEventLike): boolean {
  const hasPrimaryModifier = e.metaKey || e.ctrlKey
  if (!hasPrimaryModifier || e.shiftKey || e.altKey) {
    return false
  }
  return e.code === 'KeyB' || e.key.toLowerCase() === 'b'
}
