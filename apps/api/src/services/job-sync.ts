import { ApifyClient, type ActorStartOptions } from 'apify-client'
import {
  ModelRequestBudgetExhaustedError,
  createModelRequestBudget,
  type ExtractedJobRequirement,
  type ExtractJobRequirementsResult,
  type ExtractionAttemptRecord,
  type JobUpsertCounts,
  type JobUpsertInput,
  type JobUpsertOptions,
  type JobWithoutRequirements,
  type ModelRequestBudget,
} from '@kerja-woy/agents'
import { MIN_SDK_VERSION, isChargeCapSupported, readInstalledSdkVersion } from './apify-backfill.js'
import { fetchGlintsDataset } from './fetch-glints-dataset.js'
import { fetchJobstreetMemo23Dataset } from './fetch-jobstreet-memo23-dataset.js'
import { fetchKalibrrDataset } from './fetch-kalibrr-dataset.js'
import { fetchLinkedInDataset } from './fetch-linkedin-dataset.js'
import { toJobUpsertInput } from './kalibrr-job.js'

/** Deterministic source order: the plan and the report never depend on discovery order. */
export const SYNC_SOURCES = ['jobstreet', 'glints', 'kalibrr', 'linkedin'] as const
export type SyncSource = (typeof SYNC_SOURCES)[number]

/** One run per source input, except JobStreet, which needs one run per configured keyword. */
export const SYNC_ITEM_CAP = 50
/** Ceiling for a single run before the total budget is shared out across runs. */
export const SYNC_MAX_CHARGE_USD = 0.1
export const SYNC_MAX_RUNS = 12
/** Hard aggregate ceiling: the sum of every allocated per-run cap never exceeds this. */
export const SYNC_MAX_TOTAL_CHARGE_USD = 0.6
export const SYNC_WAIT_SECS = 900

/** Model calls are billed outside the Apify budget, so they need their own bound. */
export const SYNC_MAX_EXTRACTION_CALLS = 10
/** Unsuccessful extractions are retried at most this many times, then abandoned. */
export const EXTRACTION_MAX_ATTEMPTS = 3
/** One week between retries: a daily run does not re-bill a stuck job every day. */
export const EXTRACTION_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Bounds for requirement extraction. `maxCalls` is a per-sync limit; the retry policy
 * keeps a job that returned nothing or failed from being re-billed on every run.
 */
export type ExtractionPolicy = {
  maxCalls: number
  maxAttempts: number
  cooldownMs: number
}

export const DEFAULT_EXTRACTION_POLICY: ExtractionPolicy = {
  maxCalls: SYNC_MAX_EXTRACTION_CALLS,
  maxAttempts: EXTRACTION_MAX_ATTEMPTS,
  cooldownMs: EXTRACTION_COOLDOWN_MS,
}

/**
 * The memo23 Actor replaces the retired SEEK-API JobStreet Actor. Its input schema
 * rejects unknown keys, so only documented fields may be sent.
 */
export const JOBSTREET_ACTOR_ID = 'f7ggUvGaOrrUuPkZQ'

export const SYNC_ACTORS = {
  jobstreet: JOBSTREET_ACTOR_ID,
  glints: 'pfoftad135kh0kVwI',
  kalibrr: 'eteOz2VgSwAOpWCdQ',
  linkedin: 'RIGGeqD6RqKmlVoQU',
} as const satisfies Record<SyncSource, string>

/**
 * JobStreet has no documented "all jobs" input: `keyword` is a single search term
 * that defaults to `developer`. Each entry is therefore an explicit search, and an
 * empty keyword is rejected rather than treated as a wildcard.
 */
export const DEFAULT_JOBSTREET_KEYWORDS: readonly string[] = [
  'software engineer',
  'data analyst',
  'accounting',
  'sales',
  'marketing',
]

/** Stored values are never cleared by a source that cannot supply them (see decision 0050). */
export const SYNC_UPSERT_OPTIONS: JobUpsertOptions = { preserveExistingValues: true }

/**
 * Worst case per run on the least favourable (FREE) price tier observed on
 * 2026-11-30, including the one-time Actor start event.
 */
const ESTIMATORS: Record<SyncSource, (items: number) => number> = {
  // memo23: $0.0005 start + $0.00099 per dataset item.
  jobstreet: (items) => 0.0005 + items * 0.00099,
  // Glints: $0.0005 start + $0.0009 per item.
  glints: (items) => 0.0005 + items * 0.0009,
  // Kalibrr: $0.00005 start + $0.0014 per item.
  kalibrr: (items) => 0.00005 + items * 0.0014,
  // LinkedIn: $0.001 start + $0.0004 per item.
  linkedin: (items) => 0.001 + items * 0.0004,
}

export type SyncRunPlan = {
  source: SyncSource
  /** Configuration label such as `jobstreet:software engineer`. Never job data. */
  label: string
  actorId: string
  input: Record<string, unknown>
  itemCap: number
  maxChargeUsd: number
  estimatedMaxCostUsd: number
}

export type SyncPlan = {
  runs: SyncRunPlan[]
  itemCap: number
  /** Configured ceiling for a single run, before the total budget is shared out. */
  maxChargeUsd: number
  maxTotalChargeUsd: number
  maxRuns: number
  totalEstimatedMaxCostUsd: number
  /**
   * Exact sum of the allocated per-run caps. Never above `maxTotalChargeUsd`, so the
   * aggregate charge cannot exceed the budget even if every run is billed its cap.
   */
  absoluteWorstCaseUsd: number
  /** Run labels whose worst-case estimate exceeds their own allocated cap. */
  overBudget: string[]
  jobstreetKeywords: readonly string[]
  extraction: ExtractionPolicy
  chargeCap: {
    supported: boolean
    sdkVersion: string | null
    requiredSdkVersion: string
  }
}

