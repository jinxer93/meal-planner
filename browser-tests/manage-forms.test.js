import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, openApp, openWithUnsavedEdit, unsavedText } from './app.js'

const isFocused = (locator) => locator.evaluate((element) => element === document.activeElement)

test('recipe search needs no request and keeps an open edit', async (t) => {
  const app = await openWithUnsavedEdit(t)
  const search = (text) => app.page.fill('#recipe-search', text)
  const requests = await app.requestsDuring(async () => {
    await search('soup')
    assert.deepEqual(await app.recipeNames(), ['Curry', 'Soup'], 'the edited recipe stays')
    assert.equal(await unsavedText(app), 'unsaved')
    await app.recipeForm('curry').locator('[data-cancel-recipe-edit]').click()
    await eventually(() => app.recipeNames(), ['Soup'])
    await search('apple pie base')
    assert.deepEqual(await app.recipeNames(), ['Apple Pie'], 'ingredients are searched too')
    await search('zzz')
    assert.match(await app.find('[data-recipe-empty]').textContent(), /zzz/)
    assert.equal(await app.find('[data-recipe-empty]').isVisible(), true)
    await search('')
    assert.deepEqual(await app.recipeNames(), ['Apple Pie', 'Curry', 'Soup'])
  })
  assert.deepEqual(requests, [])
})

test('saving or cancelling one edit keeps the others', async (t) => {
  const app = await openWithUnsavedEdit(t)
  await app.page.fill('#recipe-form [name=name]', 'draft')
  await app.editRecipe('soup', 'notes', 'gone')
  await app.recipeForm('soup').locator('[data-cancel-recipe-edit]').click()
  await app.editRecipe('apple-pie', 'name', 'Zesty Pie')
  const requests = await app.requestsDuring(() =>
    app.recipeForm('apple-pie').locator('[type=submit]').click(),
  )
  assert.deepEqual(requests, ['PATCH recipes'])
  assert.equal(await unsavedText(app), 'unsaved')
  assert.equal(await app.find('#recipe-form [name=name]').inputValue(), 'draft')
  await app.recipeForm('curry').locator('[data-cancel-recipe-edit]').click()
  await eventually(() => app.recipeNames(), ['Curry', 'Soup', 'Zesty Pie'])
})

for (const [role, recipeRequest, mealForm, mealRequest] of [
  ['admin', 'POST recipes', '#meal-form', 'POST meals'],
  ['member', 'create_recipe_suggestion', '#inline-suggestion-form', 'create_meal_suggestion'],
]) {
  test(`text typed for the next entry while one is saving is kept (${role})`, async (t) => {
    const app = await openApp(t, { role })
    await app.manage('recipes', 'add-recipes', 'meals', 'suggestions')
    const typeDuringSave = async (form, request) => {
      const release = app.server.hold(request)
      await app.click(`${form} [type=submit]`)
      await app.sent(request)
      await app.page.fill(`${form} [name=name]`, 'Next')
      release()
      await app.settle()
      assert.equal(await app.find(`${form} [name=name]`).inputValue(), 'Next')
    }
    await app.fillRecipe('Bread')
    await typeDuringSave('#recipe-form', recipeRequest)
    assert.equal(await app.find('#recipe-form [name=method]').inputValue(), '')
    await app.page.fill(`${mealForm} [name=name]`, 'Noodles')
    await typeDuringSave(mealForm, mealRequest)
  })
}

test('leaving Manage with unsaved text asks first', async (t) => {
  const app = await openWithUnsavedEdit(t)
  const dialog = app.find('dialog')
  for (const target of ['planner', 'catalog']) {
    await app.click(`[data-view="${target}"]`)
    await dialog.waitFor()
    assert.match(await dialog.textContent(), /Discard changes\?/)
    if (target === 'planner') await app.click('dialog [value=cancel]')
    else await app.page.keyboard.press('Escape')
    await eventually(() => dialog.count(), 0)
    assert.equal(await unsavedText(app), 'unsaved')
  }
  await app.click('[data-view="planner"]')
  await app.confirm()
  await app.find('.day').first().waitFor()
})

test('leaving Manage does not ask when nothing was typed', async (t) => {
  const app = await openApp(t)
  await app.manage('recipes', 'add-recipes')
  await app.editRecipe('curry')
  await app.page.fill('#recipe-search', 'curry')
  await app.plan()
  assert.equal(await app.find('dialog').count(), 0)
})

test('the cursor stays in a field entered while an action is finishing', async (t) => {
  const app = await openWithUnsavedEdit(t)
  await app.open('meals')
  await app.open('dinner')
  const field = app.recipeForm('curry').locator('[name=method]')
  const actions = {
    recycle_recipe: () => app.recycleRecipe('soup'),
    'POST recipes': async () => {
      await app.fillRecipe('Bread')
      await app.click('#recipe-form [type=submit]')
    },
    recycle_meal: async () => {
      await app.click('[data-recycle="rice"]')
      await app.confirm()
    },
  }
  for (const [request, action] of Object.entries(actions)) {
    app.server.takeRequests()
    const release = app.server.hold(request)
    await action()
    await app.sent(request)
    await field.focus()
    await app.page.keyboard.press('End')
    await app.page.keyboard.type('!')
    release()
    await app.settle()
    assert.equal(await isFocused(field), true, request)
  }
  assert.equal(await field.inputValue(), 'unsaved!!!')
})

test('after adding a recipe the cursor is ready for the next name', async (t) => {
  const app = await openApp(t)
  await app.manage('recipes', 'add-recipes')
  await app.fillRecipe('Bread')
  await app.requestsDuring(() => app.click('#recipe-form [type=submit]'))
  await eventually(() => isFocused(app.find('#recipe-form [name=name]')), true)
})

test('withdrawing a suggestion keeps a half-typed one', async (t) => {
  const app = await openApp(t, {
    role: 'member',
    prepare: (server) => {
      server.mealSuggestions = [server.suggestion('s1', 'Dosa', { category: 'breakfast' })]
    },
  })
  await app.manage('meals', 'suggestions')
  const name = app.find('#inline-suggestion-form [name=name]')
  await name.fill('Half ty')
  const requests = await app.requestsDuring(async () => {
    await app.click('[data-suggestion="s1"] [data-action="withdraw"]')
    await app.confirm()
  })
  assert.deepEqual(requests, ['withdraw_meal_suggestion'])
  assert.equal(await name.inputValue(), 'Half ty')
})
