// The page links to change: [selector, default file, plant file].
const iconLinks = [
  ['link[rel="icon"][type="image/png"]', '/icons/tab-48.png', '/icons/plant/tab-48.png'],
  ['link[rel="icon"][type="image/svg+xml"]', '/icons/tab.svg', '/icons/plant/tab.svg'],
  [
    'link[rel="apple-touch-icon"]',
    '/icons/apple-touch-icon.png',
    '/icons/plant/apple-touch-icon.png',
  ],
  ['link[rel="manifest"]', '/manifest.webmanifest', '/manifest-plant.webmanifest'],
]

export function savedAppIcon(key) {
  return key && localStorage.getItem(key) === 'plant' ? 'plant' : 'default'
}

export function applyAppIcon(icon) {
  for (const [selector, defaultFile, plantFile] of iconLinks) {
    const link = document.querySelector(selector)
    const file = icon === 'plant' ? plantFile : defaultFile
    if (link && link.getAttribute('href') !== file) link.setAttribute('href', file)
  }
}

export function saveAppIcon(key, icon) {
  if (!key) return
  localStorage.setItem(key, icon === 'plant' ? 'plant' : 'default')
  applyAppIcon(icon)
}
