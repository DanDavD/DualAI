/**
 * Verification Suite: Compact Docked Top-Left Interpreter Sticky Note Pad
 * Tests local-only persistence, clamping, error resilience, and keyboard shortcut matching.
 */

import assert from 'node:assert/strict'
import {
  MAX_STICKY_NOTE_CHARS,
  STORAGE_KEY_STICKY_NOTE_OPEN,
  STORAGE_KEY_STICKY_NOTE_TEXT,
  StorageLike,
  hasNonEmptyStickyNote,
  isStickyNoteShortcut,
  loadStickyNoteOpen,
  loadStickyNoteText,
  sanitizeStickyNoteText,
  saveStickyNoteOpen,
  saveStickyNoteText
} from '../src/renderer/src/utils/stickyNoteStorage'

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    }
  }
}

function createThrowingStorage(): StorageLike {
  return {
    getItem: () => {
      throw new Error('QuotaExceededError')
    },
    setItem: () => {
      throw new Error('QuotaExceededError')
    },
    removeItem: () => {
      throw new Error('QuotaExceededError')
    }
  }
}

let passed = 0
function test(name: string, fn: () => void): void {
  fn()
  passed += 1
  console.log(`PASS [${passed}]: ${name}`)
}

test('Sanitizes CRLF line endings and clamps overly long pastes', () => {
  assert.equal(sanitizeStickyNoteText('123 Main St\r\nApt 4B\r\n555-0192'), '123 Main St\nApt 4B\n555-0192')
  const oversized = 'A'.repeat(MAX_STICKY_NOTE_CHARS + 500)
  const clamped = sanitizeStickyNoteText(oversized)
  assert.equal(clamped.length, MAX_STICKY_NOTE_CHARS)
})

test('Persists note text locally and deletes key cleanly when cleared', () => {
  const mem = createMemoryStorage()
  assert.equal(loadStickyNoteText(mem), '')
  assert.equal(hasNonEmptyStickyNote('   \n\t  '), false)

  const sample = 'DOB: 04/12/1988\nRef #984421\n412 Oak Ave, Austin TX'
  saveStickyNoteText(sample, mem)
  assert.equal(mem.store.get(STORAGE_KEY_STICKY_NOTE_TEXT), sample)
  assert.equal(loadStickyNoteText(mem), sample)
  assert.equal(hasNonEmptyStickyNote(sample), true)

  saveStickyNoteText('', mem)
  assert.equal(mem.store.has(STORAGE_KEY_STICKY_NOTE_TEXT), false)
  assert.equal(loadStickyNoteText(mem), '')
})

test('Persists open/collapsed visibility state defaulting to false (hidden)', () => {
  const mem = createMemoryStorage()
  assert.equal(loadStickyNoteOpen(mem), false)

  saveStickyNoteOpen(true, mem)
  assert.equal(mem.store.get(STORAGE_KEY_STICKY_NOTE_OPEN), '1')
  assert.equal(loadStickyNoteOpen(mem), true)

  saveStickyNoteOpen(false, mem)
  assert.equal(mem.store.get(STORAGE_KEY_STICKY_NOTE_OPEN), '0')
  assert.equal(loadStickyNoteOpen(mem), false)
})

test('Gracefully survives restricted or throwing localStorage sandboxes', () => {
  const broken = createThrowingStorage()
  assert.equal(loadStickyNoteText(broken), '')
  assert.equal(loadStickyNoteOpen(broken), false)
  assert.doesNotThrow(() => saveStickyNoteText('Phone: 555-1234', broken))
  assert.doesNotThrow(() => saveStickyNoteOpen(true, broken))
})

test('Matches Cmd+B (macOS) / Ctrl+B (Windows) shortcut accurately without false positives', () => {
  assert.equal(
    isStickyNoteShortcut({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, key: 'b', code: 'KeyB' }),
    true
  )
  assert.equal(
    isStickyNoteShortcut({ metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, key: 'B', code: 'KeyB' }),
    true
  )
  // Reject Shift+Cmd/Ctrl+B
  assert.equal(
    isStickyNoteShortcut({ metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, key: 'B', code: 'KeyB' }),
    false
  )
  // Reject AltGr / Option combos
  assert.equal(
    isStickyNoteShortcut({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: true, key: 'b', code: 'KeyB' }),
    false
  )
  // Reject plain typing
  assert.equal(
    isStickyNoteShortcut({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, key: 'b', code: 'KeyB' }),
    false
  )
  // Reject previous Cmd+Shift+N binding
  assert.equal(
    isStickyNoteShortcut({ metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, key: 'N', code: 'KeyN' }),
    false
  )
})

console.log(`\nALL ${passed} STICKY NOTE PAD TESTS PASSED`)
