import { createHash } from 'node:crypto'
import type { EmbeddingModel } from '@anvia/core/embeddings'
import { ingestVectorDocuments } from '@anvia/core/vector-store'
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm'
import { getDb } from '../db/index.js'
import { jobRequirements, jobs } from '../db/schema.js'
import { createEmbeddingModel } from './embedding.js'
import {
  createJobVectorStore,
  jobVectorDimensions,
  setupJobVectorStore,
  type JobVectorDocument,
  type JobVectorMetadata,
  type JobVectorStore,
} from './vector-store.js'

/**
 * Conservative character budget for a single embedded document. Chunking is
 * disabled, so anything larger is rejected instead of being truncated.
 */
const defaultMaxDocumentCharacters = 8_000

/** Ordered phases of a run; failures are attributed to exactly one of them. */
export type IngestStage = 'load-jobs' | 'build-documents' | 'embedding' | 'qdrant-upsert'

/** Keep a short, single-line, control-character-free description. */
function safeDescription(value: string): string | undefined {
  const normalized = value
    .replace(/[^\P{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (normalized.length === 0) return undefined
  return normalized.length > 300 ? `${normalized.slice(0, 300)}…` : normalized
}

/**
 * Qdrant reports the useful text in the response body as
 * `data.status.error`; the thrown message is only "Bad Request". Read that one
 * string and nothing else, so payloads and headers never reach the log.
 */
function qdrantErrorDescription(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const data = Reflect.get(error, 'data')
  if (typeof data !== 'object' || data === null) return undefined
  const status = Reflect.get(data, 'status')
  if (typeof status === 'string') return safeDescription(status)
  if (typeof status !== 'object' || status === null) return undefined
  const description = Reflect.get(status, 'error')
  return typeof description === 'string' ? safeDescription(description) : undefined
}

function qdrantErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const status = Reflect.get(error, 'status')
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined
}

/** Stage-tagged failure that keeps the original error as `cause`. */
export class IngestJobsError extends Error {
  readonly stage: IngestStage

  constructor(stage: IngestStage, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'IngestJobsError'
    this.stage = stage
  }
}

export type IngestJobsOptions = {
  model?: EmbeddingModel
  store?: JobVectorStore
  db?: ReturnType<typeof getDb>
  /** Restrict ingestion to one source, such as `jobstreet`. */
  source?: string
  /** Restrict ingestion to specific source ids for that source. */
  sourceIds?: readonly string[]
  maxDocumentCharacters?: number
}

export type IngestJobsResult = {
  ingested: number
  skipped: number
  /** Jobs with no saved requirements; they are reported, not embedded. */
  skippedJobIds: readonly string[]
}

type JobRow = {
  id: string
  source: string
  sourceId: string
  title: string
  url: string
  location: string | null
  requirementText: string | null
  importance: 'required' | 'optional' | null
}

type PendingJob = {
  job: JobRow
  required: string[]
  optional: string[]
}

/** Run one phase and tag its failure, leaving already-tagged errors untouched. */
async function runStage<T>(
  stage: IngestStage,
  message: string,
  run: () => Promise<T> | T,
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof IngestJobsError) throw error
    throw new IngestJobsError(stage, message, { cause: error })
  }
}

/**
 * Tag collection failures so they are not misreported as embedding failures;
 * `ingestVectorDocuments` performs the write through `store.upsert`.
 */
function tagQdrantFailures(store: JobVectorStore): JobVectorStore {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      const method = value as (...args: unknown[]) => unknown
      if (property !== 'ensure' && property !== 'validate' && property !== 'upsert') {
        return method.bind(target)
      }
      return async (...args: unknown[]) => {
        try {
          return await method.apply(target, args)
        } catch (error) {
          if (error instanceof IngestJobsError) throw error
          const status = qdrantErrorStatus(error)
          const description = qdrantErrorDescription(error)
          const parts = [`Qdrant ${String(property)} failed`]
          if (status !== undefined) parts.push(`status ${status}`)
          const detail = description === undefined ? '' : `: ${description}`
          throw new IngestJobsError('qdrant-upsert', parts.join(', ') + detail, { cause: error })
        }
      }
    },
  })
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function buildDocumentText(pending: PendingJob): string {
  const { job, required, optional } = pending
  const location = job.location === null ? 'Not specified' : singleLine(job.location)
  const lines = [`Title: ${singleLine(job.title)}`, `Location: ${location}`]
  if (required.length > 0)
    lines.push('', 'Required requirements:', ...required.map((r) => `- ${r}`))
  if (optional.length > 0)
    lines.push('', 'Optional requirements:', ...optional.map((r) => `- ${r}`))
  return lines.join('\n')
}

/** Stable across reimports: the source pair never changes for the same posting. */
function documentId(job: JobRow): string {
  return `job:${job.source}:${job.sourceId}`
}

function contentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function groupByJob(rows: readonly JobRow[]): PendingJob[] {
  const pending = new Map<string, PendingJob>()
  for (const row of rows) {
    const existing = pending.get(row.id)
    const entry = existing ?? {
      job: row,
      required: [],
      optional: [],
    }
    if (existing === undefined) pending.set(row.id, entry)
    if (row.requirementText === null) continue
    const text = singleLine(row.requirementText)
    if (row.importance === 'required') entry.required.push(text)
    else if (row.importance === 'optional') entry.optional.push(text)
  }
  // Sorted lists keep the document text, and therefore contentHash, deterministic.
  for (const entry of pending.values()) {
    entry.required.sort()
    entry.optional.sort()
  }
  return [...pending.values()]
}

