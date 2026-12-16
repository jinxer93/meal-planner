import './styles.css'
import { supabase, supabaseConfigError, unwrap } from './supabase.js'
import { localISO, daysFrom, addDays } from './date.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { savedTheme, applyTheme, saveTheme } from './theme.js'
import { showConfirmDialog } from './dialogs.js'
import {
  suggestionNeedsAttention,
  updateSuggestionAttentionFromState,
  updatePendingSuggestionButton,
} from './suggestion-core.js'
import {
  renderPlanner,
  renderPlannerStructure,
  populatePlannerOptions,
  mergeSelections,
  mergeAvailability,
} from './planner.js'
import {
  state,
  allMealCategories,
  titleCase,
  scrollBehavior,
  themeStorageKey,
  plannerCacheKey,
  clearPlannerCache,
  captureViewport,
  restoreViewport,
} from './state.js'
import { refresh } from './refresh.js'
import { renderSettingsContent, bindSettingsEvents } from './settings.js'
import {
  renderCatalogDisclosure,
  renderMealCategoryResults,
  bindMealCategoryEvents,
  toggleCatalogDisclosure,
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
  renderRecipeAddSection,
  renderRecipeSuggestionHistoryList,
  confirmScopedRecycleClear,
} from './recipes.js'

const app = document.querySelector('#app')

function init() {
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      queueMicrotask(() => acceptSession(session))
    }
  })
}

function resetAppData() {
  state.authEpoch += 1
  state.household = null
  state.membership = null
  state.members = []
  state.meals = []
  state.mealsLoaded = false
  state.recipes = []
  state.recipesLoaded = false
  state.recipeLoadPromise = null
  state.recipeSuggestions = []
  state.recipeComments = []
  state.recipeRevisions = []
  state.recipeSuggestionsLoaded = false
  state.recipeSuggestionLoadPromise = null
  state.manageOpenSections = new Set()
  state.plannerCache = new Map()
  state.selections = []
  state.suggestions = []
  state.comments = []
  state.revisions = []
  state.catalogOpenSections = new Set()
  state.suggestionsSectionLoaded = false
  state.suggestionLoadPromise = null
  state.suggestionsNeedAttention = false
  state.recipeSearch = ''
  state.mealSearch = ''
  state.startDate = localISO()
  state.plannerDayCount = 4
  state.view = 'planner'
}

async function acceptSession(session) {
  const nextUserId = session?.user?.id || null
  const sameUser = Boolean(nextUserId) && nextUserId === state.loadedUserId
  if (sameUser && state.household) return
  if (!sameUser || !state.household) resetAppData()
  state.loadedUserId = nextUserId
  state.session = session
  state.user = session?.user || null
  if (!session) {
    applyTheme('system')
    renderLogin()
    return
  }
  applyTheme(savedTheme(themeStorageKey()))

  try {
    const bootstrap = unwrap(
      await supabase.rpc('get_meal_planner_bootstrap', {
        requested_start_date: state.startDate,
        requested_days: 4,
      }),
    )
    applyBootstrap(bootstrap)
    renderShell()
    await loadView()
    updatePendingSuggestionButton()
  } catch (error) {
    renderFatal(error)
  }
}

function applyBootstrap(data) {
  state.household = data.household
  state.membership = data.membership
  state.members = data.members || []
  state.meals = data.meals || []
  state.mealsLoaded = true
  state.selections = data.selections || []
  state.suggestionsNeedAttention = Boolean(data.suggestions_need_attention)
  state.startDate = data.window?.start_date || state.startDate
  state.plannerDayCount = data.window?.days || 4
  state.plannerCache.set(plannerCacheKey(state.startDate, state.plannerDayCount), {
    selections: state.selections,
    availableRows: data.available_meals || [],
  })
}

