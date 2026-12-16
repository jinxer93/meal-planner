import { escapeHtml } from './ui.js'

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
