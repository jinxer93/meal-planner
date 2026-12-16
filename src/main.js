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

async function saveMealGap(event) {
  const select = event.currentTarget
  const previousGap = state.household.gap
  const gap = Number.parseInt(select.value, 10)
  select.disabled = true

  try {
    unwrap(
      await supabase.rpc('set_household_gap', {
        requested_household_id: state.household.id,
        requested_gap: gap,
      }),
    )
    state.household.gap = gap
    state.plannerDayCount = 4
    clearPlannerCache()
    toast('Meal repeat rule updated.')
  } catch (error) {
    select.value = String(previousGap)
    toast(errorMessage(error), 'error')
  } finally {
    select.disabled = false
  }
}

async function saveBabyMealGap(event) {
  const select = event.currentTarget
  const previousGap = state.household.baby_meal_gap
  const gap = Number.parseInt(select.value, 10)
  select.disabled = true
  try {
    unwrap(
      await supabase.rpc('set_household_baby_meal_gap', {
        requested_household_id: state.household.id,
        requested_gap: gap,
      }),
    )
    state.household.baby_meal_gap = gap
    state.plannerDayCount = 4
    clearPlannerCache()
    toast('Baby Meal repeat rule updated.')
  } catch (error) {
    select.value = String(previousGap)
    toast(errorMessage(error), 'error')
  } finally {
    select.disabled = false
  }
}
async function saveBabyMealEnabled(event) {
  const toggle = event.currentTarget
  const previousEnabled = Boolean(state.household.baby_meal_enabled)
  const enabled = toggle.checked
  const gapControl = document.querySelector('#baby-meal-gap-control')
  if (previousEnabled && !enabled) {
    const confirmed = await showConfirmDialog({
      title: 'Disable Baby Meal?',
      message:
        'Baby Meals will be hidden from Planner and Meal catalog. Existing Baby Meal records and selections will remain saved.',
      confirmLabel: 'Disable',
      confirmClass: 'btn caution small',
    })
    if (!confirmed) {
      toggle.checked = true
      return
    }
  }
  toggle.disabled = true
  if (gapControl) gapControl.hidden = !enabled
  try {
    unwrap(
      await supabase.rpc('set_baby_meal_enabled', {
        requested_household_id: state.household.id,
        requested_enabled: enabled,
      }),
    )
    state.household.baby_meal_enabled = enabled
    state.plannerDayCount = 4
    clearPlannerCache()
    toast(enabled ? 'Baby Meal enabled.' : 'Baby Meal disabled.')
  } catch (error) {
    toggle.checked = previousEnabled
    if (gapControl) gapControl.hidden = !previousEnabled
    toast(errorMessage(error), 'error')
  } finally {
    toggle.disabled = false
  }
}
function renderSettingsContent() {
  const isAdmin = state.membership.role === 'admin'
  const theme = savedTheme(themeStorageKey())
  return `
    <section class="settings-panel stack">
      <label class="settings-control-row" for="theme-select"><span>Theme</span><select id="theme-select" aria-label="Theme">
        <option value="system" ${theme === 'system' ? 'selected' : ''}>System</option>
        <option value="light" ${theme === 'light' ? 'selected' : ''}>Light</option>
        <option value="dark" ${theme === 'dark' ? 'selected' : ''}>Dark</option>
      </select></label>
    </section>
	<section class="settings-panel stack">
	  <div><h2>Meal Scheduling</h2><p class="muted">${isAdmin ? 'Minimum number of days before the same meal is permitted again:' : `Standard meals can be repeated after ${state.household.gap} days.`}</p></div>
	  ${
      isAdmin
        ? `<label class="settings-control-row" for="meal-gap-select"><span>Standard Meals</span><select id="meal-gap-select" aria-label="Standard meal repeat rule">${Array.from({ length: 14 }, (_, gap) => `<option value="${gap}" ${gap === state.household.gap ? 'selected' : ''}>${gap}</option>`).join('')}</select></label>
	  <div id="baby-meal-gap-control" ${state.household.baby_meal_enabled ? '' : 'hidden'}><label class="settings-control-row" for="baby-meal-gap-select"><span>Baby Meals</span><select id="baby-meal-gap-select" aria-label="Baby Meal repeat rule">${Array.from({ length: 14 }, (_, gap) => `<option value="${gap}" ${gap === state.household.baby_meal_gap ? 'selected' : ''}>${gap}</option>`).join('')}</select></label></div>
	  <div class="setting-toggle"><label for="baby-meal-enabled">Enable Baby Meal</label><label class="ios-switch"><input id="baby-meal-enabled" type="checkbox" role="switch" aria-controls="baby-meal-gap-control" ${state.household.baby_meal_enabled ? 'checked' : ''}><span class="ios-switch-slider" aria-hidden="true"></span></label></div>`
        : `<p class="muted">Baby Meals ${state.household.baby_meal_enabled ? `can be repeated after ${state.household.baby_meal_gap} days.` : 'are disabled.'}</p>`
    }
	</section>
    ${
      isAdmin
        ? `<section class="settings-panel stack">
      <div><h2>Housekeeping</h2></div>
      <div class="cleanup-action">
        <div><strong>Future plans</strong><p class="muted">Permanently remove all future meal selections. Today's plan is kept.</p></div>
        <button id="clear-plans" class="btn ghost" type="button">Clear Plans</button>
      </div>
      <hr>
      <div class="cleanup-action">
        <div><strong>Recycle bin</strong><p class="muted">Permanently remove every deleted meal and recipe along with linked historical records.</p></div>
        <button id="clear-recycle" class="btn ghost" type="button">Clear Recycle Bin</button>
      </div>
      <hr>
      <div class="cleanup-action">
        <div><strong>Suggestion log</strong><p class="muted">Permanently remove all approved and withdrawn suggestions from history.</p></div>
        <button id="clear-suggestions" class="btn ghost" type="button">Clear Suggestion Log</button>
      </div>
    </section>`
        : ''
    }
    <section class="settings-panel stack"><h2>${escapeHtml(state.household.name)}</h2>
      <div><strong>${state.members.length} members</strong></div>
      <div class="list">${state.members.map((m) => `<div class="list-item row space"><span>${escapeHtml(m.display_name)}</span><span class="badge">${escapeHtml(m.role)}</span></div>`).join('')}</div>
      <div class="notice">For this initial release, account management is handled exclusively through the backend.</div>
      <button id="household-sign-out" class="btn ghost" type="button">Sign out</button>
    </section>
    <dialog id="cleanup-dialog" class="confirm-dialog">
      <form method="dialog" class="stack">
        <h2 id="cleanup-title">Confirm permanent cleanup</h2>
        <p id="cleanup-message"></p>
        <div class="row confirm-actions">
          <button class="btn ghost" value="no">No</button>
          <button id="cleanup-yes" class="btn danger" value="yes">Yes, permanently delete</button>
        </div>
      </form>
    </dialog>`
}
function bindSettingsEvents() {
  const isAdmin = state.membership.role === 'admin'
  document.querySelector('#theme-select')?.addEventListener('change', (event) => {
    saveTheme(themeStorageKey(), event.currentTarget.value)
  })
  document
    .querySelector('#household-sign-out')
    ?.addEventListener('click', () => supabase.auth.signOut())
  if (!isAdmin) return
  document.querySelector('#meal-gap-select')?.addEventListener('change', saveMealGap)
  document.querySelector('#baby-meal-enabled')?.addEventListener('change', saveBabyMealEnabled)
  document.querySelector('#baby-meal-gap-select')?.addEventListener('change', saveBabyMealGap)
  document
    .querySelector('#clear-recycle')
    ?.addEventListener('click', () => confirmCleanup('recycle'))
  document
    .querySelector('#clear-suggestions')
    ?.addEventListener('click', () => confirmCleanup('suggestions'))
  document.querySelector('#clear-plans')?.addEventListener('click', () => confirmCleanup('plans'))
}
function confirmCleanup(kind) {
  const dialog = document.querySelector('#cleanup-dialog')
  const title = document.querySelector('#cleanup-title')
  const message = document.querySelector('#cleanup-message')
  const yes = document.querySelector('#cleanup-yes')

  if (kind === 'recycle') {
    title.textContent = 'Clear Recycle Bin?'
    message.textContent =
      'This permanently deletes every recycled meal and recipe. Linked historical planner selections and approved-suggestion records will also be deleted. This cannot be undone.'
  } else if (kind === 'suggestions') {
    title.textContent = 'Clear Suggestion Log?'
    message.textContent =
      'This permanently deletes all approved, rejected and withdrawn suggestions, including their comments and revision history. Submitted and returned suggestions are kept because they are still actionable. This cannot be undone.'
  } else {
    title.textContent = 'Clear Future Plans?'
    message.textContent =
      "This permanently deletes every breakfast, lunch, dinner and Baby Meal selection after today's date. Today's plan and all past plans are kept. This cannot be undone."
  }

  const onClose = async () => {
    dialog.removeEventListener('close', onClose)
    if (dialog.returnValue !== 'yes') return
    const viewport = captureViewport('[data-manage-toggle="settings"]')
    setBusy(yes, true, 'Deleting...')
    try {
      if (kind === 'recycle') {
        const result = unwrap(
          await supabase.rpc('clear_recycle_bin', {
            requested_household_id: state.household.id,
            requested_scope: 'all',
          }),
        )
        state.mealsLoaded = false
        state.recipesLoaded = false
        clearPlannerCache()
        toast(
          `Deleted ${result.meals || 0} recycled meal(s) and ${result.recipes || 0} recycled recipe(s).`,
        )
      } else if (kind === 'suggestions') {
        const count = unwrap(
          await supabase.rpc('clear_suggestion_log', {
            requested_household_id: state.household.id,
          }),
        )
        toast(`Deleted ${count || 0} suggestion log item(s).`)
      } else {
        const count = unwrap(
          await supabase.rpc('clear_future_plans', {
            requested_household_id: state.household.id,
            requested_today: localISO(),
          }),
        )
        toast(`Deleted ${count || 0} future plan selection(s).`)
      }
      state.manageOpenSections.add('settings')
      await renderCatalog()
      restoreViewport(viewport, '[data-manage-toggle="settings"]')
    } catch (error) {
      setBusy(yes, false)
      toast(errorMessage(error), 'error')
    }
  }

  dialog.addEventListener('close', onClose)
  dialog.showModal()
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
