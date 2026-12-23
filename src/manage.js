import { supabase, unwrap } from './supabase.js'
import { escapeHtml, toast, errorMessage } from './ui.js'
import { showConfirmDialog, confirmDiscardChanges } from './dialogs.js'
import {
  state,
  allMealCategories,
  titleCase,
  scrollBehavior,
  captureViewport,
  restoreViewport,
  clearPlannerCache,
} from './state.js'
import {
  suggestionNeedsAttention,
  updatePendingSuggestionButton,
  removeLinkedSuggestions,
} from './suggestion-core.js'
import {
  renderCatalogDisclosure,
  renderMealCategoryResults,
  bindMealCategoryEvents,
  replaceDeletedSection,
} from './meal-catalog.js'
import {
  ensureSuggestionData,
  renderSuggestionsSection,
  renderSuggestionHistory,
} from './suggestions.js'
import {
  ensureRecipes,
  ensureRecipeSuggestions,
  renderRecipesSection,
  confirmScopedRecycleClear,
} from './recipes.js'
import { renderSettingsContent, bindSettingsEvents } from './settings.js'

export async function loadMeals(force = false) {
  if (state.mealsLoaded && !force) return
  const epoch = state.authEpoch
  const meals = unwrap(
    await supabase
      .from('meals')
      .select('id,household_id,category,name,is_active,recycled_at,created_at')
      .eq('household_id', state.household.id)
      .order('name'),
  )
  if (epoch !== state.authEpoch) return
  state.meals = meals
  state.mealsLoaded = true
}

export function startManagePreloads() {
  requestAnimationFrame(() => {
    void Promise.allSettled([ensureRecipes(), ensureSuggestionData(), ensureRecipeSuggestions()])
  })
}

export function renderManageDisclosure(key, label, content) {
  const open = state.manageOpenSections.has(key)
  return `<section class="card catalog-section"><button class="catalog-section-heading" type="button" data-manage-toggle="${key}" aria-expanded="${open}"><h2>${escapeHtml(label)}</h2></button><div id="manage-${key}" class="catalog-section-content" ${open ? '' : 'hidden'}>${content}</div></section>`
}
export function renderMealsCatalog(isAdmin) {
  return `<input id="meal-search" class="catalog-search" type="search" value="${escapeHtml(state.mealSearch)}" placeholder="Search meals" aria-label="Search meals" autocomplete="off"><div id="meal-category-results" class="stack">${renderMealCategoryResults(isAdmin)}</div>${renderDeletedMealsSection(isAdmin)}${renderCatalogDisclosure('suggestions', 'Add Meal', '')}`
}
function renderDeletedMealsSection(isAdmin) {
  const deleted = state.meals.filter((m) => !m.is_active)
  if (!deleted.length) return ''
  return renderCatalogDisclosure(
    'deleted-meals',
    'Recently Deleted',
    renderDeletedMeals(deleted, isAdmin),
  )
}
export function renderDeletedMeals(meals, isAdmin) {
  const groups = allMealCategories
    .map((category) => {
      const rows = meals
        .filter((m) => m.category === category)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      if (!rows.length) return ''
      return `<div class="deleted-group stack"><h3>${escapeHtml(titleCase(category))}</h3><div class="list">${rows.map((m) => `<div class="list-item row space"><strong>${escapeHtml(m.name)}</strong>${isAdmin ? `<div class="row wrap"><button class="btn secondary small" data-restore-meal="${m.id}" ${category === 'baby_meal' && !state.household.baby_meal_enabled ? 'disabled title="Enable Baby Meal in Settings before restoring"' : ''}>Restore</button><button class="btn caution small" data-delete-meal="${m.id}">Delete</button></div>` : ''}</div>`).join('')}</div></div>`
    })
    .join('')
  return `${groups}${isAdmin ? '<button class="btn caution recycle-delete-all" type="button" data-clear-recycle-scope="meals">Delete All Permanently</button>' : ''}`
}

export async function toggleManageDisclosure(e) {
  const b = e.currentTarget,
    key = b.dataset.manageToggle,
    content = b.nextElementSibling,
    opening = !state.manageOpenSections.has(key)
  if (opening) state.manageOpenSections.add(key)
  else state.manageOpenSections.delete(key)
  b.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening
  if (opening && key === 'recipes') {
    try {
      await renderRecipesSection()
    } catch (error) {
      state.manageOpenSections.delete(key)
      b.setAttribute('aria-expanded', 'false')
      content.hidden = true
      toast(errorMessage(error), 'error')
      return
    }
  }
  if (opening && (key === 'meals' || key === 'settings'))
    requestAnimationFrame(() =>
      b.closest('.catalog-section')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }),
    )
}

