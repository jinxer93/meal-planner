#!/usr/bin/env node
// Read-only snapshot export for the private household meal planner.
//
// Signs in as a household admin with the same credentials as the app and
// pages every public table into a JSON file. No service-role key and no
// database password are used.
//
// Usage:
//   node scripts/db-export.mjs --label pre-deepseek --branch test --commit 224b6c2
//
// Environment (read from .env.local unless already set):
//   VITE_SUPABASE_URL
//   VITE_SUPABASE_PUBLISHABLE_KEY
//   SUPABASE_ADMIN_EMAIL / SUPABASE_ADMIN_PASSWORD (optional, avoids prompts)

import { createClient } from '@supabase/supabase-js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const FORMAT = 'meal-planner-snapshot'
const VERSION = 1
const PAGE_SIZE = 1000

// Parent tables before children. The order also gives deterministic output.
const TABLES = [
  { name: 'households', order: ['id'] },
  { name: 'household_members', order: ['household_id', 'user_id'] },
  { name: 'meals', order: ['id'] },
  { name: 'recipes', order: ['id'] },
  { name: 'meal_selections', order: ['household_id', 'service_date', 'category'] },
  { name: 'meal_suggestions', order: ['id'] },
  { name: 'meal_suggestion_revisions', order: ['id'] },
  { name: 'meal_suggestion_comments', order: ['id'] },
  { name: 'recipe_suggestions', order: ['id'] },
  { name: 'recipe_suggestion_revisions', order: ['id'] },
  { name: 'recipe_suggestion_comments', order: ['id'] },
]

function fail(message) {
  console.error(`\nError: ${message}`)
  process.exit(1)
}

function loadDotEnv() {
  for (const file of ['.env.local', '.env']) {
    if (!existsSync(file)) continue
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!match || line.trim().startsWith('#')) continue
      let value = match[2]
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      if (!(match[1] in process.env)) process.env[match[1]] = value
    }
  }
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

function gitValue(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8' }).trim() || null
  } catch {
    return null
  }
}

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer)
    })
  })
}

function askHidden(question) {
  if (!process.stdin.isTTY) return ask(question)
  process.stdout.write(question)
  return new Promise((resolve) => {
    const stdin = process.stdin
    let value = ''
    const cleanup = () => {
      stdin.removeListener('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
    }
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          cleanup()
          process.stdout.write('\n')
          resolve(value)
          return
        }
        if (char === '\u0003') {
          cleanup()
          process.stdout.write('\n')
          process.exit(130)
        }
        if (char === '\u007f' || char === '\b') {
          if (value) {
            value = value.slice(0, -1)
            process.stdout.write('\b \b')
          }
          continue
        }
        value += char
        process.stdout.write('*')
      }
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    stdin.on('data', onData)
  })
}

async function fetchTable(supabase, name, order) {
  const rows = []
  let from = 0
  for (;;) {
    let query = supabase.from(name).select('*')
    for (const column of order) query = query.order(column, { ascending: true })
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`${name}: ${error.message}`)
    rows.push(...data)
    if (data.length === 0) break
    from += data.length
    if (data.length < PAGE_SIZE) break
  }
  return rows
}

function outputPath(label) {
  const requested = getArg('out')
  if (requested) return resolve(requested)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const safeLabel = label.replace(/[^A-Za-z0-9_.-]+/g, '-')
  return join(homedir(), 'meal-planner-backups', `${stamp}-${safeLabel}.json`)
}

async function main() {
  loadDotEnv()

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY
  if (!url) fail('VITE_SUPABASE_URL is not set (add it to .env.local).')
  if (!key) fail('VITE_SUPABASE_PUBLISHABLE_KEY is not set (add it to .env.local).')

  let host
  try {
    host = new URL(url).host
  } catch {
    fail(`VITE_SUPABASE_URL is not a valid URL: ${url}`)
  }

  const label = getArg('label', 'snapshot')
  const branch = getArg('branch', gitValue(['rev-parse', '--abbrev-ref', 'HEAD']))
  const commit = getArg('commit', gitValue(['rev-parse', '--short', 'HEAD']))
  const allowEmpty = hasFlag('allow-empty')

  console.log(`Project: ${host}`)
  console.log('Reading every household table with the signed-in admin account.')

  const email = (process.env.SUPABASE_ADMIN_EMAIL || (await ask('Admin email: '))).trim()
  if (!email) fail('Admin email is required.')
  const password = process.env.SUPABASE_ADMIN_PASSWORD || (await askHidden('Admin password: '))
  if (!password) fail('Admin password is required.')

  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })

  const { data: signedIn, error: signInError } = await supabase.auth.signInWithPassword({
    email,
    password,
  })
  if (signInError) fail(`Sign-in failed: ${signInError.message}`)

  const { data: memberships, error: membershipError } = await supabase
    .from('household_members')
    .select('household_id, role')
    .eq('user_id', signedIn.user.id)
  if (membershipError) fail(`Could not read household membership: ${membershipError.message}`)
  if (!memberships?.length) fail('This account is not a member of any household.')

  const tables = {}
  const counts = {}
  try {
    for (const { name, order } of TABLES) {
      const rows = await fetchTable(supabase, name, order)
      tables[name] = rows
      counts[name] = rows.length
      console.log(`  ${name}: ${rows.length}`)
    }
  } finally {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }

  const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
  if (total === 0) {
    if (!allowEmpty) {
      fail('Snapshot is empty. If this really is a fresh project, rerun with --allow-empty.')
    }
    console.warn('\nWarning: snapshot contains no rows (--allow-empty).')
  }

  const snapshot = {
    format: FORMAT,
    version: VERSION,
    label,
    captured_at: new Date().toISOString(),
    source: {
      host,
      branch: branch || null,
      commit: commit || null,
      signed_in_as: signedIn.user.id,
    },
    counts,
    tables,
  }

  const text = `${JSON.stringify(snapshot, null, 2)}\n`
  const hash = createHash('sha256').update(text).digest('hex')
  const file = outputPath(label)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  writeFileSync(`${file}.sha256`, `${hash}  ${basename(file)}\n`)

  console.log(`\nSaved ${basename(file)}`)
  console.log(`  ${file}`)
  console.log(`  rows: ${total}`)
  console.log(`  sha256: ${hash}`)
  console.log('\nNext: node scripts/db-restore-sql.mjs "<snapshot>" --dry-run')
}

await main()
