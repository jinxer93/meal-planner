import { supabase, unwrap } from './supabase.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { showConfirmDialog } from './dialogs.js'
import {
  suggestionMutationSeq,
  noteSuggestionMutation,
  patchSuggestion,
  appendSuggestionRevision,
  appendSuggestionComment,
  updateSuggestionAttentionFromState,
  sortSuggestionHistory,
  groupSuggestionHistory,
  renderSuggestionComments,
  removeLinkedSuggestions,
} from './suggestion-core.js'
import {
  state,
  currentTimestamp,
  scrollElementToTop,
  clearPlannerCache,
  captureViewport,
  restoreViewport,
} from './state.js'
import { refresh } from './refresh.js'
import {
  normaliseSearch,
  renderCatalogDisclosure,
  toggleCatalogDisclosure,
  replaceDeletedSection,
} from './meal-catalog.js'

const recipeColumns =
  'id,household_id,name,ingredients,method,notes,is_active,recycled_at,created_at,updated_at'

export async function ensureRecipes(force = false) {
  if (state.recipesLoaded && !force) return
  if (state.recipeLoadPromise && !force) return state.recipeLoadPromise
  const epoch = state.authEpoch
  const promise = supabase
    .from('recipes')
    .select(recipeColumns)
    .eq('household_id', state.household.id)
    .order('name')
    .then((result) => {
      if (epoch !== state.authEpoch) return
      // Replaced by a newer load, or abandoned because a recipe was changed meanwhile.
      if (state.recipeLoadPromise !== promise) return state.recipeLoadPromise
      state.recipes = unwrap(result)
      state.recipesLoaded = true
    })
    .finally(() => {
      if (state.recipeLoadPromise === promise) state.recipeLoadPromise = null
    })
  state.recipeLoadPromise = promise
  return promise
}

async function loadRecipeSuggestions() {
  const epoch = state.authEpoch
  const mutationSeq = suggestionMutationSeq
  const householdId = state.household.id
  const [suggestionsResult, commentsResult, revisionsResult] = await Promise.all([
    supabase
      .from('recipe_suggestions')
      .select('*')
      .eq('household_id', householdId)
      .order('updated_at', { ascending: false }),
    supabase
      .from('recipe_suggestion_comments')
      .select('*')
      .eq('household_id', householdId)
      .order('created_at'),
    supabase
      .from('recipe_suggestion_revisions')
      .select('*')
      .eq('household_id', householdId)
      .order('revision'),
  ])
  if (epoch !== state.authEpoch) return
  const suggestions = unwrap(suggestionsResult)
  const comments = unwrap(commentsResult)
  const revisions = unwrap(revisionsResult)
  // Changed locally while loading: this response may be out of date.
  if (mutationSeq !== suggestionMutationSeq) return loadRecipeSuggestions()
  state.recipeSuggestions = suggestions
  state.recipeComments = comments
  state.recipeRevisions = revisions
  state.recipeSuggestionsLoaded = true
  updateSuggestionAttentionFromState()
}

export async function ensureRecipeSuggestions(force = false) {
  if (state.recipeSuggestionsLoaded && !force) return
  if (state.recipeSuggestionLoadPromise && !force) return state.recipeSuggestionLoadPromise
  const promise = loadRecipeSuggestions().finally(() => {
    if (state.recipeSuggestionLoadPromise === promise) state.recipeSuggestionLoadPromise = null
  })
  state.recipeSuggestionLoadPromise = promise
  return promise
}

