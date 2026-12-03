import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { upsertJobs, type JobUpsertInput } from '../src/db/jobs.js'
import * as schema from '../src/db/schema.js'

test('preserves stored values the incoming record cannot supply', () => {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    const base: JobUpsertInput = {
      source: 'jobstreet',
      sourceId: 'shared-1',
      url: 'https://example.com/job/1',
      title: 'Original title',
      descriptionText: 'Original description.',
      companyName: 'Example Co',
      advertiserName: 'Example Advertiser',
      location: 'Jakarta',
      workTypes: ['Full time'],
      workArrangements: ['Remote'],
      salaryMin: 10_000_000,
      salaryMax: 15_000_000,
      salaryCurrency: 'IDR',
      salaryPeriod: 'month',
      listedAt: '2026-11-01T00:00:00Z',
      expiresAt: '2026-12-01T00:00:00Z',
      scrapedAt: '2026-11-02T00:00:00Z',
    }
    assert.deepEqual(upsertJobs([base], db), { inserted: 1, updated: 0 })

    // A second dataset describing the same job with none of the pay or detail fields.
    const sparse: JobUpsertInput = {
      ...base,
      title: 'Updated title',
      companyName: null,
      advertiserName: null,
      location: null,
      workTypes: [],
      workArrangements: [],
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      listedAt: null,
      expiresAt: null,
      scrapedAt: null,
    }

    assert.deepEqual(upsertJobs([sparse], db, { preserveExistingValues: true }), {
      inserted: 0,
      updated: 1,
    })
    const preserved = db.select().from(schema.jobs).get()!
    assert.equal(preserved.title, 'Updated title')
    assert.equal(preserved.companyName, 'Example Co')
    assert.equal(preserved.advertiserName, 'Example Advertiser')
    assert.equal(preserved.location, 'Jakarta')
    assert.deepEqual(preserved.workTypes, ['Full time'])
    assert.deepEqual(preserved.workArrangements, ['Remote'])
    assert.equal(preserved.salaryMin, 10_000_000)
    assert.equal(preserved.salaryMax, 15_000_000)
    assert.equal(preserved.salaryCurrency, 'IDR')
    assert.equal(preserved.salaryPeriod, 'month')
    assert.equal(preserved.listedAt, '2026-11-01T00:00:00Z')

    // Without the option the same record clears what it cannot supply.
    assert.deepEqual(upsertJobs([sparse], db), { inserted: 0, updated: 1 })
    const cleared = db.select().from(schema.jobs).get()!
    assert.equal(cleared.salaryMin, null)
    assert.equal(cleared.salaryCurrency, null)
    assert.deepEqual(cleared.workArrangements, [])
  } finally {
    sqlite.close()
  }
})

test('upserts by source identity, preserves internal fields, and rolls back failed batches', () => {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    const job: JobUpsertInput = {
      source: 'jobstreet',
      sourceId: 'fictional-1',
      url: 'https://example.com/job/1',
      title: 'Fictional engineer',
      descriptionText: 'Fictional description.',
      companyName: null,
      advertiserName: null,
      location: null,
      workTypes: ['Full time'],
      workArrangements: [],
      salaryMin: 0,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      listedAt: null,
      expiresAt: null,
      scrapedAt: null,
    }
    assert.deepEqual(upsertJobs([], db), { inserted: 0, updated: 0 })
    assert.deepEqual(upsertJobs([job], db), { inserted: 1, updated: 0 })
    const original = db.select().from(schema.jobs).get()!
    assert.equal(original.companyName, null)
    assert.equal(original.salaryMin, 0)
    assert.deepEqual(original.workArrangements, [])
    db.update(schema.jobs).set({ updatedAt: '2000-01-01T00:00:00.000Z' }).run()
    const changed = {
      ...job,
      title: 'Updated fictional title',
      workTypes: null,
      id: 'must-not-replace',
      createdAt: 'must-not-replace',
      updatedAt: 'must-not-replace',
    }
    assert.deepEqual(upsertJobs([changed, { ...job, source: 'another-source' }], db), {
      inserted: 1,
      updated: 1,
    })
    const updated = db.select().from(schema.jobs).where(eq(schema.jobs.id, original.id)).get()!
    assert.equal(updated.id, original.id)
    assert.equal(updated.createdAt, original.createdAt)
    assert.equal(updated.title, changed.title)
    assert.equal(updated.workTypes, null)
    assert.ok(Number.isFinite(Date.parse(updated.updatedAt)))
    assert.notEqual(updated.updatedAt, '2000-01-01T00:00:00.000Z')
    assert.equal(db.select().from(schema.jobs).all().length, 2)
    assert.throws(() =>
      upsertJobs(
        [
          { ...job, title: 'Should roll back' },
          { ...job, sourceId: 'invalid', descriptionText: null } as unknown as JobUpsertInput,
        ],
        db,
      ),
    )
    assert.deepEqual(
      db.select().from(schema.jobs).where(eq(schema.jobs.id, original.id)).get(),
      updated,
    )
    assert.equal(db.select().from(schema.jobs).all().length, 2)
  } finally {
    sqlite.close()
  }
})
