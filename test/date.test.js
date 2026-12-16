import assert from 'node:assert/strict'
import test from 'node:test'
import { localISO, parseLocalISO, addDays, daysFrom, sevenDays, formatDay } from '../src/date.js'

test('localISO uses local calendar parts', () => {
  assert.equal(localISO(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(localISO(new Date(2026, 11, 31)), '2026-12-31')
})

test('parseLocalISO returns local midnight', () => {
  const date = parseLocalISO('2026-03-08')
  assert.equal(date.getFullYear(), 2026)
  assert.equal(date.getMonth(), 2)
  assert.equal(date.getDate(), 8)
  assert.equal(date.getHours(), 0)
})

test('addDays crosses month, year and leap day boundaries', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addDays('2024-02-28', 1), '2024-02-29')
  assert.equal(addDays('2024-02-29', 1), '2024-03-01')
  assert.equal(addDays('2026-03-01', -1), '2026-02-28')
})

test('addDays is stable across daylight-saving transitions', () => {
  assert.equal(addDays('2026-03-07', 1), '2026-03-08')
  assert.equal(addDays('2026-03-08', 1), '2026-03-09')
  assert.equal(addDays('2026-10-31', 1), '2026-11-01')
  assert.equal(addDays('2026-11-01', 1), '2026-11-02')
})

test('daysFrom returns consecutive dates', () => {
  assert.deepEqual(daysFrom('2026-12-30', 4), [
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
  ])
  assert.deepEqual(daysFrom('2026-05-10', 0), [])
})

test('sevenDays keeps its helper contract', () => {
  const days = sevenDays('2026-06-01')
  assert.equal(days.length, 7)
  assert.equal(days[0], '2026-06-01')
  assert.equal(days.at(-1), '2026-06-07')
})

test('formatDay renders a non-empty label for a local date', () => {
  const label = formatDay('2026-12-10')
  assert.equal(typeof label, 'string')
  assert.ok(label.length > 0)
})
