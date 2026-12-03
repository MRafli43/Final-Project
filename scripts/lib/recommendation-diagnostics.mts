import { safeDiagnosticText } from './extraction-diagnostics.mjs'

/** Stages tagged by the recommendation pipeline and the database adapter. */
export const recommendationStages = [
  'retrieval',
  'load-database-jobs',
  'compare-requirements',
  'score-results',
] as const

export type RecommendationStage = (typeof recommendationStages)[number]

/**
 * Allow-listed failure details. Name, message, HTTP status, and Zod issues are
 * copied out individually; headers, vectors, and request/response payloads are
 * never read.
 */
export type SafeRecommendationFailure = {
  /** The tagged stage, or `unknown` when the error carried no stage. */
  stage: RecommendationStage | 'unknown'
  name: string
  message?: string
  status?: number
  issues?: { path: string; message: string }[]
}

const maxChainLength = 5
const maxIssues = 20

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readStage(error: unknown): RecommendationStage | 'unknown' {
  if (!isRecord(error)) return 'unknown'
  const stage = error.stage
  return typeof stage === 'string' && (recommendationStages as readonly string[]).includes(stage)
    ? (stage as RecommendationStage)
    : 'unknown'
}

function readName(error: unknown): string {
  if (typeof error === 'string') return 'Error'
  if (!isRecord(error)) return 'UnknownError'
  const name = error.name
  return typeof name === 'string' && name.length > 0 ? safeDiagnosticText(name) : 'Error'
}

function readStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  for (const key of ['status', 'statusCode']) {
    const value = error[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
      return value
    }
  }
  return undefined
}

function readIssues(error: unknown): SafeRecommendationFailure['issues'] {
  if (!isRecord(error) || !Array.isArray(error.issues)) return undefined
  const issues = error.issues.slice(0, maxIssues).map((issue: unknown) => ({
    path:
      isRecord(issue) && Array.isArray(issue.path)
        ? issue.path
            .map((part: unknown) =>
              typeof part === 'number' ? String(part) : safeDiagnosticText(String(part)),
            )
            .join('.')
        : '(unknown)',
    message:
      isRecord(issue) && typeof issue.message === 'string'
        ? safeDiagnosticText(issue.message)
        : 'Validation failed',
  }))
  return issues.length > 0 ? issues : undefined
}

function readMessage(error: unknown, hasIssues: boolean): string | undefined {
  // Zod's own message serializes issues and may embed the rejected input.
  if (hasIssues) return 'Validation failed; see issues'
  if (typeof error === 'string') return safeDiagnosticText(error)
  if (!isRecord(error)) return 'A non-Error value was thrown; value omitted'
  const message = error.message
  return typeof message === 'string' ? safeDiagnosticText(message) : undefined
}

function safeFailure(error: unknown): SafeRecommendationFailure {
  const issues = readIssues(error)
  const status = readStatus(error)
  const message = readMessage(error, issues !== undefined)
  return {
    stage: readStage(error),
    name: readName(error),
    ...(message === undefined ? {} : { message }),
    ...(status === undefined ? {} : { status }),
    ...(issues === undefined ? {} : { issues }),
  }
}

function nextCause(error: unknown): unknown {
  if (!isRecord(error)) return undefined
  const cause = error.cause
  if (cause !== undefined && cause !== null) return cause
  // AggregateError is the one wrapper the pipeline can add.
  const errors = error.errors
  if (Array.isArray(errors) && errors.length > 0) return errors[0]
  return undefined
}

/** Walk the preserved `cause` chain, bounded and cycle-safe. */
export function recommendationFailureChain(error: unknown): SafeRecommendationFailure[] {
  const failures: SafeRecommendationFailure[] = []
  const seen = new Set<object>()
  let current: unknown = error
  while (current !== undefined && current !== null && failures.length < maxChainLength) {
    if (typeof current === 'object') {
      if (seen.has(current)) break
      seen.add(current)
    }
    failures.push(safeFailure(current))
    current = nextCause(current)
  }
  return failures
}

/** The innermost tagged stage, which is the phase that actually failed. */
export function recommendationFailureStage(
  chain: readonly SafeRecommendationFailure[],
): RecommendationStage | 'unknown' {
  return chain.find((failure) => failure.stage !== 'unknown')?.stage ?? 'unknown'
}
