export const escapeHtml = (value = '') => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  .replaceAll("'", '&#039;')

export function toast(message, kind = 'info') {
  const el = document.querySelector('#toast')
  if (!el) return
  el.textContent = message
  el.dataset.kind = kind
  el.classList.add('show')
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => el.classList.remove('show'), 3200)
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

export function errorMessage(error) {
  return error?.message || 'Something went wrong. Please try again.'
}
