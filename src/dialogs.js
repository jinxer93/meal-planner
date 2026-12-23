import { escapeHtml } from './ui.js'

function bindDialogFocusTrap(dialog) {
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return
    const focusable = [
      ...dialog.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]',
      ),
    ].filter((element) => element.getClientRects().length)
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (!dialog.contains(active)) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  })
}

export function showConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete Permanently',
  confirmClass = 'btn danger',
}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog')
    d.className = 'confirm-dialog'
    d.innerHTML = `<form method="dialog" class="stack"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p><div class="row confirm-actions"><button class="btn ghost" value="cancel">Cancel</button><button class="${escapeHtml(confirmClass)}" value="confirm">${escapeHtml(confirmLabel)}</button></div></form>`
    document.body.appendChild(d)
    bindDialogFocusTrap(d)
    d.addEventListener(
      'close',
      () => {
        const ok = d.returnValue === 'confirm'
        d.remove()
        resolve(ok)
      },
      { once: true },
    )
    d.showModal()
  })
}

// Asks only when a form on the page holds typed text that would be lost.
export async function confirmDiscardChanges() {
  const fields = document.querySelectorAll('#view form input, #view form textarea')
  if (![...fields].some((field) => field.value !== field.defaultValue)) return true
  return showConfirmDialog({
    title: 'Discard changes?',
    message: 'Your unsaved changes will be lost.',
    confirmLabel: 'Discard',
    confirmClass: 'btn caution',
  })
}

export function showPromptDialog({
  title,
  label,
  value = '',
  confirmLabel = 'Save',
  confirmClass = 'btn',
}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog')
    d.className = 'confirm-dialog'
    d.innerHTML = `<form method="dialog" class="stack"><h2>${escapeHtml(title)}</h2><label>${escapeHtml(label)}<input name="value" maxlength="64" autocomplete="off" value="${escapeHtml(value)}"></label><div class="row confirm-actions"><button class="btn ghost" value="cancel">Cancel</button><button class="${escapeHtml(confirmClass)}" value="confirm">${escapeHtml(confirmLabel)}</button></div></form>`
    document.body.appendChild(d)
    bindDialogFocusTrap(d)
    const input = d.querySelector('input[name="value"]')
    d.addEventListener(
      'close',
      () => {
        const accepted = d.returnValue === 'confirm'
        const next = accepted ? input.value : null
        d.remove()
        resolve(next)
      },
      { once: true },
    )
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      d.returnValue = 'confirm'
      d.close()
    })
    d.showModal()
    input.focus()
    input.select()
  })
}
