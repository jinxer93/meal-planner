import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, openApp } from './app.js'

test('a saved login loads the plan with one request', async (t) => {
  const app = await openApp(t)
  await app.find('.day').first().waitFor()
  await app.settle()
  assert.deepEqual(app.server.takeRequests(), ['get_meal_planner_bootstrap'])
  assert.equal(await app.find('.day').count(), 4)
})

test('signing in loads the plan with one request', async (t) => {
  const app = await openApp(t, { signedIn: false })
  await app.page.fill('[name=email]', 'someone@example.com')
  await app.page.fill('[name=password]', 'secret')
  await app.click('#login-form [type=submit]')
  await app.find('.day').first().waitFor()
  await app.settle()
  assert.deepEqual(app.server.takeRequests(), ['auth token', 'get_meal_planner_bootstrap'])
})

test('a failed start offers Retry, which loads the plan', async (t) => {
  const app = await openApp(t, {
    prepare: (server) => server.failNext('get_meal_planner_bootstrap', 'Not now'),
  })
  await app.find('#retry').waitFor()
  const requests = await app.requestsDuring(() => app.click('#retry'))
  assert.deepEqual(requests, ['get_meal_planner_bootstrap'])
  await eventually(() => app.find('.day').count(), 4)
})

test('the home-screen details and every icon load', async (t) => {
  const app = await openApp(t)
  const session = await app.page.context().newCDPSession(app.page)
  const { data, errors } = await session.send('Page.getAppManifest')
  assert.deepEqual(errors, [])
  const manifest = JSON.parse(data)
  assert.equal(manifest.display, 'standalone')

  const width = (src) =>
    app.page.evaluate(async (source) => {
      const image = new Image()
      image.src = source
      await image.decode()
      return image.naturalWidth
    }, src)
  for (const icon of manifest.icons) {
    assert.equal(`${await width(icon.src)}`, icon.sizes.split('x')[0], icon.src)
  }
  const links = await app
    .find('link[rel*=icon]')
    .evaluateAll((elements) => elements.map((element) => element.href))
  assert.equal(links.length, 3)
  for (const link of links) assert.ok(await width(link), link)
})
