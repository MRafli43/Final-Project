import { setTimeout as delay } from 'node:timers/promises'
import type { TextDocument } from '@anvia/core/documents'
import type { VectorMetadata } from '@anvia/core/embeddings'
import type { VectorStore } from '@anvia/core/vector-store'
import { QdrantVectorClient } from '@anvia/qdrant'
import { z } from 'zod'

const qdrantConfigSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash
  }),
  apiKey: z.string().trim().min(1).optional(),
  collection: z.string().trim().min(1),
})

export type QdrantConfig = z.infer<typeof qdrantConfigSchema>

/** Payload stored next to every job vector for filtering and traceability. */
export type JobVectorMetadata = VectorMetadata & {
  jobId: string
  source: string
  sourceId: string
  title: string
  url: string
  embeddingModelId: string
  contentHash: string
}

export type JobVectorDocument = TextDocument<JobVectorMetadata>
export type JobVectorStore = VectorStore<JobVectorDocument, JobVectorMetadata>

/** Job embeddings are 2048-dimensional and compared with cosine similarity. */
export const jobVectorDimensions = 2048
export const jobVectorMetric = 'cosine' as const

/**
 * Reserved payload key written by `@anvia/qdrant` for every point. The adapter's
 * delete-then-upsert write path filters on it, so Qdrant needs a keyword index
 * here or filtered writes are rejected or slow.
 */
export const documentIdPayloadKey = '__anvia_document_id'

export type JobVectorSetupResult = {
  collection: string
  indexField: string
  /** False when the index already existed, which is the repeat-run case. */
  createdIndex: boolean
}

/** How long to wait for a freshly created index to become queryable. */
const indexReadyAttempts = 10
const indexReadyDelayMs = 250

/**
 * Minimal view of the native client: only the payload-index calls this module
 * needs, so no assumption is made beyond the installed client's documented API.
 */
type PayloadIndexClient = {
  getCollection(collectionName: string): Promise<unknown>
  createPayloadIndex(
    collectionName: string,
    options: { field_name: string; field_schema: 'keyword'; wait: boolean },
  ): Promise<unknown>
}

let qdrantConfig: QdrantConfig | undefined
let qdrantClient: QdrantVectorClient | undefined
let jobVectorStore: JobVectorStore | undefined

function loadQdrantConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): QdrantConfig {
  const result = qdrantConfigSchema.safeParse({
    url: env.QDRANT_URL,
    apiKey: env.QDRANT_API_KEY?.trim() || undefined,
    collection: env.QDRANT_COLLECTION,
  })
  if (!result.success)
    throw new Error(
      'Invalid server-only Qdrant configuration; QDRANT_URL and QDRANT_COLLECTION are required',
    )
  return result.data
}

function requireQdrantConfig(): QdrantConfig {
  return (qdrantConfig ??= loadQdrantConfig())
}

function requireQdrantClient(): QdrantVectorClient {
  if (qdrantClient) return qdrantClient
  const config = requireQdrantConfig()
  qdrantClient = new QdrantVectorClient({
    url: config.url,
    ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
  })
  return qdrantClient
}

/**
 * Lazily create the server-only job vector store. `ensure()` creates the
 * collection only when missing and validates dimensions and metric on existing
 * collections; it never deletes or recreates them.
 */
export function createJobVectorStore(): JobVectorStore {
  if ('window' in globalThis) throw new Error('Qdrant configuration is server-only')
  if (jobVectorStore) return jobVectorStore
  const config = requireQdrantConfig()
  jobVectorStore = requireQdrantClient().vectorStore<JobVectorDocument, JobVectorMetadata>({
    collectionName: config.collection,
    dimensions: jobVectorDimensions,
    metric: jobVectorMetric,
  })
  return jobVectorStore
}

function recordValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  return Reflect.get(value, key)
}

/** Read the indexed payload type, if that field is already indexed. */
function readPayloadIndexType(collectionInfo: unknown, field: string): string | undefined {
  const schema = recordValue(collectionInfo, 'payload_schema')
  const index = recordValue(schema, field)
  const dataType = recordValue(index, 'data_type')
  return typeof dataType === 'string' ? dataType : undefined
}

function asPayloadIndexClient(client: unknown): PayloadIndexClient {
  if (typeof recordValue(client, 'createPayloadIndex') !== 'function') {
    throw new Error('Installed Qdrant client does not support payload index creation')
  }
  if (typeof recordValue(client, 'getCollection') !== 'function') {
    throw new Error('Installed Qdrant client does not support reading collection metadata')
  }
  return client as PayloadIndexClient
}

/** Poll until the new index is queryable, so callers never race it. */
async function waitForPayloadIndex(
  client: PayloadIndexClient,
  collection: string,
  field: string,
): Promise<void> {
  for (let attempt = 1; attempt <= indexReadyAttempts; attempt++) {
    const type = readPayloadIndexType(await client.getCollection(collection), field)
    if (type === 'keyword') return
    if (type !== undefined) {
      throw new Error(`Qdrant payload index ${field} is ${type}, expected keyword`)
    }
    if (attempt < indexReadyAttempts) await delay(indexReadyDelayMs)
  }
  throw new Error(`Qdrant payload index ${field} did not become ready`)
}

/**
 * Prepare the job collection for ingestion: ensure it exists, then make sure the
 * reserved document-id payload field has a keyword index. Existing points and the
 * collection itself are left untouched, and repeated calls are no-ops once the
 * index is present.
 */
export async function setupJobVectorStore(): Promise<JobVectorSetupResult> {
  if ('window' in globalThis) throw new Error('Qdrant configuration is server-only')
  const config = requireQdrantConfig()
  // Creates the collection only when missing and validates size and metric.
  await createJobVectorStore().ensure()

  const client = asPayloadIndexClient(await requireQdrantClient().nativeClient())
  const existing = readPayloadIndexType(
    await client.getCollection(config.collection),
    documentIdPayloadKey,
  )
  if (existing !== undefined) {
    if (existing !== 'keyword') {
      throw new Error(
        `Qdrant payload index ${documentIdPayloadKey} is ${existing}, expected keyword`,
      )
    }
    return { collection: config.collection, indexField: documentIdPayloadKey, createdIndex: false }
  }

  await client.createPayloadIndex(config.collection, {
    field_name: documentIdPayloadKey,
    field_schema: 'keyword',
    // Block until the server has applied the index.
    wait: true,
  })
  await waitForPayloadIndex(client, config.collection, documentIdPayloadKey)
  return { collection: config.collection, indexField: documentIdPayloadKey, createdIndex: true }
}
