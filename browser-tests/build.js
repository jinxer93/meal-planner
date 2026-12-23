// Builds the app for the browser tests, pointed at an address that does not exist.
// The tests answer every request themselves, so the real project is never contacted.
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

process.env.VITE_SUPABASE_URL = 'https://fake-project.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'fake-key'

await build({
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'warn',
  build: { outDir: 'node_modules/.browser-tests', emptyOutDir: true },
})
