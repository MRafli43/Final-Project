import { retrieveDocuments } from '@anvia/core/vector-store'
import { z } from 'zod'
import { createEmbeddingModel } from './embedding.js'
import { createJobVectorStore } from './vector-store.js'

/** Retrieval defaults and bounds for the semantic search entry point. */
const defaultTopK = 5
const minTopK = 1
const maxTopK = 20

const querySchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Search query must not be blank')

const topKSchema = z
  .number()
  .refine((value) => Number.isFinite(value), 'topK must be a finite number')
  .refine((value) => Number.isInteger(value), 'topK must be an integer')

/** Stored payload fields read back from the vector store. */
const storedJobMetadataSchema = z.object({
  jobId: z.string().min(1),
  title: z.string().min(1),
  url: z.string().min(1),
})

export type JobSearchResult = {
  jobId: string
  title: string
  url: string
  /**
   * Cosine similarity between the query and the job document. This measures
   * semantic closeness only; it is not a job-fit percentage and has no
   * pass/fail cutoff.
   */
  retrievalScore: number
}

/**
 * Semantically search ingested jobs.
 *
 * `retrievalScore` is cosine semantic similarity, not a job-fit percentage, so
 * no minimum-score threshold is applied: every requested result is returned in
 * descending similarity order and callers decide how to interpret the ranking.
 */
export async function searchJobs(
  query: string,
  topK: number = defaultTopK,
): Promise<JobSearchResult[]> {
  if ('window' in globalThis) throw new Error('Job search is server-only')

  const validatedQuery = querySchema.parse(query).trim()
  const requestedTopK = topKSchema.parse(topK)
  const limit = Math.min(maxTopK, Math.max(minTopK, requestedTopK))

  const results = await retrieveDocuments({
    store: createJobVectorStore(),
    model: createEmbeddingModel(),
    query: validatedQuery,
    topK: limit,
  })

  return results.map((result) => {
    const metadata = storedJobMetadataSchema.safeParse(result.metadata)
    if (!metadata.success) {
      throw new Error(`Stored job vector ${result.id} is missing jobId, title, or url metadata`)
    }
    return {
      jobId: metadata.data.jobId,
      title: metadata.data.title,
      url: metadata.data.url,
      retrievalScore: result.score,
    }
  })
}
