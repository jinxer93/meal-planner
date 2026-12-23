import { localISO } from './date.js'

export const standardCategories = ['breakfast', 'lunch_gravy', 'lunch_dry', 'dinner']
export const allMealCategories = [...standardCategories, 'baby_meal']
export function enabledMealCategories() {
  return state.household?.baby_meal_enabled
    ? [...standardCategories, 'baby_meal']
    : standardCategories
}

export const state = {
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
  // Bumped by every local change that affects the planner, so slower reads can be discarded.
  plannerVersion: 0,
  // Latest list versions from the server; an entry is removed once handled.
  // Null when the database does not provide them (20261223000000_list_versions.sql not run).
  listVersions: null,
  selections: [],
  // Slots emptied by the repeat rule, marked in Plan until filled or Plan is left.
  clearedSlots: new Set(),
  suggestions: [],
  comments: [],
  revisions: [],
  catalogOpenSections: new Set(),
  suggestionsSectionLoaded: false,
  suggestionLoadPromise: null,
  suggestionsNeedAttention: false,
  recipeSearch: '',
  mealSearch: '',
  expandedRecipes: new Set(),
}

export const categoryLabels = {
  breakfast: 'Breakfast',
  lunch_gravy: 'Lunch Gravy',
  lunch_dry: 'Lunch Dry',
  dinner: 'Dinner',
  baby_meal: 'Baby Meal',
}

export function titleCase(value) {
  return (
    categoryLabels[value] || value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ')
  )
}

export function currentSelection(date, category) {
  return state.selections.find((x) => x.service_date === date && x.category === category)
}

export function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

export function scrollElementToTop(element, behavior = scrollBehavior()) {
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

// True while the user is in a field, so that a finishing action must not take the cursor.
export function isUserInField() {
  return Boolean(document.activeElement?.matches('input, select, textarea'))
}

// After an action: show its result, unless the user has moved on to a field.
export function showResult(section, focusSelector) {
  if (isUserInField()) return
  scrollElementToTop(section, 'auto')
  document.querySelector(focusSelector)?.focus({ preventScroll: true })
}

export function mealName(id) {
  return state.meals.find((x) => x.id === id)?.name || 'Unknown meal'
}

export function memberDisplayName(userId) {
  if (userId === state.user.id) return 'You'
  return state.members.find((member) => member.user_id === userId)?.display_name || 'Former member'
}

export function themeStorageKey() {
  return state.user ? `mealPlannerTheme:${state.user.id}` : null
}

export function appIconStorageKey() {
  return state.user ? `mealPlannerAppIcon:${state.user.id}` : null
}

export function plannerCacheKey(startDate, dayCount) {
  return `${state.household.id}:${startDate}:${dayCount}:${state.household.gap}:${Number(state.household.baby_meal_enabled)}:${state.household.baby_meal_gap}`
}

export function clearPlannerCache() {
  state.plannerVersion += 1
  state.plannerCache.clear()
}

// A list version is its row count and latest change time.
export function listChanged(rows, version) {
  const latest = rows.reduce((max, row) => Math.max(max, Date.parse(row.updated_at) || 0), 0)
  return rows.length !== version.count || latest !== (Date.parse(version.updated_at) || 0)
}

export function currentTimestamp() {
  return new Date().toISOString()
}

export function captureViewport(anchorSelector) {
  const anchor = document.querySelector(anchorSelector)
  return {
    view: state.view,
    anchorSelector,
    anchorTop: anchor?.getBoundingClientRect().top ?? null,
    scrollY: window.scrollY,
    focused: document.activeElement,
  }
}

export function restoreViewport(ctx, focusSelector) {
  if (ctx.view !== state.view) return
  requestAnimationFrame(() => {
    if (isUserInField() && document.activeElement !== ctx.focused) return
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