export async function renderCatalog() {
  const epoch = state.authEpoch
  await loadMeals()
  if (epoch !== state.authEpoch || state.view !== 'catalog') return
  const isAdmin = state.membership.role === 'admin'
  document.querySelector('#view').innerHTML =
    `${renderManageDisclosure('recipes', 'Recipes', '<div class="empty">Loading...</div>')}${renderManageDisclosure('meals', 'Meals', renderMealsCatalog(isAdmin))}${renderManageDisclosure('settings', 'Settings', renderSettingsContent())}<button id="pending-suggestion-review" class="btn secondary pending-suggestion-review" type="button" ${state.suggestionsNeedAttention ? '' : 'hidden'}>Review Suggestions</button>`
  document
    .querySelectorAll('[data-manage-toggle]')
    .forEach((b) => b.addEventListener('click', toggleManageDisclosure))
  document
    .querySelector('#pending-suggestion-review')
    ?.addEventListener('click', openPendingSuggestions)
  bindMealsCatalogEvents()
  bindSettingsEvents()
  if (state.manageOpenSections.has('recipes')) await renderRecipesSection()
  if (state.manageOpenSections.has('meals') && state.catalogOpenSections.has('suggestions'))
    await renderSuggestionsSection()
  startManagePreloads()
  updatePendingSuggestionButton()
}
export async function openPendingSuggestions() {
  if (!(await confirmDiscardChanges())) return
  try {
    // Wait for a background reload in progress, so that a new suggestion is included.
    await Promise.all([
      state.suggestionLoadPromise || ensureSuggestionData(),
      state.recipeSuggestionLoadPromise || ensureRecipeSuggestions(),
    ])
    const mealPending = state.suggestions.some(suggestionNeedsAttention)
    state.manageOpenSections.add(mealPending ? 'meals' : 'recipes')
    state.catalogOpenSections.add(mealPending ? 'suggestions' : 'add-recipes')
    await renderCatalog()
    document
      .querySelector(mealPending ? '#suggestion-history' : '#recipe-suggestion-history')
      ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

export function bindMealsCatalogEvents() {
  const root = document.querySelector('#manage-meals')
  if (!root) return
  root.querySelector('#meal-search')?.addEventListener('input', (event) => {
    state.mealSearch = event.currentTarget.value
    const results = root.querySelector('#meal-category-results')
    if (results) results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
    bindMealCategoryEvents(root)
  })
  bindMealCategoryEvents(root)
  bindDeletedMealEvents(root)
}
export function redrawMealList() {
  const root = document.querySelector('#manage-meals')
  const results = root?.querySelector('#meal-category-results')
  if (!results) return
  const isAdmin = state.membership.role === 'admin'
  results.innerHTML = renderMealCategoryResults(isAdmin)
  const deleted = replaceDeletedSection(
    root,
    'deleted-meals',
    'suggestions',
    renderDeletedMealsSection(isAdmin),
  )
  bindMealCategoryEvents(root)
  if (deleted) bindDeletedMealEvents(deleted)
}
// Shows a change made here without reloading or rebuilding open forms.
export function setMeals(meals) {
  state.meals = meals
  clearPlannerCache()
  redrawMealList()
  renderSuggestionHistory()
}
function bindDeletedMealEvents(root) {
  root
    .querySelectorAll('[data-restore-meal]')
    .forEach((b) => b.addEventListener('click', restoreDeletedMeal))
  root
    .querySelectorAll('[data-delete-meal]')
    .forEach((b) => b.addEventListener('click', permanentlyDeleteMeal))
  root
    .querySelectorAll('[data-clear-recycle-scope]')
    .forEach((b) => b.addEventListener('click', confirmScopedRecycleClear))
}
export async function restoreDeletedMeal(event) {
  const id = event.currentTarget.dataset.restoreMeal
  const meal = state.meals.find((m) => m.id === id)
  if (meal?.category === 'baby_meal' && !state.household.baby_meal_enabled) {
    toast('Enable Baby Meal in Settings before restoring.', 'error')
    return
  }
  const viewport = captureViewport('[data-manage-toggle="meals"]')
  try {
    unwrap(await supabase.rpc('restore_meal', { requested_meal_id: id }))
    toast('Meal restored.')
    setMeals(state.meals.map((m) => (m.id === id ? { ...m, is_active: true } : m)))
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
export async function permanentlyDeleteMeal(event) {
  const id = event.currentTarget.dataset.deleteMeal
  const item = state.meals.find((m) => m.id === id)
  if (
    !item ||
    !(await showConfirmDialog({
      title: 'Permanently delete meal?',
      message: `“${item.name}” and linked historical records will be removed. This cannot be undone.`,
    }))
  )
    return
  const viewport = captureViewport('[data-manage-toggle="meals"]')
  try {
    unwrap(await supabase.rpc('permanently_delete_meal', { requested_meal_id: id }))
    removeLinkedSuggestions({ mealIds: [id] })
    toast('Meal permanently deleted.')
    setMeals(state.meals.filter((m) => m.id !== id))
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
