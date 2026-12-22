#!/usr/bin/env node
// Turn a meal-planner snapshot into a transactional restore script for the
// Supabase SQL Editor.
//
// Usage:
//   node scripts/db-restore-sql.mjs "<snapshot.json>" [--dry-run] [--out <file>]
//
// The generated script:
//   * runs in one transaction;
//   * checks that the live schema still has every snapshot column;
//   * checks that every referenced auth user still exists;
//   * deletes and re-inserts only the households contained in the snapshot;
//   * pauses row-rule triggers while re-inserting;
//   * restores identity values and resets their sequences;
//   * verifies row counts before commit.
//
// --dry-run ends the script with ROLLBACK and skips sequence updates, so it can
// be executed once as a rehearsal.

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const FORMAT = 'meal-planner-snapshot'
const VERSION = 1
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Insert order: parents before children.
const TABLE_SPECS = {
  households: { pk: ['id'], identity: false },
  household_members: { pk: ['household_id', 'user_id'], identity: false },
  meals: { pk: ['id'], identity: false },
  recipes: { pk: ['id'], identity: false },
  meal_selections: { pk: ['household_id', 'service_date', 'category'], identity: false },
  meal_suggestions: { pk: ['id'], identity: false },
  meal_suggestion_revisions: { pk: ['id'], identity: true },
  meal_suggestion_comments: { pk: ['id'], identity: true },
  recipe_suggestions: { pk: ['id'], identity: false },
  recipe_suggestion_revisions: { pk: ['id'], identity: true },
  recipe_suggestion_comments: { pk: ['id'], identity: true },
}
const INSERT_ORDER = Object.keys(TABLE_SPECS)
// Row rules such as "Baby Meal is disabled" apply to new edits. Saved rows may
// legitimately predate a settings change, so these triggers are paused.
const TRIGGER_TABLES = ['household_members', 'meals', 'meal_suggestions']
const DELETE_ORDER = [...INSERT_ORDER].reverse()

function fail(message) {
  console.error(`\nError: ${message}`)
  process.exit(1)
}

function usage() {
  console.log(`Usage: node scripts/db-restore-sql.mjs <snapshot.json> [options]

Options:
  --dry-run               end with ROLLBACK and skip sequence updates
  --out <file>            output path (default: restore-<name>.sql)
  --allow-empty           allow a snapshot with no households
  --allow-extra-tables    skip the unexpected-public-table guard
  --help                  show this help`)
}

