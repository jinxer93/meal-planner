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

export function daysFrom(start, count) {
  return Array.from({ length: count }, (_, index) => addDays(start, index))
}

export function removedMealMessage(slotLabel, meal, dates) {
  const days = dates.map(formatDay)
  const last = days.pop()
  const list = days.length ? `${days.join('; ')} and ${last}` : last
  return `${slotLabel} saved. ${meal} was removed from ${list}.`
}

export function formatDay(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  }).format(parseLocalISO(value))
}