/** Build and validate every document before any embedding request or write. */
function buildDocuments(
  pending: readonly PendingJob[],
  embeddingModelId: string,
  maxDocumentCharacters: number,
): JobVectorDocument[] {
  return pending.map((entry) => {
    const text = buildDocumentText(entry)
    if (text.length > maxDocumentCharacters) {
      throw new Error(
        `Job ${entry.job.source}:${entry.job.sourceId} produces ${text.length} characters, ` +
          `exceeding the ${maxDocumentCharacters} character embedding limit`,
      )
    }
    const metadata: JobVectorMetadata = {
      jobId: entry.job.id,
      source: entry.job.source,
      sourceId: entry.job.sourceId,
      title: singleLine(entry.job.title),
      url: entry.job.url,
      embeddingModelId,
      contentHash: contentHash(text),
    }
    return { id: documentId(entry.job), text, metadata }
  })
}

/**
 * Embed jobs that already have extracted requirements and upsert them into the
 * job vector collection. Stable document ids make reingestion update existing
 * documents; nothing here deletes the collection.
 */
export async function ingestJobs(options: IngestJobsOptions = {}): Promise<IngestJobsResult> {
  if ('window' in globalThis) throw new Error('Job ingestion is server-only')

  const maxDocumentCharacters = options.maxDocumentCharacters ?? defaultMaxDocumentCharacters
  if (!Number.isSafeInteger(maxDocumentCharacters) || maxDocumentCharacters < 1) {
    throw new RangeError('maxDocumentCharacters must be a positive safe integer')
  }

  const db = options.db ?? getDb()
  const filters: SQL[] = []
  if (options.source !== undefined) filters.push(eq(jobs.source, options.source))
  if (options.sourceIds !== undefined) {
    if (options.sourceIds.length === 0) return { ingested: 0, skipped: 0, skippedJobIds: [] }
    filters.push(inArray(jobs.sourceId, [...options.sourceIds]))
  }

  const rows = await runStage('load-jobs', 'Failed to load jobs from SQLite', () =>
    db
      .select({
        id: jobs.id,
        source: jobs.source,
        sourceId: jobs.sourceId,
        title: jobs.title,
        url: jobs.url,
        location: jobs.location,
        requirementText: jobRequirements.text,
        importance: jobRequirements.importance,
      })
      .from(jobs)
      .leftJoin(jobRequirements, eq(jobRequirements.jobId, jobs.id))
      .where(filters.length === 0 ? undefined : and(...filters))
      .orderBy(asc(jobs.source), asc(jobs.sourceId))
      .all(),
  )

  const pending = groupByJob(rows as JobRow[])
  const skippedJobIds = pending
    .filter((entry) => entry.required.length === 0 && entry.optional.length === 0)
    .map((entry) => entry.job.id)
  const withRequirements = pending.filter(
    (entry) => entry.required.length > 0 || entry.optional.length > 0,
  )

  if (withRequirements.length === 0) {
    return { ingested: 0, skipped: skippedJobIds.length, skippedJobIds }
  }

  const model = await runStage(
    'embedding',
    'Failed to create the embedding model',
    () => options.model ?? createEmbeddingModel(),
  )
  const embeddingModelId = model.modelId
  if (typeof embeddingModelId !== 'string' || embeddingModelId.trim().length === 0) {
    throw new IngestJobsError('build-documents', 'Embedding model id is required for metadata')
  }
  // Only enforced when the provider declares its size; the Qdrant adapter also
  // rejects any vector whose length differs from the collection's 2048 before
  // sending points, so a mismatch never reaches the server as a 400.
  if (model.dimensions !== undefined && model.dimensions !== jobVectorDimensions) {
    throw new IngestJobsError(
      'embedding',
      `Embedding model ${embeddingModelId} declares ${model.dimensions} dimensions, ` +
        `but the job collection requires ${jobVectorDimensions}`,
    )
  }

  const documents = await runStage('build-documents', 'Failed to build job documents', () =>
    buildDocuments(withRequirements, embeddingModelId, maxDocumentCharacters),
  )

  const store = await runStage('qdrant-upsert', 'Failed to configure the Qdrant store', () =>
    tagQdrantFailures(options.store ?? createJobVectorStore()),
  )
  // The adapter writes with a delete-filtered batch on the reserved document-id
  // field, so the keyword index must exist before the first point is sent.
  await runStage('qdrant-upsert', 'Failed to prepare the Qdrant collection', async () => {
    if (options.store !== undefined) await options.store.ensure()
    else await setupJobVectorStore()
  })
  const result = await runStage('embedding', 'Failed to embed job documents', () =>
    ingestVectorDocuments({
      store,
      model,
      documents,
      chunking: { strategy: 'none' },
      granularity: 'document',
    }),
  )

  return { ingested: result.documents.length, skipped: skippedJobIds.length, skippedJobIds }
}
