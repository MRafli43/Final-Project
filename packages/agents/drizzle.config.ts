import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'drizzle-kit'
import { databasePath } from './src/db/path.js'

// Drizzle Kit needs the parent directory to exist before opening SQLite.
mkdirSync(dirname(databasePath), { recursive: true })

export default defineConfig({
  dialect: 'sqlite',
  schema: fileURLToPath(new URL('./src/db/schema.ts', import.meta.url)).replaceAll('\\', '/'),
  // Kit prefixes snapshot paths with './', so use a package-relative output path.
  out: './drizzle',
  dbCredentials: { url: databasePath },
})
