import assert from 'node:assert/strict'
import test, { beforeEach } from 'node:test'
import { state } from '../src/state.js'
import {
  sortSuggestionHistory,
  groupSuggestionHistory,
  updateSuggestionAttentionFromState,
  removeLinkedSuggestions,
} from '../src/suggestion-core.js'

globalThis.document = { querySelector: () => null }

beforeEach(() => {
  Object.assign(state, {
    user: { id: 'me' },
    membership: { role: 'admin' },
    suggestions: [],
    comments: [],
    revisions: [],
    recipeSuggestions: [],
    recipeComments: [],
    recipeRevisions: [],
    suggestionsSectionLoaded: false,
    recipeSuggestionsLoaded: false,
    suggestionsNeedAttention: false,
  })
})

test('history puts items needing action first, then newest', () => {
  const items = [
    { id: 'approved', status: 'approved', updated_at: '2026-01-05' },
    { id: 'old', status: 'submitted', updated_at: '2026-01-01' },
    { id: 'new', status: 'submitted', updated_at: '2026-01-02' },
    { id: 'returned', status: 'returned', updated_at: '2026-01-03' },
  ]
  const ids = (isAdmin) => sortSuggestionHistory(items, isAdmin).map((x) => x.id)
  assert.deepEqual(ids(true), ['new', 'old', 'returned', 'approved'])
  assert.deepEqual(ids(false), ['returned', 'new', 'old', 'approved'])
})

test('comments are grouped under the revision they followed', () => {
  const groups = groupSuggestionHistory(
    [
      { revision: 2, created_at: '2026-01-03T00:00:00Z' },
      { revision: 1, created_at: '2026-01-01T00:00:00Z' },
    ],
    [
      { body: 'reply', created_at: '2026-01-03T00:00:00Z' },
      { body: 'reason', created_at: '2026-01-02T00:00:00Z' },
    ],
  )
  assert.deepEqual(
    groups.map((x) => [x.revision.revision, x.comments.map((c) => c.body)]),
    [
      [1, ['reason']],
      [2, ['reply']],
    ],
  )
})

test('the attention flag survives until both lists are loaded', () => {
  state.suggestionsNeedAttention = true
  state.suggestionsSectionLoaded = true
  updateSuggestionAttentionFromState()
  assert.equal(state.suggestionsNeedAttention, true)

  state.recipeSuggestionsLoaded = true
  updateSuggestionAttentionFromState()
  assert.equal(state.suggestionsNeedAttention, false)

  state.recipeSuggestions = [{ id: 'r', status: 'submitted' }]
  updateSuggestionAttentionFromState()
  assert.equal(state.suggestionsNeedAttention, true)
})

test('permanent deletion removes only the linked suggestions and their thread', () => {
  state.suggestions = [
    { id: 'a', approved_meal_id: 'm1' },
    { id: 'b', approved_meal_id: null },
  ]
  state.comments = [{ suggestion_id: 'a' }, { suggestion_id: 'b' }]
  state.revisions = [{ suggestion_id: 'a' }]
  state.recipeSuggestions = [{ id: 'c', approved_recipe_id: 'r1' }]
  removeLinkedSuggestions({ mealIds: ['m1'] })
  assert.deepEqual(
    state.suggestions.map((x) => x.id),
    ['b'],
  )
  assert.deepEqual(state.comments, [{ suggestion_id: 'b' }])
  assert.deepEqual(state.revisions, [])
  assert.equal(state.recipeSuggestions.length, 1)
})
