import { supabase, unwrap } from './supabase.js'
import { daysFrom, formatDay } from './date.js'
import { escapeHtml, toast, errorMessage } from './ui.js'
import {
  state,
  titleCase,
  currentSelection,
  mealName,
  plannerCacheKey,
  clearPlannerCache,
} from './state.js'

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

export async function renderPlanner() {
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

export function renderSlot(date, category) {
  const selected = currentSelection(date, category)
  const selectedName = selected ? mealName(selected.meal_id) : ''
  const label = titleCase(category)
  return `<div class="slot slot-control-only">
    <select class="meal-select" id="slot-${date}-${category}" data-date="${date}" data-category="${category}" aria-label="${escapeHtml(label)}">
      <option value="${selected?.meal_id || ''}">${escapeHtml(selectedName)}</option>
    </select>
  </div>`
}

export async function saveSelection(event) {
  const select = event.currentTarget
  const { date, category } = select.dataset
  if (!select.isConnected || document.querySelector(`#slot-${date}-${category}`) !== select) return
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
