import type { EmbeddingModel } from '@anvia/core/embeddings'
import { OpenAIClient } from '@anvia/openai'

// Re-exported so root scripts resolve the helper through this package's
// dependencies; the workspace root does not install @anvia/core directly.
export { embedText } from '@anvia/core/embeddings'

const openRouterBaseUrl = 'https://openrouter.ai/api/v1'
const defaultEmbeddingModelId = 'nvidia/nemotron-3.5-embed-1b:free'

let embeddingModel: EmbeddingModel | undefined

/**
 * Lazily create the server-only embedding model. Chat models keep their own
 * DeepSeek gateway configuration; embeddings use OpenRouter independently.
 */
export function createEmbeddingModel(): EmbeddingModel {
  if ('window' in globalThis) throw new Error('Embedding model configuration is server-only')
  if (embeddingModel) return embeddingModel
  const apiKey = process.env.OPENROUTER_API_KEY?.trim()
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is required for embeddings')
  const modelId = process.env.EMBEDDING_MODEL_ID?.trim() || defaultEmbeddingModelId
  embeddingModel = new OpenAIClient({ apiKey, baseUrl: openRouterBaseUrl }).embeddingModel({
    modelId,
  })
  return embeddingModel
}
