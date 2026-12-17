import { supabase, unwrap } from './supabase.js'
import { daysFrom, addDays } from './date.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { state, scrollBehavior, plannerCacheKey } from './state.js'
import {
  renderPlanner,
  renderPlannerStructure,
  populatePlannerOptions,
  mergeSelections,
  mergeAvailability,
} from './planner.js'
import { renderCatalog } from './catalog.js'

const app = document.querySelector('#app')

export function renderLogin() {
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

export function renderShell() {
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

export async function loadView() {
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
