import { supabase, unwrap } from './supabase.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { showConfirmDialog } from './dialogs.js'
import {
  state,
  enabledMealCategories,
  titleCase,
  scrollElementToTop,
  currentTimestamp,
  clearPlannerCache,
} from './state.js'
import {
  suggestionMutationSeq,
  noteSuggestionMutation,
  patchSuggestion,
  appendSuggestionRevision,
  appendSuggestionComment,
  updateSuggestionAttentionFromState,
  sortSuggestionHistory,
  renderSuggestionConversation,
} from './suggestion-core.js'
import { addMeal, renderMealCategoryResults, bindMealCategoryEvents } from './meal-catalog.js'

export function ensureSuggestionData(force = false) {
  if (state.suggestionsSectionLoaded && !force) {
    return Promise.resolve()
  }

  if (state.suggestionLoadPromise && !force) {
    return state.suggestionLoadPromise
  }

  const loadPromise = loadSuggestionData()
    .then((applied) => {
      if (applied) state.suggestionsSectionLoaded = true
    })
    .finally(() => {
      if (state.suggestionLoadPromise === loadPromise) {
        state.suggestionLoadPromise = null
      }
    })

  state.suggestionLoadPromise = loadPromise
  return loadPromise
}

function startSuggestionPreload() {
  requestAnimationFrame(() => {
    void ensureSuggestionData().catch((error) => {
      console.error('Could not preload suggestions.', error)
    })
  })
}

export async function loadSuggestionData() {
  const epoch = state.authEpoch
  const mutationSeq = suggestionMutationSeq
  const suggestions = unwrap(
    await supabase
      .from('meal_suggestions')
      .select('*')
      .eq('household_id', state.household.id)
      .order('updated_at', { ascending: false }),
  )
  const ids = suggestions.map((x) => x.id)
  if (!ids.length) {
    if (epoch !== state.authEpoch || mutationSeq !== suggestionMutationSeq) return false
    state.suggestions = suggestions
    state.comments = []
    state.revisions = []
    updateSuggestionAttentionFromState()
    return true
  }
  const [commentsResult, revisionsResult] = await Promise.all([
    supabase
      .from('meal_suggestion_comments')
      .select('*')
      .eq('household_id', state.household.id)
      .in('suggestion_id', ids)
      .order('created_at'),
    supabase
      .from('meal_suggestion_revisions')
      .select('*')
      .eq('household_id', state.household.id)
      .in('suggestion_id', ids)
      .order('revision'),
  ])
  const comments = unwrap(commentsResult)
  const revisions = unwrap(revisionsResult)
  if (epoch !== state.authEpoch || mutationSeq !== suggestionMutationSeq) return false
  state.suggestions = suggestions
  state.comments = comments
  state.revisions = revisions
  updateSuggestionAttentionFromState()
  return true
}

export async function renderSuggestionsSection(forceLoad = false) {
  const container = document.querySelector('#suggestions-section-content')
  if (!container) return

  const isAdmin = state.membership.role === 'admin'
  const rememberedCategory =
    sessionStorage.getItem(isAdmin ? 'mealPlannerMealCategory' : 'mealPlannerSuggestionCategory') ||
    'breakfast'

  container.innerHTML = `
    <div class="stack">
      ${
        isAdmin
          ? `
        <form id="meal-form" class="grid2">
          <label>Name<input name="name" maxlength="64" required></label>
          <label>Category<select id="meal-category" name="category">${enabledMealCategories()
            .map(
              (x) =>
                `<option value="${x}" ${x === rememberedCategory ? 'selected' : ''}>${titleCase(x)}</option>`,
            )
            .join('')}</select></label>
          <button class="btn" type="submit">Add meal</button>
        </form>`
          : `
        <form id="inline-suggestion-form" class="grid2">
          <label>Meal name<input name="name" maxlength="64" autocomplete="off" required></label>
          <label>Category<select name="category">${enabledMealCategories()
            .map(
              (x) =>
                `<option value="${x}" ${x === rememberedCategory ? 'selected' : ''}>${titleCase(x)}</option>`,
            )
            .join('')}</select></label>
          <button class="btn" type="submit">Submit suggestion</button>
        </form>`
      }
    </div>
    <div id="suggestion-history" class="stack suggestion-list-block">
      <div><h3>${isAdmin ? 'Review Suggestions' : 'My Suggestions'}</h3><p class="muted">Loading...</p></div>
    </div>`

  container.querySelector('#meal-form')?.addEventListener('submit', addMeal)
  container
    .querySelector('#inline-suggestion-form')
    ?.addEventListener('submit', submitInlineSuggestion)

  if (forceLoad || !state.suggestionsSectionLoaded) {
    const history = container.querySelector('#suggestion-history')
    history.setAttribute('aria-busy', 'true')
    await ensureSuggestionData(forceLoad)
  }

  renderSuggestionHistory()
}

