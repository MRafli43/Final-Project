import type { CompletionModel } from '@anvia/core/completion'

/**
 * Ordered model chain for backend extraction. The first model is the configured
 * primary; a later model is tried only for transient provider failures. The order
 * is fixed so a run is reproducible, and `MODEL_ID` may still override the primary.
 */
export const DEFAULT_MODEL_FALLBACK_ORDER = [
  'gpt-6-luna',
  'deepseek-v4.1-flash',
  'glm-4.7-flash',
] as const

export type FallbackModel = {
  readonly modelId: string
  readonly model: CompletionModel
}

/**
 * Shared request counter for one extraction run. Every provider request counts,
 * including each fallback attempt, so the configured limit is a hard ceiling.
 */
export type ModelRequestBudget = {
  readonly max: number
  /** Requests already sent; never above `max`. */
  readonly used: number
  readonly remaining: number
  /** Reserve one request, or throw when the limit is already spent. */
  consume: () => void
}

export class ModelRequestBudgetExhaustedError extends Error {
  readonly max: number

  constructor(max: number) {
    super(`Model request budget of ${max} request(s) is exhausted`)
    this.name = 'ModelRequestBudgetExhaustedError'
    this.max = max
  }
}

export function createModelRequestBudget(max: number): ModelRequestBudget {
  if (!Number.isInteger(max) || max < 1) {
    throw new RangeError('Model request budget must be a positive integer')
  }
  let used = 0
  return {
    max,
    get used() {
      return used
    },
    get remaining() {
      return Math.max(0, max - used)
    },
    consume() {
      if (used >= max) throw new ModelRequestBudgetExhaustedError(max)
      used += 1
    },
  }
}

/** Statuses that mean "try another model": model missing, timeout, rate limit. */
const FALLBACK_STATUS_CODES = new Set([404, 408, 425, 429])

const FALLBACK_ERROR_NAMES = new Set([
  'APIConnectionError',
  'APIConnectionTimeoutError',
  'TimeoutError',
])

/** Transport-level failures, including undici's socket errors. */
const FALLBACK_ERROR_CODES = new Set([
  'DEADLINE_EXCEEDED',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'MODEL_NOT_FOUND',
  'RESOURCE_EXHAUSTED',
  'UNAVAILABLE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

function toRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

function property(value: unknown, key: string): unknown {
  return toRecord(value)?.[key]
}

function stringProperty(value: unknown, key: string): string | undefined {
  const found = property(value, key)
  return typeof found === 'string' ? found : undefined
}

function numberProperty(value: unknown, key: string): number | undefined {
  const found = property(value, key)
  return typeof found === 'number' && Number.isFinite(found) ? found : undefined
}

/** The thrown error plus its `cause` chain, without following cycles. */
function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    chain.push(current)
    current = property(current, 'cause')
  }
  return chain
}

/** Model output that must not be retried on another model: the request succeeded. */
function isInvalidModelOutput(error: unknown): boolean {
  const name = stringProperty(error, 'name')
  return (
    name === 'CompletionStructuredOutputError' ||
    name === 'CompletionProviderOutputError' ||
    name === 'AgentStructuredOutputError'
  )
}

function statusOf(error: unknown): number | undefined {
  for (const key of ['status', 'statusCode'] as const) {
    const value = numberProperty(error, key)
    if (value !== undefined && value >= 100 && value <= 599) return value
  }
  const code = numberProperty(error, 'code')
  return code !== undefined && code >= 100 && code <= 599 ? code : undefined
}

/**
 * True only for failures a different model may survive: model unavailable (404 or
 * `model_not_found`), timeout (408), rate limit (429), network errors, and provider
 * 5xx. Auth and permission errors, other 4xx responses, and invalid structured
 * output are final.
 */
export function isFallbackEligible(error: unknown): boolean {
  const chain = errorChain(error)
  if (chain.some(isInvalidModelOutput)) return false

  for (const candidate of chain) {
    // Gateways can report an unknown model as 400 with this code, not only as 404.
    const code = stringProperty(candidate, 'code')?.toUpperCase()
    if (code !== undefined && FALLBACK_ERROR_CODES.has(code)) return true
    const status = statusOf(candidate)
    if (status !== undefined) {
      return FALLBACK_STATUS_CODES.has(status) || (status >= 500 && status <= 599)
    }
  }

  return chain.some((candidate) => {
    const name = stringProperty(candidate, 'name')
    if (name !== undefined && FALLBACK_ERROR_NAMES.has(name)) return true
    const code = stringProperty(candidate, 'code')?.toUpperCase()
    return code !== undefined && FALLBACK_ERROR_CODES.has(code)
  })
}

export type ModelFallbackResult<Value> = {
  readonly value: Value
  /** Id of the model whose output was accepted. */
  readonly modelId: string
}

export type AttemptWithFallbackOptions<Value> = {
  models: readonly FallbackModel[]
  /** Shared across every job in a run; each attempt consumes one request. */
  budget?: ModelRequestBudget
  abortSignal?: AbortSignal
  /** One provider request against one model, including output validation. */
  attempt: (model: CompletionModel, modelId: string) => Promise<Value>
}

/**
 * Run `attempt` against the first model, moving to the next only on a transient
 * failure. Every request is reserved from the shared budget first, so the chain
 * can never exceed the run's limit even when all models fail.
 */
export async function attemptWithFallback<Value>(
  options: AttemptWithFallbackOptions<Value>,
): Promise<ModelFallbackResult<Value>> {
  if (options.models.length === 0) throw new RangeError('At least one model is required')

  let lastError: unknown
  // Read through a function so the abort check is not narrowed away for later iterations.
  const aborted = (): boolean => options.abortSignal?.aborted === true
  for (let index = 0; index < options.models.length; index += 1) {
    const candidate = options.models[index]!
    // A caller deadline or cancel is final: a fallback would be cut off anyway.
    if (aborted()) {
      if (lastError !== undefined) throw lastError
      throw options.abortSignal?.reason ?? new Error('Model request aborted')
    }
    options.budget?.consume()

    try {
      const value = await options.attempt(candidate.model, candidate.modelId)
      return { value, modelId: candidate.modelId }
    } catch (error) {
      lastError = error
      const hasNext = index < options.models.length - 1
      if (!hasNext || aborted() || !isFallbackEligible(error)) {
        throw error
      }
    }
  }
  throw lastError
}