function renderLogin() {
  app.innerHTML = `
    <main class="auth">
      <section class="card stack" aria-labelledby="login-title">
        <div>
          <h1 id="login-title" class="brand">Home Meal Planner</h1>
          <p class="muted">Private access for household members.</p>
        </div>
        <form id="login-form" class="stack">
          <label>Email<input name="email" type="email" autocomplete="username" required></label>
          <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
          <button class="btn" type="submit">Sign in</button>
          <p id="login-error" class="muted" role="alert"></p>
        </form>
      </section>
    </main>`

  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = event.submitter
    setBusy(button, true, 'Signing in...')
    const form = new FormData(event.currentTarget)
    const { error } = await supabase.auth.signInWithPassword({
      email: String(form.get('email')).trim(),
      password: String(form.get('password')),
    })
    setBusy(button, false)
    if (error) document.querySelector('#login-error').textContent = error.message
  })
}

function renderShell() {
  app.innerHTML = `
    <main class="shell stack">
      <nav class="tabs" aria-label="Main navigation">
        <button class="tab" data-view="planner" type="button">Plan</button>
        <button class="tab manage-tab" data-view="catalog" type="button" aria-label="Manage">
          <span>Manage</span>
          <span id="manage-notification-dot" class="notification-dot" aria-hidden="true" hidden></span>
        </button>
      </nav>
      <section id="view" class="stack"></section>
      <footer class="account-footer">
        <div class="account-details">
          <h1 class="brand">Meal Planner</h1>
          <div class="muted">${escapeHtml(state.membership.display_name)} · ${escapeHtml(state.membership.role)}</div>
        </div>
        <button id="footer-action" class="btn ghost small" type="button"></button>
      </footer>
    </main>`

  document.querySelectorAll('[data-view]').forEach((button) =>
    button.addEventListener('click', async () => {
      const nextView = button.dataset.view
      if (nextView === 'catalog' && state.view !== 'catalog') {
        state.manageOpenSections.clear()
        state.catalogOpenSections.clear()
        state.suggestionsSectionLoaded = false
        state.recipeSuggestionsLoaded = false
      }
      state.view = nextView
      await loadView()
    }),
  )
  updateFooterAction()
}

