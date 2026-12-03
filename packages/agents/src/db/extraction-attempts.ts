import { asc, eq } from 'drizzle-orm'
import { getDb } from './index.js'
import { jobExtractionAttempts } from './schema.js'

/** A job's extraction attempt only needs recording while it is still unsuccessful. */
export type ExtractionAttemptOutcome = 'empty' | 'failed'

export type ExtractionAttemptRecord = {
  jobId: string
  attempts: number
  lastOutcome: ExtractionAttemptOutcome
  lastAttemptAt: string
  /** Null once the attempt budget is spent; there is no next scheduled attempt. */
  nextAttemptAt: string | null
}

export type RecordExtractionAttemptOptions = {
  /** How long a job stays ineligible after an unsuccessful attempt. */
  cooldownMs: number
  /** Once reached, the job is never retried automatically. */
  maxAttempts: number
  now?: Date
  db?: ReturnType<typeof getDb>
}

/** All stored attempt rows, in stable job order; a missing row means zero attempts. */
export function listExtractionAttempts(
  db: ReturnType<typeof getDb> = getDb(),
): ExtractionAttemptRecord[] {
  return db
    .select({
      jobId: jobExtractionAttempts.jobId,
      attempts: jobExtractionAttempts.attempts,
      lastOutcome: jobExtractionAttempts.lastOutcome,
      lastAttemptAt: jobExtractionAttempts.lastAttemptAt,
      nextAttemptAt: jobExtractionAttempts.nextAttemptAt,
    })
    .from(jobExtractionAttempts)
    .orderBy(asc(jobExtractionAttempts.jobId))
    .all()
}

function assertPolicy(options: RecordExtractionAttemptOptions): void {
  if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
    throw new RangeError('maxAttempts must be a positive integer')
  }
  if (!Number.isInteger(options.cooldownMs) || options.cooldownMs < 0) {
    throw new RangeError('cooldownMs must be a non-negative integer')
  }
}

/**
 * Increment the failure/empty counter and schedule the next eligible attempt. Once
 * `maxAttempts` is reached the schedule is cleared, so the job is not retried on the
 * next run. Callers record `empty` and `failed` outcomes only; a success must call
 * `clearExtractionAttempt` instead.
 */
export function recordExtractionAttempt(
  jobId: string,
  outcome: ExtractionAttemptOutcome,
  options: RecordExtractionAttemptOptions,
): ExtractionAttemptRecord {
  if (jobId.trim().length === 0) throw new RangeError('jobId must not be blank')
  assertPolicy(options)

  const db = options.db ?? getDb()
  const now = options.now ?? new Date()
  const previous = db
    .select({ attempts: jobExtractionAttempts.attempts })
    .from(jobExtractionAttempts)
    .where(eq(jobExtractionAttempts.jobId, jobId))
    .get()

  const attempts = (previous?.attempts ?? 0) + 1
  const lastAttemptAt = now.toISOString()
  const nextAttemptAt =
    attempts >= options.maxAttempts
      ? null
      : new Date(now.getTime() + options.cooldownMs).toISOString()
  const row: ExtractionAttemptRecord = {
    jobId,
    attempts,
    lastOutcome: outcome,
    lastAttemptAt,
    nextAttemptAt,
  }

  db.insert(jobExtractionAttempts)
    .values({ ...row, updatedAt: lastAttemptAt })
    .onConflictDoUpdate({
      target: jobExtractionAttempts.jobId,
      set: {
        attempts: row.attempts,
        lastOutcome: row.lastOutcome,
        lastAttemptAt: row.lastAttemptAt,
        nextAttemptAt: row.nextAttemptAt,
        updatedAt: lastAttemptAt,
      },
    })
    .run()

  return row
}

/** A job that now has requirements no longer needs retry bookkeeping. */
export function clearExtractionAttempt(
  jobId: string,
  db: ReturnType<typeof getDb> = getDb(),
): void {
  if (jobId.trim().length === 0) throw new RangeError('jobId must not be blank')
  db.delete(jobExtractionAttempts).where(eq(jobExtractionAttempts.jobId, jobId)).run()
}
