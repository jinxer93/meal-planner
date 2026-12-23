import test from 'node:test'
import assert from 'node:assert/strict'
import { listChanged } from '../src/state.js'

const rows = [
  { id: 'a', updated_at: '2026-12-20T08:00:00.123456+00:00' },
  { id: 'b', updated_at: '2026-12-22T08:00:00.123456+00:00' },
]
const version = { count: 2, updated_at: '2026-12-22T08:00:00.123456+00:00' }

test('a matching list needs no reload, whatever the time format', () => {
  assert.equal(listChanged(rows, version), false)
  assert.equal(listChanged(rows, { count: 2, updated_at: '2026-12-22T08:00:00.123Z' }), false)
  assert.equal(listChanged([], { count: 0, updated_at: null }), false)
})

test('an add, edit or delete elsewhere is detected', () => {
  const later = '2026-12-23T08:00:00+00:00'
  assert.equal(listChanged(rows, { count: 3, updated_at: later }), true)
  assert.equal(listChanged(rows, { count: 2, updated_at: later }), true)
  assert.equal(listChanged(rows, { ...version, count: 1 }), true)
  assert.equal(listChanged(rows, { count: 0, updated_at: null }), true)
})
