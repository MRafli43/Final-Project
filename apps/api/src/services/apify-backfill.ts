import { createRequire } from 'node:module'
import { ApifyClient, type ActorStartOptions } from 'apify-client'

/** Items requested per source, in the Actor input and in the run-level charge guard. */
export const BACKFILL_ITEM_CAP = 50

/** Per-run budget. A run whose worst-case estimate exceeds it is never started. */
export const MAX_CHARGE_USD = 0.1

/** How long `--wait` blocks on one run before reporting it as still running. */
export const WAIT_SECS = 900

/** `maxTotalChargeUsd` arrived in apify-client 2.9.7; older clients drop it without an error. */
export const MIN_SDK_VERSION = '2.9.7'

export type BackfillSourceId = 'jobstreet' | 'glints' | 'kalibrr' | 'linkedin'

export type BackfillPlanEntry = {
  source: BackfillSourceId
  actorId: string
  input: Record<string, unknown>
  itemCap: number
  maxChargeUsd: number
  /**
   * Worst case at `itemCap` on the least favourable tier observed on 2026-11-30,
   * including the per-run start event. Execution refuses any entry above the cap.
   */
  estimatedMaxCostUsd: number
}

export type BackfillPlan = {
  entries: BackfillPlanEntry[]
  itemCap: number
  maxChargeUsd: number
  totalEstimatedMaxCostUsd: number
  /** Sources whose worst-case estimate exceeds their per-run cap. */
  overBudget: BackfillSourceId[]
  chargeCap: {
    supported: boolean
    sdkVersion: string | null
    requiredSdkVersion: string
  }
}

export type BackfillRun = {
  source: BackfillSourceId
  actorId: string
  runId: string
  datasetId: string
  status: string
  usageTotalUsd: number | null
}

export type StartBackfillOptions = {
  /** Block on each run and report its final status instead of returning at start. */
  wait?: boolean
  /** Called after each run is started, so a later failure cannot hide earlier run IDs. */
  onStarted?: (run: BackfillRun) => void
}

// JobStreet: one listing event plus one successful detail event per job (fetchFullDescription).
function jobstreetEstimate(items: number): number {
  return items * 0.0002 + items * 0.0002
}

// Glints: per-run start event plus one dataset-item event per job.
function glintsEstimate(items: number): number {
  return 0.0005 + items * 0.0009
}

// Kalibrr: per-run start event plus one dataset-item event per job.
function kalibrrEstimate(items: number): number {
  return 0.00005 + items * 0.0014
}

// LinkedIn: per-run start event plus one dataset-item event per job.
function linkedinEstimate(items: number): number {
  return 0.001 + items * 0.0004
}

/**
 * Broad Indonesia inputs. Each item cap is doubled up with the run-level `maxItems`
 * and `maxTotalChargeUsd`, so a wider input would still be charged for at most 50 items.
 */
const SOURCES: readonly BackfillPlanEntry[] = [
  {
    source: 'jobstreet',
    actorId: 'YVDQxTh7eo3OikwOk',
    input: {
      country: 'id',
      keywords: '',
      maxItems: BACKFILL_ITEM_CAP,
      fetchFullDescription: true,
    },
    itemCap: BACKFILL_ITEM_CAP,
    maxChargeUsd: MAX_CHARGE_USD,
    estimatedMaxCostUsd: jobstreetEstimate(BACKFILL_ITEM_CAP),
  },
  {
    source: 'glints',
    actorId: 'pfoftad135kh0kVwI',
    input: {
      country: 'ID',
      query: '',
      maxResults: BACKFILL_ITEM_CAP,
      includeDetails: true,
      compact: false,
      excludeEmptyFields: false,
    },
    itemCap: BACKFILL_ITEM_CAP,
    maxChargeUsd: MAX_CHARGE_USD,
    estimatedMaxCostUsd: glintsEstimate(BACKFILL_ITEM_CAP),
  },
  {
    source: 'kalibrr',
    actorId: 'eteOz2VgSwAOpWCdQ',
    input: {
      country: 'Indonesia',
      searchQuery: '',
      maxResults: BACKFILL_ITEM_CAP,
      enrichDetail: true,
    },
    itemCap: BACKFILL_ITEM_CAP,
    maxChargeUsd: MAX_CHARGE_USD,
    estimatedMaxCostUsd: kalibrrEstimate(BACKFILL_ITEM_CAP),
  },
  {
    source: 'linkedin',
    actorId: 'RIGGeqD6RqKmlVoQU',
    input: {
      keywords: '',
      location: 'Indonesia',
      limit: BACKFILL_ITEM_CAP,
      urlPath: '/jobs/search',
    },
    itemCap: BACKFILL_ITEM_CAP,
    maxChargeUsd: MAX_CHARGE_USD,
    estimatedMaxCostUsd: linkedinEstimate(BACKFILL_ITEM_CAP),
  },
]

