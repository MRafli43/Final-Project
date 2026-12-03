import {
  DEFAULT_JOBSTREET_KEYWORDS,
  SYNC_WAIT_SECS,
  assertSyncCanStart,
  createDefaultSyncDependencies,
  executeSync,
  formatSyncPlan,
  formatSyncReport,
  planSync,
  syncExitCode,
} from '../apps/api/src/services/job-sync.js'

// Deterministic daily job sync: Actor runs, then import, then requirements, then Qdrant.
// Dry run by default; only `--execute` starts Actor runs or writes anything.
const FLAGS = new Set(['--execute'])

/**
 * JobStreet needs one explicit search per keyword. `SYNC_JOBSTREET_KEYWORDS` is a
 * comma-separated override; setting it to nothing is a configuration error, not a
 * request to scrape everything.
 */
function resolveKeywords(): readonly string[] {
  const raw = process.env.SYNC_JOBSTREET_KEYWORDS
  if (raw === undefined) return DEFAULT_JOBSTREET_KEYWORDS
  const keywords = raw
    .split(',')
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0)
  if (keywords.length === 0) {
    throw new Error('SYNC_JOBSTREET_KEYWORDS must list at least one keyword')
  }
  return keywords
}

function parseIntegerEnv(name: string, value: string | undefined, min: number, max: number) {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  const parsed = Number(trimmed)
  if (trimmed.length === 0 || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

/** Optional bounds for the requirement-extraction phase; unset values use the defaults. */
function resolveExtractionOptions() {
  const maxExtractionCalls = parseIntegerEnv(
    'SYNC_MAX_EXTRACTION_CALLS',
    process.env.SYNC_MAX_EXTRACTION_CALLS,
    1,
    1_000,
  )
  const extractionMaxAttempts = parseIntegerEnv(
    'SYNC_EXTRACTION_MAX_ATTEMPTS',
    process.env.SYNC_EXTRACTION_MAX_ATTEMPTS,
    1,
    100,
  )
  const cooldownHours = parseIntegerEnv(
    'SYNC_EXTRACTION_COOLDOWN_HOURS',
    process.env.SYNC_EXTRACTION_COOLDOWN_HOURS,
    0,
    8_760,
  )
  return {
    ...(maxExtractionCalls === undefined ? {} : { maxExtractionCalls }),
    ...(extractionMaxAttempts === undefined ? {} : { extractionMaxAttempts }),
    ...(cooldownHours === undefined ? {} : { extractionCooldownMs: cooldownHours * 3_600_000 }),
  }
}

const SAFE_MESSAGE_PREFIXES = [
  'APIFY_API_TOKEN is required',
  'JobStreet requires at least one',
  'JobStreet keywords must not be blank',
  'Duplicate JobStreet keyword',
  'SYNC_JOBSTREET_KEYWORDS must list',
  'SYNC_MAX_EXTRACTION_CALLS must be',
  'SYNC_EXTRACTION_MAX_ATTEMPTS must be',
  'SYNC_EXTRACTION_COOLDOWN_HOURS must be',
  'itemCap must be',
  'maxChargeUsd must be',
  'maxTotalChargeUsd must be',
  'maxRuns must be',
  'maxExtractionCalls must be',
  'extractionMaxAttempts must be',
  'extractionCooldownMs must be',
]

/** Only our own validation text is printed; anything else gets a fixed line. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    if (SAFE_MESSAGE_PREFIXES.some((prefix) => error.message.startsWith(prefix))) {
      return error.message
    }
  }
  return 'Job sync failed before running. Check APIFY_API_TOKEN and the sync configuration.'
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => !FLAGS.has(arg))
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}. Supported: --execute.`)
    return 1
  }
  const execute = args.includes('--execute')

  const plan = planSync({ jobstreetKeywords: resolveKeywords(), ...resolveExtractionOptions() })
  console.log(formatSyncPlan(plan))
  console.log('')

  try {
    assertSyncCanStart(plan)
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The job sync plan cannot start.')
    return 1
  }

  if (!execute) {
    console.log('Dry run: nothing was started and nothing was written.')
    console.log('To run the sync for real: pnpm sync:jobs -- --execute')
    return 0
  }

  console.log(
    `Starting ${plan.runs.length} Actor runs under a ${plan.absoluteWorstCaseUsd.toFixed(2)} USD ` +
      `aggregate cap (at most ${plan.maxChargeUsd.toFixed(2)} USD per run); ` +
      `each wait is up to ${Math.round(SYNC_WAIT_SECS / 60)} minutes.`,
  )
  const dependencies = await createDefaultSyncDependencies()
  const result = await executeSync(plan, dependencies)
  console.log('')
  console.log(formatSyncReport(result))
  return syncExitCode(result)
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    // Never print error objects: SDK errors can carry request details and credentials.
    console.error(describe(error))
    process.exitCode = 1
  })
