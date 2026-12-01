import { createHash } from 'node:crypto'
import { asc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from './index.js'
import { jobRequirements, jobs } from './schema.js'

const nonblank = z.string().refine((value) => value.trim().length > 0, 'Must not be blank')
const requirementSchema = z.object({
  text: nonblank,
  importance: z.enum(['required', 'optional']),
  // Preserve exact whitespace rather than trimming the supporting quote.
  sourceQuote: nonblank,
})

export type JobRequirementInput = z.infer<typeof requirementSchema>
export type ReplaceJobRequirementsOptions = {
  allowEmpty?: boolean
  db?: ReturnType<typeof getDb>
}

/** A stored job that still needs requirement extraction. */
export type JobWithoutRequirements = {
  id: string
  source: string
  sourceId: string
  title: string
  descriptionText: string
}

/**
 * Jobs that have a non-blank description and no saved requirements, in stable
 * source order. Selecting only these keeps extraction runs incremental: jobs that
 * already have requirements are never re-extracted.
 */
export function listJobsWithoutRequirements(
  db: ReturnType<typeof getDb> = getDb(),
): JobWithoutRequirements[] {
  return (
    db
      .select({
        id: jobs.id,
        source: jobs.source,
        sourceId: jobs.sourceId,
        title: jobs.title,
        descriptionText: jobs.descriptionText,
      })
      .from(jobs)
      // The left join plus a null requirement id keeps only jobs with none saved.
      .leftJoin(jobRequirements, eq(jobRequirements.jobId, jobs.id))
      .where(isNull(jobRequirements.id))
      .orderBy(asc(jobs.source), asc(jobs.sourceId))
      .all()
      // A `ne('')` filter would still admit whitespace-only descriptions.
      .filter((job) => job.descriptionText.trim().length > 0)
  )
}

export function getJobRequirements(jobId: string, db: ReturnType<typeof getDb> = getDb()) {
  nonblank.parse(jobId)
  return db
    .select()
    .from(jobRequirements)
    .where(eq(jobRequirements.jobId, jobId))
    .orderBy(asc(jobRequirements.id))
    .all()
}

/** Replace a complete requirement set; an empty replacement requires explicit opt-in. */
export function replaceJobRequirements(
  jobId: string,
  requirements: readonly JobRequirementInput[],
  options: ReplaceJobRequirementsOptions = {},
) {
  nonblank.parse(jobId)
  const validated = z.array(requirementSchema).parse(requirements)
  if (validated.length === 0 && options.allowEmpty !== true) {
    throw new Error('Empty requirements require allowEmpty: true')
  }
  if (new Set(validated.map((requirement) => requirement.text)).size !== validated.length) {
    throw new Error('Duplicate requirement text')
  }

  const db = options.db ?? getDb()
  return db.transaction(
    (tx) => {
      const job = tx
        .select({ descriptionText: jobs.descriptionText })
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .get()
      if (!job) throw new Error('Job not found')
      for (const requirement of validated) {
        if (!job.descriptionText.includes(requirement.sourceQuote)) {
          throw new Error('Requirement sourceQuote must be an exact quote from descriptionText')
        }
      }

      const previous = tx
        .select()
        .from(jobRequirements)
        .where(eq(jobRequirements.jobId, jobId))
        .all()
      const createdAtById = new Map(
        previous.map((requirement) => [requirement.id, requirement.createdAt]),
      )
      tx.delete(jobRequirements).where(eq(jobRequirements.jobId, jobId)).run()
      const now = new Date().toISOString()
      for (const requirement of validated) {
        // JSON tuple encoding prevents ambiguity between job/text boundaries.
        const id = createHash('sha256')
          .update(JSON.stringify([jobId, requirement.text]))
          .digest('hex')
        tx.insert(jobRequirements)
          .values({
            ...requirement,
            id,
            jobId,
            createdAt: createdAtById.get(id) ?? now,
            updatedAt: now,
          })
          .run()
      }
      return tx
        .select()
        .from(jobRequirements)
        .where(eq(jobRequirements.jobId, jobId))
        .orderBy(asc(jobRequirements.id))
        .all()
    },
    { behavior: 'immediate' },
  )
}
