import './styles.css'
import { supabase, supabaseConfigError, unwrap } from './supabase.js'
import { localISO, daysFrom, addDays, formatDay } from './date.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'

const app = document.querySelector('#app')
const standardCategories = ['breakfast', 'lunch_gravy', 'lunch_dry', 'dinner']
const allMealCategories = [...standardCategories, 'baby_meal']
function enabledMealCategories() {
  return state.household?.baby_meal_enabled
    ? [...standardCategories, 'baby_meal']
    : standardCategories
}

const state = {
  session: null,
  user: null,
  loadedUserId: null,
  authEpoch: 0,
  household: null,
  membership: null,
  members: [],
  startDate: localISO(),
  plannerDayCount: 4,
  view: 'planner',
  meals: [],
  mealsLoaded: false,
  recipes: [],
  recipesLoaded: false,
  recipeLoadPromise: null,
  recipeSuggestions: [],
  recipeComments: [],
  recipeRevisions: [],
  recipeSuggestionsLoaded: false,
  recipeSuggestionLoadPromise: null,
  manageOpenSections: new Set(),
  plannerCache: new Map(),
  selections: [],
  suggestions: [],
  comments: [],
  revisions: [],
  catalogOpenSections: new Set(),
  suggestionsSectionLoaded: false,
  suggestionLoadPromise: null,
  suggestionsNeedAttention: false,
  recipeSearch: '',
  mealSearch: '',
}

const categoryLabels = {
  breakfast: 'Breakfast',
  lunch_gravy: 'Lunch Gravy',
  lunch_dry: 'Lunch Dry',
  dinner: 'Dinner',
  baby_meal: 'Baby Meal',
}

function titleCase(value) {
  return (
    categoryLabels[value] || value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ')
  )
}

function currentSelection(date, category) {
  return state.selections.find((x) => x.service_date === date && x.category === category)
}

function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

function scrollElementToTop(element, behavior = scrollBehavior()) {
  if (!element) return
  requestAnimationFrame(() => {
    const absoluteTop = element.getBoundingClientRect().top + window.scrollY
    const missing = absoluteTop + window.innerHeight - document.documentElement.scrollHeight
    if (missing > 0) {
      const spacer = document.createElement('div')
      spacer.setAttribute('aria-hidden', 'true')
      spacer.style.height = `${Math.ceil(missing)}px`
      element.after(spacer)
    }
    element.scrollIntoView({ behavior, block: 'start' })
  })
}

function mealName(id) {
  return state.meals.find((x) => x.id === id)?.name || 'Unknown meal'
}

function memberDisplayName(userId) {
  if (userId === state.user.id) return 'You'
  return state.members.find((member) => member.user_id === userId)?.display_name || 'Undefined'
}

function themeStorageKey() {
  return state.user ? `mealPlannerTheme:${state.user.id}` : null
}

function savedTheme() {
  const key = themeStorageKey()
  if (!key) return 'system'
  const theme = localStorage.getItem(key)
  return ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
}

