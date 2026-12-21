import { supabase, unwrap } from './supabase.js'
import { localISO } from './date.js'
import { escapeHtml, toast, setBusy, errorMessage } from './ui.js'
import { savedTheme, saveTheme } from './theme.js'
import { showConfirmDialog, bindDialogFocusTrap } from './dialogs.js'
import { noteSuggestionMutation } from './suggestion-core.js'
import {
  state,
  themeStorageKey,
  clearPlannerCache,
  captureViewport,
  restoreViewport,
} from './state.js'
import { refresh } from './refresh.js'

export async function saveMealGap(event) {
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

export async function saveBabyMealGap(event) {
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
export async function saveBabyMealEnabled(event) {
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
export function renderSettingsContent() {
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
export function bindSettingsEvents() {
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
  if (dialog && dialog.dataset.focusTrapBound !== '1') {
    bindDialogFocusTrap(dialog)
    dialog.dataset.focusTrapBound = '1'
  }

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
        noteSuggestionMutation()
        state.suggestionsSectionLoaded = false
        state.recipeSuggestionsLoaded = false
        toast(`Deleted ${count || 0} suggestion log item(s).`)
      } else {
        const count = unwrap(
          await supabase.rpc('clear_future_plans', {
            requested_household_id: state.household.id,
            requested_today: localISO(),
          }),
        )
        clearPlannerCache()
        toast(`Deleted ${count || 0} future plan selection(s).`)
      }
      state.manageOpenSections.add('settings')
      await refresh.catalog()
      restoreViewport(viewport, '[data-manage-toggle="settings"]')
    } catch (error) {
      setBusy(yes, false)
      toast(errorMessage(error), 'error')
    }
  }

  dialog.addEventListener('close', onClose)
  dialog.showModal()
}
