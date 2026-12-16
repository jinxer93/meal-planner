export function savedTheme(key) {
  if (!key) return 'system'
  const theme = localStorage.getItem(key)
  return ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
}

export function applyTheme(theme) {
  const selectedTheme = ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
  if (selectedTheme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.dataset.theme = selectedTheme
}

export function saveTheme(key, theme) {
  if (!key) return
  const selectedTheme = ['system', 'light', 'dark'].includes(theme) ? theme : 'system'
  localStorage.setItem(key, selectedTheme)
  applyTheme(selectedTheme)
}
