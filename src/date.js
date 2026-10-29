export function localISO(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function parseLocalISO(value) {
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(value, days) {
  const date = parseLocalISO(value)
  date.setDate(date.getDate() + days)
  return localISO(date)
}

export function sevenDays(start) {
  return Array.from({ length: 7 }, (_, index) => addDays(start, index))
}

export function formatDay(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric'
  }).format(parseLocalISO(value))
}
