import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, openApp } from './app.js'

const SAVE = 'save_meal_selection'

test('choosing a meal is one request and updates the days around it', async (t) => {
  const app = await openApp(t)
  assert.deepEqual(await app.requestsDuring(() => app.choose(0, 'curry')), [SAVE])
  assert.equal(await app.toast.textContent(), 'Dinner saved.')
  assert.equal(await app.offers(1, 'curry'), false)
  assert.equal(await app.offers(1, 'pasta'), true)
})

test('clearing a meal is one request and offers it again', async (t) => {
  const app = await openApp(t, { prepare: (server) => server.plan(0, 'curry') })
  assert.equal(await app.offers(1, 'curry'), false)
  assert.deepEqual(await app.requestsDuring(() => app.choose(0, '')), [SAVE])
  assert.equal(await app.slot(0).inputValue(), '')
  assert.equal(await app.offers(1, 'curry'), true)
})

test('Plan Ahead shows eight days, where a choice is still one request', async (t) => {
  const app = await openApp(t)
  const ahead = await app.requestsDuring(() => app.click('#footer-action'))
  assert.deepEqual(ahead, ['get_meal_planner_range'])
  assert.equal(await app.find('.day').count(), 8)
  assert.deepEqual(await app.requestsDuring(() => app.choose(5, 'curry')), [SAVE])
  assert.equal(await app.offers(7, 'curry'), false)
})

test('a late reply does not undo a newer choice', async (t) => {
  const app = await openApp(t)
  const releaseFirst = app.server.hold(SAVE)
  await app.choose(0, 'curry')
  await app.choose(1, 'pasta')
  await eventually(() => app.offers(2, 'pasta'), false)
  assert.equal(await app.slot(0).isDisabled(), true)
  releaseFirst()
  await app.settle()
  assert.equal(await app.slot(0).inputValue(), 'curry')
  assert.equal(await app.slot(1).inputValue(), 'pasta')
  assert.equal(await app.offers(3, 'curry'), false)
  assert.equal(await app.offers(3, 'pasta'), false)
})

test('choices for two meals of a day at once both stick', async (t) => {
  const app = await openApp(t)
  const release = app.server.hold(SAVE)
  const requests = await app.requestsDuring(async () => {
    await app.choose(0, 'curry')
    await app.choose(0, 'idli', 'breakfast')
    await eventually(() => app.offers(1, 'idli', 'breakfast'), false)
    release()
  })
  assert.deepEqual(requests, [SAVE, SAVE])
  assert.equal(await app.slot(0).inputValue(), 'curry')
  assert.equal(await app.slot(0, 'breakfast').inputValue(), 'idli')
})

test('a refused choice goes back and the plan is loaded again', async (t) => {
  const app = await openApp(t)
  // Planned on another device after this page was loaded.
  app.server.plan(0, 'curry')
  const requests = await app.requestsDuring(() => app.choose(1, 'curry'))
  assert.deepEqual(requests, [SAVE, 'get_meal_planner_range'])
  assert.equal(await app.toast.getAttribute('data-kind'), 'error')
  assert.match(await app.toast.textContent(), /previous 6 days/)
  assert.equal(await app.slot(1).inputValue(), '')
  assert.equal(await app.slot(0).inputValue(), 'curry')
})

test('a choice lost with the connection goes back', async (t) => {
  const app = await openApp(t, { prepare: (server) => server.plan(0, 'pasta') })
  app.server.failNext(SAVE)
  await app.requestsDuring(() => app.choose(0, 'curry'))
  assert.match(await app.toast.textContent(), /Network error/)
  assert.equal(await app.slot(0).inputValue(), 'pasta')
})