export function renderSuggestionHistory() {
  const history = document.querySelector('#suggestion-history')
  if (!history) return

  const isAdmin = state.membership.role === 'admin'
  const visible = isAdmin
    ? sortSuggestionHistory(state.suggestions, isAdmin)
    : sortSuggestionHistory(
        state.suggestions.filter((x) => x.suggested_by === state.user.id),
        isAdmin,
      )

  history.innerHTML = `
    <div><h3>${isAdmin ? 'Review Suggestions' : 'My Suggestions'}</h3></div>
    <div class="list">${visible.length ? visible.map(renderSuggestion).join('') : '<div class="empty">No pending suggestions.</div>'}</div>`
  history.removeAttribute('aria-busy')
  history
    .querySelectorAll('[data-action]')
    .forEach((button) => button.addEventListener('click', suggestionAction))
}

export async function submitInlineSuggestion(event) {
  event.preventDefault()
  const button = event.submitter
  const form = new FormData(event.currentTarget)
  const category = String(form.get('category'))
  const name = String(form.get('name')).trim()
  sessionStorage.setItem('mealPlannerSuggestionCategory', category)
  setBusy(button, true, 'Submitting...')

  try {
    const suggestionId = unwrap(
      await supabase.rpc('create_meal_suggestion', {
        requested_household_id: state.household.id,
        suggested_name: name,
        suggested_category: category,
      }),
    )
    const now = currentTimestamp()
    state.suggestions.unshift({
      id: suggestionId,
      household_id: state.household.id,
      suggested_by: state.user.id,
      category,
      name,
      status: 'submitted',
      revision: 1,
      submitted_at: now,
      reviewed_by: null,
      reviewed_at: null,
      approved_meal_id: null,
      created_at: now,
      updated_at: now,
    })
    noteSuggestionMutation()
    updateSuggestionAttentionFromState()
    toast('Suggestion submitted.')
    renderSuggestionHistory()
    setBusy(button, false)
    const input = document.querySelector('#inline-suggestion-form input[name="name"]')
    if (input) {
      input.value = ''
      input.focus()
    }
    confirmSuggestionRow(suggestionId)
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

export function confirmSuggestionRow(suggestionId) {
  const mutationSeq = suggestionMutationSeq
  void supabase
    .from('meal_suggestions')
    .select('*')
    .eq('id', suggestionId)
    .single()
    .then((result) => {
      const row = unwrap(result)
      if (mutationSeq !== suggestionMutationSeq) return
      const index = state.suggestions.findIndex((x) => x.id === suggestionId)
      if (index === -1) return
      state.suggestions[index] = row
      if (document.querySelector('#suggestion-history')) renderSuggestionHistory()
    })
    .catch((error) => {
      console.error('Could not confirm the new suggestion.', error)
    })
}

export function renderSuggestion(s) {
  const isAdmin = state.membership.role === 'admin'
  const own = s.suggested_by === state.user.id
  const canEdit = own && s.status === 'returned'
  const canWithdraw = own && ['submitted', 'returned'].includes(s.status)
  return `<article class="list-item stack" data-suggestion="${s.id}">
    <div class="row space"><strong>${escapeHtml(s.name)}</strong><span class="badge ${s.status}">${escapeHtml(s.status)}</span></div>
    <div class="muted">${titleCase(s.category)}</div>
    ${renderSuggestionConversation(s)}
    <div class="row wrap">
      ${canEdit ? '<button class="btn secondary small" data-action="edit">Review</button>' : ''}
      ${canWithdraw ? '<button class="btn caution small" data-action="withdraw">Withdraw</button>' : ''}
      ${isAdmin && s.status === 'submitted' ? '<button class="btn secondary small" data-action="review">Review</button>' : ''}
    </div>
  </article>`
}

export async function suggestionAction(event) {
  const button = event.currentTarget
  const id = button.closest('[data-suggestion]').dataset.suggestion
  const suggestion = state.suggestions.find((x) => x.id === id)
  try {
    if (button.dataset.action === 'withdraw') {
      if (
        !(await showConfirmDialog({
          title: 'Withdraw this suggestion?',
          message: 'It moves to your history and cannot be resubmitted. This cannot be undone.',
          confirmLabel: 'Withdraw',
          confirmClass: 'btn caution',
        }))
      )
        return
      setBusy(button, true, 'Withdrawing...')
      unwrap(await supabase.rpc('withdraw_meal_suggestion', { requested_suggestion_id: id }))
      patchSuggestion(state.suggestions, id, {
        status: 'withdrawn',
        updated_at: currentTimestamp(),
      })
    } else if (button.dataset.action === 'edit') {
      showSuggestionEdit(suggestion)
      return
    } else if (button.dataset.action === 'review') {
      showAdminReview(suggestion)
      return
    }
    toast('Suggestion updated.')
    updateSuggestionAttentionFromState()
    await renderSuggestionsSection()
    document.querySelector('[data-catalog-toggle="suggestions"]')?.focus({ preventScroll: true })
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

export function restoreSuggestionPosition(suggestionId, action, previousTop) {
  requestAnimationFrame(() => {
    const article = document.querySelector(`[data-suggestion="${suggestionId}"]`)
    if (!article) return

    const currentTop = article.getBoundingClientRect().top
    window.scrollBy({ top: currentTop - previousTop, left: 0, behavior: 'auto' })
    article.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true })
  })
}

export function showSuggestionEdit(s) {
  const returnTop =
    document.querySelector(`[data-suggestion="${s.id}"]`)?.getBoundingClientRect().top ?? 0
  document.querySelector('#suggestions-section-content').innerHTML =
    `<section class="card stack"><h2>Revise and resubmit</h2>
    <form id="edit-suggestion" class="stack">
      <label>Meal name<input name="name" maxlength="64" value="${escapeHtml(s.name)}" required></label>
      <label>Category<select name="category">${[...new Set([...enabledMealCategories(), s.category])].map((x) => `<option value="${x}" ${x === s.category ? 'selected' : ''}>${titleCase(x)}</option>`).join('')}</select></label>
      <label>Reply (optional)<textarea name="reply" maxlength="128" rows="3"></textarea></label>
      <div class="row wrap"><button class="btn" type="submit">Resubmit</button><button id="cancel" class="btn ghost" type="button">Cancel</button></div>
    </form></section>`
  scrollElementToTop(document.querySelector('#suggestions-section-content')?.firstElementChild)
  document.querySelector('#cancel').addEventListener('click', async () => {
    await renderSuggestionsSection()
    restoreSuggestionPosition(s.id, 'edit', returnTop)
  })
  document.querySelector('#edit-suggestion').addEventListener('submit', async (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const button = event.submitter
    setBusy(button, true, 'Saving...')
    try {
      const name = String(form.get('name')).trim(),
        category = form.get('category'),
        reply = String(form.get('reply') || '').trim() || null
      const args = {
        requested_suggestion_id: s.id,
        revised_name: name,
        revised_category: category,
        member_reply: reply,
      }
      unwrap(await supabase.rpc('resubmit_meal_suggestion', args))
      const nextRevision = s.revision + 1,
        changedAt = currentTimestamp()
      appendSuggestionRevision(
        state.revisions,
        s,
        nextRevision,
        { category, name },
        'member_resubmit',
      )
      appendSuggestionComment(state.comments, s, reply)
      patchSuggestion(state.suggestions, s.id, {
        name,
        category,
        status: 'submitted',
        revision: nextRevision,
        submitted_at: changedAt,
        reviewed_by: null,
        reviewed_at: null,
        updated_at: changedAt,
      })
      toast('Resubmitted.')
      updateSuggestionAttentionFromState()
      await renderSuggestionsSection()
      scrollElementToTop(document.querySelector('#suggestion-history'), 'auto')
      document.querySelector('[data-catalog-toggle="suggestions"]')?.focus({ preventScroll: true })
    } catch (error) {
      setBusy(button, false)
      toast(errorMessage(error), 'error')
    }
  })
}

export function showAdminReview(s) {
  const returnTop =
    document.querySelector(`[data-suggestion="${s.id}"]`)?.getBoundingClientRect().top ?? 0
  const container = document.querySelector('#suggestions-section-content')
  container.innerHTML = `<section class="card stack"><h3>Review</h3>
    <div class="list-item stack">
      <div class="row space"><strong>${escapeHtml(s.name)}</strong><span class="badge ${s.status}">${escapeHtml(s.status)}</span></div>
      <div class="muted">${titleCase(s.category)}</div>${renderSuggestionConversation(s)}
    </div>
    <form id="review-form" class="stack">
      <label>Meal name<input name="name" maxlength="64" value="${escapeHtml(s.name)}" required></label>
      <label>Category<select name="category">${[...new Set([...enabledMealCategories(), s.category])].map((x) => `<option value="${x}" ${x === s.category ? 'selected' : ''}>${titleCase(x)}</option>`).join('')}</select></label>
      <div class="row wrap">
        <button class="btn" type="submit">Approve</button>
        <button class="btn secondary" type="button" data-decision="return">Return</button>
        <button class="btn caution" type="button" data-decision="reject">Reject</button>
        <button id="cancel-review" class="btn ghost" type="button">Cancel</button>
      </div>
      <div id="decision-panel" class="stack" hidden>
        <label><span id="decision-label">Reason</span><textarea id="decision-reason" maxlength="128" rows="3"></textarea></label>
        <div class="row wrap"><button id="confirm-decision" class="btn" type="button"></button><button id="cancel-decision" class="btn ghost" type="button">Cancel</button></div>
      </div>
    </form></section>`
  scrollElementToTop(container.firstElementChild)
  const form = container.querySelector('#review-form'),
    panel = container.querySelector('#decision-panel'),
    reason = container.querySelector('#decision-reason'),
    confirmButton = container.querySelector('#confirm-decision')
  let decision = null
  container.querySelector('#cancel-review').addEventListener('click', async () => {
    await renderSuggestionsSection()
    restoreSuggestionPosition(s.id, 'review', returnTop)
  })
  container.querySelector('#cancel-decision').addEventListener('click', () => {
    decision = null
    panel.hidden = true
    reason.value = ''
  })
  container.querySelectorAll('[data-decision]').forEach((button) =>
    button.addEventListener('click', () => {
      decision = button.dataset.decision
      panel.hidden = false
      container.querySelector('#decision-label').textContent =
        decision === 'reject' ? 'Rejection reason' : 'Return reason'
      confirmButton.textContent = decision === 'reject' ? 'Reject permanently' : 'Confirm Return'
      confirmButton.className = decision === 'reject' ? 'btn danger' : 'btn secondary'
      reason.focus()
    }),
  )
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const data = new FormData(form),
      button = event.submitter
    setBusy(button, true, 'Approving...')
    try {
      const approvedName = String(data.get('name')).trim()
      const approvedCategory = data.get('category')
      const newMealId = unwrap(
        await supabase.rpc('approve_meal_suggestion', {
          requested_suggestion_id: s.id,
          approved_name: approvedName,
          approved_category: approvedCategory,
        }),
      )
      state.meals.push({
        id: newMealId,
        household_id: state.household.id,
        category: approvedCategory,
        name: approvedName,
        is_active: true,
        recycled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      state.mealsLoaded = true
      let revision = s.revision
      if (approvedName !== s.name || approvedCategory !== s.category) {
        revision += 1
        appendSuggestionRevision(
          state.revisions,
          s,
          revision,
          { category: approvedCategory, name: approvedName },
          'admin_edit_approve',
        )
      }
      patchSuggestion(state.suggestions, s.id, {
        name: approvedName,
        category: approvedCategory,
        status: 'approved',
        revision,
        approved_meal_id: newMealId,
        reviewed_by: state.user.id,
        reviewed_at: currentTimestamp(),
        updated_at: currentTimestamp(),
      })
      clearPlannerCache()
      toast('Meal approved.')
      updateSuggestionAttentionFromState()
      await renderSuggestionsSection()
      const root = document.querySelector('#manage-meals')
      const results = root?.querySelector('#meal-category-results')
      if (root && results) {
        results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
        bindMealCategoryEvents(root)
      }
      scrollElementToTop(document.querySelector('#suggestion-history'), 'auto')
      document.querySelector('[data-catalog-toggle="suggestions"]')?.focus({ preventScroll: true })
    } catch (error) {
      setBusy(button, false)
      toast(errorMessage(error), 'error')
    }
  })
  confirmButton.addEventListener('click', async () => {
    const comment = reason.value.trim()
    if (!comment) {
      reason.focus()
      return
    }
    setBusy(confirmButton, true, decision === 'reject' ? 'Rejecting...' : 'Returning...')
    try {
      const status = decision === 'reject' ? 'rejected' : 'returned'
      if (decision === 'reject') {
        unwrap(
          await supabase.rpc('reject_meal_suggestion', {
            requested_suggestion_id: s.id,
            rejection_comment: comment,
          }),
        )
        toast('Suggestion rejected.')
      } else {
        unwrap(
          await supabase.rpc('return_meal_suggestion', {
            requested_suggestion_id: s.id,
            review_comment: comment,
          }),
        )
        toast('Suggestion returned.')
      }
      appendSuggestionComment(state.comments, s, comment)
      patchSuggestion(state.suggestions, s.id, {
        status,
        reviewed_by: state.user.id,
        reviewed_at: currentTimestamp(),
        updated_at: currentTimestamp(),
      })
      updateSuggestionAttentionFromState()
      await renderSuggestionsSection()
      scrollElementToTop(document.querySelector('#suggestion-history'), 'auto')
      document.querySelector('[data-catalog-toggle="suggestions"]')?.focus({ preventScroll: true })
    } catch (error) {
      setBusy(confirmButton, false)
      toast(errorMessage(error), 'error')
    }
  })
}
