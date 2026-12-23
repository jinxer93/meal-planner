// Opens the built app in a hidden Edge or Chrome, with the fake server behind it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { FakeServer, TODAY, day, fakeToken } from './fake-server.js'

const SITE = 'https://meal-planner.test'
const API = 'https://fake-project.supabase.co'
const built = new URL('../node_modules/.browser-tests/', import.meta.url)
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}
const securityPolicy = readFileSync(new URL('_headers', built), 'utf8').match(
  /Content-Security-Policy: (.*)/,
)[1]

let browser
let browserProcess
async function launch() {
  for (const channel of ['msedge', 'chrome']) {
    try {
      browserProcess = await chromium.launchServer({ channel })
      return await chromium.connect(browserProcess.wsEndpoint())
    } catch (error) {
      if (!/is not found|ENOENT/.test(error.message)) throw error
    }
  }
  throw new Error('The browser tests need Edge or Chrome to be installed.')
}
// Every page is closed by now. Asking Edge to quit can take 30 seconds, so just stop it.
after(() => browserProcess?.kill())

export async function openApp(t, { signedIn = true, prepare, ...options } = {}) {
  browser ??= await launch()
  const server = new FakeServer(options)
  prepare?.(server)
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'en-GB',
    timezoneId: 'Europe/London',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const problems = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) problems.push(message.text())
  })
  t.after(async () => {
    await context.close()
    assert.deepEqual(problems, [], 'the page reported errors')
  })

  // Nothing leaves this computer: the site and the server are both answered here.
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === SITE) return route.fulfill(siteFile(url.pathname))
    if (url.origin !== API) {
      problems.push(`unexpected request to ${url.origin}`)
      return route.abort()
    }
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': '*',
      'content-type': 'application/json',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers })
    try {
      const name = requestName(request.method(), url.pathname)
      const reply = await server.answer(name, request.postDataJSON() || {}, url.searchParams)
      if (reply.lost) return await route.abort()
      await route.fulfill({ status: reply.status, headers, body: reply.text })
    } catch (error) {
      // A reply still waiting when the test ends has nowhere to go.
      if (/closed/.test(error.message)) return
      problems.push(error.message)
      await route.abort().catch(() => {})
    }
  })

  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) })
  if (signedIn) {
    await page.addInitScript((session) => {
      localStorage.setItem('sb-fake-project-auth-token', session)
    }, JSON.stringify(savedSession()))
  }
  await page.goto(SITE)
  await page.locator('.day, #login-form, #retry').first().waitFor()
  return new App(page, server)
}

function siteFile(path) {
  const file = path === '/' ? 'index.html' : path.slice(1)
  try {
    return {
      status: 200,
      headers: {
        'content-type': types[extname(file)] || 'text/plain',
        'content-security-policy': securityPolicy,
      },
      body: readFileSync(new URL(file, built)),
    }
  } catch {
    return { status: 404, body: '' }
  }
}

function requestName(method, path) {
  if (path.startsWith('/auth/v1/')) return `auth ${path.split('/').at(-1)}`
  const name = path.split('/').at(-1)
  return path.includes('/rpc/') ? name : `${method} ${name}`
}

function savedSession() {
  return {
    access_token: fakeToken(),
    refresh_token: 'refresh',
    token_type: 'bearer',
    expires_in: 86_400,
    expires_at: Date.parse(`${TODAY}T10:00:00Z`) / 1000 + 86_400,
    user: { id: 'me' },
  }
}

class App {
  constructor(page, server) {
    this.page = page
    this.server = server
    this.toast = page.locator('#toast')
  }

  find(selector) {
    return this.page.locator(selector)
  }

  click(selector) {
    return this.page.click(selector)
  }

  // Waits until every request has been answered and none has followed.
  async settle() {
    let quietSince = Date.now()
    let count = this.server.requests.length
    while (Date.now() - quietSince < 120) {
      await sleep(10)
      if (this.server.active || this.server.requests.length !== count) {
        quietSince = Date.now()
        count = this.server.requests.length
      }
    }
  }

  // Waits until the page has sent this request.
  sent(name) {
    return eventually(() => this.server.requests.includes(name), true, `${name} was not sent`)
  }

  // Runs something and returns the requests it caused.
  async requestsDuring(action) {
    await this.settle()
    this.server.takeRequests()
    await action()
    await this.settle()
    return this.server.takeRequests()
  }

  // Moves the page's clock on and comes back to the app, as after a break.
  async returnAfter(seconds) {
    await this.page.clock.fastForward(seconds * 1000)
    await this.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  }

  // Plan
  async plan() {
    await this.click('[data-view="planner"]')
    await this.find('.day').first().waitFor()
  }

  slot(offset, category = 'dinner') {
    return this.find(`#slot-${day(offset)}-${category}`)
  }

  choose(offset, mealId, category) {
    return this.slot(offset, category).selectOption(mealId)
  }

  async offers(offset, mealId, category) {
    return (await this.slot(offset, category).locator(`option[value="${mealId}"]`).count()) > 0
  }

  // Manage
  async manage(...sections) {
    await this.click('[data-view="catalog"]')
    for (const section of sections) await this.open(section)
    await this.settle()
  }

  // Opens "recipes" or "meals", or a part inside them, unless it is open already.
  async open(section) {
    const toggle = this.find(
      `[data-manage-toggle="${section}"], [data-catalog-toggle="${section}"]`,
    )
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  }

  recipeNames() {
    return this.find('#recipe-search-results [data-recipe]:not([hidden]) h2').allTextContents()
  }

  recipeForm(id) {
    return this.find(`[data-edit-recipe-form="${id}"]`)
  }

  async editRecipe(id, field, text) {
    const toggle = this.find(`[data-recipe-toggle="${id}"]`)
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    await this.click(`[data-edit-recipe="${id}"]`)
    if (field) await this.recipeForm(id).locator(`[name=${field}]`).fill(text)
  }

  async recycleRecipe(id) {
    const toggle = this.find(`[data-recipe-toggle="${id}"]`)
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    await this.click(`[data-recycle-recipe="${id}"]`)
    await this.confirm()
  }

  async fillRecipe(name) {
    await this.page.fill('#recipe-form [name=name]', name)
    await this.page.fill('#recipe-form [name=ingredients]', 'Flour, 1 cup\nWater')
    await this.page.fill('#recipe-form [name=method]', 'Mix\nBake')
  }

  confirm() {
    return this.click('dialog [value=confirm]')
  }
}

// Opens Recipes with an unsaved change in the Curry recipe.
export async function openWithUnsavedEdit(t, options) {
  const app = await openApp(t, options)
  await app.manage('recipes', 'add-recipes')
  await app.editRecipe('curry', 'method', 'unsaved')
  return app
}

export const unsavedText = (app) => app.recipeForm('curry').locator('[name=method]').inputValue()

// Repeats a check until it holds, as the page updates a moment after an action.
export async function eventually(read, expected, message) {
  const deadline = Date.now() + 4000
  for (;;) {
    try {
      assert.deepEqual(await read(), expected, message)
      return
    } catch (error) {
      if (Date.now() > deadline) throw error
      await sleep(20)
    }
  }
}
