import { sql } from 'drizzle-orm'
import type { Message } from '@anvia/core'
import {
  check,
  foreignKey,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core'

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey().notNull(),
    source: text('source').notNull(),
    sourceId: text('source_id').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    companyName: text('company_name'),
    advertiserName: text('advertiser_name'),
    descriptionText: text('description_text').notNull(),
    location: text('location'),
    workTypes: text('work_types', { mode: 'json' }).$type<string[]>(),
    workArrangements: text('work_arrangements', { mode: 'json' }).$type<string[]>(),
    salaryMin: real('salary_min'),
    salaryMax: real('salary_max'),
    salaryCurrency: text('salary_currency'),
    salaryPeriod: text('salary_period'),
    listedAt: text('listed_at'),
    expiresAt: text('expires_at'),
    scrapedAt: text('scraped_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at')
      .notNull()
      .default(now)
      .$onUpdate(() => new Date().toISOString()),
  },
  (table) => [unique('jobs_source_source_id_unique').on(table.source, table.sourceId)],
)

export const jobRequirements = sqliteTable(
  'job_requirements',
  {
    id: text('id').primaryKey().notNull(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    importance: text('importance', { enum: ['required', 'optional'] }).notNull(),
    sourceQuote: text('source_quote').notNull(),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at')
      .notNull()
      .default(now)
      .$onUpdate(() => new Date().toISOString()),
  },
  (table) => [
    unique('job_requirements_job_id_text_unique').on(table.jobId, table.text),
    check(
      'job_requirements_importance_check',
      sql`${table.importance} in ('required', 'optional')`,
    ),
  ],
)

/**
 * Consecutive unsuccessful requirement-extraction attempts for one job. A row only
 * exists while the job is in a retry/cooldown state; a successful extraction
 * deletes it. `nextAttemptAt` is null once the attempt budget is spent.
 */
export const jobExtractionAttempts = sqliteTable(
  'job_extraction_attempts',
  {
    jobId: text('job_id')
      .primaryKey()
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    attempts: integer('attempts').notNull().default(1),
    lastOutcome: text('last_outcome', { enum: ['empty', 'failed'] }).notNull(),
    lastAttemptAt: text('last_attempt_at').notNull(),
    nextAttemptAt: text('next_attempt_at'),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (table) => [
    check(
      'job_extraction_attempts_outcome_check',
      sql`${table.lastOutcome} in ('empty', 'failed')`,
    ),
    check('job_extraction_attempts_attempts_check', sql`${table.attempts} > 0`),
  ],
)

export const memorySessions = sqliteTable(
  'memory_sessions',
  {
    userId: text('user_id').notNull(),
    sessionId: text('session_id').notNull(),
    version: text('version').notNull(),
    nextPosition: integer('next_position').notNull().default(0),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (table) => [primaryKey({ columns: [table.userId, table.sessionId] })],
)

export const memoryMessages = sqliteTable(
  'memory_messages',
  {
    userId: text('user_id').notNull(),
    sessionId: text('session_id').notNull(),
    position: integer('position').notNull(),
    runId: text('run_id').notNull(),
    turn: integer('turn').notNull(),
    message: text('message', { mode: 'json' }).$type<Message>().notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.sessionId, table.position] }),
    foreignKey({
      columns: [table.userId, table.sessionId],
      foreignColumns: [memorySessions.userId, memorySessions.sessionId],
    }).onDelete('cascade'),
  ],
)

export const memoryWrites = sqliteTable(
  'memory_writes',
  {
    userId: text('user_id').notNull(),
    sessionId: text('session_id').notNull(),
    key: text('key').notNull(),
    payload: text('payload').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.sessionId, table.key] }),
    foreignKey({
      columns: [table.userId, table.sessionId],
      foreignColumns: [memorySessions.userId, memorySessions.sessionId],
    }).onDelete('cascade'),
  ],
)
