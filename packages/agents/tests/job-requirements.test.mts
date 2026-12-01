import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import {
  getJobRequirements,
  listJobsWithoutRequirements,
  replaceJobRequirements,
} from '../src/db/job-requirements.js'
import * as schema from '../src/db/schema.js'

test('requirements use stable IDs, exact quotes, safe atomic replacements, and cascade deletion', () => {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  const db = drizzle(sqlite, { schema })
  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    const job = {
      id: 'fictional-job',
      source: 'fixture',
      sourceId: '1',
      url: 'https://example.com',
      title: 'Fictional',
      descriptionText: 'Know TypeScript. SQL is a plus.',
    }
    db.insert(schema.jobs)
      .values([job, { ...job, id: 'other-job', sourceId: '2' }])
      .run()
    const required = {
      text: 'TypeScript',
      importance: 'required' as const,
      sourceQuote: 'Know TypeScript.',
    }
    const optional = { text: 'SQL', importance: 'optional' as const, sourceQuote: 'SQL is a plus.' }
    assert.deepEqual(getJobRequirements(job.id, db), [])
    const original = replaceJobRequirements(job.id, [required, optional], { db })
    assert.equal(original.length, 2)
    assert.throws(() => replaceJobRequirements(job.id, [], { db }), /allowEmpty/)
    assert.throws(
      () =>
        replaceJobRequirements(job.id, [{ ...required, sourceQuote: 'Invented quote' }], { db }),
      /exact quote/,
    )
    assert.throws(() => replaceJobRequirements(job.id, [required, required], { db }), /Duplicate/)
    assert.throws(() => replaceJobRequirements('missing', [required], { db }), /Job not found/)
    assert.deepEqual(getJobRequirements(job.id, db), original)
    const replaced = replaceJobRequirements(
      job.id,
      [optional, { ...required, importance: 'optional' }],
      { db },
    )
    assert.deepEqual(
      replaced.map(({ id, createdAt }) => ({ id, createdAt })),
      original.map(({ id, createdAt }) => ({ id, createdAt })),
    )
    assert.ok(replaced.every(({ importance }) => importance === 'optional'))
    const other = replaceJobRequirements('other-job', [required], { db })
    assert.notEqual(other[0]!.id, original.find(({ text }) => text === required.text)!.id)

    // A database failure after deletion must restore the entire previous set.
    sqlite.exec(`CREATE TRIGGER reject_fixture BEFORE INSERT ON job_requirements
      WHEN NEW.text = 'Fail' BEGIN SELECT RAISE(ABORT, 'fictional write failure'); END`)
    assert.throws(() =>
      replaceJobRequirements(job.id, [required, { ...optional, text: 'Fail' }], { db }),
    )
    assert.deepEqual(getJobRequirements(job.id, db), replaced)
    assert.throws(() =>
      sqlite
        .prepare(`INSERT INTO job_requirements
      (id, job_id, text, importance, source_quote) VALUES (?, ?, ?, ?, ?)`)
        .run('invalid', job.id, 'Invalid', 'unknown', 'Know TypeScript.'),
    )
    assert.throws(() =>
      db
        .insert(schema.jobRequirements)
        .values({
          ...required,
          id: 'duplicate-text',
          jobId: job.id,
        })
        .run(),
    )
    assert.deepEqual(replaceJobRequirements(job.id, [], { db, allowEmpty: true }), [])
    assert.equal(getJobRequirements('other-job', db).length, 1)
    db.delete(schema.jobs).where(eq(schema.jobs.id, 'other-job')).run()
    assert.deepEqual(getJobRequirements('other-job', db), [])
  } finally {
    sqlite.close()
  }
})

test('only jobs with a non-blank description and no saved requirements are pending extraction', () => {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  const db = drizzle(sqlite, { schema })
  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    const base = { source: 'fixture', url: 'https://example.com', title: 'Fictional' }
    db.insert(schema.jobs)
      .values([
        { ...base, id: 'pending-a', sourceId: '1', descriptionText: 'Needs extraction.' },
        { ...base, id: 'already-done', sourceId: '2', descriptionText: 'Already extracted.' },
        { ...base, id: 'whitespace-only', sourceId: '3', descriptionText: '   \n\t ' },
        { ...base, id: 'empty', sourceId: '4', descriptionText: '' },
        { ...base, id: 'pending-b', sourceId: '5', descriptionText: 'Also pending.' },
      ])
      .run()
    replaceJobRequirements(
      'already-done',
      [{ text: 'Existing', importance: 'required', sourceQuote: 'Already extracted.' }],
      { db },
    )

    const pending = listJobsWithoutRequirements(db)
    assert.deepEqual(
      pending.map(({ id }) => id),
      ['pending-a', 'pending-b'],
    )
    // Descriptions are returned intact; nothing is trimmed or rewritten.
    assert.equal(pending[0]!.descriptionText, 'Needs extraction.')
    assert.deepEqual(Object.keys(pending[0]!).sort(), [
      'descriptionText',
      'id',
      'source',
      'sourceId',
      'title',
    ])
    // The query is read-only: no requirements were created or removed.
    assert.equal(getJobRequirements('already-done', db).length, 1)
    assert.deepEqual(getJobRequirements('pending-a', db), [])
  } finally {
    sqlite.close()
  }
})