export function recipeMatchesSearch(recipe, query) {
  const q = normaliseSearch(query)
  return (
    !q ||
    [recipe.name, recipe.ingredients, recipe.method, recipe.notes].some((v) =>
      normaliseSearch(v).includes(q),
    )
  )
}
export function renderRecipeCard(r) {
  const admin = state.membership.role === 'admin'
  const open = state.expandedRecipes.has(r.id)
  return `<section class="card catalog-section" data-recipe="${r.id}"><div class="recipe-title-row"><button class="catalog-section-heading" type="button" data-recipe-toggle="${r.id}" aria-expanded="${open}"><h2>${escapeHtml(r.name)}</h2></button><button class="btn ghost small recipe-share-button share-button" type="button" data-share-recipe="${r.id}" aria-label="Share ${escapeHtml(r.name)}" title="Share"><svg class="share-icon share-icon--ios" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15V3m0 0L8 7m4-4 4 4M7 10H5.5A1.5 1.5 0 0 0 4 11.5v7A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg><svg class="share-icon share-icon--android" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="18" cy="5" r="2.5" fill="currentColor"></circle><circle cx="6" cy="12" r="2.5" fill="currentColor"></circle><circle cx="18" cy="19" r="2.5" fill="currentColor"></circle><path d="M8.2 10.8 15.8 6.3M8.2 13.2l7.6 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button></div><div class="catalog-section-content stack" ${open ? '' : 'hidden'}><h4>Ingredients</h4>${renderIngredients(r.ingredients)}<h4>Method</h4><div>${escapeHtml(r.method).replaceAll('\n', '<br>')}</div>${r.notes ? `<h4>Notes</h4><div>${escapeHtml(r.notes).replaceAll('\n', '<br>')}</div>` : ''}${admin ? `<div class="row wrap recipe-actions"><button class="btn ghost small" type="button" data-edit-recipe="${r.id}">Edit</button><button class="btn caution small" type="button" data-recycle-recipe="${r.id}">Delete</button></div>` : ''}</div></section>`
}
export function renderRecipeList() {
  const active = state.recipes
    .filter((r) => r.is_active)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return `<div class="stack">${active.map(renderRecipeCard).join('')}<div class="empty" data-recipe-empty hidden></div></div>`
}
// Shows or hides the existing cards, so that an open edit form is never rebuilt.
export function applyRecipeSearch(results) {
  const recipes = new Map(state.recipes.map((r) => [r.id, r]))
  let shown = 0
  for (const card of results.querySelectorAll('[data-recipe]')) {
    const recipe = recipes.get(card.dataset.recipe)
    const visible =
      Boolean(card.querySelector('[data-edit-recipe-form]')) ||
      Boolean(recipe && recipeMatchesSearch(recipe, state.recipeSearch))
    card.hidden = !visible
    if (visible) shown += 1
  }
  const query = state.recipeSearch.trim()
  const empty = results.querySelector('[data-recipe-empty]')
  empty.textContent = query ? `No recipes match “${query}”.` : 'No recipes saved.'
  empty.hidden = shown > 0
}
function renderDeletedRecipesSection() {
  const deleted = state.recipes.filter((r) => !r.is_active)
  if (!deleted.length) return ''
  return renderCatalogDisclosure(
    'deleted-recipes',
    'Recently Deleted',
    renderDeletedRecipes(deleted, state.membership.role === 'admin'),
  )
}
export function renderDeletedRecipes(recipes, isAdmin) {
  return `<div class="list">${recipes
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map(
      (r) =>
        `<div class="list-item row space"><strong>${escapeHtml(r.name)}</strong>${isAdmin ? `<div class="row wrap"><button class="btn secondary small" data-restore-recipe="${r.id}">Restore</button><button class="btn caution small" data-delete-recipe="${r.id}">Delete</button></div>` : ''}</div>`,
    )
    .join(
      '',
    )}</div>${isAdmin ? '<button class="btn caution recycle-delete-all" type="button" data-clear-recycle-scope="recipes">Delete All Permanently</button>' : ''}`
}
export function renderIngredients(value) {
  const rows = String(value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const commaIndex = line.lastIndexOf(',')

      if (commaIndex === -1) {
        return {
          ingredient: line,
          quantity: '',
        }
      }

      return {
        ingredient: line.slice(0, commaIndex).trim(),
        quantity: line.slice(commaIndex + 1).trim(),
      }
    })

  return `
    <div class="ingredient-table">
      ${rows
        .map(
          (row) => `
        <div class="ingredient-row">
          <span class="ingredient-name">
            ${escapeHtml(row.ingredient)}
          </span>

          ${
            row.quantity
              ? `
            <span class="ingredient-leader" aria-hidden="true"></span>
            <span class="ingredient-quantity">
              ${escapeHtml(row.quantity)}
            </span>
          `
              : ''
          }
        </div>
      `,
        )
        .join('')}
    </div>
  `
}