test('a removed meal is named with its day, and its slot is outlined', async (t) => {
  const app = await openApp(t, { prepare: (server) => server.plan(2, 'curry') })
  await app.requestsDuring(() => app.choose(0, 'curry'))
  const message = await app.toast.textContent()
  assert.match(message, /^Dinner saved\. Curry was removed from Thursday.* 24 Dec\.$/)
  const outlined = () =>
    app.find('.slot-cleared').evaluateAll((slots) => slots.map((slot) => slot.dataset.date))
  assert.deepEqual(await outlined(), ['2026-12-24'])
  assert.equal(await app.slot(2).inputValue(), '')

  await app.requestsDuring(() => app.choose(1, 'pasta'))
  assert.equal(await app.toast.textContent(), message, 'an ordinary message must not replace it')

  await app.requestsDuring(() => app.choose(2, 'rice'))
  assert.deepEqual(await outlined(), [], 'filling the slot removes the outline')
})

test('a removal beyond the days shown is outlined after Plan Ahead', async (t) => {
  const app = await openApp(t, { prepare: (server) => server.plan(5, 'curry') })
  await app.requestsDuring(() => app.choose(0, 'curry'))
  assert.equal(await app.find('.slot-cleared').count(), 0)
  // On a phone the message can cover part of the button below it.
  await app.toast.click()
  await app.click('#footer-action')
  await eventually(() => app.find('.slot-cleared').count(), 1)
  assert.match(await app.slot(5).getAttribute('class'), /slot-cleared/)

  await app.manage()
  await app.plan()
  assert.equal(await app.find('.slot-cleared').count(), 0, 'leaving Plan removes the outline')
})

test('messages stay long enough to read, and a tap dismisses a removal', async (t) => {
  const app = await openApp(t, { prepare: (server) => server.plan(2, 'curry') })
  const shown = () => app.toast.evaluate((toast) => toast.classList.contains('show'))
  await app.requestsDuring(() => app.choose(1, 'pasta'))
  assert.equal(await shown(), true)
  await app.page.clock.fastForward(3300)
  assert.equal(await shown(), false, 'an ordinary message goes after about 3 seconds')

  await app.requestsDuring(() => app.choose(0, 'curry'))
  await app.page.clock.fastForward(4500)
  assert.equal(await shown(), true, 'a removal stays longer')
  await app.page.clock.fastForward(2600)
  assert.equal(await shown(), false, 'and goes after about 7 seconds')

  app.server.failNext(SAVE, 'Nope')
  await app.requestsDuring(() => app.choose(3, 'rice'))
  assert.equal(await shown(), true)
  await app.toast.click()
  assert.equal(await shown(), false)
})

test('Plan Ahead during a save ends with the right plan', async (t) => {
  const app = await openApp(t)
  const release = app.server.hold(SAVE)
  await app.choose(3, 'curry')
  await app.click('#footer-action')
  await eventually(() => app.find('.day').count(), 8)
  release()
  await app.settle()
  assert.equal(await app.slot(3).inputValue(), 'curry')
  assert.equal(await app.offers(7, 'curry'), false)
})

test('a save that finishes in Manage is kept without loading the plan again', async (t) => {
  const app = await openApp(t)
  const release = app.server.hold(SAVE)
  await app.choose(0, 'curry')
  await app.click('[data-view="catalog"]')
  await app.find('[data-manage-toggle="recipes"]').waitFor()
  release()
  assert.deepEqual(await app.requestsDuring(() => app.plan()), [])
  assert.equal(await app.slot(0).inputValue(), 'curry')
})

test('without the combined save function, saving still works in two requests', async (t) => {
  const app = await openApp(t)
  app.server.combinedSave = false
  const reload = 'get_meal_planner_range'
  const first = await app.requestsDuring(() => app.choose(0, 'curry'))
  assert.deepEqual(first, [SAVE, 'set_meal_selection', reload])
  const second = await app.requestsDuring(() => app.choose(0, ''))
  assert.deepEqual(second, ['clear_meal_selection', reload], 'it is only looked for once')
  assert.equal(await app.offers(1, 'curry'), true)
})

test('a choice made on another device appears after coming back', async (t) => {
  const app = await openApp(t)
  app.server.plan(1, 'pasta')
  assert.deepEqual(await app.requestsDuring(() => app.returnAfter(10)), [])
  const requests = await app.requestsDuring(() => app.returnAfter(31))
  assert.deepEqual(requests, ['get_meal_planner_bootstrap'])
  assert.equal(await app.slot(1).inputValue(), 'pasta')
})
