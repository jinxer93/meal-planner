// Stands in for Supabase: keeps a small household in memory and follows the same rules.
import { addDays, daysFrom } from '../src/date.js'

export const TODAY = '2026-12-22'
export const day = (offset) => addDays(TODAY, offset)

export class FakeServer {
  requests = []
  active = 0
  #held = new Map()
  #failures = new Map()
  #ticks = 0

  constructor({ role = 'admin', gap = 6, ...data } = {}) {
    this.role = role
    this.gap = gap
    this.combinedSave = true
    this.meals = data.meals || [
      this.meal('curry', 'Curry'),
      this.meal('pasta', 'Pasta'),
      this.meal('rice', 'Rice'),
      this.meal('idli', 'Idli', 'breakfast'),
    ]
    this.recipes = (data.recipes || ['Apple Pie', 'Curry', 'Soup']).map((name) => this.recipe(name))
    this.selections = data.selections || []
    this.mealSuggestions = data.mealSuggestions || []
    this.recipeSuggestions = data.recipeSuggestions || []
  }

  // Every change gets a later time than the one before.
  now() {
    this.#ticks += 1
    return new Date(Date.UTC(2026, 11, 22, 8, 0, this.#ticks)).toISOString()
  }

  meal(id, name, category = 'dinner') {
    return { id, household_id: 'home', category, name, is_active: true, updated_at: this.now() }
  }

  recipe(name, id = name.toLowerCase().replaceAll(' ', '-')) {
    return {
      id,
      household_id: 'home',
      name,
      ingredients: `${name} base, 1`,
      method: 'Cook it',
      notes: null,
      is_active: true,
      updated_at: this.now(),
    }
  }

  plan(offset, mealId, category = 'dinner') {
    this.selections.push({
      household_id: 'home',
      service_date: day(offset),
      category,
      meal_id: mealId,
    })
  }

  // Changes made "on another device".
  update(list, id, change) {
    this[list] = this[list].map((row) =>
      row.id === id ? { ...row, ...change, updated_at: this.now() } : row,
    )
  }

  // The next reply to this request waits until the returned function is called.
  hold(name) {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    this.#held.set(name, [...(this.#held.get(name) || []), gate])
    return release
  }

  // The next request of this name fails: with a message, or as a lost connection.
  failNext(name, message) {
    this.#failures.set(name, { message })
  }

  takeRequests() {
    return this.requests.splice(0)
  }

  async answer(name, body, params) {
    this.requests.push(name)
    this.active += 1
    try {
      const failure = this.#failures.get(name)
      this.#failures.delete(name)
      // The change happens on arrival; only the reply can be late.
      const reply = failure
        ? { status: 400, body: { message: failure.message }, lost: !failure.message }
        : this.#respond(name, body, params)
      const text = JSON.stringify(reply.body ?? null)
      const gate = this.#held.get(name)?.shift()
      if (gate) await gate
      return { status: reply.status || 200, text, lost: reply.lost }
    } finally {
      this.active -= 1
    }
  }

  #respond(name, body, params) {
    const handler = this.#handlers[name]
    if (!handler) throw new Error(`The fake server does not know "${name}".`)
    const result = handler(body, params)
    // Only a number is an HTTP status; suggestions have a status of their own.
    return Number.isInteger(result?.status) ? result : { body: result }
  }

  #distance = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

  #range(start, count) {
    const days = daysFrom(start, count)
    const repeats = (meal, date) =>
      this.selections.some((row) => {
        const gap = this.#distance(row.service_date, date)
        return (
          row.meal_id === meal.id && row.category === meal.category && gap > 0 && gap <= this.gap
        )
      })
    return {
      selections: this.selections.filter((row) => days.includes(row.service_date)),
      available_meals: days.flatMap((date) =>
        this.meals
          .filter((meal) => meal.is_active && !repeats(meal, date))
          .map((meal) => ({
            service_date: date,
            category: meal.category,
            meal_id: meal.id,
            meal_name: meal.name,
          })),
      ),
    }
  }