export function recipeShareText(recipe) {
  const ingredients = String(recipe.ingredients || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const commaIndex = line.lastIndexOf(',')
      if (commaIndex === -1) return `• ${line}`
      const ingredient = line.slice(0, commaIndex).trim()
      const quantity = line.slice(commaIndex + 1).trim()
      return quantity ? `• ${ingredient}: ${quantity}` : `• ${ingredient}`
    })
    .join('\n')
  const sections = [
    recipe.name,
    '',
    'Ingredients',
    ingredients,
    '',
    'Method',
    String(recipe.method || '').trim(),
  ]
  if (recipe.notes) sections.push('', 'Notes', String(recipe.notes).trim())
  return sections.join('\n')
}
export async function shareRecipe(event) {
  event.stopPropagation()
  const recipe = state.recipes.find((item) => item.id === event.currentTarget.dataset.shareRecipe)
  if (!recipe) {
    toast('Recipe not found.', 'error')
    return
  }
  const text = recipeShareText(recipe)
  const shareData = { title: recipe.name, text }
  if (
    typeof navigator.share === 'function' &&
    (typeof navigator.canShare !== 'function' || navigator.canShare(shareData))
  ) {
    try {
      await navigator.share(shareData)
      return
    } catch (error) {
      if (error?.name === 'AbortError') return
    }
  }
  await copyRecipeToClipboard(text)
}
export async function copyRecipeToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      toast('Recipe copied to clipboard.')
      return
    } catch {}
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.setAttribute('aria-hidden', 'true')
  textarea.style.position = 'fixed'
  textarea.style.top = '0'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)
  try {
    if (!document.execCommand('copy')) throw new Error('Copy failed')
    toast('Recipe copied to clipboard.')
  } catch {
    toast('Could not share or copy the recipe.', 'error')
  } finally {
    textarea.remove()
  }
}
export function toggleRecipeDisclosure(event) {
  const button = event.currentTarget
  const id = button.dataset.recipeToggle
  const content = button.closest('[data-recipe]').querySelector('.catalog-section-content')
  const opening = button.getAttribute('aria-expanded') !== 'true'
  if (opening) state.expandedRecipes.add(id)
  else state.expandedRecipes.delete(id)
  button.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening
}
export function editRecipe(event) {
  const recipe = state.recipes.find((r) => r.id === event.currentTarget.dataset.editRecipe)
  const content = event.currentTarget
    .closest('[data-recipe]')
    .querySelector('.catalog-section-content')
  content.innerHTML = `<form class="stack" data-edit-recipe-form="${recipe.id}"><label>Recipe name<input name="name" maxlength="64" value="${escapeHtml(recipe.name)}" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required>${escapeHtml(recipe.ingredients)}</textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required>${escapeHtml(recipe.method)}</textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3">${escapeHtml(recipe.notes || '')}</textarea></label><div class="row wrap"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-cancel-recipe-edit>Cancel</button></div></form>`
  const form = content.querySelector('form')
  form.addEventListener('submit', saveRecipeEdit)
  form
    .querySelector('[data-cancel-recipe-edit]')
    .addEventListener('click', () => closeRecipeEdit(form))
  form.querySelector('input[name="name"]').focus()
}
// Leaves other open edits and the Add Recipe form untouched.
function closeRecipeEdit(form) {
  const id = form.dataset.editRecipeForm
  form.remove()
  redrawRecipeList({ aroundEdits: true })
  document.querySelector(`[data-recipe-toggle="${id}"]`)?.focus({ preventScroll: true })
}
export async function saveRecipeEdit(event) {
  event.preventDefault()
  const form = event.currentTarget,
    button = event.submitter,
    data = new FormData(form),
    recipeId = form.dataset.editRecipeForm
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  setBusy(button, true, 'Saving...')
  try {
    const updated = unwrap(
      await supabase
        .from('recipes')
        .update({
          name: String(data.get('name')).trim(),
          ingredients: String(data.get('ingredients')).trim(),
          method: String(data.get('method')).trim(),
          notes: String(data.get('notes')).trim() || null,
        })
        .eq('id', recipeId)
        .eq('household_id', state.household.id)
        .select(recipeColumns)
        .single(),
    )
    state.recipeLoadPromise = null
    state.recipes = state.recipes.map((recipe) => (recipe.id === updated.id ? updated : recipe))
    toast('Recipe updated.')
    closeRecipeEdit(form)
    restoreViewport(viewport, `[data-recipe-toggle="${recipeId}"]`)
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}
export async function toggleRecipeRecycle(event) {
  const button = event.currentTarget
  const recipe = state.recipes.find((r) => r.id === button.dataset.recycleRecipe)
  if (
    !recipe ||
    !(await showConfirmDialog({
      title: 'Move recipe to Recently Deleted?',
      message: `“${recipe.name}” can be restored later.`,
      confirmLabel: 'Move to Recently Deleted',
    }))
  )
    return
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  setBusy(button, true, 'Deleting...')
  try {
    unwrap(await supabase.rpc('recycle_recipe', { requested_recipe_id: recipe.id }))
    state.expandedRecipes.delete(recipe.id)
    toast('Moved to Recently Deleted.')
    setRecipes(state.recipes.map((r) => (r.id === recipe.id ? { ...r, is_active: false } : r)))
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

export async function renderRecipesSection() {
  const c = document.querySelector('#manage-recipes')
  if (!c) return
  await ensureRecipes()
  c.innerHTML = `<input id="recipe-search" class="catalog-search" type="search" value="${escapeHtml(state.recipeSearch)}" placeholder="Search recipes" aria-label="Search recipes" autocomplete="off"><div id="recipe-search-results">${renderRecipeList()}</div>${renderDeletedRecipesSection()}${renderCatalogDisclosure('add-recipes', 'Add Recipe', '')}`
  applyRecipeSearch(c.querySelector('#recipe-search-results'))
  bindRecipeCatalogEvents(c)
  if (state.catalogOpenSections.has('add-recipes')) await renderRecipeAddSection()
}
// Updates the list and Recently Deleted in place. With an edit open, a background
// refresh waits for it to close; a change made here is drawn around it.
export function redrawRecipeList({ aroundEdits = false } = {}) {
  const c = document.querySelector('#manage-recipes')
  const results = c?.querySelector('#recipe-search-results')
  if (!results) return
  const deleted = replaceDeletedSection(
    c,
    'deleted-recipes',
    'add-recipes',
    renderDeletedRecipesSection(),
  )
  if (deleted) bindDeletedRecipeEvents(deleted)
  const isEditing = (card) => Boolean(card.querySelector('[data-edit-recipe-form]'))
  const cards = [...results.querySelectorAll('[data-recipe]')]
  const editing = new Map(cards.filter(isEditing).map((card) => [card.dataset.recipe, card]))
  if (editing.size && !aroundEdits) return
  const focused = document.activeElement?.closest('#recipe-search-results [data-recipe]')

  const fresh = document.createElement('template')
  fresh.innerHTML = renderRecipeList()
  for (const card of cards) if (!editing.has(card.dataset.recipe)) card.remove()
  // Cards being edited are never moved, as that would drop focus and close the keyboard.
  const list = results.firstElementChild
  let next = list.firstElementChild
  for (const card of fresh.content.querySelectorAll('[data-recipe]')) {
    const kept = editing.get(card.dataset.recipe)
    if (kept) next = kept.nextElementSibling
    else {
      list.insertBefore(card, next)
      bindRecipeItemEvents(card)
    }
  }
  applyRecipeSearch(results)
  if (focused && !focused.isConnected) {
    results
      .querySelector(`[data-recipe-toggle="${focused.dataset.recipe}"]`)
      ?.focus({ preventScroll: true })
  }
}
// Shows a change made here without reloading; a load already in progress is out of date.
function setRecipes(recipes) {
  state.recipeLoadPromise = null
  state.recipes = recipes
  redrawRecipeList({ aroundEdits: true })
}
export function bindRecipeCatalogEvents(c) {
  c.querySelector('#recipe-search')?.addEventListener('input', (event) => {
    state.recipeSearch = event.currentTarget.value
    applyRecipeSearch(c.querySelector('#recipe-search-results'))
  })
  c.querySelector('[data-catalog-toggle="add-recipes"]').addEventListener(
    'click',
    toggleCatalogDisclosure,
  )
  bindDeletedRecipeEvents(c)
  bindRecipeItemEvents(c)
}
function bindDeletedRecipeEvents(c) {
  c.querySelector('[data-catalog-toggle="deleted-recipes"]')?.addEventListener(
    'click',
    toggleCatalogDisclosure,
  )
  c.querySelectorAll('[data-restore-recipe]').forEach((b) =>
    b.addEventListener('click', restoreDeletedRecipe),
  )
  c.querySelectorAll('[data-delete-recipe]').forEach((b) =>
    b.addEventListener('click', permanentlyDeleteRecipe),
  )
  c.querySelectorAll('[data-clear-recycle-scope]').forEach((b) =>
    b.addEventListener('click', confirmScopedRecycleClear),
  )
}
export function bindRecipeItemEvents(c) {
  c.querySelectorAll('[data-recipe-toggle]').forEach((b) =>
    b.addEventListener('click', toggleRecipeDisclosure),
  )
  c.querySelectorAll('[data-share-recipe]').forEach((b) => b.addEventListener('click', shareRecipe))
  c.querySelectorAll('[data-edit-recipe]').forEach((b) => b.addEventListener('click', editRecipe))
  c.querySelectorAll('[data-recycle-recipe]').forEach((b) =>
    b.addEventListener('click', toggleRecipeRecycle),
  )
}
export async function renderRecipeAddSection() {
  const c = document.querySelector('#catalog-section-add-recipes')
  if (!c) return
  const admin = state.membership.role === 'admin'
  await ensureRecipeSuggestions()
  c.innerHTML = `<form id="recipe-form" class="stack"><label>Recipe name<input name="name" maxlength="64" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required></textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required></textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3"></textarea></label><button class="btn" type="submit">${admin ? 'Add recipe' : 'Submit suggestion'}</button></form><div id="recipe-suggestion-history" class="stack suggestion-list-block"><h3>${admin ? 'Review Suggestions' : 'My Suggestions'}</h3>${renderRecipeSuggestionHistory()}</div>`
  c.querySelector('#recipe-form').addEventListener('submit', saveRecipe)
  c.querySelectorAll('[data-recipe-action]').forEach((b) =>
    b.addEventListener('click', recipeSuggestionAction),
  )
}

export function renderRecipeConversation(r) {
  const comments = state.recipeComments.filter((x) => x.suggestion_id === r.id)
  const revisions = state.recipeRevisions.filter((x) => x.suggestion_id === r.id)
  const groups = groupSuggestionHistory(revisions, comments)
  const current = groups.at(-1)
  const previous = groups.slice(0, -1).reverse()
  return `${renderSuggestionComments(current?.comments || [])}
    ${previous.length ? `<div class="stack suggestion-history">${previous.map((group) => `<div class="stack"><div class="muted">${escapeHtml(group.revision.name)}</div>${renderSuggestionComments(group.comments)}</div>`).join('')}</div>` : ''}`
}
export function renderRecipeSuggestionHistory() {
  const admin = state.membership.role === 'admin'
  const source = admin
    ? state.recipeSuggestions
    : state.recipeSuggestions.filter((x) => x.suggested_by === state.user.id)
  const visible = sortSuggestionHistory(source, admin)
  return `<div class="list">${visible.map((r) => `<article class="list-item stack" data-recipe-suggestion="${r.id}"><div class="row space"><strong>${escapeHtml(r.name)}</strong><span class="badge ${r.status}">${escapeHtml(r.status)}</span></div><div class="muted">Recipe</div>${renderRecipeConversation(r)}<div class="row wrap">${r.status === 'returned' && r.suggested_by === state.user.id ? '<button class="btn secondary small" data-recipe-action="edit">Review</button>' : ''}${['submitted', 'returned'].includes(r.status) && r.suggested_by === state.user.id ? '<button class="btn caution small" data-recipe-action="withdraw">Withdraw</button>' : ''}${admin && r.status === 'submitted' ? '<button class="btn secondary small" data-recipe-action="review">Review</button>' : ''}</div></article>`).join('') || '<div class="empty">No recipe suggestions.</div>'}</div>`
}
export function renderRecipeSuggestionHistoryList() {
  const h = document.querySelector('#recipe-suggestion-history')
  if (!h) return
  h.innerHTML = `<h3>${state.membership.role === 'admin' ? 'Review Suggestions' : 'My Suggestions'}</h3>${renderRecipeSuggestionHistory()}`
  h.querySelectorAll('[data-recipe-action]').forEach((b) =>
    b.addEventListener('click', recipeSuggestionAction),
  )
}
export async function saveRecipe(event) {
  event.preventDefault()
  const button = event.submitter
  const form = event.currentTarget
  const data = new FormData(form)
  const args = {
    name: String(data.get('name')).trim(),
    ingredients: String(data.get('ingredients')).trim(),
    method: String(data.get('method')).trim(),
    notes: String(data.get('notes')).trim() || null,
  }
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  setBusy(button, true, 'Saving...')

  try {
    if (state.membership.role === 'admin') {
      const added = unwrap(
        await supabase
          .from('recipes')
          .insert({ household_id: state.household.id, ...args, created_by: state.user.id })
          .select(recipeColumns)
          .single(),
      )
      toast('Recipe added.')
      form.reset()
      setBusy(button, false)
      setRecipes([...state.recipes.filter((r) => r.id !== added.id), added])
      restoreViewport(viewport, '#recipe-form input[name="name"]')
      return
    }

    const suggestionId = unwrap(
      await supabase.rpc('create_recipe_suggestion', {
        requested_household_id: state.household.id,
        suggested_name: args.name,
        suggested_ingredients: args.ingredients,
        suggested_method: args.method,
        suggested_notes: args.notes,
      }),
    )
    const now = currentTimestamp()
    state.recipeSuggestions.unshift({
      id: suggestionId,
      household_id: state.household.id,
      suggested_by: state.user.id,
      name: args.name,
      ingredients: args.ingredients,
      method: args.method,
      notes: args.notes,
      status: 'submitted',
      revision: 1,
      submitted_at: now,
      reviewed_by: null,
      reviewed_at: null,
      approved_recipe_id: null,
      created_at: now,
      updated_at: now,
    })
    noteSuggestionMutation()
    updateSuggestionAttentionFromState()
    toast('Suggestion submitted.')
    renderRecipeSuggestionHistoryList()
    document.querySelector('#recipe-form')?.reset()
    setBusy(button, false)
    restoreViewport(viewport, '#recipe-form input[name="name"]')
    confirmRecipeSuggestionRow(suggestionId)
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

export function confirmRecipeSuggestionRow(suggestionId) {
  const mutationSeq = suggestionMutationSeq
  void supabase
    .from('recipe_suggestions')
    .select('*')
    .eq('id', suggestionId)
    .single()
    .then((result) => {
      const row = unwrap(result)
      if (mutationSeq !== suggestionMutationSeq) return
      const index = state.recipeSuggestions.findIndex((x) => x.id === suggestionId)
      if (index === -1) return
      state.recipeSuggestions[index] = row
      if (document.querySelector('#recipe-suggestion-history')) renderRecipeSuggestionHistoryList()
    })
    .catch((error) => {
      console.error('Could not confirm the new recipe suggestion.', error)
    })
}

export async function recipeSuggestionAction(event) {
  const button = event.currentTarget
  const id = button.closest('[data-recipe-suggestion]').dataset.recipeSuggestion
  const suggestion = state.recipeSuggestions.find((item) => item.id === id)
  if (button.dataset.recipeAction === 'withdraw') {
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
    try {
      unwrap(await supabase.rpc('withdraw_recipe_suggestion', { requested_suggestion_id: id }))
      patchSuggestion(state.recipeSuggestions, id, {
        status: 'withdrawn',
        updated_at: currentTimestamp(),
      })
      toast('Suggestion withdrawn.')
      updateSuggestionAttentionFromState()
      renderRecipeSuggestionHistoryList()
      scrollElementToTop(document.querySelector('#recipe-suggestion-history'), 'auto')
      document.querySelector('[data-catalog-toggle="add-recipes"]')?.focus({ preventScroll: true })
    } catch (error) {
      setBusy(button, false)
      toast(errorMessage(error), 'error')
    }
    return
  }
  showRecipeReview(suggestion, button.dataset.recipeAction === 'review')
}

export function showRecipeReview(suggestion, admin) {
  const container = document.querySelector('#catalog-section-add-recipes')
  container.innerHTML = `<section class="card stack"><h3>${admin ? 'Review' : 'Revise and resubmit'}</h3>${renderRecipeConversation(suggestion)}<form id="recipe-review-form" class="stack"><label>Recipe name<input name="name" maxlength="64" value="${escapeHtml(suggestion.name)}" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required>${escapeHtml(suggestion.ingredients)}</textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required>${escapeHtml(suggestion.method)}</textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3">${escapeHtml(suggestion.notes || '')}</textarea></label>${admin ? '<label>Reason for return/rejection<textarea name="reason" maxlength="128" rows="3"></textarea></label>' : '<label>Reply (optional)<textarea name="reply" maxlength="128" rows="3"></textarea></label>'}<div class="row wrap"><button class="btn" type="submit">${admin ? 'Approve' : 'Resubmit'}</button>${admin ? '<button class="btn secondary" type="button" data-recipe-decision="return">Return</button><button class="btn caution" type="button" data-recipe-decision="reject">Reject</button>' : ''}<button class="btn ghost" type="button" id="cancel-recipe-review">Cancel</button></div></form></section>`
  scrollElementToTop(container.firstElementChild)
  container.querySelector('#cancel-recipe-review').onclick = () => renderRecipeAddSection()
  const form = container.querySelector('#recipe-review-form')

  form.onsubmit = async (event) => {
    event.preventDefault()
    const data = new FormData(form)
    const button = event.submitter
    const name = String(data.get('name')).trim()
    const ingredients = String(data.get('ingredients')).trim()
    const method = String(data.get('method')).trim()
    const notes = String(data.get('notes')).trim() || null
    const args = { requested_suggestion_id: suggestion.id }
    if (admin) {
      Object.assign(args, {
        approved_name: name,
        approved_ingredients: ingredients,
        approved_method: method,
        approved_notes: notes,
      })
    } else {
      Object.assign(args, {
        revised_name: name,
        revised_ingredients: ingredients,
        revised_method: method,
        revised_notes: notes,
        member_reply: String(data.get('reply')).trim() || null,
      })
    }
    setBusy(button, true, admin ? 'Approving...' : 'Resubmitting...')
    try {
      const result = unwrap(
        await supabase.rpc(
          admin ? 'approve_recipe_suggestion' : 'resubmit_recipe_suggestion',
          args,
        ),
      )
      const changedAt = currentTimestamp()
      if (admin) {
        const approved = {
          id: result,
          household_id: state.household.id,
          name,
          ingredients,
          method,
          notes,
          created_by: state.user.id,
          is_active: true,
          recycled_at: null,
          created_at: changedAt,
          updated_at: changedAt,
        }
        setRecipes([...state.recipes.filter((recipe) => recipe.id !== result), approved])
        let revision = suggestion.revision
        if (
          name !== suggestion.name ||
          ingredients !== suggestion.ingredients ||
          method !== suggestion.method ||
          notes !== (suggestion.notes || null)
        ) {
          revision += 1
          appendSuggestionRevision(
            state.recipeRevisions,
            suggestion,
            revision,
            { name, ingredients, method, notes },
            'admin_edit_approve',
          )
        }
        patchSuggestion(state.recipeSuggestions, suggestion.id, {
          name,
          ingredients,
          method,
          notes,
          status: 'approved',
          revision,
          approved_recipe_id: result,
          reviewed_by: state.user.id,
          reviewed_at: changedAt,
          updated_at: changedAt,
        })
        toast('Recipe approved.')
      } else {
        const nextRevision = suggestion.revision + 1
        appendSuggestionRevision(
          state.recipeRevisions,
          suggestion,
          nextRevision,
          { name, ingredients, method, notes },
          'member_resubmit',
        )
        appendSuggestionComment(state.recipeComments, suggestion, args.member_reply)
        patchSuggestion(state.recipeSuggestions, suggestion.id, {
          name,
          ingredients,
          method,
          notes,
          status: 'submitted',
          revision: nextRevision,
          submitted_at: changedAt,
          reviewed_by: null,
          reviewed_at: null,
          updated_at: changedAt,
        })
        toast('Suggestion resubmitted.')
      }
      updateSuggestionAttentionFromState()
      await renderRecipeAddSection()
      scrollElementToTop(document.querySelector('#recipe-suggestion-history'), 'auto')
      document.querySelector('[data-catalog-toggle="add-recipes"]')?.focus({ preventScroll: true })
    } catch (error) {
      setBusy(button, false)
      toast(errorMessage(error), 'error')
    }
  }

  container.querySelectorAll('[data-recipe-decision]').forEach((button) => {
    button.onclick = async () => {
      const reason = String(new FormData(form).get('reason')).trim()
      if (!reason) {
        toast('Reason is required.', 'error')
        return
      }
      const rejecting = button.dataset.recipeDecision === 'reject'
      setBusy(button, true, rejecting ? 'Rejecting...' : 'Returning...')
      try {
        unwrap(
          await supabase.rpc(rejecting ? 'reject_recipe_suggestion' : 'return_recipe_suggestion', {
            requested_suggestion_id: suggestion.id,
            [rejecting ? 'rejection_comment' : 'review_comment']: reason,
          }),
        )
        appendSuggestionComment(state.recipeComments, suggestion, reason)
        patchSuggestion(state.recipeSuggestions, suggestion.id, {
          status: rejecting ? 'rejected' : 'returned',
          reviewed_by: state.user.id,
          reviewed_at: currentTimestamp(),
          updated_at: currentTimestamp(),
        })
        toast(rejecting ? 'Suggestion rejected.' : 'Suggestion returned.')
        updateSuggestionAttentionFromState()
        await renderRecipeAddSection()
        scrollElementToTop(document.querySelector('#recipe-suggestion-history'), 'auto')
        document
          .querySelector('[data-catalog-toggle="add-recipes"]')
          ?.focus({ preventScroll: true })
      } catch (error) {
        setBusy(button, false)
        toast(errorMessage(error), 'error')
      }
    }
  })
}

export async function restoreDeletedRecipe(event) {
  const id = event.currentTarget.dataset.restoreRecipe
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  try {
    unwrap(await supabase.rpc('restore_recipe', { requested_recipe_id: id }))
    toast('Recipe restored.')
    setRecipes(state.recipes.map((r) => (r.id === id ? { ...r, is_active: true } : r)))
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

export async function permanentlyDeleteRecipe(event) {
  const id = event.currentTarget.dataset.deleteRecipe
  const item = state.recipes.find((r) => r.id === id)
  if (
    !item ||
    !(await showConfirmDialog({
      title: 'Permanently delete recipe?',
      message: `“${item.name}” and linked suggestion records will be removed. This cannot be undone.`,
    }))
  )
    return
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  try {
    unwrap(await supabase.rpc('permanently_delete_recipe', { requested_recipe_id: id }))
    removeLinkedSuggestions({ recipeIds: [id] })
    state.expandedRecipes.delete(id)
    toast('Recipe permanently deleted.')
    setRecipes(state.recipes.filter((r) => r.id !== id))
    renderRecipeSuggestionHistoryList()
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

export async function confirmScopedRecycleClear(event) {
  const scope = event.currentTarget.dataset.clearRecycleScope
  const recycled = (scope === 'meals' ? state.meals : state.recipes).filter((x) => !x.is_active)
  const recycledIds = recycled.map((x) => x.id)
  if (
    !(await showConfirmDialog({
      title: `Delete all recycled ${scope}?`,
      message: `This permanently removes ${recycled.length} recycled ${scope} and linked records. This cannot be undone.`,
      confirmLabel: 'Delete All Permanently',
    }))
  )
    return
  const anchor =
    scope === 'recipes' ? '[data-manage-toggle="recipes"]' : '[data-manage-toggle="meals"]'
  const viewport = captureViewport(anchor)
  try {
    const result = unwrap(
      await supabase.rpc('clear_recycle_bin', {
        requested_household_id: state.household.id,
        requested_scope: scope,
      }),
    )
    removeLinkedSuggestions(
      scope === 'meals' ? { mealIds: recycledIds } : { recipeIds: recycledIds },
    )
    toast(`Deleted ${result[scope] || 0} recycled ${scope}.`)
    if (scope === 'recipes') {
      setRecipes(state.recipes.filter((r) => !recycledIds.includes(r.id)))
      renderRecipeSuggestionHistoryList()
    } else refresh.meals(state.meals.filter((m) => !recycledIds.includes(m.id)))
    restoreViewport(viewport, anchor)
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
