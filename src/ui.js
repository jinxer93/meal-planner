export const escapeHtml = (value = '') =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')

export function toast(message, kind = 'info') {
  const el = document.querySelector('#toast')
  if (!el) return
  el.textContent = message
  el.dataset.kind = kind
  el.classList.add('show')
  const hide = () => el.classList.remove('show')
  // Errors and notices stay longer, and a tap dismisses them.
  el.onclick = hide
  clearTimeout(toast.timer)
  toast.timer = setTimeout(hide, kind === 'info' ? 3200 : 7000)
}

export function isNoticeShowing() {
  return Boolean(document.querySelector('#toast.show[data-kind="notice"]'))
}

export function setBusy(button, busy, label = 'Working...') {
  if (!button) return
  if (busy) {
    button.dataset.original = button.textContent
    button.textContent = label
    button.disabled = true
  } else {
    button.textContent = button.dataset.original || button.textContent
    button.disabled = false
  }
}

// Clears what was submitted, but keeps anything typed since for the next entry.
export function clearSubmitted(form, data) {
  const plain = (value) => value.replaceAll('\r\n', '\n')
  for (const field of form.querySelectorAll('input, textarea')) {
    if (plain(field.value) === plain(String(data.get(field.name)))) field.value = ''
  }
}

export function errorMessage(error) {
  const code = error?.code
  const raw = error?.message || ''
  const detail = `${error?.message || ''} ${error?.details || ''}`

  if (code === '23505') {
    if (detail.includes('meals_household_category_name_ci_unique')) {
      return 'A meal with this name already exists in this category. Check Recently Deleted too.'
    }
    if (detail.includes('recipes_household_name_ci_unique')) {
      return 'A recipe with this name already exists. Check Recently Deleted too.'
    }
    return 'A record with this name already exists.'
  }
  if (code === 'PGRST116') return 'This item no longer exists or you cannot change it.'
  if (code === '23514') return 'One of the entered values is invalid.'
  if (code === '42501' || /permission denied/i.test(raw)) {
    return 'You do not have permission to do that.'
  }
  if (code === 'PGRST301' || /jwt expired|invalid jwt|jwt is invalid/i.test(raw)) {
    return 'Your session has expired. Please sign in again.'
  }
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return 'Network error. Check your connection and try again.'
  }
  return raw || 'Something went wrong. Please try again.'
}