export type SyncPlanOptions = {
  itemCap?: number
  maxChargeUsd?: number
  maxTotalChargeUsd?: number
  maxRuns?: number
  jobstreetKeywords?: readonly string[]
  maxExtractionCalls?: number
  extractionMaxAttempts?: number
  extractionCooldownMs?: number
}

function positiveInteger(value: number, name: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer between 1 and ${max}`)
  }
  return value
}

function nonNegativeInteger(value: number, name: string, max: number): number {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer between 0 and ${max}`)
  }
  return value
}

function positiveUsd(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive USD amount`)
  }
  return value
}

/** USD to integer micro-dollars, so budget arithmetic cannot drift in floating point. */
const MICRO_USD = 1_000_000
const BUDGET_EPSILON_USD = 1e-9

function toMicroUsd(value: number): number {
  return Math.round(value * MICRO_USD)
}

/**
 * Share the total budget across the planned runs. Each run gets at most the
 * configured per-run ceiling and at most an even share of what is left, so the sum
 * of every cap is always <= the total budget by construction.
 */
function allocateChargeCaps(runs: SyncRunPlan[], perRunCeilingUsd: number, totalUsd: number): void {
  const perRunMicro = toMicroUsd(perRunCeilingUsd)
  let remainingMicro = toMicroUsd(totalUsd)
  runs.forEach((run, index) => {
    const runsLeft = runs.length - index
    const allocatedMicro = Math.min(perRunMicro, Math.floor(remainingMicro / runsLeft))
    run.maxChargeUsd = allocatedMicro / MICRO_USD
    remainingMicro -= allocatedMicro
  })
}

/** Trim, reject blanks, and reject duplicates case-insensitively. */
function normalizeKeywords(values: readonly string[]): string[] {
  if (values.length === 0) {
    throw new Error(
      'JobStreet requires at least one configured keyword; an empty keyword is not a valid "all jobs" search',
    )
  }
  const keywords: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const keyword = value.trim()
    if (keyword.length === 0) {
      throw new Error(
        'JobStreet keywords must not be blank; an empty keyword is not an "all jobs" search',
      )
    }
    const key = keyword.toLowerCase()
    if (seen.has(key)) throw new Error(`Duplicate JobStreet keyword: ${keyword}`)
    seen.add(key)
    keywords.push(keyword)
  }
  return keywords
}

function jobstreetInput(keyword: string, itemCap: number): Record<string, unknown> {
  return {
    country: 'id',
    keyword,
    location: '',
    posted_date: 'anytime',
    results_wanted: itemCap,
    proxyConfiguration: { useApifyProxy: false },
  }
}

function makeRun(
  source: SyncSource,
  label: string,
  input: Record<string, unknown>,
  itemCap: number,
  maxChargeUsd: number,
): SyncRunPlan {
  return {
    source,
    label,
    actorId: SYNC_ACTORS[source],
    input,
    itemCap,
    maxChargeUsd,
    estimatedMaxCostUsd: ESTIMATORS[source](itemCap),
  }
}

/** Pure and synchronous: a dry run must work with no credentials and no network. */
export function planSync(options: SyncPlanOptions = {}): SyncPlan {
  const itemCap = positiveInteger(options.itemCap ?? SYNC_ITEM_CAP, 'itemCap', 500)
  const maxChargeUsd = positiveUsd(options.maxChargeUsd ?? SYNC_MAX_CHARGE_USD, 'maxChargeUsd')
  const maxTotalChargeUsd = positiveUsd(
    options.maxTotalChargeUsd ?? SYNC_MAX_TOTAL_CHARGE_USD,
    'maxTotalChargeUsd',
  )
  const maxRuns = positiveInteger(options.maxRuns ?? SYNC_MAX_RUNS, 'maxRuns', 100)
  const jobstreetKeywords = normalizeKeywords(
    options.jobstreetKeywords ?? DEFAULT_JOBSTREET_KEYWORDS,
  )
  const extraction: ExtractionPolicy = {
    maxCalls: positiveInteger(
      options.maxExtractionCalls ?? DEFAULT_EXTRACTION_POLICY.maxCalls,
      'maxExtractionCalls',
      1_000,
    ),
    maxAttempts: positiveInteger(
      options.extractionMaxAttempts ?? DEFAULT_EXTRACTION_POLICY.maxAttempts,
      'extractionMaxAttempts',
      100,
    ),
    cooldownMs: nonNegativeInteger(
      options.extractionCooldownMs ?? DEFAULT_EXTRACTION_POLICY.cooldownMs,
      'extractionCooldownMs',
      365 * 24 * 60 * 60 * 1000,
    ),
  }

  const runs: SyncRunPlan[] = []
  for (const keyword of jobstreetKeywords) {
    runs.push(
      makeRun(
        'jobstreet',
        `jobstreet:${keyword}`,
        jobstreetInput(keyword, itemCap),
        itemCap,
        maxChargeUsd,
      ),
    )
  }
  runs.push(
    makeRun(
      'glints',
      'glints',
      {
        country: 'ID',
        query: '',
        maxResults: itemCap,
        includeDetails: true,
        compact: false,
        excludeEmptyFields: false,
      },
      itemCap,
      maxChargeUsd,
    ),
  )
  runs.push(
    makeRun(
      'kalibrr',
      'kalibrr',
      { country: 'Indonesia', searchQuery: '', maxResults: itemCap, enrichDetail: true },
      itemCap,
      maxChargeUsd,
    ),
  )
  runs.push(
    makeRun(
      'linkedin',
      'linkedin',
      { keywords: '', location: 'Indonesia', limit: itemCap, urlPath: '/jobs/search' },
      itemCap,
      maxChargeUsd,
    ),
  )

  allocateChargeCaps(runs, maxChargeUsd, maxTotalChargeUsd)

  const sdkVersion = readInstalledSdkVersion()
  return {
    runs,
    itemCap,
    maxChargeUsd,
    maxTotalChargeUsd,
    maxRuns,
    totalEstimatedMaxCostUsd: runs.reduce((total, run) => total + run.estimatedMaxCostUsd, 0),
    absoluteWorstCaseUsd: runs.reduce((total, run) => total + run.maxChargeUsd, 0),
    overBudget: runs
      .filter((run) => run.estimatedMaxCostUsd > run.maxChargeUsd + BUDGET_EPSILON_USD)
      .map((run) => run.label),
    jobstreetKeywords,
    extraction,
    chargeCap: {
      supported: isChargeCapSupported(sdkVersion),
      sdkVersion,
      requiredSdkVersion: MIN_SDK_VERSION,
    },
  }
}

/** Fail closed before any network call: no enforceable cap, no run. */
export function assertSyncCanStart(plan: SyncPlan): void {
  if (!plan.chargeCap.supported) {
    throw new Error(
      `apify-client ${plan.chargeCap.sdkVersion ?? '(version unknown)'} cannot apply maxTotalChargeUsd; ` +
        `refusing to start job sync runs without a per-run charge cap ` +
        `(needs >= ${plan.chargeCap.requiredSdkVersion})`,
    )
  }
  if (plan.runs.length > plan.maxRuns) {
    throw new Error(
      `job sync plans ${plan.runs.length} Actor runs, above the ${plan.maxRuns}-run limit; ` +
        'reduce the configured JobStreet keywords',
    )
  }
  // The aggregate guarantee is structural, but a hand-built plan must not bypass it.
  if (plan.absoluteWorstCaseUsd > plan.maxTotalChargeUsd + BUDGET_EPSILON_USD) {
    throw new Error(
      `allocated per-run caps total $${plan.absoluteWorstCaseUsd.toFixed(4)}, above the ` +
        `$${plan.maxTotalChargeUsd} aggregate budget; refusing to start`,
    )
  }
  if (plan.totalEstimatedMaxCostUsd > plan.maxTotalChargeUsd + BUDGET_EPSILON_USD) {
    throw new Error(
      `estimated total $${plan.totalEstimatedMaxCostUsd.toFixed(4)} exceeds the ` +
        `$${plan.maxTotalChargeUsd} sync budget; reduce the item cap or the number of runs`,
    )
  }
  if (plan.overBudget.length > 0) {
    const detail = plan.runs
      .filter((run) => run.estimatedMaxCostUsd > run.maxChargeUsd + BUDGET_EPSILON_USD)
      .map(
        (run) =>
          `${run.label} (est $${run.estimatedMaxCostUsd.toFixed(4)} > cap $${run.maxChargeUsd.toFixed(4)})`,
      )
      .join(', ')
    throw new Error(
      `estimated cost exceeds the allocated per-run charge cap for: ${detail}; ` +
        'reduce the item cap or the number of runs',
    )
  }
  if (plan.runs.some((run) => run.maxChargeUsd <= 0)) {
    throw new Error('every run needs a positive allocated charge cap; increase the sync budget')
  }
}

/** The exact options sent with every `actor.start`; exported so tests can assert them. */
export function actorRunOptions(run: SyncRunPlan): ActorStartOptions {
  return { maxTotalChargeUsd: run.maxChargeUsd, maxItems: run.itemCap }
}

export type SyncStartedRun = { id: string; datasetId: string; status: string }
export type SyncFinishedRun = {
  id: string
  datasetId: string
  status: string
  usageTotalUsd: number | null
}

export type SyncDatasetRead = {
  /**
   * Dataset metadata count. Apify updates this asynchronously, so it can be `0`
   * (or absent, mapped to `0`) right after a run finishes while `listItems()`
   * already returns rows. Never use it as the only source of truth.
   */
  itemCount: number
  jobs: readonly JobUpsertInput[]
  rejectedItems: readonly { index: number; reasons: readonly string[] }[]
}

export type SyncDependencies = {
  startRun: (run: SyncRunPlan) => Promise<SyncStartedRun>
  waitForRun: (runId: string) => Promise<SyncFinishedRun>
  readDataset: (source: SyncSource, datasetId: string, limit: number) => Promise<SyncDatasetRead>
  upsert: (jobs: readonly JobUpsertInput[], options: JobUpsertOptions) => JobUpsertCounts
  listPending: () => readonly JobWithoutRequirements[]
  listAttempts: () => readonly ExtractionAttemptRecord[]
  /**
   * One job extraction. The shared budget is consumed by every provider request,
   * including each fallback, so callers must pass the same instance for the run.
   */
  extract: (
    job: JobWithoutRequirements,
    requestBudget: ModelRequestBudget,
  ) => Promise<ExtractJobRequirementsResult>
  save: (jobId: string, requirements: readonly ExtractedJobRequirement[]) => number
  /** Persist an unsuccessful attempt, or clear the record after a success. */
  recordAttempt: (
    jobId: string,
    outcome: 'empty' | 'failed' | 'saved',
    policy: ExtractionPolicy,
  ) => void
  ingest: () => Promise<{ ingested: number; skipped: number }>
  /** Injectable clock so cooldown behaviour is deterministic in tests. */
  now?: () => number
}

export type SyncRunResult = {
  source: SyncSource
  label: string
  runId: string | null
  datasetId: string | null
  status: string | null
  /** Items the dataset holds, from metadata or the read, whichever is larger. */
  stored: number | null
  /** Items actually read this attempt, always `accepted + rejected`. */
  read: number
  accepted: number
  rejected: number
  /** Valid items were imported even though the Actor run did not succeed. */
  partial: boolean
  spendUsd: number | null
  failure: string | null
}

export type SyncSourceResult = {
  source: SyncSource
  runs: SyncRunResult[]
  inserted: number
  updated: number
  rejected: number
  /** True when nothing could be imported or the upsert failed. */
  failed: boolean
  /** True when some items were imported but at least one run still failed. */
  partial: boolean
}

export type SyncRequirementModelUse = {
  source: string
  sourceId: string
  /** Model that produced the accepted output. Never a prompt or payload. */
  modelId: string
  outcome: 'saved' | 'empty' | 'save-failed'
  /** Requirements persisted for this job; `0` when the model returned none. */
  saved: number
}

export type SyncRequirementResult = {
  /** Jobs without requirements, before the retry policy and call limit are applied. */
  pending: number
  /** Jobs attempted this run, including ones whose primary model failed. */
  attempted: number
  /** Provider requests made this run, including fallbacks; never above the limit. */
  requests: number
  saved: number
  empty: number
  failed: number
  /** Skipped because the job already used its attempt budget. */
  skippedExhausted: number
  /** Skipped because the cooldown after the last attempt has not elapsed. */
  skippedCoolingDown: number
  /** Eligible jobs left for a later run because the model-call limit was reached. */
  deferred: number
  /** One entry per job whose extraction produced output, in attempt order. */
  modelUses: SyncRequirementModelUse[]
}

export type SyncResult = {
  sources: SyncSourceResult[]
  requirements: SyncRequirementResult | null
  ingestion: { ingested: number; skipped: number } | null
  failures: string[]
  totalSpendUsd: number
  /** The Apify account blocked further runs; later starts were skipped. */
  usageLimitReached: boolean
  ok: boolean
}

/** Only these messages are safe to print: they are fixed strings from our own extractor. */
const SAFE_EXTRACTION_MESSAGES = new Set([
  'Job requirement extraction timed out; no results returned',
  'Job requirement extraction cancelled; no results returned',
  'Job requirement extraction invalid model output: malformed requirements, unsupported quotes, or conflicting duplicates; no results returned',
  'Job requirement extraction model request failed; no results returned',
])

function extractionReason(error: unknown): string {
  if (error instanceof Error && SAFE_EXTRACTION_MESSAGES.has(error.message)) return error.message
  return 'Job requirement extraction failed with an unrecognised error; no results returned'
}

/** Apify statuses are short enum strings; anything else is replaced rather than echoed. */
function safeStatus(status: string): string {
  return /^[A-Z-]{1,20}$/.test(status) ? status : 'UNKNOWN'
}

/** The only failure text the sync prints when the Apify account is blocked. */
export const APIFY_USAGE_LIMIT_FAILURE = 'Apify usage limit reached'

/**
 * Explicit platform types and message wording for account usage limits and
 * suspensions. A rate limit, a generic 403, a scraping error, or a dataset
 * validation failure must never match these.
 */
const APIFY_USAGE_LIMIT_MESSAGE =
  /usage[\s-]limit|service (?:is )?suspended|account (?:is |has been )?suspended/i

type ApifyErrorShape = {
  statusCode?: unknown
  status?: unknown
  type?: unknown
  message?: unknown
  data?: { error?: { type?: unknown; message?: unknown } }
}

/**
 * True only for explicit Apify account usage-limit or service-suspended errors.
 * Callers stop starting Actor runs when this matches; unrecognised failures keep
 * their normal per-run treatment.
 */
export function isApifyUsageLimitError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const shape = error as ApifyErrorShape
  const statusCode =
    typeof shape.statusCode === 'number'
      ? shape.statusCode
      : typeof shape.status === 'number'
        ? shape.status
        : null
  const type =
    typeof shape.type === 'string'
      ? shape.type
      : typeof shape.data?.error?.type === 'string'
        ? shape.data.error.type
        : ''
  const message =
    typeof shape.message === 'string'
      ? shape.message
      : typeof shape.data?.error?.message === 'string'
        ? shape.data.error.message
        : ''
  // An explicit API error type is authoritative regardless of status.
  const normalizedType = type.toLowerCase().replace(/[^a-z]/g, '')
  if (/usagelimit|accountsuspended|servicesuspended/.test(normalizedType)) return true
  // Wording alone is only trusted on the statuses Apify uses for account blocks
  // (or when the error carries no status at all).
  if (statusCode !== null && statusCode !== 402 && statusCode !== 403) return false
  return APIFY_USAGE_LIMIT_MESSAGE.test(type) || APIFY_USAGE_LIMIT_MESSAGE.test(message)
}

/** Model ids come from configuration; an unexpected value is replaced, never echoed. */
function safeModelId(modelId: string): string {
  return /^[A-Za-z0-9._:/-]{1,100}$/.test(modelId) ? modelId : 'UNKNOWN'
}

/** First copy wins so repeated listings across keyword runs upsert once. */
function dedupeByIdentity(jobs: readonly JobUpsertInput[]): JobUpsertInput[] {
  const unique = new Map<string, JobUpsertInput>()
  for (const job of jobs) {
    const key = `${job.source}:${job.sourceId}`
    if (!unique.has(key)) unique.set(key, job)
  }
  return [...unique.values()]
}

export type ExtractionBatchPlan = {
  /** Jobs selected for this run, in stable pending order; a fallback may add requests. */
  candidates: JobWithoutRequirements[]
  /** Jobs that already used their attempt budget and are never retried automatically. */
  exhausted: number
  /** Jobs whose retry cooldown has not elapsed yet. */
  coolingDown: number
  /** Eligible jobs left for a later run because the model-call limit was reached. */
  deferred: number
}

/**
 * Select at most `policy.maxCalls` eligible jobs. A job is ineligible when it has no
 * attempt record, is inside its cooldown window, or has spent its attempt budget.
 * Ordering comes from `listJobsWithoutRequirements`, so selection is deterministic.
 * The selected count is an upper bound: the shared request budget is the hard
 * ceiling because a fallback chain can spend more than one request on a job.
 */
export function planExtractionBatch(
  pending: readonly JobWithoutRequirements[],
  attempts: readonly ExtractionAttemptRecord[],
  policy: ExtractionPolicy,
  now: number = Date.now(),
): ExtractionBatchPlan {
  if (!Number.isInteger(policy.maxCalls) || policy.maxCalls < 1) {
    throw new RangeError('maxCalls must be a positive integer')
  }

  const byJob = new Map(attempts.map((record) => [record.jobId, record]))
  const eligible: JobWithoutRequirements[] = []
  let exhausted = 0
  let coolingDown = 0

  for (const job of pending) {
    const record = byJob.get(job.id)
    if (record !== undefined) {
      if (record.attempts >= policy.maxAttempts) {
        exhausted += 1
        continue
      }
      if (record.nextAttemptAt !== null) {
        const nextAttemptAt = Date.parse(record.nextAttemptAt)
        // An unreadable timestamp must not strand a job forever; treat it as due.
        if (Number.isFinite(nextAttemptAt) && nextAttemptAt > now) {
          coolingDown += 1
          continue
        }
      }
    }
    eligible.push(job)
  }

  return {
    candidates: eligible.slice(0, policy.maxCalls),
    exhausted,
    coolingDown,
    deferred: Math.max(0, eligible.length - policy.maxCalls),
  }
}

/**
 * Start every planned run, wait for it, read the dataset it produced, and import
 * per source. A failed run or an empty dataset is reported and never treated as a
 * successful scrape, but valid partial items from a failed run are still imported.
 * Requirements and Qdrant are only touched when at least one source imported jobs,
 * including a partial import.
 */
export async function executeSync(plan: SyncPlan, deps: SyncDependencies): Promise<SyncResult> {
  const failures: string[] = []
  const sources: SyncSourceResult[] = []
  const budgetMicro = toMicroUsd(plan.maxTotalChargeUsd)
  // Reservation counts a run's full cap as committed before it starts, so an
  // unreported or over-cap charge cannot silently make room for another run.
  let reservedMicro = 0
  let actualSpentMicro = 0
  const consumedMicro = () => Math.max(reservedMicro, actualSpentMicro)
  // Once the Apify account reports a usage limit or suspension, no further
  // Actor run may start in this sync. Already-produced datasets are still read.
  let usageLimitReached = false

  for (const source of SYNC_SOURCES) {
    if (usageLimitReached) break
    const plannedRuns = plan.runs.filter((run) => run.source === source)
    if (plannedRuns.length === 0) continue

    const sourceResult: SyncSourceResult = {
      source,
      runs: [],
      inserted: 0,
      updated: 0,
      rejected: 0,
      failed: false,
      partial: false,
    }
    const collected: JobUpsertInput[] = []
    let upsertFailed = false

    for (const run of plannedRuns) {
      const result: SyncRunResult = {
        source,
        label: run.label,
        runId: null,
        datasetId: null,
        status: null,
        stored: null,
        read: 0,
        accepted: 0,
        rejected: 0,
        partial: false,
        spendUsd: null,
        failure: null,
      }

      const runCapMicro = toMicroUsd(run.maxChargeUsd)
      if (runCapMicro > budgetMicro - consumedMicro()) {
        result.failure =
          `remaining sync budget cannot cover the run's $${run.maxChargeUsd.toFixed(4)} cap; ` +
          'run not started'
        failures.push(`${run.label}: ${result.failure}`)
        sourceResult.runs.push(result)
        continue
      }
      reservedMicro += runCapMicro

      // Start, then poll. A usage-limit error at either step stops every later
      // start; the dataset from an already-started run is still read below.
      let statusFailure: string | null = null
      let polled = false
      let usageLimitDuringPoll = false
      try {
        const started = await deps.startRun(run)
        result.runId = started.id
        result.datasetId = started.datasetId
        const finished = await deps.waitForRun(started.id)
        polled = true
        result.status = finished.status
        result.spendUsd = finished.usageTotalUsd
        if (finished.datasetId) result.datasetId = finished.datasetId
        statusFailure =
          finished.status === 'SUCCEEDED'
            ? null
            : `Actor run ended with status ${safeStatus(finished.status)}`
      } catch (error) {
        // SDK and database errors can embed credentials and payloads; print neither.
        if (isApifyUsageLimitError(error)) {
          usageLimitReached = true
          statusFailure = APIFY_USAGE_LIMIT_FAILURE
          result.failure = APIFY_USAGE_LIMIT_FAILURE
          // A start error has no dataset yet; a poll error may still have one.
          usageLimitDuringPoll = result.datasetId !== null && result.datasetId.length > 0
        } else {
          result.failure = 'Actor run or dataset read failed'
        }
      }

      // A failed run can still hold valid partial output, so read its dataset when
      // the poll completed or a usage limit interrupted it. Other polling errors
      // keep their previous no-read behaviour.
      if (
        (polled || usageLimitDuringPoll) &&
        result.datasetId !== null &&
        result.datasetId.length > 0
      ) {
        try {
          const read = await deps.readDataset(source, result.datasetId, run.itemCap)
          // The read is authoritative: dataset metadata can lag or omit
          // `itemCount` right after a run finishes, while `listItems()` already
          // returns rows. A batch that was actually read is never discarded.
          const readCount = read.jobs.length + read.rejectedItems.length
          result.stored = Math.max(read.itemCount, readCount)
          result.read = readCount
          result.rejected = read.rejectedItems.length
          result.accepted = read.jobs.length
          if (readCount === 0) {
            // Nothing readable: keep the plain status/zero-item failure, no import.
            result.failure =
              statusFailure ??
              (read.itemCount > 0
                ? `Actor run reported ${read.itemCount} item(s) but none could be read`
                : 'Actor run returned 0 dataset items')
          } else if (read.jobs.length === 0) {
            const validationFailure = `Actor run produced ${readCount} item(s) but none passed validation`
            result.failure =
              statusFailure === null ? validationFailure : `${statusFailure}; ${validationFailure}`
          } else {
            collected.push(...read.jobs)
            if (statusFailure !== null) {
              // Partial import: the items are kept, but the run is not a success.
              result.partial = true
              result.failure =
                `${statusFailure}; imported ${read.jobs.length} valid item(s) ` +
                'from the partial dataset'
            }
          }
        } catch (error) {
          if (isApifyUsageLimitError(error)) {
            usageLimitReached = true
            statusFailure = APIFY_USAGE_LIMIT_FAILURE
          }
          result.failure =
            statusFailure === null
              ? 'Actor run or dataset read failed'
              : `${statusFailure}; dataset read failed`
        }
      } else if (result.failure === null) {
        // No dataset at all: the pre-0055 failure behaviour is unchanged.
        result.failure = statusFailure ?? 'Actor run reported no dataset'
      }

      if (result.spendUsd !== null) actualSpentMicro += toMicroUsd(result.spendUsd)
      if (result.failure !== null) failures.push(`${run.label}: ${result.failure}`)
      sourceResult.runs.push(result)
      if (usageLimitReached) break
    }

    if (collected.length > 0) {
      try {
        const counts = deps.upsert(dedupeByIdentity(collected), SYNC_UPSERT_OPTIONS)
        sourceResult.inserted = counts.inserted
        sourceResult.updated = counts.updated
      } catch {
        upsertFailed = true
        failures.push(`${source}: database upsert failed; nothing was saved for this source`)
      }
    }

    sourceResult.rejected = sourceResult.runs.reduce((total, run) => total + run.rejected, 0)
    const importedAny = collected.length > 0 && !upsertFailed
    const everyRunFailed = sourceResult.runs.every((run) => run.failure !== null)
    // Imported rows survive a failed run, so the source is partial, not failed.
    sourceResult.failed = upsertFailed || (everyRunFailed && !importedAny)
    sourceResult.partial = importedAny && sourceResult.runs.some((run) => run.failure !== null)
    if (sourceResult.failed && !upsertFailed) {
      failures.push(`${source}: every Actor run failed or returned no items; nothing was imported`)
    }
    sources.push(sourceResult)
    if (usageLimitReached) break
  }

  // Partial sources imported jobs, so extraction and ingestion still run for them.
  const anySourceImported = sources.some((source) => !source.failed)
  let requirements: SyncRequirementResult | null = null
  let ingestion: { ingested: number; skipped: number } | null = null

  if (anySourceImported) {
    const now = deps.now?.() ?? Date.now()
    const pending = (() => {
      try {
        return deps.listPending()
      } catch {
        failures.push('could not list jobs that still need requirements')
        return [] as readonly JobWithoutRequirements[]
      }
    })()

    let attempts: readonly ExtractionAttemptRecord[] | null = []
    try {
      attempts = deps.listAttempts()
    } catch {
      // Without history the retry policy cannot be enforced, so spend nothing.
      attempts = null
      failures.push('could not read extraction attempt history; extraction skipped')
    }

    const batch =
      attempts === null
        ? { candidates: [], exhausted: 0, coolingDown: 0, deferred: 0 }
        : planExtractionBatch(pending, attempts, plan.extraction, now)

    requirements = {
      pending: pending.length,
      attempted: 0,
      requests: 0,
      saved: 0,
      empty: 0,
      failed: 0,
      skippedExhausted: batch.exhausted,
      skippedCoolingDown: batch.coolingDown,
      deferred: batch.deferred,
      modelUses: [],
    }

    // One budget for the whole run: every request counts, including fallbacks.
    const requestBudget = createModelRequestBudget(plan.extraction.maxCalls)

    const recordAttempt = (
      job: JobWithoutRequirements,
      outcome: 'empty' | 'failed' | 'saved',
    ): void => {
      try {
        deps.recordAttempt(job.id, outcome, plan.extraction)
      } catch {
        failures.push(
          `requirements ${job.source}:${job.sourceId}: could not record the extraction attempt`,
        )
      }
    }

    for (const [index, job] of batch.candidates.entries()) {
      let extracted: ExtractJobRequirementsResult
      try {
        extracted = await deps.extract(job, requestBudget)
      } catch (error) {
        // The budget ran out before this job's first request: nothing was spent on
        // it, so it and every later candidate stay eligible for a future run.
        if (error instanceof ModelRequestBudgetExhaustedError) {
          requirements.deferred += batch.candidates.length - index
          break
        }
        requirements.attempted += 1
        requirements.failed += 1
        recordAttempt(job, 'failed')
        failures.push(`requirements ${job.source}:${job.sourceId}: ${extractionReason(error)}`)
        continue
      }

      requirements.attempted += 1
      if (extracted.requirements.length === 0) {
        // Persisting an empty set would erase nothing but rewrite the job; skip it.
        requirements.empty += 1
        recordAttempt(job, 'empty')
        requirements.modelUses.push({
          source: job.source,
          sourceId: job.sourceId,
          modelId: extracted.modelId,
          outcome: 'empty',
          saved: 0,
        })
        continue
      }

      try {
        deps.save(job.id, extracted.requirements)
      } catch {
        // The extraction succeeded; only the local write failed. Do not consume a
        // retry slot, so the job is attempted again with a clean state.
        requirements.failed += 1
        failures.push(
          `requirements ${job.source}:${job.sourceId}: could not save extracted requirements`,
        )
        requirements.modelUses.push({
          source: job.source,
          sourceId: job.sourceId,
          modelId: extracted.modelId,
          outcome: 'save-failed',
          saved: 0,
        })
        continue
      }
      requirements.saved += 1
      recordAttempt(job, 'saved')
      requirements.modelUses.push({
        source: job.source,
        sourceId: job.sourceId,
        modelId: extracted.modelId,
        outcome: 'saved',
        saved: extracted.requirements.length,
      })
    }
    requirements.requests = requestBudget.used

    try {
      ingestion = await deps.ingest()
    } catch {
      failures.push('Qdrant ingestion failed; existing vectors were left in place')
    }
  }

  const totalSpendUsd = sources.reduce(
    (total, source) => total + source.runs.reduce((sum, run) => sum + (run.spendUsd ?? 0), 0),
    0,
  )

  return {
    sources,
    requirements,
    ingestion,
    failures,
    totalSpendUsd,
    usageLimitReached,
    ok: failures.length === 0,
  }
}

