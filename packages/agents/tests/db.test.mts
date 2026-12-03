import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { databasePath, getDb } from '../src/db/index.js'
import { jobs } from '../src/db/schema.js'

test('generated migrations enforce job identity and preserve normalized values', () => {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite)
  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    const input = {
      id: 'local-job',
      source: 'jobstreet',
      sourceId: '123',
      url: 'https://example.com/jobs/123',
      title: 'Engineer',
      descriptionText: 'Build software.',
      workTypes: ['Full time'],
      workArrangements: [],
      salaryMin: 0,
    }
    const row = db.insert(jobs).values(input).returning().get()
    assert.deepEqual(row.workTypes, ['Full time'])
    assert.deepEqual(row.workArrangements, [])
    assert.equal(row.salaryMin, 0)
    for (const field of [
      'companyName',
      'advertiserName',
      'location',
      'salaryMax',
      'salaryCurrency',
      'salaryPeriod',
      'listedAt',
      'expiresAt',
      'scrapedAt',
    ] as const) {
      assert.equal(row[field], null)
    }
    assert.ok(Number.isFinite(Date.parse(row.createdAt)))
    assert.ok(Number.isFinite(Date.parse(row.updatedAt)))
    assert.throws(() =>
      db
        .insert(jobs)
        .values({ ...input, id: 'duplicate-source' })
        .run(),
    )
    assert.throws(() =>
      db
        .insert(jobs)
        .values({ ...input, sourceId: '456' })
        .run(),
    )
    const missingArrays = db
      .insert(jobs)
      .values({
        ...input,
        id: 'other-job',
        source: 'other',
        workTypes: null,
        workArrangements: null,
        updatedAt: '2000-01-01T00:00:00.000Z',
      })
      .returning()
      .get()
    assert.equal(missingArrays.workTypes, null)
    assert.equal(missingArrays.workArrangements, null)
    const updated = db
      .update(jobs)
      .set({ title: 'Updated' })
      .where(eq(jobs.id, 'other-job'))
      .returning()
      .get()!
    assert.notEqual(updated.updatedAt, missingArrays.updatedAt)
    assert.equal(updated.createdAt, missingArrays.createdAt)
  } finally {
    sqlite.close()
  }
})

test('runtime connection uses the root path from any working directory and enables pragmas', () => {
  const cwd = process.cwd()
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'kerja-woy-db-cwd-'))
  try {
    process.chdir(temporaryDirectory)
    assert.equal(
      databasePath,
      fileURLToPath(new URL('../../../data/kerja-woy.db', import.meta.url)),
    )
    const db = getDb()
    assert.equal(getDb(), db)
    assert.equal(db.$client.pragma('journal_mode', { simple: true }), 'wal')
    assert.equal(db.$client.pragma('foreign_keys', { simple: true }), 1)
    assert.ok(db.$client.prepare("SELECT name FROM sqlite_master WHERE name = 'jobs'").get())
  } finally {
    process.chdir(cwd)
    rmSync(temporaryDirectory, { recursive: true })
  }
})
