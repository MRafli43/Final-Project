import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { databasePath } from './path.js'
import * as schema from './schema.js'

function connect() {
  mkdirSync(dirname(databasePath), { recursive: true })
  const sqlite = new Database(databasePath)
  try {
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    return drizzle(sqlite, { schema })
  } catch (error) {
    sqlite.close()
    throw error
  }
}

let db: ReturnType<typeof connect> | undefined

/** Open the local database on first use; migrations are applied explicitly via db:migrate. */
export function getDb() {
  return (db ??= connect())
}

export { databasePath } from './path.js'
export { jobs } from './schema.js'