/**
 * The Apify half of the dependencies, isolated so tests can drive a mocked client
 * and assert the charge cap and item cap applied to every run.
 */
export function createApifySyncDependencies(
  client: ApifyClient,
): Pick<SyncDependencies, 'startRun' | 'waitForRun' | 'readDataset'> {
  return {
    startRun: async (run) => {
      const started = await client.actor(run.actorId).start(run.input, actorRunOptions(run))
      return { id: started.id, datasetId: started.defaultDatasetId, status: started.status }
    },
    waitForRun: async (runId) => {
      const finished = await client.run(runId).waitForFinish({ waitSecs: SYNC_WAIT_SECS })
      return {
        id: finished.id,
        datasetId: finished.defaultDatasetId,
        status: finished.status,
        usageTotalUsd: finished.usageTotalUsd ?? null,
      }
    },
    readDataset: async (source, datasetId, limit) => {
      // Metadata first: a run that wrote nothing must not look like a successful read.
      const info = await client.dataset(datasetId).get()
      const itemCount = typeof info?.itemCount === 'number' ? info.itemCount : 0
      switch (source) {
        case 'jobstreet': {
          const result = await fetchJobstreetMemo23Dataset(datasetId, limit)
          return { itemCount, jobs: result.jobs, rejectedItems: result.rejectedItems }
        }
        case 'glints': {
          const result = await fetchGlintsDataset(datasetId, limit)
          return { itemCount, jobs: result.jobs, rejectedItems: result.rejectedItems }
        }
        case 'kalibrr': {
          const result = await fetchKalibrrDataset(datasetId, limit)
          return {
            itemCount,
            jobs: result.jobs.map(toJobUpsertInput),
            rejectedItems: result.rejectedItems,
          }
        }
        case 'linkedin': {
          const result = await fetchLinkedInDataset(datasetId, limit)
          return { itemCount, jobs: result.jobs, rejectedItems: result.rejectedItems }
        }
      }
    },
  }
}

