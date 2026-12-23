import './styles.css'
import { supabase, supabaseConfigError, unwrap } from './supabase.js'
import { localISO } from './date.js'
import { escapeHtml, setBusy, errorMessage } from './ui.js'
import { savedTheme, applyTheme } from './theme.js'
import { savedAppIcon, applyAppIcon } from './app-icon.js'
import {
  updateSuggestionAttentionFromState,
  updatePendingSuggestionButton,
  suggestionMutationSeq,
} from './suggestion-core.js'
import { state, themeStorageKey, appIconStorageKey, plannerCacheKey } from './state.js'
import { renderPlanner, hasPendingPlannerSaves, isPlannerEngaged } from './planner.js'
import { refresh } from './refresh.js'
import {
  ensureSuggestionData,
  renderSuggestionsSection,
  renderSuggestionHistory,
} from './suggestions.js'
import {
  ensureRecipeSuggestions,
  renderRecipeAddSection,
  renderRecipeSuggestionHistoryList,
} from './recipes.js'
import { syncChangedLists } from './list-sync.js'
import { renderCatalog, redrawMealList, setMeals } from './manage.js'
import { renderLogin, renderShell, loadView, updateFooterAction } from './shell.js'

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
  state.listVersions = null
  state.selections = []
  state.clearedSlots = new Set()
  state.suggestions = []
  state.comments = []
  state.revisions = []
  state.catalogOpenSections = new Set()
  state.suggestionsSectionLoaded = false
  state.suggestionLoadPromise = null
  state.suggestionsNeedAttention = false
  state.recipeSearch = ''
  state.mealSearch = ''
  state.expandedRecipes = new Set()
  state.startDate = localISO()
  state.plannerDayCount = 4
  state.view = 'planner'
}

// Set while the first load for a user is running.
let loadingUserId = null

async function acceptSession(session) {
  const nextUserId = session?.user?.id || null
  const sameUser = Boolean(nextUserId) && nextUserId === state.loadedUserId
  // A saved session is announced twice at startup; the second must not restart the load.
  if (sameUser && (state.household || loadingUserId === nextUserId)) return
  if (!sameUser || !state.household) resetAppData()
  state.loadedUserId = nextUserId
  state.session = session
  state.user = session?.user || null
  loadingUserId = nextUserId
  if (!session) {
    applyTheme('system')
    applyAppIcon('default')
    renderLogin()
    return
  }
  applyTheme(savedTheme(themeStorageKey()))
  applyAppIcon(savedAppIcon(appIconStorageKey()))

  const epoch = state.authEpoch
  try {
    const bootstrap = await fetchBootstrap(state.startDate, 4)
    if (epoch !== state.authEpoch) return
    applyBootstrap(bootstrap)
    lastPlannerRefresh = Date.now()
    renderShell()
    await loadView()
    updatePendingSuggestionButton()
  } catch (error) {
    if (epoch === state.authEpoch) renderFatal(error)
  } finally {
    if (epoch === state.authEpoch) loadingUserId = null
  }
}

async function fetchBootstrap(startDate, days) {
  return unwrap(
    await supabase.rpc('get_meal_planner_bootstrap', {
      requested_start_date: startDate,
      requested_days: days,
    }),
  )
}

function applyBootstrap(data) {
  state.household = data.household
  state.membership = data.membership
  state.members = data.members || []
  state.meals = data.meals || []
  state.mealsLoaded = true
  state.selections = data.selections || []
  state.suggestionsNeedAttention = Boolean(data.suggestions_need_attention)
  state.listVersions = data.versions || null
  state.startDate = data.window?.start_date || state.startDate
  state.plannerDayCount = data.window?.days || 4
  state.plannerCache.set(plannerCacheKey(state.startDate, state.plannerDayCount), {
    selections: state.selections,
    availableRows: data.available_meals || [],
  })
}

const PLANNER_REFRESH_INTERVAL = 30_000
let plannerRefreshInFlight = false
let lastPlannerRefresh = 0

// Picks up changes from other devices and a new day. Never blocks or dims the page.
async function refreshPlannerData() {
  if (!state.user || !state.household || document.visibilityState !== 'visible') return
  if (plannerRefreshInFlight || hasPendingPlannerSaves()) return
  const today = localISO()
  const dateChanged = today !== state.startDate
  if (!dateChanged && Date.now() - lastPlannerRefresh < PLANNER_REFRESH_INTERVAL) return
  const { authEpoch, plannerVersion, plannerDayCount } = state
  const mutationSeq = suggestionMutationSeq
  plannerRefreshInFlight = true
  lastPlannerRefresh = Date.now()
  try {
    const data = await fetchBootstrap(today, dateChanged ? 4 : plannerDayCount)
    if (authEpoch !== state.authEpoch) return
    const layoutChanged =
      dateChanged || data.household.baby_meal_enabled !== state.household.baby_meal_enabled
    if (
      plannerVersion !== state.plannerVersion ||
      plannerDayCount !== state.plannerDayCount ||
      hasPendingPlannerSaves() ||
      (layoutChanged && isPlannerEngaged())
    ) {
      // Superseded by something the user did. Try again at the next opportunity.
      lastPlannerRefresh = 0
      return
    }
    const attention = state.suggestionsNeedAttention
    const previousMeals = JSON.stringify(state.meals)
    state.plannerCache.clear()
    applyBootstrap(data)
    if (mutationSeq !== suggestionMutationSeq) state.suggestionsNeedAttention = attention
    updatePendingSuggestionButton()
    // In Manage only changed lists are redrawn, so that open forms are not lost.
    if (state.view !== 'planner') {
      if (JSON.stringify(state.meals) !== previousMeals) redrawMealList()
      syncChangedLists()
      return
    }
    await renderPlanner()
    if (dateChanged) updateFooterAction()
  } catch (error) {
    console.error('Could not refresh the planner.', error)
  } finally {
    plannerRefreshInFlight = false
  }
}

let suggestionRefreshInFlight = false
let lastSuggestionRefresh = 0

// Only for a database without list versions; otherwise the planner refresh covers this.
async function refreshSuggestionsOnReturn() {
  if (state.listVersions) return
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

function refreshOnReturn() {
  void refreshPlannerData()
  void refreshSuggestionsOnReturn()
}

document.addEventListener('visibilitychange', refreshOnReturn)
window.addEventListener('focus', refreshOnReturn)

function renderFatal(error) {
  const needsSetup =
    Boolean(supabaseConfigError) || /household membership required/i.test(error?.message || '')
  const canRetry = Boolean(supabase) && Boolean(state.session)
  app.innerHTML = `<main class="auth"><section class="card stack"><h1>${needsSetup ? 'Setup required' : 'Could not load'}</h1><p>${escapeHtml(errorMessage(error))}</p><div class="row wrap">${canRetry ? '<button id="retry" class="btn secondary">Retry</button>' : ''}<button id="sign-out" class="btn ghost">Sign out</button></div></section></main>`
  document.querySelector('#retry')?.addEventListener('click', (event) => {
    setBusy(event.currentTarget, true, 'Retrying...')
    acceptSession(state.session)
  })
  document
    .querySelector('#sign-out')
    .addEventListener('click', () => supabase?.auth.signOut({ scope: 'local' }))
}

refresh.catalog = renderCatalog
refresh.meals = setMeals
refresh.suggestions = renderSuggestionsSection
refresh.recipeAdd = renderRecipeAddSection
refresh.planner = refreshPlannerData
refresh.view = loadView

if (supabaseConfigError) {
  renderFatal(new Error(supabaseConfigError))
} else {
  try {
    init()
  } catch (error) {
    renderFatal(error)
  }
}
