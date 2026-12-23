import assert from 'node:assert/strict'
import test from 'node:test'
import { openWithUnsavedEdit, unsavedText } from './app.js'

test('adding, deleting and restoring a recipe are one request each and keep an open edit', async (t) => {
  const app = await openWithUnsavedEdit(t)
  const deleted = await app.requestsDuring(() => app.recycleRecipe('soup'))
  assert.deepEqual(deleted, ['recycle_recipe'])
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry'])

  await app.open('deleted-recipes')
  const restored = await app.requestsDuring(() => app.click('[data-restore-recipe="soup"]'))
  assert.deepEqual(restored, ['restore_recipe'])
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry', 'Soup'])

  await app.fillRecipe('Bread')
  const added = await app.requestsDuring(() => app.click('#recipe-form [type=submit]'))
  assert.deepEqual(added, ['POST recipes'])
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Bread', 'Curry', 'Soup'])
  assert.equal(await app.find('#recipe-form [name=method]').inputValue(), '')
  assert.equal(await unsavedText(app), 'unsaved')
})

test('permanently deleting recipes is one request and keeps an open edit', async (t) => {
  const app = await openWithUnsavedEdit(t)
  await app.recycleRecipe('soup')
  await app.open('deleted-recipes')
  const one = await app.requestsDuring(async () => {
    await app.click('[data-delete-recipe="soup"]')
    await app.confirm()
  })
  assert.deepEqual(one, ['permanently_delete_recipe'])
  assert.equal(await app.find('#catalog-section-deleted-recipes').count(), 0)

  await app.recycleRecipe('apple-pie')
  await app.open('deleted-recipes')
  const all = await app.requestsDuring(async () => {
    await app.click('[data-clear-recycle-scope="recipes"]')
    await app.confirm()
  })
  assert.deepEqual(all, ['clear_recycle_bin'])
  assert.deepEqual(await app.recipeNames(), ['Curry'])
  assert.equal(await unsavedText(app), 'unsaved')
})

test('meal changes are one request each and keep an open edit', async (t) => {
  const app = await openWithUnsavedEdit(t)
  await app.open('meals')
  await app.open('dinner')
  await app.open('suggestions')
  const dinners = () => app.find('#meal-category-results').textContent()
  const recycle = async () => {
    await app.click('[data-recycle="rice"]')
    await app.confirm()
  }
  assert.deepEqual(await app.requestsDuring(recycle), ['recycle_meal'])
  assert.doesNotMatch(await dinners(), /Rice/)
  await app.open('deleted-meals')
  const restored = await app.requestsDuring(() => app.click('[data-restore-meal="rice"]'))
  assert.deepEqual(restored, ['restore_meal'])
  assert.match(await dinners(), /Rice/)

  await recycle()
  await app.open('deleted-meals')
  const removed = await app.requestsDuring(async () => {
    await app.click('[data-delete-meal="rice"]')
    await app.confirm()
  })
  assert.deepEqual(removed, ['permanently_delete_meal'])

  await app.page.fill('#meal-form [name=name]', 'Noodles')
  await app.page.selectOption('#meal-form [name=category]', 'dinner')
  const added = await app.requestsDuring(() => app.click('#meal-form [type=submit]'))
  assert.deepEqual(added, ['POST meals'])
  assert.match(await dinners(), /Noodles/)
  assert.equal(await unsavedText(app), 'unsaved')
})

test('approving a suggested recipe is one request and adds it to the list', async (t) => {
  const app = await openWithUnsavedEdit(t, {
    prepare: (server) => {
      const details = { suggested_by: 'partner', ingredients: 'i', method: 'm', notes: null }
      server.recipeSuggestions = [server.suggestion('s1', 'Stew', details)]
    },
  })
  const requests = await app.requestsDuring(async () => {
    await app.click('[data-recipe-action="review"]')
    await app.click('#recipe-review-form [type=submit]')
  })
  assert.deepEqual(requests, ['approve_recipe_suggestion'])
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry', 'Soup', 'Stew'])
  assert.equal(await unsavedText(app), 'unsaved')
})

test('a failed action changes nothing and shows an error', async (t) => {
  const app = await openWithUnsavedEdit(t)
  app.server.failNext('recycle_recipe', 'Nope')
  await app.requestsDuring(() => app.recycleRecipe('soup'))
  assert.equal(await app.toast.textContent(), 'Nope')
  assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry', 'Soup'])

  app.server.failNext('POST recipes', 'Not saved')
  await app.fillRecipe('Bread')
  await app.requestsDuring(() => app.click('#recipe-form [type=submit]'))
  assert.equal(await app.toast.textContent(), 'Not saved')
  assert.equal(await app.find('#recipe-form [name=name]').inputValue(), 'Bread')
  assert.equal(await app.find('#recipe-form [name=method]').inputValue(), 'Mix\nBake')
  assert.equal(await unsavedText(app), 'unsaved')
})