function getArg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) fail(`--${name} requires a value`)
  return value
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`)
}

function sqlIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function commentValue(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ')
}

function quoteLiteral(value) {
  return String(value).replace(/'/g, "''")
}

function quoteUuid(value) {
  if (!UUID_RE.test(String(value))) fail(`Invalid UUID in snapshot: ${value}`)
  return `'${value}'::uuid`
}

function readSnapshot(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    fail(`Could not read ${file}: ${error.message}`)
  }
  let snapshot
  try {
    snapshot = JSON.parse(text)
  } catch (error) {
    fail(`Snapshot is not valid JSON: ${error.message}`)
  }
  return { snapshot, text }
}

function validateSnapshot(snapshot, allowEmpty) {
  if (snapshot?.format !== FORMAT)
    fail(`Unsupported snapshot format: ${snapshot?.format ?? 'missing'}`)
  if (snapshot?.version !== VERSION)
    fail(`Unsupported snapshot version: ${snapshot?.version ?? 'missing'}`)
  if (!snapshot.tables || typeof snapshot.tables !== 'object')
    fail('Snapshot has no tables object.')

  const tables = {}
  for (const name of INSERT_ORDER) {
    const rows = snapshot.tables[name]
    if (!Array.isArray(rows))
      fail(`Snapshot is missing the "${name}" table. Re-export the snapshot.`)
    if (snapshot.counts && Number(snapshot.counts[name]) !== rows.length) {
      fail(
        `Snapshot count mismatch for ${name}: metadata says ${snapshot.counts[name]}, found ${rows.length}.`,
      )
    }
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        fail(`Invalid row in ${name}.`)
      }
    }
    if (rows.length) {
      const columns = Object.keys(rows[0])
      if (!columns.length) fail(`Empty column list for ${name}.`)
      for (const row of rows) {
        if (
          Object.keys(row).length !== columns.length ||
          !columns.every((column) => Object.prototype.hasOwnProperty.call(row, column))
        ) {
          fail(`Rows in ${name} do not share the same columns. Re-export the snapshot.`)
        }
      }
    }
    tables[name] = rows
  }

  for (const name of Object.keys(snapshot.tables)) {
    if (!(name in TABLE_SPECS)) {
      console.warn(`Warning: ignoring unknown snapshot table "${name}".`)
    }
  }

  // Primary keys must be unique and non-null.
  for (const [name, spec] of Object.entries(TABLE_SPECS)) {
    const seen = new Set()
    for (const row of tables[name]) {
      const parts = spec.pk.map((column) => {
        const value = row[column]
        if (value === null || value === undefined || value === '') {
          fail(`Missing primary key column "${column}" in ${name}.`)
        }
        return String(value)
      })
      const key = parts.join('\u0000')
      if (seen.has(key)) fail(`Duplicate primary key in ${name}: ${parts.join(', ')}`)
      seen.add(key)
    }
  }

  const householdIds = [...new Set(tables.households.map((row) => row.id))]
  if (!householdIds.length && !allowEmpty) {
    fail(
      'Snapshot contains no household rows. Use --allow-empty only for a genuinely empty project.',
    )
  }
  for (const id of householdIds) {
    if (!UUID_RE.test(String(id))) fail(`Invalid household id in snapshot: ${id}`)
  }
  const householdSet = new Set(householdIds)

  const userIds = new Set()
  for (const name of INSERT_ORDER) {
    for (const row of tables[name]) {
      for (const [column, value] of Object.entries(row)) {
        if (value === null || value === undefined) continue
        if (column === 'user_id' || column === 'author_id' || column.endsWith('_by')) {
          if (!UUID_RE.test(String(value))) fail(`Invalid user id in ${name}.${column}: ${value}`)
          userIds.add(String(value))
        }
      }
    }
    if (name !== 'households') {
      for (const row of tables[name]) {
        if (!householdSet.has(row.household_id)) {
          fail(`${name} references household ${row.household_id} which is not in the snapshot.`)
        }
      }
    }
  }

  const householdMembersByUser = new Set(tables.household_members.map((row) => String(row.user_id)))
  for (const id of userIds) {
    if (!householdMembersByUser.has(id)) {
      console.warn(`Warning: user ${id} appears in audit columns but not as a household member.`)
    }
  }

  const mealsById = new Map()
  for (const row of tables.meals) {
    if (mealsById.has(row.id)) fail(`Duplicate meal id ${row.id}`)
    mealsById.set(row.id, row)
  }
  const recipesById = new Map()
  for (const row of tables.recipes) {
    if (recipesById.has(row.id)) fail(`Duplicate recipe id ${row.id}`)
    recipesById.set(row.id, row)
  }
  const mealSuggestionsById = new Map()
  for (const row of tables.meal_suggestions) {
    if (mealSuggestionsById.has(row.id)) fail(`Duplicate meal suggestion id ${row.id}`)
    mealSuggestionsById.set(row.id, row)
  }
  const recipeSuggestionsById = new Map()
  for (const row of tables.recipe_suggestions) {
    if (recipeSuggestionsById.has(row.id)) fail(`Duplicate recipe suggestion id ${row.id}`)
    recipeSuggestionsById.set(row.id, row)
  }

  for (const row of tables.meal_selections) {
    const meal = mealsById.get(row.meal_id)
    if (!meal) fail(`Selection references missing meal ${row.meal_id}`)
    if (meal.household_id !== row.household_id || meal.category !== row.category) {
      fail(
        `Selection ${row.service_date}/${row.category} references a meal from another household or category.`,
      )
    }
  }
  for (const row of tables.meal_suggestions) {
    if (!row.approved_meal_id) continue
    const meal = mealsById.get(row.approved_meal_id)
    if (!meal)
      fail(`Meal suggestion ${row.id} references missing approved meal ${row.approved_meal_id}`)
    if (meal.household_id !== row.household_id || meal.category !== row.category) {
      fail(
        `Meal suggestion ${row.id} references an approved meal from another household or category.`,
      )
    }
  }
  for (const row of tables.meal_suggestion_revisions) {
    const suggestion = mealSuggestionsById.get(row.suggestion_id)
    if (!suggestion || suggestion.household_id !== row.household_id) {
      fail(`Meal revision references missing suggestion ${row.suggestion_id}`)
    }
  }
  for (const row of tables.meal_suggestion_comments) {
    const suggestion = mealSuggestionsById.get(row.suggestion_id)
    if (!suggestion || suggestion.household_id !== row.household_id) {
      fail(`Meal comment references missing suggestion ${row.suggestion_id}`)
    }
  }
  for (const row of tables.recipe_suggestions) {
    if (!row.approved_recipe_id) continue
    const recipe = recipesById.get(row.approved_recipe_id)
    if (!recipe || recipe.household_id !== row.household_id) {
      fail(
        `Recipe suggestion ${row.id} references missing approved recipe ${row.approved_recipe_id}`,
      )
    }
  }
  for (const row of tables.recipe_suggestion_revisions) {
    const suggestion = recipeSuggestionsById.get(row.suggestion_id)
    if (!suggestion || suggestion.household_id !== row.household_id) {
      fail(`Recipe revision references missing suggestion ${row.suggestion_id}`)
    }
  }
  for (const row of tables.recipe_suggestion_comments) {
    const suggestion = recipeSuggestionsById.get(row.suggestion_id)
    if (!suggestion || suggestion.household_id !== row.household_id) {
      fail(`Recipe comment references missing suggestion ${row.suggestion_id}`)
    }
  }

  const revisionKeys = new Set()
  for (const row of tables.meal_suggestion_revisions) {
    const key = `${row.suggestion_id}:${row.revision}`
    if (revisionKeys.has(key)) fail(`Duplicate meal revision ${key}`)
    revisionKeys.add(key)
  }
  revisionKeys.clear()
  for (const row of tables.recipe_suggestion_revisions) {
    const key = `${row.suggestion_id}:${row.revision}`
    if (revisionKeys.has(key)) fail(`Duplicate recipe revision ${key}`)
    revisionKeys.add(key)
  }

  return { tables, householdIds, userIds: [...userIds] }
}

function chooseDollarTag(text) {
  let tag = '$mp_snapshot$'
  let index = 0
  while (text.includes(tag)) {
    index += 1
    tag = `$mp_snapshot_${index}$`
  }
  return tag
}

function generateSql({
  snapshot,
  snapshotFile,
  hash,
  tables,
  householdIds,
  userIds,
  dryRun,
  allowEmpty,
  allowExtraTables,
}) {
  const lines = []
  const push = (...items) => lines.push(...items)

  push(
    '-- Meal Planner data restore',
    '-- Generated by scripts/db-restore-sql.mjs',
    `-- Snapshot: ${commentValue(basename(snapshotFile))}`,
    `-- Label: ${commentValue(snapshot.label)}`,
    `-- Captured: ${commentValue(snapshot.captured_at)}`,
    `-- Source: ${commentValue(snapshot.source?.host)} ${commentValue(snapshot.source?.branch)} ${commentValue(snapshot.source?.commit)}`.trim(),
    `-- Household(s): ${householdIds.join(', ')}`,
    `-- Rows: ${INSERT_ORDER.map((name) => `${name}=${tables[name].length}`).join(', ')}`,
    `-- SHA-256: ${hash}`,
    '--',
    '-- Run this file in the Supabase SQL Editor as the database owner.',
    '-- It deletes and re-inserts the household data inside one transaction.',
    '-- Do not run it as anon or authenticated. Review it before running.',
    '--',
  )
  if (dryRun) {
    push(
      '-- DRY RUN: this script ends with ROLLBACK and does not update identity sequences.',
      '-- It is intended to prove the restore before running the commit version.',
      '--',
    )
  }

  push('begin;', "set local statement_timeout = '120s';", '')

  if (!householdIds.length) {
    push(
      "do $mp_empty$ begin raise notice 'Snapshot has no households; nothing to restore.'; end $mp_empty$;",
      dryRun ? 'rollback;' : 'commit;',
      '',
    )
    return lines.join('\n')
  }

  const householdList = householdIds.map(quoteUuid).join(', ')

  // Preflight ---------------------------------------------------------------

  push(
    '-- Preflight: fail before changing anything if the snapshot does not fit.',
    'do $mp_preflight$',
    'declare',
    '  problems text;',
    'begin',
  )

  push("  select string_agg(expected.name, ', ' order by expected.name) into problems")
  push('  from (values')
  push(INSERT_ORDER.map((name) => `    ('${name}')`).join(',\n'))
  push('  ) as expected(name)')
  push(
    "  where not exists (select 1 from pg_catalog.pg_tables t where t.schemaname = 'public' and t.tablename = expected.name);",
  )
  push(
    "  if problems is not null then raise exception 'Snapshot expects public table(s) that are missing: %', problems; end if;",
  )
  push('')

  if (!allowExtraTables) {
    push("  select string_agg(t.tablename, ', ' order by t.tablename) into problems")
    push('  from pg_catalog.pg_tables t')
    push("  where t.schemaname = 'public' and t.tablename not in (")
    push(INSERT_ORDER.map((name) => `    '${name}'`).join(',\n'))
    push('  );')
    push(
      "  if problems is not null then raise exception 'Unexpected public table(s): %. Update the restore tooling before running this.', problems; end if;",
    )
    push('')
  }

  for (const name of INSERT_ORDER) {
    const rows = tables[name]
    if (!rows.length) continue
    for (const column of Object.keys(rows[0])) {
      push(
        `  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = '${quoteLiteral(name)}' and column_name = '${quoteLiteral(column)}') then`,
      )
      push(
        `    raise exception 'Snapshot column public.${quoteLiteral(name)}.${quoteLiteral(column)} does not exist in this database.';`,
      )
      push('  end if;')
    }
  }
  push('')

  if (userIds.length) {
    push("  select string_agg(u.id::text, ', ' order by u.id::text) into problems")
    push('  from (values')
    push(userIds.map((id) => `    (${quoteUuid(id)})`).join(',\n'))
    push('  ) as u(id)')
    push('  where not exists (select 1 from auth.users a where a.id = u.id);')
    push(
      "  if problems is not null then raise exception 'Snapshot references auth user(s) that no longer exist: %', problems; end if;",
    )
  }
  push('end;', '$mp_preflight$;', '')

  // Deletes -----------------------------------------------------------------

  push('-- Remove only the households contained in the snapshot, children first.')
  for (const name of DELETE_ORDER) {
    const column = name === 'households' ? 'id' : 'household_id'
    push(`delete from public.${sqlIdent(name)} where ${sqlIdent(column)} in (${householdList});`)
  }
  push('')

  // Inserts -----------------------------------------------------------------

  const allJson = JSON.stringify(tables)
  const tag = chooseDollarTag(allJson)

  push('-- Pause row-rule triggers; foreign keys and check constraints stay enforced.')
  for (const name of TRIGGER_TABLES) {
    push(`alter table public.${sqlIdent(name)} disable trigger user;`)
  }
  push('')

  push('-- Re-insert with the original ids, timestamps and statuses.')
  for (const name of INSERT_ORDER) {
    const rows = tables[name]
    if (!rows.length) continue
    const columns = Object.keys(rows[0])
    const columnList = columns.map(sqlIdent).join(', ')
    const overriding = TABLE_SPECS[name].identity ? ' overriding system value' : ''
    push(
      `insert into public.${sqlIdent(name)} (${columnList})${overriding}`,
      `select ${columnList}`,
      `from jsonb_populate_recordset(null::public.${sqlIdent(name)}, ${tag}${JSON.stringify(rows)}${tag});`,
      '',
    )
  }

  for (const name of TRIGGER_TABLES) {
    push(`alter table public.${sqlIdent(name)} enable trigger user;`)
  }
  push('')

  // Sequences ---------------------------------------------------------------

  if (!dryRun) {
    push('-- Align identity sequences with the restored rows.')
    for (const [name, spec] of Object.entries(TABLE_SPECS)) {
      if (!spec.identity) continue
      push(
        `select setval(pg_get_serial_sequence('public.${name}', 'id'), greatest(coalesce((select max(id) from public.${sqlIdent(name)}), 0), 1), exists(select 1 from public.${sqlIdent(name)}));`,
      )
    }
    push('')
  }

  // Verification ------------------------------------------------------------

  push(
    '-- Verify the restored row counts before committing.',
    'do $mp_verify$',
    'declare',
    '  actual bigint;',
    'begin',
  )
  for (const name of INSERT_ORDER) {
    const column = name === 'households' ? 'id' : 'household_id'
    push(
      `  select count(*) into actual from public.${sqlIdent(name)} where ${sqlIdent(column)} in (${householdList});`,
    )
    push(`  if actual <> ${tables[name].length} then`)
    push(
      `    raise exception 'Restore verification failed for ${name}: expected ${tables[name].length}, found %', actual;`,
    )
    push('  end if;')
  }
  push('end;', '$mp_verify$;', '')

  push(dryRun ? 'rollback;' : 'commit;', '')
  return lines.join('\n')
}

function main() {
  if (hasFlag('help') || process.argv.length < 3) {
    usage()
    process.exit(0)
  }

  const snapshotFile = process.argv[2]
  if (snapshotFile.startsWith('--')) {
    usage()
    process.exit(0)
  }

  const dryRun = hasFlag('dry-run')
  const allowEmpty = hasFlag('allow-empty')
  const allowExtraTables = hasFlag('allow-extra-tables')
  const absolute = resolve(snapshotFile)
  const { snapshot, text } = readSnapshot(absolute)
  const { tables, householdIds, userIds } = validateSnapshot(snapshot, allowEmpty)
  const hash = createHash('sha256').update(text).digest('hex')

  const sql = generateSql({
    snapshot,
    snapshotFile: absolute,
    hash,
    tables,
    householdIds,
    userIds,
    dryRun,
    allowEmpty,
    allowExtraTables,
  })

  const base = basename(absolute).replace(/\.json$/i, '')
  const output = resolve(
    getArg('out') || join(dirname(absolute), `restore-${base}${dryRun ? '.dry-run' : ''}.sql`),
  )
  writeFileSync(output, sql)

  console.log(`Snapshot: ${absolute}`)
  console.log(`  sha256: ${hash}`)
  console.log(`  households: ${householdIds.length}`)
  console.log(`  rows: ${INSERT_ORDER.map((name) => `${name}=${tables[name].length}`).join(', ')}`)
  console.log(`\nWrote ${output}${dryRun ? ' (dry run)' : ''}`)
  console.log('Open it in the Supabase SQL Editor and run it as the database owner.')
}

main()