  #version = (rows) => ({
    count: rows.length,
    updated_at:
      rows
        .map((row) => row.updated_at)
        .sort()
        .at(-1) || null,
  })

  #save(date, category, mealId) {
    const same = (row) => row.category === category && row.meal_id === mealId
    const near = (gap) => gap > 0 && gap <= this.gap
    if (
      mealId &&
      this.selections.some((row) => same(row) && near(this.#distance(row.service_date, date)))
    ) {
      return { status: 400, body: { message: `Planned within the previous ${this.gap} days` } }
    }
    const cleared = mealId
      ? this.selections
          .filter((row) => same(row) && near(this.#distance(date, row.service_date)))
          .map((row) => row.service_date)
          .sort()
      : []
    this.selections = this.selections.filter(
      (row) =>
        row.category !== category ||
        (row.service_date !== date && !cleared.includes(row.service_date)),
    )
    if (mealId) {
      this.selections.push({ household_id: 'home', service_date: date, category, meal_id: mealId })
    }
    return { cleared_dates: cleared }
  }

  #setActive(list, id, active) {
    this.update(list, id, { is_active: active })
    return null
  }

  #remove(list, id) {
    this[list] = this[list].filter((row) => row.id !== id)
    return null
  }

  #handlers = {
    'auth token': () => ({
      access_token: fakeToken(),
      refresh_token: 'refresh',
      token_type: 'bearer',
      expires_in: 86_400,
      user: { id: 'me' },
    }),
    'auth logout': () => null,
    get_meal_planner_bootstrap: (body) => ({
      household: { id: 'home', name: 'Home', gap: this.gap, baby_meal_enabled: false },
      membership: { role: this.role, display_name: 'Tester' },
      members: [],
      meals: this.meals,
      window: { start_date: body.requested_start_date, days: body.requested_days },
      ...this.#range(body.requested_start_date, body.requested_days),
      suggestions_need_attention: false,
      versions: {
        recipes: this.#version(this.recipes),
        meal_suggestions: this.#version(this.mealSuggestions),
        recipe_suggestions: this.#version(this.recipeSuggestions),
      },
    }),
    get_meal_planner_range: (body) => this.#range(body.requested_start_date, body.requested_days),
    save_meal_selection: (body) => {
      if (!this.combinedSave) {
        return { status: 404, body: { code: 'PGRST202', message: 'Function not found' } }
      }
      const category = body.requested_category
      const saved = this.#save(body.requested_service_date, category, body.requested_meal_id)
      if (saved.status) return saved
      const range = this.#range(body.requested_start_date, body.requested_days)
      this.#ticks += 1
      return {
        ...saved,
        selections: range.selections.filter((row) => row.category === category),
        available_meals: range.available_meals.filter((row) => row.category === category),
        saved_at: this.#ticks,
      }
    },
    set_meal_selection: (body) =>
      this.#save(body.requested_service_date, body.requested_category, body.requested_meal_id),
    clear_meal_selection: (body) =>
      this.#save(body.requested_service_date, body.requested_category, null),

    'GET recipes': () => this.recipes,
    'POST recipes': (body) => {
      const added = { ...this.recipe(body.name), ...body }
      this.recipes = [...this.recipes, added]
      return added
    },
    'PATCH recipes': (body, params) => {
      const id = params.get('id').replace('eq.', '')
      this.update('recipes', id, body)
      return this.recipes.find((row) => row.id === id)
    },
    recycle_recipe: (body) => this.#setActive('recipes', body.requested_recipe_id, false),
    restore_recipe: (body) => this.#setActive('recipes', body.requested_recipe_id, true),
    permanently_delete_recipe: (body) => this.#remove('recipes', body.requested_recipe_id),
    clear_recycle_bin: (body) => {
      const list = body.requested_scope
      const before = this[list].length
      this[list] = this[list].filter((row) => row.is_active)
      return { [list]: before - this[list].length }
    },

    'POST meals': (body) => {
      const added = this.meal(body.name.toLowerCase(), body.name, body.category)
      this.meals = [...this.meals, added]
      return added
    },
    recycle_meal: (body) => this.#setActive('meals', body.requested_meal_id, false),
    restore_meal: (body) => this.#setActive('meals', body.requested_meal_id, true),
    permanently_delete_meal: (body) => this.#remove('meals', body.requested_meal_id),

    'GET meal_suggestions': (_body, params) => this.#rows(this.mealSuggestions, params),
    'GET meal_suggestion_comments': () => [],
    'GET meal_suggestion_revisions': () => [],
    'GET recipe_suggestions': (_body, params) => this.#rows(this.recipeSuggestions, params),
    'GET recipe_suggestion_comments': () => [],
    'GET recipe_suggestion_revisions': () => [],
    create_meal_suggestion: (body) => {
      const id = `suggested-${body.suggested_name}`
      this.mealSuggestions = [
        ...this.mealSuggestions,
        this.suggestion(id, body.suggested_name, { category: body.suggested_category }),
      ]
      return id
    },
    withdraw_meal_suggestion: (body) => {
      this.update('mealSuggestions', body.requested_suggestion_id, { status: 'withdrawn' })
      return null
    },
    create_recipe_suggestion: (body) => {
      const id = `suggested-${body.suggested_name}`
      this.recipeSuggestions = [
        ...this.recipeSuggestions,
        this.suggestion(id, body.suggested_name, { ingredients: 'i', method: 'm', notes: null }),
      ]
      return id
    },
    approve_recipe_suggestion: (body) => {
      const added = this.recipe(body.approved_name)
      this.recipes = [...this.recipes, added]
      this.update('recipeSuggestions', body.requested_suggestion_id, {
        status: 'approved',
        approved_recipe_id: added.id,
      })
      return added.id
    },
  }

  // PostgREST returns one object instead of a list when a single row is asked for.
  #rows(rows, params) {
    const id = params.get('id')?.replace('eq.', '')
    return id ? rows.find((row) => row.id === id) : rows
  }

  suggestion(id, name, extra) {
    return {
      id,
      household_id: 'home',
      suggested_by: 'me',
      name,
      status: 'submitted',
      revision: 1,
      updated_at: this.now(),
      ...extra,
    }
  }
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function fakeToken() {
  const exp = Date.parse(`${TODAY}T10:00:00Z`) / 1000 + 86_400
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'me', exp })}.signature`
}
