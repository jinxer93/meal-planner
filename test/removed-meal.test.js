import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDay, removedMealMessage } from '../src/date.js'

test('the removal message names the meal and every day', () => {
  const [a, b, c] = ['2026-12-25', '2026-12-28', '2026-12-30']
  assert.equal(
    removedMealMessage('Dinner', 'Curry', [a]),
    `Dinner saved. Curry was removed from ${formatDay(a)}.`,
  )
  assert.equal(
    removedMealMessage('Dinner', 'Curry', [a, b, c]),
    `Dinner saved. Curry was removed from ${formatDay(a)}; ${formatDay(b)} and ${formatDay(c)}.`,
  )
})