/** Wire the real Apify client and agents package; only called by the `--execute` path. */
export async function createDefaultSyncDependencies(): Promise<SyncDependencies> {
  const token = process.env.APIFY_API_TOKEN?.trim()
  if (!token) throw new Error('APIFY_API_TOKEN is required to run the job sync')
  const client = new ApifyClient({ token })
  const agents = await import('@kerja-woy/agents')
  // Build the ordered chain once; each extraction still receives the run's budget.
  const models = agents.createFallbackModels()
  return {
    ...createApifySyncDependencies(client),
    upsert: (jobs, options) => agents.upsertJobs(jobs, undefined, options),
    listPending: () => agents.listJobsWithoutRequirements(),
    listAttempts: () => agents.listExtractionAttempts(),
    extract: (job, requestBudget) =>
      agents.extractJobRequirements(
        { descriptionText: job.descriptionText },
        { models, requestBudget },
      ),
    save: (jobId, requirements) => agents.replaceJobRequirements(jobId, requirements).length,
    recordAttempt: (jobId, outcome, policy) => {
      if (outcome === 'saved') {
        agents.clearExtractionAttempt(jobId)
        return
      }
      agents.recordExtractionAttempt(jobId, outcome, {
        cooldownMs: policy.cooldownMs,
        maxAttempts: policy.maxAttempts,
      })
    },
    ingest: () => agents.ingestJobs(),
  }
}

