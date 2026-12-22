import { state, titleCase, memberDisplayName, currentTimestamp } from './state.js'
import { escapeHtml } from './ui.js'

export function suggestionNeedsAttention(suggestion) {
  const isAdmin = state.membership.role === 'admin'
  return isAdmin
    ? suggestion.status === 'submitted'
    : suggestion.suggested_by === state.user.id && suggestion.status === 'returned'
}

export function suggestionStatusRank(status, isAdmin) {
  const order = isAdmin
    ? ['submitted', 'returned', 'approved', 'rejected', 'withdrawn']
    : ['returned', 'submitted', 'approved', 'rejected', 'withdrawn']
  const index = order.indexOf(status)
  return index === -1 ? order.length : index
}

export function sortSuggestionHistory(items, isAdmin) {
  return [...items].sort((left, right) => {
    const rank =
      suggestionStatusRank(left.status, isAdmin) - suggestionStatusRank(right.status, isAdmin)
    if (rank !== 0) return rank
    return new Date(right.updated_at || 0) - new Date(left.updated_at || 0)
  })
}

export let suggestionMutationSeq = 0

export function noteSuggestionMutation() {
  suggestionMutationSeq += 1
}

export function patchSuggestion(list, id, patch) {
  const index = list.findIndex((item) => item.id === id)
  if (index === -1) return
  list[index] = { ...list[index], ...patch }
  noteSuggestionMutation()
}

export function appendSuggestionRevision(list, suggestion, revision, fields, changeKind) {
  list.push({
    household_id: suggestion.household_id,
    suggestion_id: suggestion.id,
    revision,
    ...fields,
    changed_by: state.user.id,
    change_kind: changeKind,
    created_at: currentTimestamp(),
  })
}

export function appendSuggestionComment(list, suggestion, body) {
  const clean = String(body || '').trim()
  if (!clean) return
  list.push({
    household_id: suggestion.household_id,
    suggestion_id: suggestion.id,
    author_id: state.user.id,
    body: clean,
    created_at: currentTimestamp(),
  })
}

// The database deletes suggestions linked to a permanently deleted meal or recipe.
export function removeLinkedSuggestions({ mealIds = [], recipeIds = [] }) {
  const meals = new Set(mealIds)
  const recipes = new Set(recipeIds)
  const without = (list, removed) => list.filter((x) => !removed.has(x.suggestion_id))
  const removedMeals = new Set(
    state.suggestions.filter((x) => meals.has(x.approved_meal_id)).map((x) => x.id),
  )
  const removedRecipes = new Set(
    state.recipeSuggestions.filter((x) => recipes.has(x.approved_recipe_id)).map((x) => x.id),
  )
  state.suggestions = state.suggestions.filter((x) => !removedMeals.has(x.id))
  state.comments = without(state.comments, removedMeals)
  state.revisions = without(state.revisions, removedMeals)
  state.recipeSuggestions = state.recipeSuggestions.filter((x) => !removedRecipes.has(x.id))
  state.recipeComments = without(state.recipeComments, removedRecipes)
  state.recipeRevisions = without(state.recipeRevisions, removedRecipes)
  noteSuggestionMutation()
}

export function updateSuggestionAttentionFromState() {
  // Until both lists are loaded, keep a warning the server already gave us.
  const bothLoaded = state.suggestionsSectionLoaded && state.recipeSuggestionsLoaded
  state.suggestionsNeedAttention =
    (!bothLoaded && state.suggestionsNeedAttention) ||
    state.suggestions.some(suggestionNeedsAttention) ||
    state.recipeSuggestions.some(suggestionNeedsAttention)
  updatePendingSuggestionButton()
}

export function updatePendingSuggestionButton() {
  const pending = state.suggestionsNeedAttention
  const reviewButton = document.querySelector('#pending-suggestion-review')
  const notificationDot = document.querySelector('#manage-notification-dot')
  const manageTab = document.querySelector('[data-view="catalog"]')

  if (reviewButton) reviewButton.hidden = !pending
  if (notificationDot) notificationDot.hidden = !pending
  if (manageTab) {
    manageTab.setAttribute('aria-label', pending ? 'Manage, suggestion review pending' : 'Manage')
  }
}

export function groupSuggestionHistory(revisions, comments) {
  const orderedRevisions = [...revisions].sort(
    (left, right) => new Date(left.created_at) - new Date(right.created_at),
  )
  const orderedComments = [...comments].sort(
    (left, right) => new Date(left.created_at) - new Date(right.created_at),
  )

  return orderedRevisions.map((revision, index) => {
    const revisionTime = new Date(revision.created_at)
    const nextRevision = orderedRevisions[index + 1]
    const nextRevisionTime = nextRevision ? new Date(nextRevision.created_at) : null

    return {
      revision,
      comments: orderedComments.filter((comment) => {
        const commentTime = new Date(comment.created_at)
        return commentTime >= revisionTime && (!nextRevisionTime || commentTime < nextRevisionTime)
      }),
    }
  })
}

export function renderSuggestionComments(comments) {
  if (!comments.length) return ''
  return `<div class="stack">${comments
    .map(
      (comment) => `
    <div class="comment"><strong>${escapeHtml(memberDisplayName(comment.author_id))}:</strong> ${escapeHtml(comment.body)}</div>
  `,
    )
    .join('')}</div>`
}

export function renderSuggestionConversation(s) {
  const comments = state.comments.filter((x) => x.suggestion_id === s.id)
  const revisions = state.revisions.filter((x) => x.suggestion_id === s.id)
  const groups = groupSuggestionHistory(revisions, comments)
  const current = groups.at(-1)
  const previous = groups.slice(0, -1).reverse()
  return `${renderSuggestionComments(current?.comments || [])}
    ${
      previous.length
        ? `<div class="stack suggestion-history">${previous
            .map(
              (group) => `<div class="stack">
      <div class="muted">${escapeHtml(group.revision.name)} · ${titleCase(group.revision.category)}</div>
      ${renderSuggestionComments(group.comments)}</div>`,
            )
            .join('')}</div>`
        : ''
    }`
}
