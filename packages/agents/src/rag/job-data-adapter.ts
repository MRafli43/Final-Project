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
 * Upper bound for the semantic search query. The full profile is still kept for
 * requirement comparison; only retrieval uses this shorter query.
 */
const maxQueryCharacters = 1_200

const userIdSchema = z.string().trim().min(1)

type SearchQuery = {
  query: string
  queryCharsUsed: number
  queryCharsOriginal: number
}

type CandidateJob = {
  id: string
  title: string
  company: string | null
  advertiserName: string | null
  source: string
  url: string
  descriptionText: string | null
  location: string | null
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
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

/** Cut at a whole word; an oversized single word contributes nothing. */
function truncateAtWordBoundary(value: string, limit: number): string {
  if (value.length <= limit) return value

  const nextCodeUnit = value.charCodeAt(limit)
  const isLowSurrogate = nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff
  const next = value.slice(limit, limit + 2)
  if (!isLowSurrogate && !/^[\p{L}\p{N}_]/u.test(next)) {
    return value.slice(0, limit).trimEnd()
  }

  const head = value.slice(0, limit)
  const boundary = head.search(/\s+\S*$/u)
  return boundary === -1 ? '' : head.slice(0, boundary).trimEnd()
}

/**
 * Build the retrieval query within the embedding budget. Priority is the target
 * role, then the first experience description, then additional skills; any
 * remaining evidence fills the rest. The untruncated profile is never mutated.
 */
export function buildSearchQuery(
  targetRole: string | undefined,
  evidence: readonly string[],
  additionalSkills: readonly string[] = [],
): SearchQuery {
  const role = targetRole?.trim() ?? ''
  const facts = evidence.map((value) => value.trim()).filter((value) => value.length > 0)
  const skills = additionalSkills.map((value) => value.trim()).filter((value) => value.length > 0)
  const firstDescription = facts[0] ?? ''
  const skillSet = new Set(skills)
  const remaining = facts.slice(1).filter((fact) => !skillSet.has(fact))

  const seen = new Set<string>()
  const ordered = [role, firstDescription, ...skills, ...remaining].filter((part) => {
    if (part.length === 0 || seen.has(part)) return false
    seen.add(part)
    return true
  })
  const originalQuery = ordered.join('. ')
  const query = truncateAtWordBoundary(originalQuery, maxQueryCharacters)

  return { query, queryCharsUsed: query.length, queryCharsOriginal: originalQuery.length }
}

/** Attach numeric query diagnostics without changing the error or its message. */
function attachQueryStats(error: unknown, stats: SearchQuery): unknown {
  if (typeof error !== 'object' || error === null) return error
  try {
    Object.defineProperties(error, {
      queryCharsUsed: { value: stats.queryCharsUsed, enumerable: false, configurable: true },
      queryCharsOriginal: {
        value: stats.queryCharsOriginal,
        enumerable: false,
        configurable: true,
      },
    })
  } catch {
    // A frozen error still surfaces; only the extra numbers are lost.
  }
  return error
}

/** Missing expiry means unknown; an unreadable value is treated as expired. */
function isExpired(expiresAt: string | null, now: number): boolean {
  if (expiresAt === null) return false
  const parsed = Date.parse(expiresAt)
  return Number.isNaN(parsed) || parsed <= now
}

/**
 * A source-entered amount has at most two decimal places. Longer fractional
 * precision is the signature of an actor-side currency conversion: the Kalibrr
 * dataset is scoped to Indonesia but stores PHP amounts such as
 * 24554.903990419618. That converted value cannot be verified against a source
 * currency, so drop the whole salary block instead of guessing a currency or
 * performing a blind conversion.
 */
function isSourcePlausibleAmount(value: number): boolean {
  if (!Number.isFinite(value) || value < 0) return false
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
}

type SalaryFields = Pick<RecommendationJob, 'salaryMin' | 'salaryMax' | 'salaryCurrency'>

function verifiedSalaryFields(job: CandidateJob): SalaryFields {
  const currency = job.salaryCurrency?.trim().toUpperCase()
  if (!currency) return {}
  if (job.salaryMin == null && job.salaryMax == null) return {}
  if (job.salaryMin != null && !isSourcePlausibleAmount(job.salaryMin)) return {}
  if (job.salaryMax != null && !isSourcePlausibleAmount(job.salaryMax)) return {}
  return {
    ...(job.salaryMin != null ? { salaryMin: job.salaryMin } : {}),
    ...(job.salaryMax != null ? { salaryMax: job.salaryMax } : {}),
    salaryCurrency: currency,
  }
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
      source: jobs.source,
      url: jobs.url,
      descriptionText: jobs.descriptionText,
      location: jobs.location,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      salaryCurrency: jobs.salaryCurrency,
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
      source: job.source,
      url: job.url,
      descriptionText: job.descriptionText ?? undefined,
      location: job.location?.trim() || undefined,
      ...verifiedSalaryFields(job),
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
  searchJobsForQuery: typeof searchJobs = searchJobs,
): DatabaseJobDataAdapter {
  if ('window' in globalThis) throw new Error('Job data adapter is server-only')
  let retrievalScores: ReadonlyMap<string, number> = new Map()

  const adapter: DatabaseJobDataAdapter = {
    get retrievalScores() {
      return retrievalScores
    },
    async findCandidates({ userId, targetRole, evidence, additionalSkills, limit, abortSignal }) {
      // Request validation and query building belong to the retrieval phase.
      const request = await tagRecommendationStage(
        'retrieval',
        'Invalid job retrieval request',
        () => {
          userIdSchema.parse(userId)
          const requestedLimit = z.number().int().positive().parse(limit)
          const search = buildSearchQuery(
            targetRole,
            evidence.map((item) => item.text),
            additionalSkills,
          )
          return { requestedLimit, ...search }
        },
      )
      abortSignal.throwIfAborted()
      if (request.query.length === 0) return []

      // `searchJobs` returns internal SQLite job ids, so results join directly.
      let matches: Awaited<ReturnType<typeof searchJobs>>
      try {
        matches = await tagRecommendationStage('retrieval', 'Semantic job retrieval failed', () =>
          searchJobsForQuery(request.query, request.requestedLimit),
        )
      } catch (error) {
        throw attachQueryStats(error, request)
      }
      abortSignal.throwIfAborted()

      // Qdrant returns descending similarity but does not promise an order for
      // equal scores. A stable score-then-id sort keeps repeated runs aligned
      // without changing which candidates are retrieved.
      const orderedMatches = [...matches].sort(
        (first, second) =>
          second.retrievalScore - first.retrievalScore ||
          (first.jobId < second.jobId ? -1 : first.jobId > second.jobId ? 1 : 0),
      )

      const scores = new Map<string, number>()
      for (const match of orderedMatches) scores.set(match.jobId, match.retrievalScore)
      retrievalScores = scores

      const loaded = await tagRecommendationStage(
        'load-database-jobs',
        'Failed to load job requirements from the database',
        () =>
          loadJobsInRetrievalOrder(
            orderedMatches.map((match) => match.jobId),
            db,
            Date.now(),
          ),
      )
      return loaded.slice(0, request.requestedLimit)
    },
  }
  return adapter
}