function usd(value: number): string {
  return `$${value.toFixed(4)}`
}

/** Spend estimate and every planned run, printed before anything is started. */
export function formatSyncPlan(plan: SyncPlan): string {
  const lines: string[] = []
  lines.push(
    `Job sync plan: ${plan.runs.length} Actor runs (limit ${plan.maxRuns}), ` +
      `${plan.itemCap} items each.`,
  )
  lines.push(`Configured per-run ceiling: ${usd(plan.maxChargeUsd)}`)
  lines.push(
    `Aggregate charge cap: ${usd(plan.absoluteWorstCaseUsd)} ` +
      `(budget ${usd(plan.maxTotalChargeUsd)}; includes every per-run cap)`,
  )
  lines.push(`Estimated maximum spend: ${usd(plan.totalEstimatedMaxCostUsd)}`)
  lines.push(
    `Charge-cap support: ${plan.chargeCap.supported ? 'yes' : 'NO'} ` +
      `(apify-client ${plan.chargeCap.sdkVersion ?? 'version unknown'}, ` +
      `needs >= ${plan.chargeCap.requiredSdkVersion})`,
  )
  lines.push(
    `JobStreet keywords: ${plan.jobstreetKeywords.map((keyword) => JSON.stringify(keyword)).join(', ')}`,
  )
  lines.push(
    `Extraction: at most ${plan.extraction.maxCalls} model call(s); ` +
      `retry at most ${plan.extraction.maxAttempts} time(s) with a ` +
      `${plan.extraction.cooldownMs / 3_600_000}h cooldown`,
  )
  lines.push('')
  for (const run of plan.runs) {
    lines.push(
      `${run.label}: actor=${run.actorId} items=${run.itemCap} ` +
        `cap=${usd(run.maxChargeUsd)} est=${usd(run.estimatedMaxCostUsd)}`,
    )
  }
  return lines.join('\n')
}