function applyTheme(theme) {
  const selectedTheme = ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
  if (selectedTheme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.dataset.theme = selectedTheme
}

function saveTheme(theme) {
  const key = themeStorageKey()
  if (!key) return
  const selectedTheme = ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
  localStorage.setItem(key, selectedTheme)
  applyTheme(selectedTheme)
}

function plannerCacheKey(startDate, dayCount) {
  return `${state.household.id}:${startDate}:${dayCount}:${state.household.gap}:${Number(state.household.baby_meal_enabled)}:${state.household.baby_meal_gap}`
}

function clearPlannerCache() {
  state.plannerCache.clear()
}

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
  applyTheme(savedTheme())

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

function mergeSelections(currentRows, addedRows) {
  const merged = new Map()
  for (const row of [...currentRows, ...addedRows]) {
    merged.set(`${row.household_id}:${row.service_date}:${row.category}`, row)
  }
  return [...merged.values()].sort(
    (left, right) =>
      left.service_date.localeCompare(right.service_date) ||
      left.category.localeCompare(right.category),
  )
}

function mergeAvailability(currentRows, addedRows) {
  const merged = new Map()
  for (const row of [...currentRows, ...addedRows]) {
    merged.set(`${row.service_date}:${row.category}:${row.meal_id}`, row)
  }
  return [...merged.values()].sort(
    (left, right) =>
      left.service_date.localeCompare(right.service_date) ||
      left.category.localeCompare(right.category) ||
      left.meal_name.localeCompare(right.meal_name),
  )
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

async function renderPlanner() {
  const days = daysFrom(state.startDate, state.plannerDayCount)
  const cacheKey = plannerCacheKey(state.startDate, state.plannerDayCount)
  const cached = state.plannerCache.get(cacheKey)
  if (cached) {
    state.selections = cached.selections
    renderPlannerStructure(days)
    populatePlannerOptions(cached.availableRows)
    return
  }
  const range = unwrap(
    await supabase.rpc('get_meal_planner_range', {
      requested_household_id: state.household.id,
      requested_start_date: days[0],
      requested_days: state.plannerDayCount,
    }),
  )
  state.selections = range.selections || []
  const availableRows = range.available_meals || []
  state.plannerCache.set(cacheKey, { selections: state.selections, availableRows })
  renderPlannerStructure(days)
  populatePlannerOptions(availableRows)
}

function renderPlannerStructure(days) {
  document.querySelector('#view').innerHTML = `
${days
  .map(
    (date) => `
      <section class="card day" data-day="${date}">
        ${renderPlannerMealGroup(date, 'Breakfast', ['breakfast'], formatDay(date))}
        ${renderPlannerMealGroup(date, 'Lunch', ['lunch_gravy', 'lunch_dry'])}
        ${renderPlannerMealGroup(date, 'Dinner', ['dinner'])}
        ${state.household.baby_meal_enabled ? renderPlannerMealGroup(date, 'Baby Meal', ['baby_meal']) : ''}
      </section>`,
  )
  .join('')}`

  document.querySelectorAll('.meal-select').forEach((select) => {
    select.addEventListener('change', saveSelection)
  })

  const view = document.querySelector('#view')
  view.classList.remove('view-loading')
  view.removeAttribute('aria-busy')
}

function renderPlannerMealGroup(date, label, groupCategories, dateLabel = '') {
  return `<div class="meal-group">
    <div class="meal-group-heading">
      <div class="meal-group-label">${escapeHtml(label)}</div>
      ${dateLabel ? `<div class="meal-group-date">${escapeHtml(dateLabel)}</div>` : ''}
    </div>
    <div class="meal-group-controls">
      ${groupCategories.map((category) => renderSlot(date, category)).join('')}
    </div>
  </div>`
}

function populatePlannerOptions(availableRows) {
  const rowsBySlot = new Map()

  for (const row of availableRows) {
    const key = `${row.service_date}:${row.category}`
    if (!rowsBySlot.has(key)) rowsBySlot.set(key, [])
    rowsBySlot.get(key).push(row)
  }

  document.querySelectorAll('.meal-select').forEach((select) => {
    const { date, category } = select.dataset
    const current = currentSelection(date, category)
    const rows = [...(rowsBySlot.get(`${date}:${category}`) || [])]

    if (current && !rows.some((row) => row.meal_id === current.meal_id)) {
      rows.push({ meal_id: current.meal_id, meal_name: mealName(current.meal_id) })
    }
    rows.sort((left, right) =>
      left.meal_name.localeCompare(right.meal_name, undefined, { sensitivity: 'base' }),
    )

    select.innerHTML =
      '<option value=""></option>' +
      rows
        .map(
          (row) =>
            `<option value="${row.meal_id}" ${row.meal_id === current?.meal_id ? 'selected' : ''}>${escapeHtml(row.meal_name)}</option>`,
        )
        .join('')
  })
}

function renderSlot(date, category) {
  const selected = currentSelection(date, category)
  const selectedName = selected ? mealName(selected.meal_id) : ''
  const label = titleCase(category)
  return `<div class="slot slot-control-only">
    <select class="meal-select" id="slot-${date}-${category}" data-date="${date}" data-category="${category}" aria-label="${escapeHtml(label)}">
      <option value="${selected?.meal_id || ''}">${escapeHtml(selectedName)}</option>
    </select>
  </div>`
}

async function saveSelection(event) {
  const select = event.currentTarget
  const { date, category } = select.dataset
  const previous = currentSelection(date, category)?.meal_id || ''
  let result = null
  select.disabled = true

  try {
    if (!select.value) {
      unwrap(
        await supabase.rpc('clear_meal_selection', {
          requested_household_id: state.household.id,
          requested_service_date: date,
          requested_category: category,
        }),
      )
    } else {
      result = unwrap(
        await supabase.rpc('set_meal_selection', {
          requested_household_id: state.household.id,
          requested_service_date: date,
          requested_category: category,
          requested_meal_id: select.value,
        }),
      )
    }

    const clearedCount = result?.cleared_dates?.length || 0
    clearPlannerCache()

    if (clearedCount === 1) {
      toast(`${titleCase(category)} saved. One conflicting future selection was cleared.`)
    } else if (clearedCount > 1) {
      toast(
        `${titleCase(category)} saved. ${clearedCount} conflicting future selections were cleared.`,
      )
    } else {
      toast(`${titleCase(category)} saved.`)
    }

    await renderPlanner()
    document.querySelector(`#slot-${date}-${category}`)?.focus({ preventScroll: true })
  } catch (error) {
    select.value = previous
    select.disabled = false
    clearPlannerCache()
    toast(errorMessage(error), 'error')

    try {
      await renderPlanner()
    } catch (refreshError) {
      toast(errorMessage(refreshError), 'error')
    }
  }
}

function suggestionNeedsAttention(suggestion) {
  const isAdmin = state.membership.role === 'admin'
  return isAdmin
    ? suggestion.status === 'submitted'
    : suggestion.suggested_by === state.user.id && suggestion.status === 'returned'
}

function suggestionStatusRank(status, isAdmin) {
  const order = isAdmin
    ? ['submitted', 'returned', 'approved', 'rejected', 'withdrawn']
    : ['returned', 'submitted', 'approved', 'rejected', 'withdrawn']
  const index = order.indexOf(status)
  return index === -1 ? order.length : index
}

function sortSuggestionHistory(items, isAdmin) {
  return [...items].sort((left, right) => {
    const rank =
      suggestionStatusRank(left.status, isAdmin) - suggestionStatusRank(right.status, isAdmin)
    if (rank !== 0) return rank
    return new Date(right.updated_at || 0) - new Date(left.updated_at || 0)
  })
}

function currentTimestamp() {
  return new Date().toISOString()
}

let suggestionMutationSeq = 0

function noteSuggestionMutation() {
  suggestionMutationSeq += 1
}

function patchSuggestion(list, id, patch) {
  const index = list.findIndex((item) => item.id === id)
  if (index === -1) return
  list[index] = { ...list[index], ...patch }
  noteSuggestionMutation()
}

function appendSuggestionRevision(list, suggestion, revision, fields, changeKind) {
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

function appendSuggestionComment(list, suggestion, body) {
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

function updateSuggestionAttentionFromState() {
  state.suggestionsNeedAttention =
    state.suggestions.some(suggestionNeedsAttention) ||
    state.recipeSuggestions.some(suggestionNeedsAttention)
  updatePendingSuggestionButton()
}

function updatePendingSuggestionButton() {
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

function ensureSuggestionData(force = false) {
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

async function loadSuggestionData() {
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

async function renderSuggestionsSection(forceLoad = false) {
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

function renderSuggestionHistory() {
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

async function submitInlineSuggestion(event) {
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

function confirmSuggestionRow(suggestionId) {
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

function groupSuggestionHistory(revisions, comments) {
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

function renderSuggestionComments(comments) {
  if (!comments.length) return ''
  return `<div class="stack">${comments
    .map(
      (comment) => `
    <div class="comment"><strong>${escapeHtml(memberDisplayName(comment.author_id))}:</strong> ${escapeHtml(comment.body)}</div>
  `,
    )
    .join('')}</div>`
}

function renderSuggestionConversation(s) {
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

function renderSuggestion(s) {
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

async function suggestionAction(event) {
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

function restoreSuggestionPosition(suggestionId, action, previousTop) {
  requestAnimationFrame(() => {
    const article = document.querySelector(`[data-suggestion="${suggestionId}"]`)
    if (!article) return

    const currentTop = article.getBoundingClientRect().top
    window.scrollBy({ top: currentTop - previousTop, left: 0, behavior: 'auto' })
    article.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true })
  })
}

function captureViewport(anchorSelector) {
  const anchor = document.querySelector(anchorSelector)
  return {
    anchorSelector,
    anchorTop: anchor?.getBoundingClientRect().top ?? null,
    scrollY: window.scrollY,
  }
}

function restoreViewport(ctx, focusSelector) {
  requestAnimationFrame(() => {
    const anchor = ctx.anchorSelector ? document.querySelector(ctx.anchorSelector) : null
    if (anchor && ctx.anchorTop != null) {
      const delta = anchor.getBoundingClientRect().top - ctx.anchorTop
      if (delta) window.scrollBy({ top: delta, left: 0, behavior: 'auto' })
    } else {
      window.scrollTo({ top: ctx.scrollY, behavior: 'auto' })
    }
    if (focusSelector) {
      document.querySelector(focusSelector)?.focus({ preventScroll: true })
    }
  })
}

function showSuggestionEdit(s) {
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

function showAdminReview(s) {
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

async function ensureRecipes(force = false) {
  if (state.recipesLoaded && !force) return
  if (state.recipeLoadPromise && !force) return state.recipeLoadPromise
  const epoch = state.authEpoch
  const promise = supabase
    .from('recipes')
    .select(
      'id,household_id,name,ingredients,method,notes,is_active,recycled_at,created_at,updated_at',
    )
    .eq('household_id', state.household.id)
    .order('name')
    .then((result) => {
      if (epoch !== state.authEpoch) return
      state.recipes = unwrap(result)
      state.recipesLoaded = true
    })
    .finally(() => {
      if (state.recipeLoadPromise === promise) state.recipeLoadPromise = null
    })
  state.recipeLoadPromise = promise
  return promise
}

async function ensureRecipeSuggestions(force = false) {
  if (state.recipeSuggestionsLoaded && !force) return
  if (state.recipeSuggestionLoadPromise && !force) return state.recipeSuggestionLoadPromise
  const epoch = state.authEpoch
  const mutationSeq = suggestionMutationSeq
  const promise = (async () => {
    const suggestions = unwrap(
      await supabase
        .from('recipe_suggestions')
        .select('*')
        .eq('household_id', state.household.id)
        .order('updated_at', { ascending: false }),
    )
    const ids = suggestions.map((x) => x.id)
    let comments = []
    let revisions = []
    if (ids.length) {
      const [c, r] = await Promise.all([
        supabase
          .from('recipe_suggestion_comments')
          .select('*')
          .eq('household_id', state.household.id)
          .in('suggestion_id', ids)
          .order('created_at'),
        supabase
          .from('recipe_suggestion_revisions')
          .select('*')
          .eq('household_id', state.household.id)
          .in('suggestion_id', ids)
          .order('revision'),
      ])
      comments = unwrap(c)
      revisions = unwrap(r)
    }
    if (epoch !== state.authEpoch || mutationSeq !== suggestionMutationSeq) return
    state.recipeSuggestions = suggestions
    state.recipeComments = comments
    state.recipeRevisions = revisions
    state.recipeSuggestionsLoaded = true
    updateSuggestionAttentionFromState()
  })().finally(() => {
    if (state.recipeSuggestionLoadPromise === promise) state.recipeSuggestionLoadPromise = null
  })
  state.recipeSuggestionLoadPromise = promise
  return promise
}

function startManagePreloads() {
  requestAnimationFrame(() => {
    void Promise.allSettled([ensureRecipes(), ensureSuggestionData(), ensureRecipeSuggestions()])
  })
}

function renderManageDisclosure(key, label, content) {
  const open = state.manageOpenSections.has(key)
  return `<section class="card catalog-section"><button class="catalog-section-heading" type="button" data-manage-toggle="${key}" aria-expanded="${open}"><h2>${escapeHtml(label)}</h2></button><div id="manage-${key}" class="catalog-section-content" ${open ? '' : 'hidden'}>${content}</div></section>`
}
function normaliseSearch(value) {
  return String(value || '')
    .trim()
    .toLocaleLowerCase()
}
function renderMealsCatalog(isAdmin) {
  const deleted = state.meals.filter((m) => !m.is_active)
  return `<input id="meal-search" class="catalog-search" type="search" value="${escapeHtml(state.mealSearch)}" placeholder="Search meals" aria-label="Search meals" autocomplete="off"><div id="meal-category-results" class="stack">${renderMealCategoryResults(isAdmin)}</div>${deleted.length ? renderCatalogDisclosure('deleted-meals', 'Recently Deleted', renderDeletedMeals(deleted, isAdmin)) : ''}${renderCatalogDisclosure('suggestions', 'Add Meal', '')}`
}
function renderMealCategoryResults(isAdmin) {
  const query = normaliseSearch(state.mealSearch)
  const sections = enabledMealCategories()
    .map((category) => {
      const meals = state.meals
        .filter(
          (m) =>
            m.is_active &&
            m.category === category &&
            (!query || normaliseSearch(m.name).includes(query)),
        )
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      if (query && !meals.length) return ''
      return renderCatalogDisclosure(
        category,
        titleCase(category),
        renderMealRows(meals, isAdmin),
        Boolean(query),
      )
    })
    .join('')
  return (
    sections || `<div class="empty">No meals match “${escapeHtml(state.mealSearch.trim())}”.</div>`
  )
}
function renderMealRows(meals, isAdmin) {
  return `<div class="list">${meals.map((meal) => `<div class="list-item row space"><strong>${escapeHtml(meal.name)}</strong>${isAdmin ? `<div class="row wrap"><button class="btn ghost small" data-rename="${meal.id}">Rename</button><button class="btn caution small" data-recycle="${meal.id}">Delete</button></div>` : ''}</div>`).join('') || '<div class="empty">No meals saved.</div>'}</div>`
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
function recipeMatchesSearch(recipe, query) {
  const q = normaliseSearch(query)
  return (
    !q ||
    [recipe.name, recipe.ingredients, recipe.method, recipe.notes].some((v) =>
      normaliseSearch(v).includes(q),
    )
  )
}
function renderRecipeCard(r) {
  const admin = state.membership.role === 'admin'
  return `<section class="card catalog-section" data-recipe="${r.id}"><div class="recipe-title-row"><button class="catalog-section-heading" type="button" data-recipe-toggle="${r.id}" aria-expanded="false"><h2>${escapeHtml(r.name)}</h2></button><button class="btn ghost small recipe-share-button share-button" type="button" data-share-recipe="${r.id}" aria-label="Share ${escapeHtml(r.name)}" title="Share"><svg class="share-icon share-icon--ios" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15V3m0 0L8 7m4-4 4 4M7 10H5.5A1.5 1.5 0 0 0 4 11.5v7A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg><svg class="share-icon share-icon--android" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="18" cy="5" r="2.5" fill="currentColor"></circle><circle cx="6" cy="12" r="2.5" fill="currentColor"></circle><circle cx="18" cy="19" r="2.5" fill="currentColor"></circle><path d="M8.2 10.8 15.8 6.3M8.2 13.2l7.6 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button></div><div class="catalog-section-content stack" hidden><h4>Ingredients</h4>${renderIngredients(r.ingredients)}<h4>Method</h4><div>${escapeHtml(r.method).replaceAll('\n', '<br>')}</div>${r.notes ? `<h4>Notes</h4><div>${escapeHtml(r.notes).replaceAll('\n', '<br>')}</div>` : ''}${admin ? `<div class="row wrap recipe-actions"><button class="btn ghost small" type="button" data-edit-recipe="${r.id}">Edit</button><button class="btn caution small" type="button" data-recycle-recipe="${r.id}">Delete</button></div>` : ''}</div></section>`
}
function renderRecipeList() {
  const active = state.recipes
    .filter((r) => r.is_active && recipeMatchesSearch(r, state.recipeSearch))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return `<div class="stack">${active.map(renderRecipeCard).join('') || (state.recipeSearch ? `<div class="empty">No recipes match “${escapeHtml(state.recipeSearch.trim())}”.</div>` : '<div class="empty">No recipes saved.</div>')}</div>`
}
function renderDeletedRecipes(recipes, isAdmin) {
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
function renderIngredients(value) {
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

function recipeShareText(recipe) {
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
async function shareRecipe(event) {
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
async function copyRecipeToClipboard(text) {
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
function toggleRecipeDisclosure(event) {
  const button = event.currentTarget
  const content = button.closest('[data-recipe]').querySelector('.catalog-section-content')
  const opening = button.getAttribute('aria-expanded') !== 'true'
  button.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening
}
function editRecipe(event) {
  const recipe = state.recipes.find((r) => r.id === event.currentTarget.dataset.editRecipe)
  const content = event.currentTarget
    .closest('[data-recipe]')
    .querySelector('.catalog-section-content')
  content.innerHTML = `<form class="stack" data-edit-recipe-form="${recipe.id}"><label>Recipe name<input name="name" maxlength="64" value="${escapeHtml(recipe.name)}" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required>${escapeHtml(recipe.ingredients)}</textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required>${escapeHtml(recipe.method)}</textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3">${escapeHtml(recipe.notes || '')}</textarea></label><div class="row wrap"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-cancel-recipe-edit>Cancel</button></div></form>`
  const form = content.querySelector('form')
  form.addEventListener('submit', saveRecipeEdit)
  form
    .querySelector('[data-cancel-recipe-edit]')
    .addEventListener('click', () => renderRecipesSection())
  form.querySelector('input[name="name"]').focus()
}
async function saveRecipeEdit(event) {
  event.preventDefault()
  const form = event.currentTarget,
    button = event.submitter,
    data = new FormData(form),
    recipeId = form.dataset.editRecipeForm
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  setBusy(button, true, 'Saving...')
  try {
    unwrap(
      await supabase
        .from('recipes')
        .update({
          name: String(data.get('name')).trim(),
          ingredients: String(data.get('ingredients')).trim(),
          method: String(data.get('method')).trim(),
          notes: String(data.get('notes')).trim() || null,
        })
        .eq('id', recipeId)
        .eq('household_id', state.household.id),
    )
    state.recipesLoaded = false
    toast('Recipe updated.')
    await renderRecipesSection(true)
    restoreViewport(viewport, `[data-recipe-toggle="${recipeId}"]`)
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}
async function toggleRecipeRecycle(event) {
  const recipe = state.recipes.find((r) => r.id === event.currentTarget.dataset.recycleRecipe)
  if (
    !recipe ||
    !(await showConfirmDialog({
      title: 'Move recipe to Recently Deleted?',
      message: `“${recipe.name}” can be restored later.`,
      confirmLabel: 'Move to Recently Deleted',
    }))
  )
    return
  const button = event.currentTarget
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  setBusy(button, true, 'Deleting...')
  try {
    unwrap(await supabase.rpc('recycle_recipe', { requested_recipe_id: recipe.id }))
    state.recipesLoaded = false
    toast('Moved to Recently Deleted.')
    await renderRecipesSection(true)
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    setBusy(button, false)
    toast(errorMessage(error), 'error')
  }
}

async function renderRecipesSection(force = false) {
  const c = document.querySelector('#manage-recipes')
  if (!c) return
  await ensureRecipes(force)
  const deleted = state.recipes.filter((r) => !r.is_active)
  c.innerHTML = `<input id="recipe-search" class="catalog-search" type="search" value="${escapeHtml(state.recipeSearch)}" placeholder="Search recipes" aria-label="Search recipes" autocomplete="off"><div id="recipe-search-results">${renderRecipeList()}</div>${deleted.length ? renderCatalogDisclosure('deleted-recipes', 'Recently Deleted', renderDeletedRecipes(deleted, state.membership.role === 'admin')) : ''}${renderCatalogDisclosure('add-recipes', 'Add Recipe', '')}`
  bindRecipeCatalogEvents(c)
  if (state.catalogOpenSections.has('add-recipes')) await renderRecipeAddSection(force)
}
function bindRecipeCatalogEvents(c) {
  c.querySelector('#recipe-search')?.addEventListener('input', (event) => {
    state.recipeSearch = event.currentTarget.value
    const results = c.querySelector('#recipe-search-results')
    if (results) results.innerHTML = renderRecipeList()
    bindRecipeItemEvents(c)
  })
  c.querySelectorAll('[data-catalog-toggle]').forEach((b) =>
    b.addEventListener('click', toggleCatalogDisclosure),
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
  bindRecipeItemEvents(c)
}
function bindRecipeItemEvents(c) {
  c.querySelectorAll('[data-recipe-toggle]').forEach((b) =>
    b.addEventListener('click', toggleRecipeDisclosure),
  )
  c.querySelectorAll('[data-share-recipe]').forEach((b) => b.addEventListener('click', shareRecipe))
  c.querySelectorAll('[data-edit-recipe]').forEach((b) => b.addEventListener('click', editRecipe))
  c.querySelectorAll('[data-recycle-recipe]').forEach((b) =>
    b.addEventListener('click', toggleRecipeRecycle),
  )
}
async function renderRecipeAddSection(force = false) {
  const c = document.querySelector('#catalog-section-add-recipes')
  if (!c) return
  const admin = state.membership.role === 'admin'
  await ensureRecipeSuggestions(force)
  c.innerHTML = `<form id="recipe-form" class="stack"><label>Recipe name<input name="name" maxlength="64" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required></textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required></textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3"></textarea></label><button class="btn" type="submit">${admin ? 'Add recipe' : 'Submit suggestion'}</button></form><div id="recipe-suggestion-history" class="stack suggestion-list-block"><h3>${admin ? 'Review Suggestions' : 'My Suggestions'}</h3>${renderRecipeSuggestionHistory()}</div>`
  c.querySelector('#recipe-form').addEventListener('submit', saveRecipe)
  c.querySelectorAll('[data-recipe-action]').forEach((b) =>
    b.addEventListener('click', recipeSuggestionAction),
  )
}

function renderRecipeConversation(r) {
  const comments = state.recipeComments.filter((x) => x.suggestion_id === r.id)
  const revisions = state.recipeRevisions.filter((x) => x.suggestion_id === r.id)
  const groups = groupSuggestionHistory(revisions, comments)
  const current = groups.at(-1)
  const previous = groups.slice(0, -1).reverse()
  return `${renderSuggestionComments(current?.comments || [])}
    ${previous.length ? `<div class="stack suggestion-history">${previous.map((group) => `<div class="stack"><div class="muted">${escapeHtml(group.revision.name)}</div>${renderSuggestionComments(group.comments)}</div>`).join('')}</div>` : ''}`
}
function renderRecipeSuggestionHistory() {
  const admin = state.membership.role === 'admin'
  const source = admin
    ? state.recipeSuggestions
    : state.recipeSuggestions.filter((x) => x.suggested_by === state.user.id)
  const visible = sortSuggestionHistory(source, admin)
  return `<div class="list">${visible.map((r) => `<article class="list-item stack" data-recipe-suggestion="${r.id}"><div class="row space"><strong>${escapeHtml(r.name)}</strong><span class="badge ${r.status}">${escapeHtml(r.status)}</span></div><div class="muted">Recipe</div>${renderRecipeConversation(r)}<div class="row wrap">${r.status === 'returned' && r.suggested_by === state.user.id ? '<button class="btn secondary small" data-recipe-action="edit">Review</button>' : ''}${['submitted', 'returned'].includes(r.status) && r.suggested_by === state.user.id ? '<button class="btn caution small" data-recipe-action="withdraw">Withdraw</button>' : ''}${admin && r.status === 'submitted' ? '<button class="btn secondary small" data-recipe-action="review">Review</button>' : ''}</div></article>`).join('') || '<div class="empty">No recipe suggestions.</div>'}</div>`
}
function renderRecipeSuggestionHistoryList() {
  const h = document.querySelector('#recipe-suggestion-history')
  if (!h) return
  h.innerHTML = `<h3>${state.membership.role === 'admin' ? 'Review Suggestions' : 'My Suggestions'}</h3>${renderRecipeSuggestionHistory()}`
  h.querySelectorAll('[data-recipe-action]').forEach((b) =>
    b.addEventListener('click', recipeSuggestionAction),
  )
}
async function saveRecipe(event) {
  event.preventDefault()
  const button = event.submitter
  const data = new FormData(event.currentTarget)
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
      unwrap(
        await supabase.from('recipes').insert({
          household_id: state.household.id,
          ...args,
          created_by: state.user.id,
        }),
      )
      state.recipesLoaded = false
      toast('Recipe added.')
      await renderRecipesSection(true)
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

function confirmRecipeSuggestionRow(suggestionId) {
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

async function recipeSuggestionAction(event) {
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
      await renderRecipesSection()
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

function showRecipeReview(suggestion, admin) {
  const container = document.querySelector('#catalog-section-add-recipes')
  container.innerHTML = `<section class="card stack"><h3>${admin ? 'Review' : 'Revise and resubmit'}</h3>${renderRecipeConversation(suggestion)}<form id="recipe-review-form" class="stack"><label>Recipe name<input name="name" maxlength="64" value="${escapeHtml(suggestion.name)}" required></label><label>Ingredients<textarea name="ingredients" maxlength="4000" rows="6" required>${escapeHtml(suggestion.ingredients)}</textarea></label><label>Method<textarea name="method" maxlength="8000" rows="8" required>${escapeHtml(suggestion.method)}</textarea></label><label>Notes<textarea name="notes" maxlength="2000" rows="3">${escapeHtml(suggestion.notes || '')}</textarea></label>${admin ? '<label>Reason for return/rejection<textarea name="reason" maxlength="128" rows="3"></textarea></label>' : '<label>Reply (optional)<textarea name="reply" maxlength="128" rows="3"></textarea></label>'}<div class="row wrap"><button class="btn" type="submit">${admin ? 'Approve' : 'Resubmit'}</button>${admin ? '<button class="btn secondary" type="button" data-recipe-decision="return">Return</button><button class="btn caution" type="button" data-recipe-decision="reject">Reject</button>' : ''}<button class="btn ghost" type="button" id="cancel-recipe-review">Cancel</button></div></form></section>`
  scrollElementToTop(container.firstElementChild)
  container.querySelector('#cancel-recipe-review').onclick = () => renderRecipesSection()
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
        state.recipes.push({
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
        })
        state.recipesLoaded = true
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
      await renderRecipesSection()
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
        await renderRecipesSection()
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

function renderCatalogDisclosure(key, label, content, forceOpen = false) {
  const isOpen = forceOpen || state.catalogOpenSections.has(key)
  return `<section class="card catalog-section">
    <button class="catalog-section-heading" type="button" data-catalog-toggle="${key}" aria-expanded="${isOpen}"><h2>${escapeHtml(label)}</h2></button>
    <div id="${key === 'suggestions' ? 'suggestions-section-content' : `catalog-section-${key}`}" class="catalog-section-content" ${isOpen ? '' : 'hidden'}>${content}</div>
  </section>`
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
function bindMealCategoryEvents(root) {
  root.querySelectorAll('[data-catalog-toggle]').forEach((b) => {
    if (!b.dataset.bound) {
      b.addEventListener('click', toggleCatalogDisclosure)
      b.dataset.bound = '1'
    }
  })
  root.querySelectorAll('[data-recycle]').forEach((b) => {
    if (!b.dataset.bound) {
      b.addEventListener('click', toggleRecycle)
      b.dataset.bound = '1'
    }
  })
  root.querySelectorAll('[data-rename]').forEach((b) => {
    if (!b.dataset.bound) {
      b.addEventListener('click', renameMeal)
      b.dataset.bound = '1'
    }
  })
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
async function restoreDeletedRecipe(event) {
  const viewport = captureViewport('[data-manage-toggle="recipes"]')
  try {
    unwrap(
      await supabase.rpc('restore_recipe', {
        requested_recipe_id: event.currentTarget.dataset.restoreRecipe,
      }),
    )
    state.recipesLoaded = false
    toast('Recipe restored.')
    await renderRecipesSection(true)
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
function showConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete Permanently',
  confirmClass = 'btn danger',
}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog')
    d.className = 'confirm-dialog'
    d.innerHTML = `<form method="dialog" class="stack"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p><div class="row confirm-actions"><button class="btn ghost" value="cancel">Cancel</button><button class="${escapeHtml(confirmClass)}" value="confirm">${escapeHtml(confirmLabel)}</button></div></form>`
    document.body.appendChild(d)
    d.addEventListener(
      'close',
      () => {
        const ok = d.returnValue === 'confirm'
        d.remove()
        resolve(ok)
      },
      { once: true },
    )
    d.showModal()
  })
}
function showPromptDialog({
  title,
  label,
  value = '',
  confirmLabel = 'Save',
  confirmClass = 'btn',
}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog')
    d.className = 'confirm-dialog'
    d.innerHTML = `<form method="dialog" class="stack"><h2>${escapeHtml(title)}</h2><label>${escapeHtml(label)}<input name="value" maxlength="64" autocomplete="off" value="${escapeHtml(value)}"></label><div class="row confirm-actions"><button class="btn ghost" value="cancel">Cancel</button><button class="${escapeHtml(confirmClass)}" value="confirm">${escapeHtml(confirmLabel)}</button></div></form>`
    document.body.appendChild(d)
    const input = d.querySelector('input[name="value"]')
    d.addEventListener(
      'close',
      () => {
        const accepted = d.returnValue === 'confirm'
        const next = accepted ? input.value : null
        d.remove()
        resolve(next)
      },
      { once: true },
    )
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      d.returnValue = 'confirm'
      d.close()
    })
    d.showModal()
    input.focus()
    input.select()
  })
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
async function permanentlyDeleteRecipe(event) {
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
    state.recipesLoaded = false
    toast('Recipe permanently deleted.')
    await renderRecipesSection(true)
    restoreViewport(viewport, '[data-manage-toggle="recipes"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
async function confirmScopedRecycleClear(event) {
  const scope = event.currentTarget.dataset.clearRecycleScope
  const count =
    scope === 'meals'
      ? state.meals.filter((m) => !m.is_active).length
      : state.recipes.filter((r) => !r.is_active).length
  if (
    !(await showConfirmDialog({
      title: `Delete all recycled ${scope}?`,
      message: `This permanently removes ${count} recycled ${scope} and linked records. This cannot be undone.`,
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
    state.mealsLoaded = false
    state.recipesLoaded = false
    clearPlannerCache()
    toast(`Deleted ${result[scope] || 0} recycled ${scope}.`)
    if (scope === 'recipes') await renderRecipesSection(true)
    else await renderCatalog()
    restoreViewport(viewport, anchor)
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}
async function toggleCatalogDisclosure(event) {
  const button = event.currentTarget
  const key = button.dataset.catalogToggle
  const content = button.nextElementSibling
  const opening = !state.catalogOpenSections.has(key)

  if (opening) state.catalogOpenSections.add(key)
  else state.catalogOpenSections.delete(key)
  button.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening

  if (opening && (key === 'suggestions' || key === 'add-recipes')) {
    button.disabled = true
    try {
      if (key === 'suggestions') await renderSuggestionsSection()
      else await renderRecipeAddSection()
    } catch (error) {
      state.catalogOpenSections.delete(key)
      button.setAttribute('aria-expanded', 'false')
      content.hidden = true
      toast(errorMessage(error), 'error')
    } finally {
      button.disabled = false
    }
  }

  if (opening && (key === 'suggestions' || key === 'add-recipes')) {
    requestAnimationFrame(() => {
      button.closest('.catalog-section')?.scrollIntoView({
        behavior: scrollBehavior(),
        block: 'start',
      })
    })
  }
}

async function addMeal(event) {
  event.preventDefault()
  const viewport = captureViewport('#meal-form')
  const form = new FormData(event.currentTarget)
  const button = event.submitter
  const nameInput = document.querySelector('#meal-form input[name="name"]')
  setBusy(button, true, 'Adding...')
  try {
    const category = String(form.get('category'))
    sessionStorage.setItem('mealPlannerMealCategory', category)
    const inserted = unwrap(
      await supabase
        .from('meals')
        .insert({
          household_id: state.household.id,
          category,
          name: String(form.get('name')).trim(),
          created_by: state.user.id,
        })
        .select('id,household_id,category,name,is_active,recycled_at,created_at,updated_at')
        .single(),
    )
    state.meals.push(inserted)
    state.mealsLoaded = true
    clearPlannerCache()
    toast('Meal added.')
    if (nameInput) {
      nameInput.value = ''
      nameInput.focus()
    }
    const root = document.querySelector('#manage-meals')
    const results = root?.querySelector('#meal-category-results')
    if (root && results) {
      results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
      bindMealCategoryEvents(root)
    }
    restoreViewport(viewport)
  } catch (error) {
    toast(errorMessage(error), 'error')
  } finally {
    setBusy(button, false)
  }
}

async function toggleRecycle(event) {
  const meal = state.meals.find((x) => x.id === event.currentTarget.dataset.recycle)
  if (
    !meal ||
    !(await showConfirmDialog({
      title: 'Move meal to Recently Deleted?',
      message: `“${meal.name}” can be restored later.`,
      confirmLabel: 'Move to Recently Deleted',
    }))
  )
    return
  const viewport = captureViewport('[data-manage-toggle="meals"]')
  try {
    unwrap(await supabase.rpc('recycle_meal', { requested_meal_id: meal.id }))
    state.mealsLoaded = false
    clearPlannerCache()
    toast('Moved to Recently Deleted.')
    await renderCatalog()
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

async function renameMeal(event) {
  const trigger = event.currentTarget
  const meal = state.meals.find((x) => x.id === trigger.dataset.rename)
  if (!meal) return
  const name = await showPromptDialog({
    title: 'Rename meal',
    label: 'Meal name',
    value: meal.name,
    confirmLabel: 'Rename',
  })
  if (name === null) return
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 64) {
    toast('Meal name must be 1-64 characters.', 'error')
    return
  }
  const previousTop = trigger.closest('.list-item')?.getBoundingClientRect().top ?? null
  try {
    const updated = unwrap(
      await supabase
        .from('meals')
        .update({ name: trimmed })
        .eq('id', meal.id)
        .eq('household_id', state.household.id)
        .select('id,name,updated_at')
        .single(),
    )
    meal.name = updated.name
    meal.updated_at = updated.updated_at
    clearPlannerCache()
    toast('Meal renamed.')
    const root = document.querySelector('#manage-meals')
    const results = root?.querySelector('#meal-category-results')
    if (root && results) {
      results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
      bindMealCategoryEvents(root)
    }
    requestAnimationFrame(() => {
      const button = document.querySelector(`[data-rename="${meal.id}"]`)
      if (button && previousTop != null) {
        const delta = button.getBoundingClientRect().top - previousTop
        if (delta) window.scrollBy({ top: delta, left: 0, behavior: 'auto' })
        button.focus({ preventScroll: true })
      }
    })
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
  const theme = savedTheme()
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
    saveTheme(event.currentTarget.value)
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

if (supabaseConfigError) {
  renderFatal(new Error(supabaseConfigError))
} else {
  try {
    init()
  } catch (error) {
    renderFatal(error)
  }
}