function updateFooterAction() {
  const button = document.querySelector('#footer-action')
  if (!button) return
  if (state.view === 'planner' && state.plannerDayCount < 8) {
    button.hidden = false
    button.disabled = false
    button.textContent = 'Plan Ahead'
    button.onclick = showMorePlannerDays
    return
  }
  if (state.view === 'planner') {
    button.hidden = false
    button.disabled = false
    button.textContent = 'Settings'
    button.onclick = openManageSettings
    return
  }
  button.hidden = true
  button.disabled = false
  button.textContent = ''
  button.onclick = null
}
async function openManageSettings() {
  state.view = 'catalog'
  state.manageOpenSections.clear()
  state.catalogOpenSections.clear()
  state.manageOpenSections.add('settings')
  await loadView()
  requestAnimationFrame(() => {
    document
      .querySelector('[data-manage-toggle="settings"]')
      ?.closest('.catalog-section')
      ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  })
}
async function showMorePlannerDays(event) {
  const button = event.currentTarget
  const previousCount = state.plannerDayCount
  const extensionStart = addDays(state.startDate, previousCount)
  setBusy(button, true, 'Loading...')
  try {
    const extension = unwrap(
      await supabase.rpc('get_meal_planner_range', {
        requested_household_id: state.household.id,
        requested_start_date: extensionStart,
        requested_days: 4,
      }),
    )
    const base = state.plannerCache.get(plannerCacheKey(state.startDate, previousCount)) || {
      selections: state.selections,
      availableRows: [],
    }
    const selections = mergeSelections(base.selections, extension.selections || [])
    const availableRows = mergeAvailability(base.availableRows, extension.available_meals || [])
    state.plannerDayCount = previousCount + 4
    state.selections = selections
    state.plannerCache.set(plannerCacheKey(state.startDate, state.plannerDayCount), {
      selections,
      availableRows,
    })
    renderPlannerStructure(daysFrom(state.startDate, state.plannerDayCount))
    populatePlannerOptions(availableRows)
    updateFooterAction()
  } catch (error) {
    state.plannerDayCount = previousCount
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

async function loadView() {
  document.querySelectorAll('.tab').forEach((button) => {
    const active = button.dataset.view === state.view
    button.classList.toggle('active', active)
    if (active) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })

  const view = document.querySelector('#view')
  view.classList.add('view-loading')
  view.setAttribute('aria-busy', 'true')

  try {
    if (state.view === 'planner') await renderPlanner()
    else await renderCatalog()
  } catch (error) {
    view.innerHTML = `<section class="card"><h2>Could not load</h2><p>${escapeHtml(errorMessage(error))}</p><button id="retry" class="btn">Retry</button></section>`
    document.querySelector('#retry')?.addEventListener('click', loadView)
  } finally {
    view.classList.remove('view-loading')
    view.removeAttribute('aria-busy')
    updateFooterAction()
  }
}

async function loadMeals(force = false) {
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

let suggestionRefreshInFlight = false
let lastSuggestionRefresh = 0

async function refreshSuggestionsOnReturn() {
  if (!state.user || !state.household || document.visibilityState !== 'visible') return
  if (suggestionRefreshInFlight) return
  const now = Date.now()
  if (now - lastSuggestionRefresh < 5000) return
  lastSuggestionRefresh = now
  suggestionRefreshInFlight = true
  const epoch = state.authEpoch
  try {
    await Promise.all([ensureSuggestionData(true), ensureRecipeSuggestions(true)])
    if (epoch !== state.authEpoch) return
    updateSuggestionAttentionFromState()
    if (document.querySelector('#suggestion-history')) renderSuggestionHistory()
    if (document.querySelector('#recipe-suggestion-history')) renderRecipeSuggestionHistoryList()
  } catch (error) {
    console.error('Could not refresh suggestions.', error)
  } finally {
    suggestionRefreshInFlight = false
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void refreshSuggestionsOnReturn()
})
window.addEventListener('focus', () => void refreshSuggestionsOnReturn())

function startManagePreloads() {
  requestAnimationFrame(() => {
    void Promise.allSettled([ensureRecipes(), ensureSuggestionData(), ensureRecipeSuggestions()])
  })
}

function renderManageDisclosure(key, label, content) {
  const open = state.manageOpenSections.has(key)
  return `<section class="card catalog-section"><button class="catalog-section-heading" type="button" data-manage-toggle="${key}" aria-expanded="${open}"><h2>${escapeHtml(label)}</h2></button><div id="manage-${key}" class="catalog-section-content" ${open ? '' : 'hidden'}>${content}</div></section>`
}
function renderMealsCatalog(isAdmin) {
  const deleted = state.meals.filter((m) => !m.is_active)
  return `<input id="meal-search" class="catalog-search" type="search" value="${escapeHtml(state.mealSearch)}" placeholder="Search meals" aria-label="Search meals" autocomplete="off"><div id="meal-category-results" class="stack">${renderMealCategoryResults(isAdmin)}</div>${deleted.length ? renderCatalogDisclosure('deleted-meals', 'Recently Deleted', renderDeletedMeals(deleted, isAdmin)) : ''}${renderCatalogDisclosure('suggestions', 'Add Meal', '')}`
}
function renderDeletedMeals(meals, isAdmin) {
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

async function toggleManageDisclosure(e) {
  const b = e.currentTarget,
    key = b.dataset.manageToggle,
    content = b.nextElementSibling,
    opening = !state.manageOpenSections.has(key)
  if (opening) state.manageOpenSections.add(key)
  else state.manageOpenSections.delete(key)
  b.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening
  if (opening && key === 'recipes') await renderRecipesSection()
  if (opening && (key === 'meals' || key === 'settings'))
    requestAnimationFrame(() =>
      b.closest('.catalog-section')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }),
    )
}

async function renderCatalog() {
  await loadMeals()
  const isAdmin = state.membership.role === 'admin'
  document.querySelector('#view').innerHTML =
    `${renderManageDisclosure('recipes', 'Recipes', '<div class="empty">Loading...</div>')}${renderManageDisclosure('meals', 'Meals', renderMealsCatalog(isAdmin))}${renderManageDisclosure('settings', 'Settings', renderSettingsContent())}<button id="pending-suggestion-review" class="btn secondary pending-suggestion-review" type="button" ${state.suggestionsNeedAttention ? '' : 'hidden'}>Review Suggestions</button>`
  document
    .querySelectorAll('[data-manage-toggle]')
    .forEach((b) => b.addEventListener('click', toggleManageDisclosure))
  document
    .querySelectorAll('#manage-recipes [data-catalog-toggle]')
    .forEach((b) => b.addEventListener('click', toggleCatalogDisclosure))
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
async function openPendingSuggestions() {
  await Promise.all([ensureSuggestionData(), ensureRecipeSuggestions()])
  const mealPending = state.suggestions.some(suggestionNeedsAttention)
  if (mealPending) {
    state.manageOpenSections.add('meals')
    state.catalogOpenSections.add('suggestions')
    await renderCatalog()
    document
      .querySelector('#suggestion-history')
      ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  } else {
    state.manageOpenSections.add('recipes')
    state.catalogOpenSections.add('add-recipes')
    await renderCatalog()
    document
      .querySelector('#recipe-suggestion-history')
      ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  }
}

function bindMealsCatalogEvents() {
  const root = document.querySelector('#manage-meals')
  if (!root) return
  root.querySelector('#meal-search')?.addEventListener('input', (event) => {
    state.mealSearch = event.currentTarget.value
    const results = root.querySelector('#meal-category-results')
    if (results) results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
    bindMealCategoryEvents(root)
  })
  bindMealCategoryEvents(root)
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
async function restoreDeletedMeal(event) {
  const id = event.currentTarget.dataset.restoreMeal
  const meal = state.meals.find((m) => m.id === id)
  if (meal?.category === 'baby_meal' && !state.household.baby_meal_enabled) {
    toast('Enable Baby Meal in Settings before restoring.', 'error')
    return
  }
  const viewport = captureViewport('[data-manage-toggle="meals"]')
  try {
    unwrap(await supabase.rpc('restore_meal', { requested_meal_id: id }))
    state.mealsLoaded = false
    clearPlannerCache()
    toast('Meal restored.')
    await renderCatalog()
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
async function permanentlyDeleteMeal(event) {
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
    state.mealsLoaded = false
    clearPlannerCache()
    toast('Meal permanently deleted.')
    await renderCatalog()
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

function renderFatal(error) {
  const canRetry = Boolean(supabase) && Boolean(state.session)
  app.innerHTML = `<main class="auth"><section class="card stack"><h1>Setup required</h1><p>${escapeHtml(errorMessage(error))}</p><div class="row wrap">${canRetry ? '<button id="retry" class="btn secondary">Retry</button>' : ''}<button id="sign-out" class="btn ghost">Sign out</button></div></section></main>`
  document.querySelector('#retry')?.addEventListener('click', (event) => {
    setBusy(event.currentTarget, true, 'Retrying...')
    acceptSession(state.session)
  })
  document.querySelector('#sign-out').addEventListener('click', () => supabase?.auth.signOut())
}

refresh.catalog = renderCatalog
refresh.suggestions = renderSuggestionsSection
refresh.recipeAdd = renderRecipeAddSection

if (supabaseConfigError) {
  renderFatal(new Error(supabaseConfigError))
} else {
  try {
    init()
  } catch (error) {
    renderFatal(error)
  }
}