function parseVersion(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Whether this client version can carry `maxTotalChargeUsd` to the Apify API. */
export function isChargeCapSupported(version: string | null): boolean {
  const installed = version === null ? null : parseVersion(version)
  const required = parseVersion(MIN_SDK_VERSION)
  if (installed === null || required === null) return false

  const [installedMajor, installedMinor, installedPatch] = installed
  const [requiredMajor, requiredMinor, requiredPatch] = required
  if (installedMajor !== requiredMajor) return installedMajor > requiredMajor
  if (installedMinor !== requiredMinor) return installedMinor > requiredMinor
  return installedPatch >= requiredPatch
}

export function readInstalledSdkVersion(): string | null {
  try {
    const require = createRequire(import.meta.url)
    const pkg = require('apify-client/package.json') as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

/** Pure and synchronous: the dry run must work with no credentials and no network. */
export function planBackfill(): BackfillPlan {
  const entries = SOURCES.map((entry) => ({ ...entry, input: { ...entry.input } }))
  const sdkVersion = readInstalledSdkVersion()

  return {
    entries,
    itemCap: BACKFILL_ITEM_CAP,
    maxChargeUsd: MAX_CHARGE_USD,
    totalEstimatedMaxCostUsd: entries.reduce(
      (total, entry) => total + entry.estimatedMaxCostUsd,
      0,
    ),
    overBudget: entries
      .filter((entry) => entry.estimatedMaxCostUsd > entry.maxChargeUsd)
      .map((entry) => entry.source),
    chargeCap: {
      supported: isChargeCapSupported(sdkVersion),
      sdkVersion,
      requiredSdkVersion: MIN_SDK_VERSION,
    },
  }
}

/** Fail closed before any network call: no cap, no run. */
export function assertBackfillCanStart(plan: BackfillPlan): void {
  if (!plan.chargeCap.supported) {
    throw new Error(
      `apify-client ${plan.chargeCap.sdkVersion ?? '(version unknown)'} cannot apply maxTotalChargeUsd; ` +
        `refusing to start runs without a per-run charge cap (needs >= ${plan.chargeCap.requiredSdkVersion})`,
    )
  }

  if (plan.overBudget.length > 0) {
    throw new Error(
      `estimated cost exceeds the $${plan.maxChargeUsd} per-run cap for: ${plan.overBudget.join(', ')}`,
    )
  }
}

/**
 * Starts the four backfill runs sequentially, so one run's spend is settled before
 * the next begins. Never reads dataset items and never touches the database.
 */
export async function startBackfillRuns(
  options: StartBackfillOptions = {},
): Promise<BackfillRun[]> {
  const plan = planBackfill()
  assertBackfillCanStart(plan)

  const token = process.env.APIFY_API_TOKEN?.trim()
  if (!token) throw new Error('APIFY_API_TOKEN is required to start an Apify Actor')
  const client = new ApifyClient({ token })

  const results: BackfillRun[] = []
  for (const entry of plan.entries) {
    const runOptions: ActorStartOptions = {
      // The SDK only forwards this; Apify stops charging once the run reaches the cap.
      maxTotalChargeUsd: entry.maxChargeUsd,
      // Secondary guard for per-result pricing, where the USD cap does not apply.
      maxItems: entry.itemCap,
    }

    const started = await client.actor(entry.actorId).start(entry.input, runOptions)
    const finished = options.wait
      ? await client.run(started.id).waitForFinish({ waitSecs: WAIT_SECS })
      : started

    const result: BackfillRun = {
      source: entry.source,
      actorId: entry.actorId,
      runId: finished.id,
      datasetId: finished.defaultDatasetId,
      status: finished.status,
      usageTotalUsd: finished.usageTotalUsd ?? null,
    }
    results.push(result)
    options.onStarted?.(result)
  }

  return results
}
