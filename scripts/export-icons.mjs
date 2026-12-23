#!/usr/bin/env node
// Recreates the PNG icons in public/icons from their SVG drawings.
// Uses the Edge or Chrome already installed; set BROWSER_PATH if it is not found.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(fileURLToPath(import.meta.url), '../..')

// "corner" is the rounding as a share of the width. Phones round their own icons,
// so only the two that are shown exactly as drawn need it.
const icons = [
  { from: 'assets/app-icon.svg', to: 'apple-touch-icon.png', size: 180, corner: 0 },
  { from: 'assets/app-icon.svg', to: 'app-192.png', size: 192, corner: 0.22 },
  { from: 'assets/app-icon.svg', to: 'app-512.png', size: 512, corner: 0.22 },
  { from: 'assets/app-icon-round.svg', to: 'app-maskable-512.png', size: 512, corner: 0 },
  { from: 'public/icons/tab.svg', to: 'tab-48.png', size: 48, corner: 0 },
  { from: 'assets/app-icon-plant.svg', to: 'plant/apple-touch-icon.png', size: 180, corner: 0 },
  { from: 'assets/app-icon-plant.svg', to: 'plant/app-192.png', size: 192, corner: 0.22 },
  { from: 'assets/app-icon-plant.svg', to: 'plant/app-512.png', size: 512, corner: 0.22 },
  {
    from: 'assets/app-icon-plant-round.svg',
    to: 'plant/app-maskable-512.png',
    size: 512,
    corner: 0,
  },
  { from: 'public/icons/plant/tab.svg', to: 'plant/tab-48.png', size: 48, corner: 0 },
]

const browser = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path))
if (!browser) {
  console.error('Edge or Chrome was not found. Set BROWSER_PATH to its program file.')
  process.exit(1)
}

const jobs = icons.map(({ from, size, corner }) => ({
  src: `data:image/svg+xml;base64,${readFileSync(join(root, from)).toString('base64')}`,
  size,
  corner,
}))

// Runs inside the browser: draws each SVG at its exact size and prints the PNG data.
async function draw(list) {
  const results = []
  for (const { src, size, corner } of list) {
    const image = new Image()
    image.src = src
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    context.beginPath()
    context.roundRect(0, 0, size, size, size * corner)
    context.clip()
    context.drawImage(image, 0, 0, size, size)
    results.push(canvas.toDataURL('image/png').split(',')[1])
  }
  document.body.textContent = `PNG[${results.join(' ')}]`
}

const folder = mkdtempSync(join(tmpdir(), 'meal-planner-icons-'))
try {
  const page = join(folder, 'page.html')
  writeFileSync(page, `<body><script>(${draw})(${JSON.stringify(jobs)})</script></body>`)
  const output = execFileSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      `--user-data-dir=${join(folder, 'profile')}`,
      '--virtual-time-budget=10000',
      '--dump-dom',
      pathToFileURL(page).href,
    ],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const images = output.match(/PNG\[([^\]<]+)\]/)?.[1].split(' ')
  if (images?.length !== icons.length) throw new Error('The browser did not return every icon.')
  for (const [index, { to, size }] of icons.entries()) {
    writeFileSync(join(root, 'public/icons', to), Buffer.from(images[index], 'base64'))
    console.log(`public/icons/${to} (${size} x ${size})`)
  }
} finally {
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
