import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const household = '00000000-0000-4000-8000-000000000001'
const user = '00000000-0000-4000-8000-000000000002'
const meal = '00000000-0000-4000-8000-000000000003'

function generate(...flags) {
  const dir = mkdtempSync(join(tmpdir(), 'meal-planner-test-'))
  try {
    const tables = {
      households: [{ id: household, name: 'Home', baby_meal_enabled: false }],
      household_members: [{ household_id: household, user_id: user, role: 'admin' }],
      meals: [{ id: meal, household_id: household, category: 'baby_meal', created_by: user }],
      recipes: [],
      meal_selections: [],
      meal_suggestions: [],
      meal_suggestion_revisions: [],
      meal_suggestion_comments: [],
      recipe_suggestions: [],
      recipe_suggestion_revisions: [],
      recipe_suggestion_comments: [],
    }
    const input = join(dir, 'snapshot.json')
    const out = join(dir, 'restore.sql')
    writeFileSync(input, JSON.stringify({ format: 'meal-planner-snapshot', version: 1, tables }))
    execFileSync(process.execPath, ['scripts/db-restore-sql.mjs', input, '--out', out, ...flags])
    return readFileSync(out, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('restore pauses row-rule triggers around the inserts', () => {
  const sql = generate()
  for (const table of ['household_members', 'meals', 'meal_suggestions']) {
    const disabled = sql.indexOf(`alter table public."${table}" disable trigger user;`)
    const enabled = sql.indexOf(`alter table public."${table}" enable trigger user;`)
    assert.ok(disabled > 0 && disabled < sql.indexOf('insert into public.'))
    assert.ok(enabled > sql.lastIndexOf('insert into public.'))
  }
  assert.match(sql, /commit;\s*$/)
})

test('dry run rolls back and leaves sequences alone', () => {
  const sql = generate('--dry-run')
  assert.match(sql, /rollback;\s*$/)
  assert.doesNotMatch(sql, /setval/)
})
