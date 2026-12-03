import { IngestJobsError, ingestJobs } from '../packages/agents/src/rag/ingest-jobs.js'

// Manual runner: embeds every stored job that has saved requirements and upserts
// it into Qdrant. No filters are passed, so the whole database is covered; stable
// document ids mean a rerun updates existing vectors instead of duplicating them.
// Jobs without saved requirements are skipped by `ingestJobs`, and the collection
// is never deleted or recreated.
async function main() {
  const result = await ingestJobs()
  console.log(`Ingested: ${result.ingested}`)
  console.log(`Skipped: ${result.skipped}`)
  if (result.ingested === 0 && result.skipped === 0) {
    console.log('No stored jobs found. Nothing was embedded.')
  } else if (result.skipped > 0) {
    console.log('Skipped jobs have no saved requirements; run db:extract-requirements first.')
  }
}

const secretEnvNames = [
  'OPENROUTER_API_KEY',
  'MODEL_API_KEY',
  'TAVILY_API_KEY',
  'APIFY_API_TOKEN',
  'QDRANT_API_KEY',
]

/** Remove known secrets and common credential shapes; never echo env values. */
function redact(value: string): string {
  let redacted = value
  for (const name of secretEnvNames) {
    const secret = Reflect.get(process.env, name)?.trim()
    if (secret && secret.length >= 8) redacted = redacted.split(secret).join('[redacted]')
  }
  return redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/api[_-]?key["']?\s*[:=]\s*["']?[^"'\s,}]+/gi, 'api_key=[redacted]')
}

/** Keep one bounded, control-character-free line so raw payloads never leak. */
function safeText(value: unknown, limit = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = redact(value)
    .replace(/[^\P{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return undefined
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

type SafeErrorDetails = {
  name: string
  message?: string
  status?: number
  /** Qdrant puts the actionable text in the response body, not the message. */
  description?: string
  issues?: string[]
}

/** Only path/message pairs from schema validation errors; nothing else is read. */
function safeIssues(error: Record<string, unknown>): string[] | undefined {
  const raw = error.issues
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const issues: string[] = []
  for (const issue of raw.slice(0, 10)) {
    if (!isRecord(issue)) continue
    const message = safeText(issue.message, 200)
    if (message === undefined) continue
    const path = Array.isArray(issue.path) ? issue.path.map(String).join('.') : ''
    issues.push(path === '' ? message : `${path}: ${message}`)
  }
  return issues.length === 0 ? undefined : issues
}

/** Read only `data.status.error`; never the response body or request payload. */
function safeDescription(error: Record<string, unknown>): string | undefined {
  const data = error.data
  if (!isRecord(data)) return undefined
  const status = data.status
  if (typeof status === 'string') return safeText(status, 300)
  if (!isRecord(status)) return undefined
  return safeText(status.error, 300)
}

/**
 * Read only name, message, HTTP status, description, and validation issues.
 * Headers, request/response payloads, vectors, and the raw object are never
 * returned.
 */
function getErrorDetails(thrown: unknown): SafeErrorDetails {
  if (typeof thrown === 'string') return { name: 'Error', message: safeText(thrown) }
  if (!isRecord(thrown)) return { name: 'Error' }

  const status =
    typeof thrown.status === 'number' &&
    Number.isInteger(thrown.status) &&
    thrown.status >= 100 &&
    thrown.status <= 599
      ? thrown.status
      : undefined
  const issues = safeIssues(thrown)
  const message = safeText(thrown.message)
  const description = safeDescription(thrown)

  return {
    name: safeText(thrown.name, 100) ?? 'Error',
    ...(message === undefined ? {} : { message }),
    ...(status === undefined ? {} : { status }),
    ...(description === undefined ? {} : { description }),
    ...(issues === undefined ? {} : { issues }),
  }
}

/** Walk `cause` links, bounded and cycle-safe, so the root failure is visible. */
function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  const seen = new Set<unknown>()
  let current: unknown = isRecord(error) ? error.cause : undefined
  while (current !== undefined && current !== null && chain.length < 4 && !seen.has(current)) {
    seen.add(current)
    chain.push(current)
    current = isRecord(current) ? current.cause : undefined
  }
  return chain
}

function printDetails(details: SafeErrorDetails, indent: string): void {
  console.error(`${indent}name: ${details.name}`)
  if (details.message !== undefined) console.error(`${indent}message: ${details.message}`)
  if (details.status !== undefined) console.error(`${indent}status: ${details.status}`)
  if (details.description !== undefined) {
    console.error(`${indent}description: ${details.description}`)
  }
  if (details.issues !== undefined) {
    console.error(`${indent}issues:`)
    for (const issue of details.issues) console.error(`${indent}  - ${issue}`)
  }
}

main().catch((error: unknown) => {
  const stage = error instanceof IngestJobsError ? error.stage : 'unknown'
  console.error('Job ingestion failed.')
  console.error(`stage: ${stage}`)
  printDetails(getErrorDetails(error), '  ')
  for (const [index, cause] of causeChain(error).entries()) {
    console.error(`caused by (${index + 1}):`)
    printDetails(getErrorDetails(cause), '  ')
  }
  console.error(
    'Check the database, OPENROUTER_API_KEY, and QDRANT_* configuration. Ingestion was not retried.',
  )
  process.exitCode = 1
})