/** Counts only; never a description, credential, or raw payload. */
export function formatSyncReport(result: SyncResult): string {
  const lines: string[] = []
  for (const source of result.sources) {
    const marker = source.failed ? ' FAILED' : source.partial ? ' PARTIAL' : ''
    lines.push(
      `${source.source}: inserted=${source.inserted} updated=${source.updated} ` +
        `rejected=${source.rejected}${marker}`,
    )
    for (const run of source.runs) {
      const parts = [
        `  ${run.label}: run=${run.runId ?? 'none'}`,
        `dataset=${run.datasetId ?? 'none'}`,
        `status=${run.status ?? 'NOT-STARTED'}`,
        `stored=${run.stored ?? 0}`,
        `read=${run.read}`,
        `accepted=${run.accepted}`,
        `rejected=${run.rejected}`,
      ]
      if (run.spendUsd !== null) parts.push(`spend=${usd(run.spendUsd)}`)
      if (run.failure !== null) parts.push(`failure=${run.failure}`)
      lines.push(parts.join(' '))
    }
  }

  if (result.requirements === null) {
    lines.push('requirements: skipped (no source imported successfully)')
  } else {
    lines.push(
      `requirements: pending=${result.requirements.pending} ` +
        `attempted=${result.requirements.attempted} ` +
        `requests=${result.requirements.requests} ` +
        `saved=${result.requirements.saved} ` +
        `empty=${result.requirements.empty} failed=${result.requirements.failed} ` +
        `coolingDown=${result.requirements.skippedCoolingDown} ` +
        `exhausted=${result.requirements.skippedExhausted} ` +
        `deferred=${result.requirements.deferred}`,
    )
    for (const use of result.requirements.modelUses) {
      lines.push(
        `requirements model ${use.source}:${use.sourceId} ` +
          `${safeModelId(use.modelId)} outcome=${use.outcome} saved=${use.saved}`,
      )
    }
  }
  if (result.ingestion === null) {
    lines.push('ingestion: skipped')
  } else {
    lines.push(
      `ingestion: ingested=${result.ingestion.ingested} skipped=${result.ingestion.skipped}`,
    )
  }
  lines.push(`Actor spend this run: ${usd(result.totalSpendUsd)}`)

  if (result.failures.length > 0) {
    lines.push('')
    lines.push('Failures:')
    for (const failure of result.failures) lines.push(`  - ${failure}`)
  }
  if (result.usageLimitReached) {
    lines.push('')
    lines.push('Apify usage limit reached; no further Actor runs were started.')
  }
  lines.push('')
  lines.push(
    result.ok ? 'Job sync completed without failures.' : 'Job sync completed with failures.',
  )
  return lines.join('\n')
}

/**
 * CLI exit status: every failure, including a partial import from a failed Actor
 * run, is non-zero so a scheduler cannot mistake it for a clean run.
 */
export function syncExitCode(result: SyncResult): number {
  return result.ok ? 0 : 1
}
