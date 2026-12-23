import { supabase, unwrap } from './supabase.js'
import { addDays } from './date.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { state, scrollBehavior, plannerCacheKey } from './state.js'
import { renderPlanner, mergeSelections, mergeAvailability } from './planner.js'
import { renderCatalog } from './manage.js'
import { refresh } from './refresh.js'
import { confirmDiscardChanges } from './dialogs.js'
import { syncChangedLists } from './list-sync.js'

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
    if (error) document.querySelector('#login-error').textContent = errorMessage(error)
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
      if (state.view === 'catalog' && !(await confirmDiscardChanges())) return
      if (nextView === 'catalog' && state.view !== 'catalog') resetManage()
      state.view = nextView
      await loadView()
    }),
  )
  updateFooterAction()
}

export function updateFooterAction() {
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
function resetManage() {
  state.manageOpenSections.clear()
  state.catalogOpenSections.clear()
  // Without list versions there is no way to tell what changed, so reload everything.
  if (state.listVersions) return
  state.recipesLoaded = false
  state.suggestionsSectionLoaded = false
  state.recipeSuggestionsLoaded = false
}
async function openManageSettings() {
  resetManage()
  state.view = 'catalog'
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
  const epoch = state.authEpoch
  const version = state.plannerVersion
  const startDate = state.startDate
  const previousCount = state.plannerDayCount
  const base = state.plannerCache.get(plannerCacheKey(startDate, previousCount))
  setBusy(event.currentTarget, true, 'Loading...')
  const isCurrent = () =>
    epoch === state.authEpoch &&
    state.view === 'planner' &&
    startDate === state.startDate &&
    previousCount === state.plannerDayCount
  try {
    // Only the new days are fetched, unless a save has just emptied the cache.
    const added = unwrap(
      await supabase.rpc('get_meal_planner_range', {
        requested_household_id: state.household.id,
        requested_start_date: base ? addDays(startDate, previousCount) : startDate,
        requested_days: base ? 4 : previousCount + 4,
      }),
    )
    if (!isCurrent()) return
    state.plannerDayCount = previousCount + 4
    if (version === state.plannerVersion) {
      state.plannerCache.set(plannerCacheKey(startDate, state.plannerDayCount), {
        selections: mergeSelections(base?.selections || [], added.selections || []),
        availableRows: mergeAvailability(base?.availableRows || [], added.available_meals || []),
      })
    }
    await renderPlanner()
  } catch (error) {
    if (epoch !== state.authEpoch || state.view !== 'planner') return
    state.plannerDayCount = previousCount
    toast(errorMessage(error), 'error')
  } finally {
    updateFooterAction()
  }
}

let loadSeq = 0

export async function loadView() {
  loadSeq += 1
  const seq = loadSeq
  const isPlanner = state.view === 'planner'
  if (!isPlanner) state.clearedSlots.clear()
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
    if (isPlanner) await renderPlanner()
    else await renderCatalog()
  } catch (error) {
    if (seq !== loadSeq) return
    view.innerHTML = `<section class="card"><h2>Could not load</h2><p>${escapeHtml(errorMessage(error))}</p><button id="retry" class="btn">Retry</button></section>`
    document.querySelector('#retry')?.addEventListener('click', loadView)
  } finally {
    if (seq === loadSeq) {
      view.classList.remove('view-loading')
      view.removeAttribute('aria-busy')
      updateFooterAction()
    }
  }
  if (seq !== loadSeq) return
  // Both run in the background; the saved data is already on screen.
  syncChangedLists()
  void refresh.planner()
}
