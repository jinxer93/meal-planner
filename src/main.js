import './styles.css'
import { supabase, supabaseConfigError, unwrap } from './supabase.js'
import { localISO } from './date.js'
import { escapeHtml, setBusy, errorMessage } from './ui.js'
import { savedTheme, applyTheme } from './theme.js'
import {
  updateSuggestionAttentionFromState,
  updatePendingSuggestionButton,
} from './suggestion-core.js'
import { state, themeStorageKey, plannerCacheKey } from './state.js'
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
import { renderCatalog } from './manage.js'
import { renderLogin, renderShell, loadView } from './shell.js'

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
  state.expandedRecipes = new Set()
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
