import { asc, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db/index.js'
import { jobRequirements, jobs } from '../db/schema.js'
import {
  tagRecommendationStage,
  type JobDataAdapter,
  type RecommendationJob,
} from '../tools/recommend-jobs.js'
import { searchJobs } from './search-jobs.js'

/**
 * Upper bound for the semantic search query. A longer profile is rejected rather
 * than silently trimmed, so retrieval is never quietly based on partial evidence.
 */
const maxQueryCharacters = 2_000

const userIdSchema = z.string().trim().min(1)

type CandidateJob = {
  id: string
  title: string
  company: string | null
  advertiserName: string | null
  expiresAt: string | null
}

type RequirementRow = {
  jobId: string
  id: string
  text: string
  importance: 'required' | 'optional'
}

/**
 * Database-backed adapter. `retrievalScores` holds the semantic similarity of the
 * last `findCandidates` call, keyed by internal job id, and is deliberately kept
 * out of the returned jobs so it can never be mistaken for or mixed into the
 * evidence-fit score computed by the recommendation pipeline.
 */
export type DatabaseJobDataAdapter = JobDataAdapter & {
  readonly retrievalScores: ReadonlyMap<string, number>
}

/** Combine the target role and every supplied evidence fact into one query. */
function buildSearchQuery(targetRole: string | undefined, evidence: readonly string[]): string {
  const role = targetRole?.trim()
  const facts = evidence.map((value) => value.trim()).filter((value) => value.length > 0)
  const parts = role ? [role, ...facts] : facts
  const query = parts.join('. ')
  if (query.length > maxQueryCharacters) {
    throw new Error(`Job search query exceeds ${maxQueryCharacters} characters`)
  }
  return query
}

/** Missing expiry means unknown; an unreadable value is treated as expired. */
function isExpired(expiresAt: string | null, now: number): boolean {
  if (expiresAt === null) return false
  const parsed = Date.parse(expiresAt)
  return Number.isNaN(parsed) || parsed <= now
}

/**
 * Load database jobs in the order the vector search returned them, skipping any
 * posting that is missing, expired, or has no saved requirements.
 */
function loadJobsInRetrievalOrder(
  jobIds: readonly string[],
  db: ReturnType<typeof getDb>,
  now: number,
): RecommendationJob[] {
  if (jobIds.length === 0) return []

  const candidateRows = db
    .select({
      id: jobs.id,
      title: jobs.title,
      company: jobs.companyName,
      advertiserName: jobs.advertiserName,
      expiresAt: jobs.expiresAt,
    })
    .from(jobs)
    .where(inArray(jobs.id, [...jobIds]))
    .all() as CandidateJob[]

  const requirementRows = db
    .select({
      jobId: jobRequirements.jobId,
      id: jobRequirements.id,
      text: jobRequirements.text,
      importance: jobRequirements.importance,
    })
    .from(jobRequirements)
    .where(inArray(jobRequirements.jobId, [...jobIds]))
    .orderBy(asc(jobRequirements.jobId), asc(jobRequirements.id))
    .all() as RequirementRow[]

  const candidatesById = new Map(candidateRows.map((job) => [job.id, job]))
  const requirementsByJob = new Map<string, RequirementRow[]>()
  for (const requirement of requirementRows) {
    const list = requirementsByJob.get(requirement.jobId)
    if (list === undefined) requirementsByJob.set(requirement.jobId, [requirement])
    else list.push(requirement)
  }

  const loaded: RecommendationJob[] = []
  for (const jobId of jobIds) {
    const job = candidatesById.get(jobId)
    if (job === undefined) continue
    if (isExpired(job.expiresAt, now)) continue
    const requirements = requirementsByJob.get(jobId) ?? []
    if (requirements.length === 0) continue
    loaded.push({
      id: job.id,
      title: job.title,
      company: job.company ?? job.advertiserName ?? 'Unknown company',
      fictional: false,
      requirements: requirements.map((requirement) => ({
        id: requirement.id,
        text: requirement.text,
        importance: requirement.importance,
      })),
    })
  }
  return loaded
}

/**
 * Job data adapter backed by SQLite and the Qdrant job collection. Retrieval is
 * semantic; the recommendation pipeline still decides job fit from requirement
 * evidence with its existing formula, which this adapter does not touch.
 */
export function createDatabaseJobDataAdapter(
  db: ReturnType<typeof getDb> = getDb(),
): DatabaseJobDataAdapter {
  if ('window' in globalThis) throw new Error('Job data adapter is server-only')
  let retrievalScores: ReadonlyMap<string, number> = new Map()

  const adapter: DatabaseJobDataAdapter = {
    get retrievalScores() {
      return retrievalScores
    },
    async findCandidates({ userId, targetRole, evidence, limit, abortSignal }) {
      // Request validation and query building belong to the retrieval phase.
      const request = await tagRecommendationStage(
        'retrieval',
        'Invalid job retrieval request',
        () => {
          userIdSchema.parse(userId)
          const requestedLimit = z.number().int().positive().parse(limit)
          const query = buildSearchQuery(
            targetRole,
            evidence.map((item) => item.text),
          )
          return { requestedLimit, query }
        },
      )
      abortSignal.throwIfAborted()
      if (request.query.length === 0) return []

      // `searchJobs` returns internal SQLite job ids, so results join directly.
      const matches = await tagRecommendationStage(
        'retrieval',
        'Semantic job retrieval failed',
        () => searchJobs(request.query, request.requestedLimit),
      )
      abortSignal.throwIfAborted()

      const scores = new Map<string, number>()
      for (const match of matches) scores.set(match.jobId, match.retrievalScore)
      retrievalScores = scores

      const loaded = await tagRecommendationStage(
        'load-database-jobs',
        'Failed to load job requirements from the database',
        () =>
          loadJobsInRetrievalOrder(
            matches.map((match) => match.jobId),
            db,
            Date.now(),
          ),
      )
      return loaded.slice(0, request.requestedLimit)
    },
  }
  return adapter
}
