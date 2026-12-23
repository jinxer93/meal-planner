import { supabase, unwrap } from './supabase.js'
import { daysFrom, formatDay, removedMealMessage } from './date.js'
import { escapeHtml, toast, isNoticeShowing, errorMessage } from './ui.js'
import {
  state,
  titleCase,
  currentSelection,
  mealName,
  plannerCacheKey,
  clearPlannerCache,
} from './state.js'
import { refresh } from './refresh.js'

let renderSeq = 0
let pendingSaves = 0
let currentRows = []
// False once the database turns out not to have save_meal_selection yet
// (20261223010000_save_meal_selection.sql). Saving then takes two requests.
let combinedSave = true
// Set when a save needs the whole plan loaded again. Done once no save is running.
let reloadNeeded = false
// Server time of the newest reply shown per category, as replies can arrive out of order.
const lastSavedAt = new Map()
// The dropdown the user may have open. Its options are left alone until it closes.
let engagedSelect = null

export function hasPendingPlannerSaves() {
  return pendingSaves > 0
}

export function isPlannerEngaged() {
  return Boolean(engagedSelect?.isConnected) && document.activeElement === engagedSelect
}

export function mergeSelections(currentRows, addedRows) {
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

export function mergeAvailability(currentRows, addedRows) {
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

function plannerStructureMatches(days) {
  const shown = [...document.querySelectorAll('#view > .day')].map((day) => day.dataset.day)
  const babyShown = Boolean(document.querySelector('#view [data-category="baby_meal"]'))
  return (
    shown.join() === days.join() &&
    babyShown === Boolean(state.household.baby_meal_enabled) &&
    !document.querySelector('#view > :not(.day)')
  )
}

export async function renderPlanner() {
  renderSeq += 1
  const seq = renderSeq
  const epoch = state.authEpoch
  const days = daysFrom(state.startDate, state.plannerDayCount)
  const cacheKey = plannerCacheKey(state.startDate, state.plannerDayCount)
  let planner = state.plannerCache.get(cacheKey)
  if (!planner) {
    const version = state.plannerVersion
    const range = unwrap(
      await supabase.rpc('get_meal_planner_range', {
        requested_household_id: state.household.id,
        requested_start_date: days[0],
        requested_days: days.length,
      }),
    )
    if (seq !== renderSeq || epoch !== state.authEpoch) return
    // Something changed locally while this was loading, so the response may be out of date.
    if (version !== state.plannerVersion) return renderPlanner()
    planner = { selections: range.selections || [], availableRows: range.available_meals || [] }
    state.plannerCache.set(cacheKey, planner)
  }
  // After a tab switch the result is only cached, so that returning to Plan is instant.
  if (state.view !== 'planner') return
  state.selections = planner.selections
  if (!plannerStructureMatches(days)) renderPlannerStructure(days)
  populatePlannerOptions(planner.availableRows)
}

export function renderPlannerStructure(days) {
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
    select.addEventListener('pointerdown', () => {
      engagedSelect = select
    })
    select.addEventListener('keydown', () => {
      engagedSelect = select
    })
    select.addEventListener('blur', () => {
      if (engagedSelect === select) engagedSelect = null
      if (!select.optionsHeld) return
      // Wait for focus to settle, so that a dropdown opened next counts as in use.
      setTimeout(() => {
        if (select.isConnected) populatePlannerOptions(currentRows)
      })
    })
  })

  const view = document.querySelector('#view')
  view.classList.remove('view-loading')
  view.removeAttribute('aria-busy')
}

