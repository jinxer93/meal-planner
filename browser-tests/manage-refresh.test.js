import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, openApp, openWithUnsavedEdit, unsavedText } from './app.js'

const BOOTSTRAP = 'get_meal_planner_bootstrap'

test('reopening Manage asks the server at most every 30 seconds', async (t) => {
  const app = await openApp(t)
  await app.manage()
  await app.plan()
  assert.deepEqual(await app.requestsDuring(() => app.manage()), [])
  await app.plan()
  await app.page.clock.fastForward(31_000)
  assert.deepEqual(await app.requestsDuring(() => app.manage()), [BOOTSTRAP])
})

test('a recipe added on another device appears, after showing the known ones', async (t) => {
  const app = await openApp(t)
  await app.manage()
  await app.plan()
  app.server.recipes = [...app.server.recipes, app.server.recipe('Dal')]
  await app.page.clock.fastForward(31_000)
  const release = app.server.hold(BOOTSTRAP)
  const requests = await app.requestsDuring(async () => {
    await app.click('[data-view="catalog"]')
    await app.open('recipes')
    await eventually(() => app.recipeNames(), ['Apple Pie', 'Curry', 'Soup'])
    release()
  })
  assert.deepEqual(requests, [BOOTSTRAP, 'GET recipes'])
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry', 'Dal', 'Soup'])
})

test('a change from another device waits until an open edit is closed', async (t) => {
  const app = await openWithUnsavedEdit(t)
  app.server.update('recipes', 'soup', { name: 'Broth' })
  await app.requestsDuring(() => app.returnAfter(31))
  assert.equal(await unsavedText(app), 'unsaved')
  await app.recipeForm('curry').locator('[data-cancel-recipe-edit]').click()
  await eventually(() => app.recipeNames(), ['Apple Pie', 'Broth', 'Curry'])
})

test('items deleted on another device move to Recently Deleted', async (t) => {
  const app = await openWithUnsavedEdit(t)
  await app.open('meals')
  await app.page.fill('#recipe-form [name=name]', 'draft')
  app.server.update('recipes', 'soup', { is_active: false })
  app.server.update('meals', 'rice', { is_active: false })
  await app.requestsDuring(() => app.returnAfter(31))
  await app.open('deleted-recipes')
  await app.open('deleted-meals')
  assert.match(await app.find('#catalog-section-deleted-recipes').textContent(), /Soup/)
  assert.match(await app.find('#catalog-section-deleted-meals').textContent(), /Rice/)
  assert.equal(await unsavedText(app), 'unsaved')
  assert.equal(await app.find('#recipe-form [name=name]').inputValue(), 'draft')
})
