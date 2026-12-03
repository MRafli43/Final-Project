import { randomUUID } from 'node:crypto'
import { and, desc, eq, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from './index.js'
import { jobs as jobsTable } from './schema.js'

export type JobUpsertInput = Omit<typeof jobsTable.$inferSelect, 'id' | 'createdAt' | 'updatedAt'>
export type JobUpsertCounts = { inserted: number; updated: number }
export type JobRecord = typeof jobsTable.$inferSelect

/** Trimmed job listing fields returned by keyword search; descriptions stay out of the result. */
export type JobKeywordSearchResult = {
  id: string
  title: string
  company: string | null
  source: string
  url: string
  location: string | null
}

export type JobUpsertOptions = {
  /**
   * Keep a stored value when the incoming record cannot supply it: a `null`, or an
   * empty list for the list columns. Off by default, so a normal import mirrors the
   * source exactly. Use it when a second dataset describes the same jobs with fewer
   * fields, so a missing salary is not written over one another source provided.
   */
  preserveExistingValues?: boolean
}

/** A null or empty list means "this source cannot supply it", not "clear it". */
function pickSupplied<T>(incoming: T | null, stored: T | null): T | null {
  if (incoming === null) return stored
  if (Array.isArray(incoming) && incoming.length === 0 && stored !== null) return stored
  return incoming
}

/** Import normalized jobs atomically. An optional connection supports isolated database tests. */
export function upsertJobs(
  jobs: readonly JobUpsertInput[],
  db: ReturnType<typeof getDb> = getDb(),
  options: JobUpsertOptions = {},
): JobUpsertCounts {
  return db.transaction(
    (tx) => {
      const counts = { inserted: 0, updated: 0 }
      for (const job of jobs) {
        const match = and(eq(jobsTable.source, job.source), eq(jobsTable.sourceId, job.sourceId))
        const existing = tx.select().from(jobsTable).where(match).get()
        const incoming = {
          source: job.source,
          sourceId: job.sourceId,
          url: job.url,
          title: job.title,
          companyName: job.companyName ?? null,
          advertiserName: job.advertiserName ?? null,
          descriptionText: job.descriptionText,
          location: job.location ?? null,
          workTypes: job.workTypes ?? null,
          workArrangements: job.workArrangements ?? null,
          salaryMin: job.salaryMin ?? null,
          salaryMax: job.salaryMax ?? null,
          salaryCurrency: job.salaryCurrency ?? null,
          salaryPeriod: job.salaryPeriod ?? null,
          listedAt: job.listedAt ?? null,
          expiresAt: job.expiresAt ?? null,
          scrapedAt: job.scrapedAt ?? null,
        }
        // Explicitly allowlist fields so caller-supplied internal IDs/timestamps cannot overwrite them.
        const fields = {
          ...incoming,
          ...(existing && options.preserveExistingValues
            ? {
                companyName: pickSupplied(incoming.companyName, existing.companyName),
                advertiserName: pickSupplied(incoming.advertiserName, existing.advertiserName),
                location: pickSupplied(incoming.location, existing.location),
                workTypes: pickSupplied(incoming.workTypes, existing.workTypes),
                workArrangements: pickSupplied(
                  incoming.workArrangements,
                  existing.workArrangements,
                ),
                salaryMin: pickSupplied(incoming.salaryMin, existing.salaryMin),
                salaryMax: pickSupplied(incoming.salaryMax, existing.salaryMax),
                salaryCurrency: pickSupplied(incoming.salaryCurrency, existing.salaryCurrency),
                salaryPeriod: pickSupplied(incoming.salaryPeriod, existing.salaryPeriod),
                listedAt: pickSupplied(incoming.listedAt, existing.listedAt),
                expiresAt: pickSupplied(incoming.expiresAt, existing.expiresAt),
                scrapedAt: pickSupplied(incoming.scrapedAt, existing.scrapedAt),
              }
            : {}),
          updatedAt: new Date().toISOString(),
        }
        if (existing) {
          tx.update(jobsTable).set(fields).where(match).run()
          counts.updated++
        } else {
          tx.insert(jobsTable)
            .values({ ...fields, id: randomUUID() })
            .run()
          counts.inserted++
        }
      }
      return counts
    },
    { behavior: 'immediate' },
  )
}

/** Keyword search defaults and bounds; a caller-supplied limit is clamped, not rejected. */
const defaultKeywordLimit = 10
const minKeywordLimit = 1
const maxKeywordLimit = 25

const keywordSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Search keyword must not be blank')

const keywordLimitSchema = z
  .number()
  .refine((value) => Number.isFinite(value), 'limit must be a finite number')
  .refine((value) => Number.isInteger(value), 'limit must be an integer')

const jobIdSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Job id must not be blank')

/**
 * Literal, case-insensitive substring match on title or company name. `instr`
 * avoids `LIKE` wildcard semantics, so `%` and `_` in the keyword stay literal.
 * Jobs without a description are skipped before the limit applies, and the newest
 * listings come first; null `listedAt` values sort last.
 */
export function searchJobsByKeyword(
  query: string,
  limit: number = defaultKeywordLimit,
  db: ReturnType<typeof getDb> = getDb(),
): JobKeywordSearchResult[] {
  const keyword = keywordSchema.parse(query).trim()
  const requestedLimit = keywordLimitSchema.parse(limit)
  const boundedLimit = Math.min(maxKeywordLimit, Math.max(minKeywordLimit, requestedLimit))

  return db
    .select({
      id: jobsTable.id,
      title: jobsTable.title,
      company: jobsTable.companyName,
      source: jobsTable.source,
      url: jobsTable.url,
      location: jobsTable.location,
    })
    .from(jobsTable)
    .where(
      and(
        sql`length(trim(${jobsTable.descriptionText})) > 0`,
        or(
          sql`instr(lower(${jobsTable.title}), lower(${keyword})) > 0`,
          sql`instr(lower(${jobsTable.companyName}), lower(${keyword})) > 0`,
        ),
      ),
    )
    .orderBy(desc(jobsTable.listedAt))
    .limit(boundedLimit)
    .all()
}

/** Read one stored job by internal id, or `null` when no row matches. */
export function getJob(id: string, db: ReturnType<typeof getDb> = getDb()): JobRecord | null {
  jobIdSchema.parse(id)
  return db.select().from(jobsTable).where(eq(jobsTable.id, id)).get() ?? null
}
