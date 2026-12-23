import { supabase, unwrap } from './supabase.js'
import { escapeHtml, toast, setBusy, clearSubmitted, errorMessage } from './ui.js'
import { showConfirmDialog, showPromptDialog } from './dialogs.js'
import { refresh } from './refresh.js'
import {
  state,
  enabledMealCategories,
  titleCase,
  scrollBehavior,
  captureViewport,
  restoreViewport,
  clearPlannerCache,
  isUserInField,
} from './state.js'

export function normaliseSearch(value) {
  return String(value || '')
    .trim()
    .toLocaleLowerCase()
}

export function renderCatalogDisclosure(key, label, content, forceOpen = false) {
  const isOpen = forceOpen || state.catalogOpenSections.has(key)
  return `<section class="card catalog-section">
    <button class="catalog-section-heading" type="button" data-catalog-toggle="${key}" aria-expanded="${isOpen}"><h2>${escapeHtml(label)}</h2></button>
    <div id="${key === 'suggestions' ? 'suggestions-section-content' : `catalog-section-${key}`}" class="catalog-section-content" ${isOpen ? '' : 'hidden'}>${content}</div>
  </section>`
}

export function renderMealRows(meals, isAdmin) {
  return `<div class="list">${meals.map((meal) => `<div class="list-item row space"><strong>${escapeHtml(meal.name)}</strong>${isAdmin ? `<div class="row wrap"><button class="btn ghost small" data-rename="${meal.id}">Rename</button><button class="btn caution small" data-recycle="${meal.id}">Delete</button></div>` : ''}</div>`).join('') || '<div class="empty">No meals saved.</div>'}</div>`
}

export function renderMealCategoryResults(isAdmin) {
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

// Updates Recently Deleted in place, so that forms around it are not rebuilt.
export function replaceDeletedSection(root, key, nextKey, html) {
  const find = (name) =>
    root.querySelector(`[data-catalog-toggle="${name}"]`)?.closest('.catalog-section')
  find(key)?.remove()
  if (!html) return null
  find(nextKey)?.insertAdjacentHTML('beforebegin', html)
  return find(key)
}

export async function addMeal(event) {
  event.preventDefault()
  const viewport = captureViewport('#meal-form')
  const formElement = event.currentTarget
  const form = new FormData(formElement)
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
    // A background refresh may already have delivered it.
    if (!state.meals.some((meal) => meal.id === inserted.id)) state.meals.push(inserted)
    state.mealsLoaded = true
    clearPlannerCache()
    toast('Meal added.')
    if (nameInput) {
      clearSubmitted(formElement, form)
      if (!isUserInField()) nameInput.focus()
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

export function bindMealCategoryEvents(root) {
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

export async function toggleRecycle(event) {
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
    toast('Moved to Recently Deleted.')
    refresh.meals(state.meals.map((m) => (m.id === meal.id ? { ...m, is_active: false } : m)))
    restoreViewport(viewport, '[data-manage-toggle="meals"]')
  } catch (error) {
    toast(errorMessage(error), 'error')
  }
}

export async function renameMeal(event) {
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
    // Look it up again: a background refresh may have replaced the list meanwhile.
    const current = state.meals.find((x) => x.id === meal.id)
    if (current) Object.assign(current, updated)
    clearPlannerCache()
    toast('Meal renamed.')
    const root = document.querySelector('#manage-meals')
    const results = root?.querySelector('#meal-category-results')
    if (root && results) {
      results.innerHTML = renderMealCategoryResults(state.membership.role === 'admin')
      bindMealCategoryEvents(root)
    }
    requestAnimationFrame(() => {
      if (isUserInField()) return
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

export async function toggleCatalogDisclosure(event) {
  const button = event.currentTarget
  const key = button.dataset.catalogToggle
  const content = button.nextElementSibling
  const opening = button.getAttribute('aria-expanded') !== 'true'

  if (opening) state.catalogOpenSections.add(key)
  else state.catalogOpenSections.delete(key)
  button.setAttribute('aria-expanded', String(opening))
  content.hidden = !opening

  if (opening && (key === 'suggestions' || key === 'add-recipes')) {
    button.disabled = true
    try {
      if (key === 'suggestions') await refresh.suggestions()
      else await refresh.recipeAdd()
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