export function renderPlannerMealGroup(date, label, groupCategories, dateLabel = '') {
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

export function populatePlannerOptions(availableRows) {
  currentRows = availableRows
  const rowsBySlot = new Map()

  for (const row of availableRows) {
    const key = `${row.service_date}:${row.category}`
    if (!rowsBySlot.has(key)) rowsBySlot.set(key, [])
    rowsBySlot.get(key).push(row)
  }

  document.querySelectorAll('.meal-select').forEach((select) => {
    if (select.dataset.saving) return
    const { date, category } = select.dataset
    const current = currentSelection(date, category)
    const rows = [...(rowsBySlot.get(`${date}:${category}`) || [])]

    if (current && !rows.some((row) => row.meal_id === current.meal_id)) {
      rows.push({ meal_id: current.meal_id, meal_name: mealName(current.meal_id) })
    }
    rows.sort((left, right) =>
      left.meal_name.localeCompare(right.meal_name, undefined, { sensitivity: 'base' }),
    )

    const html =
      '<option value=""></option>' +
      rows
        .map(
          (row) =>
            `<option value="${row.meal_id}" ${row.meal_id === current?.meal_id ? 'selected' : ''}>${escapeHtml(row.meal_name)}</option>`,
        )
        .join('')
    const value = current?.meal_id || ''
    const optionsChanged = select.optionsHtml !== html
    // Never write to a dropdown in use, as that can disturb its open menu. It updates on blur.
    if (select === engagedSelect && isPlannerEngaged()) {
      select.optionsHeld = optionsChanged || select.value !== value
      return
    }
    if (optionsChanged) {
      select.innerHTML = html
      select.optionsHtml = html
    }
    select.optionsHeld = false
    if (select.value !== value) select.value = value
    const slot = `${date}:${category}`
    if (current) state.clearedSlots.delete(slot)
    const wasCleared = state.clearedSlots.has(slot)
    select.classList.toggle('slot-cleared', wasCleared)
    if (wasCleared) select.setAttribute('aria-description', 'The planned meal was removed')
    else select.removeAttribute('aria-description')
  })
}

export function renderSlot(date, category) {
  const selected = currentSelection(date, category)
  const selectedName = selected ? mealName(selected.meal_id) : ''
  const label = titleCase(category)
  return `<div class="slot slot-control-only">
    <select class="meal-select" id="slot-${date}-${category}" data-date="${date}" data-category="${category}" aria-label="${escapeHtml(`${label}, ${formatDay(date)}`)}">
      <option value="${selected?.meal_id || ''}">${escapeHtml(selectedName)}</option>
    </select>
  </div>`
}

function applyLocalSelection(date, category, mealId, clearedDates) {
  const cleared = new Set([date, ...clearedDates])
  const kept = state.selections.filter(
    (row) =>
      row.category !== category ||
      !cleared.has(row.service_date) ||
      (row.service_date !== date && row.meal_id !== mealId),
  )
  if (mealId) {
    kept.push({
      household_id: state.household.id,
      service_date: date,
      category,
      meal_id: mealId,
    })
  }
  state.selections = kept
}

async function requestSave(date, category, mealId) {
  const target = {
    requested_household_id: state.household.id,
    requested_service_date: date,
    requested_category: category,
  }
  if (combinedSave) {
    const response = await supabase.rpc('save_meal_selection', {
      ...target,
      requested_meal_id: mealId || null,
      requested_start_date: state.startDate,
      requested_days: state.plannerDayCount,
    })
    if (response.error?.code !== 'PGRST202') return unwrap(response)
    combinedSave = false
  }
  return unwrap(
    mealId
      ? await supabase.rpc('set_meal_selection', { ...target, requested_meal_id: mealId })
      : await supabase.rpc('clear_meal_selection', target),
  )
}

// Puts the returned category into the plan already on screen. Returns false if the
// reply does not fit it, for example because Plan Ahead was used meanwhile.
function applySavedCategory(result, category, savedKey) {
  if (!result?.available_meals) return false
  if ((lastSavedAt.get(category) || 0) > result.saved_at) return true
  const key = plannerCacheKey(state.startDate, state.plannerDayCount)
  const planner = state.plannerCache.get(key)
  if (!planner || key !== savedKey) return false
  const replace = (rows, added) => [...rows.filter((row) => row.category !== category), ...added]
  lastSavedAt.set(category, result.saved_at)
  // Also makes any slower read already in progress count as out of date.
  clearPlannerCache()
  state.plannerCache.set(key, {
    selections: replace(planner.selections, result.selections),
    availableRows: replace(planner.availableRows, result.available_meals),
  })
  return true
}

export async function saveSelection(event) {
  const select = event.currentTarget
  const { date, category } = select.dataset
  if (!select.isConnected || document.querySelector(`#slot-${date}-${category}`) !== select) return
  const epoch = state.authEpoch
  const mealId = select.value
  const previous = currentSelection(date, category)?.meal_id || ''
  const savedKey = plannerCacheKey(state.startDate, state.plannerDayCount)
  engagedSelect = null
  pendingSaves += 1
  select.disabled = true
  select.dataset.saving = '1'

  try {
    const result = await requestSave(date, category, mealId)
    if (epoch === state.authEpoch) {
      const clearedDates = result?.cleared_dates || []
      if (!applySavedCategory(result, category, savedKey)) {
        applyLocalSelection(date, category, mealId, clearedDates)
        reloadNeeded = true
      }
      state.clearedSlots.delete(`${date}:${category}`)
      for (const cleared of clearedDates) state.clearedSlots.add(`${cleared}:${category}`)
      if (clearedDates.length) {
        toast(removedMealMessage(titleCase(category), mealName(mealId), clearedDates), 'notice')
      } else if (!isNoticeShowing()) {
        toast(`${titleCase(category)} saved.`)
      }
    }
  } catch (error) {
    select.value = previous
    if (epoch === state.authEpoch) {
      reloadNeeded = true
      toast(errorMessage(error), 'error')
    }
  } finally {
    pendingSaves -= 1
    delete select.dataset.saving
    select.disabled = false
    // Disabling a dropdown can drop its focus; restore it unless the user moved on.
    if (document.activeElement === document.body) select.focus({ preventScroll: true })
  }

  if (epoch !== state.authEpoch) return
  if (reloadNeeded) {
    clearPlannerCache()
    // The last save to finish reloads the plan for all of them.
    if (pendingSaves) return
    reloadNeeded = false
  }
  try {
    await renderPlanner()
  } catch (error) {
    if (epoch !== state.authEpoch || state.view !== 'planner') return
    if (document.querySelector('#view > .day')) toast(errorMessage(error), 'error')
    else void refresh.view()
  }
}
