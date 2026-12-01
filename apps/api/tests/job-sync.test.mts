import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import type {
  ExtractedJobRequirement,
  ExtractionAttemptRecord,
  JobUpsertInput,
  JobUpsertOptions,
  JobWithoutRequirements,
  ModelRequestBudget,
} from '@kerja-woy/agents'
import {
  DEFAULT_EXTRACTION_POLICY,
  DEFAULT_JOBSTREET_KEYWORDS,
  EXTRACTION_COOLDOWN_MS,
  EXTRACTION_MAX_ATTEMPTS,
  JOBSTREET_ACTOR_ID,
  SYNC_ACTORS,
  SYNC_ITEM_CAP,
  SYNC_MAX_CHARGE_USD,
  SYNC_MAX_EXTRACTION_CALLS,
  SYNC_MAX_RUNS,
  SYNC_MAX_TOTAL_CHARGE_USD,
  SYNC_UPSERT_OPTIONS,
  SYNC_WAIT_SECS,
  actorRunOptions,
  assertSyncCanStart,
  createApifySyncDependencies,
  createDefaultSyncDependencies,
  executeSync,
  formatSyncPlan,
  formatSyncReport,
  isApifyUsageLimitError,
  planExtractionBatch,
  planSync,
  syncExitCode,
  type ExtractionPolicy,
  type SyncDatasetRead,
  type SyncDependencies,
  type SyncPlan,
  type SyncRunPlan,
  type SyncSource,
} from '../src/services/job-sync.js'

const JOBSTREET_RUNS = DEFAULT_JOBSTREET_KEYWORDS.length

function offlineToken(): () => void {
  const original = process.env.APIFY_API_TOKEN
  delete process.env.APIFY_API_TOKEN
  return () => {
    if (original === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = original
  }
}

test('plans every source offline with the memo23 JobStreet Actor', async (t) => {
  const restore = offlineToken()
  try {
    await t.test('needs no credentials and uses the documented actor ids', () => {
      const plan = planSync()
      assert.equal(plan.runs.length, JOBSTREET_RUNS + 3)
      assert.equal(plan.itemCap, SYNC_ITEM_CAP)
      assert.equal(plan.maxChargeUsd, SYNC_MAX_CHARGE_USD)
      assert.equal(plan.maxRuns, SYNC_MAX_RUNS)
      assert.equal(plan.maxTotalChargeUsd, SYNC_MAX_TOTAL_CHARGE_USD)
      assert.deepEqual(plan.jobstreetKeywords, DEFAULT_JOBSTREET_KEYWORDS)
      assert.deepEqual(plan.extraction, {
        maxCalls: SYNC_MAX_EXTRACTION_CALLS,
        maxAttempts: EXTRACTION_MAX_ATTEMPTS,
        cooldownMs: EXTRACTION_COOLDOWN_MS,
      })

      const jobstreet = plan.runs.filter((run) => run.source === 'jobstreet')
      assert.equal(jobstreet.length, JOBSTREET_RUNS)
      assert.ok(jobstreet.every((run) => run.actorId === JOBSTREET_ACTOR_ID))
      assert.equal(JOBSTREET_ACTOR_ID, 'f7ggUvGaOrrUuPkZQ')

      assert.deepEqual(
        plan.runs
          .filter((run) => run.source !== 'jobstreet')
          .map(({ source, actorId }) => ({ source, actorId })),
        [
          { source: 'glints', actorId: SYNC_ACTORS.glints },
          { source: 'kalibrr', actorId: SYNC_ACTORS.kalibrr },
          { source: 'linkedin', actorId: SYNC_ACTORS.linkedin },
        ],
      )
    })

    await t.test('sends one explicit keyword search per JobStreet run', () => {
      const plan = planSync()
      const jobstreet = plan.runs.filter((run) => run.source === 'jobstreet')
      assert.deepEqual(
        jobstreet.map((run) => run.input.keyword),
        [...DEFAULT_JOBSTREET_KEYWORDS],
      )
      for (const run of jobstreet) {
        assert.equal(run.input.country, 'id')
        assert.equal(run.input.posted_date, 'anytime')
        assert.equal(run.input.results_wanted, SYNC_ITEM_CAP)
        assert.deepEqual(run.input.proxyConfiguration, { useApifyProxy: false })
        // These belong in the mocked run options, not the Actor input: the memo23
        // schema sets additionalProperties: false and would reject them.
        assert.ok(!('maxItems' in run.input))
        assert.ok(!('keywords' in run.input))
        const keyword = run.input.keyword
        assert.equal(typeof keyword, 'string')
        assert.ok((keyword as string).trim().length > 0)
      }
    })

    await t.test('estimates every run and the whole plan', () => {
      const plan = planSync()
      const jobstreetEstimate = 0.0005 + SYNC_ITEM_CAP * 0.00099
      assert.ok(Math.abs(plan.runs[0]!.estimatedMaxCostUsd - jobstreetEstimate) < 1e-9)
      const total = plan.runs.reduce((sum, run) => sum + run.estimatedMaxCostUsd, 0)
      assert.ok(Math.abs(total - plan.totalEstimatedMaxCostUsd) < 1e-9)
      assert.equal(plan.overBudget.length, 0)
      assert.ok(plan.totalEstimatedMaxCostUsd < plan.maxTotalChargeUsd)
      assert.equal(plan.chargeCap.supported, true)
      assert.equal(plan.chargeCap.requiredSdkVersion, '2.9.7')
    })

    await t.test('every run carries its allocated cap and item cap as run options', () => {
      const plan = planSync()
      for (const run of plan.runs) {
        assert.deepEqual(actorRunOptions(run), {
          maxTotalChargeUsd: run.maxChargeUsd,
          maxItems: SYNC_ITEM_CAP,
        })
      }
    })
  } finally {
    restore()
  }
})

test('rejects JobStreet configurations that would silently scrape nothing', async (t) => {
  await t.test('an empty keyword list is not an "all jobs" search', () => {
    assert.throws(() => planSync({ jobstreetKeywords: [] }), /at least one configured keyword/)
  })

  await t.test('blank keywords are rejected', () => {
    assert.throws(() => planSync({ jobstreetKeywords: ['  '] }), /must not be blank/)
    assert.throws(() => planSync({ jobstreetKeywords: ['ok', ''] }), /must not be blank/)
  })

  await t.test('duplicate keywords are rejected case-insensitively', () => {
    assert.throws(
      () => planSync({ jobstreetKeywords: ['Sales', ' sales '] }),
      /Duplicate JobStreet keyword/,
    )
  })

  await t.test('configured keywords become one run each, in order', () => {
    const plan = planSync({ jobstreetKeywords: ['backend', 'frontend'] })
    assert.deepEqual(
      plan.runs.filter((run) => run.source === 'jobstreet').map((run) => run.label),
      ['jobstreet:backend', 'jobstreet:frontend'],
    )
    assert.equal(plan.runs.length, 5)
  })
})

test('validates budgets before any run', async (t) => {
  await t.test('rejects invalid item caps and budgets', () => {
    for (const itemCap of [0, -1, 1.5, 501]) {
      assert.throws(() => planSync({ itemCap }), /itemCap must be an integer/)
    }
    for (const maxChargeUsd of [0, -1, Number.POSITIVE_INFINITY]) {
      assert.throws(() => planSync({ maxChargeUsd }), /maxChargeUsd must be a positive/)
    }
    assert.throws(() => planSync({ maxRuns: 0 }), /maxRuns must be an integer/)
  })

  await t.test('accepts the default plan', () => {
    assert.doesNotThrow(() => assertSyncCanStart(planSync()))
  })

  await t.test('refuses a client that cannot enforce the charge cap', () => {
    const plan = planSync()
    assert.throws(
      () =>
        assertSyncCanStart({
          ...plan,
          chargeCap: { ...plan.chargeCap, supported: false, sdkVersion: '2.9.6' },
        }),
      /2\.9\.6 cannot apply maxTotalChargeUsd/,
    )
  })

  await t.test('refuses more runs than the run budget allows', () => {
    const keywords = Array.from({ length: 10 }, (_, index) => `keyword-${index}`)
    const plan = planSync({ jobstreetKeywords: keywords })
    assert.equal(plan.runs.length, 13)
    assert.throws(() => assertSyncCanStart(plan), /above the 12-run limit/)
  })

  await t.test('refuses a per-run cap below the estimate', () => {
    assert.throws(
      () => assertSyncCanStart(planSync({ maxChargeUsd: 0.01 })),
      /exceeds the allocated per-run charge cap/,
    )
  })

  await t.test('refuses a total estimate above the sync budget', () => {
    assert.throws(
      () => assertSyncCanStart(planSync({ maxTotalChargeUsd: 0.01 })),
      /exceeds the \$0\.01 sync budget/,
    )
  })

  await t.test('the execute path needs a token, the dry run does not', async () => {
    const restore = offlineToken()
    try {
      assert.doesNotThrow(() => planSync())
      await assert.rejects(createDefaultSyncDependencies(), /APIFY_API_TOKEN/)
    } finally {
      restore()
    }
  })
})

test('caps aggregate Actor spend at the budget, including every per-run cap', async (t) => {
  await t.test('the default plan shares the budget so caps sum to at most it', () => {
    const plan = planSync()
    const totalCaps = plan.runs.reduce((sum, run) => sum + run.maxChargeUsd, 0)
    assert.ok(Math.abs(totalCaps - plan.absoluteWorstCaseUsd) < 1e-9)
    assert.ok(plan.absoluteWorstCaseUsd <= SYNC_MAX_TOTAL_CHARGE_USD + 1e-9)
    assert.ok(
      plan.runs.every(
        (run) => run.maxChargeUsd > 0 && run.maxChargeUsd <= SYNC_MAX_CHARGE_USD + 1e-9,
      ),
    )
    // Eight runs share $0.60 evenly: exactly $0.075 each, at whole micro-dollars.
    assert.equal(plan.runs.length, 8)
    for (const run of plan.runs) {
      assert.ok(Math.abs(run.maxChargeUsd - 0.075) < 1e-9)
      assert.equal(Math.round(run.maxChargeUsd * 1_000_000), run.maxChargeUsd * 1_000_000)
    }
  })

  await t.test('adding a keyword squeezes the cap rather than exceeding the budget', () => {
    const plan = planSync({
      jobstreetKeywords: [
        'software engineer',
        'data analyst',
        'accounting',
        'sales',
        'marketing',
        'hr',
      ],
    })
    assert.equal(plan.runs.length, 9)
    assert.ok(plan.absoluteWorstCaseUsd <= SYNC_MAX_TOTAL_CHARGE_USD + 1e-9)
    assert.ok(plan.runs.every((run) => run.maxChargeUsd < SYNC_MAX_CHARGE_USD))
    // Kalibrr's estimate now exceeds its squeezed share, so the plan is refused.
    assert.throws(() => assertSyncCanStart(plan), /exceeds the allocated per-run charge cap/)
  })

  await t.test('a hand-built plan above the aggregate budget is refused', () => {
    const plan = planSync()
    assert.throws(
      () => assertSyncCanStart({ ...plan, absoluteWorstCaseUsd: SYNC_MAX_TOTAL_CHARGE_USD + 0.01 }),
      /above the \$0\.6 aggregate budget/,
    )
  })

  await t.test('execution refuses a run the remaining budget cannot cover', async () => {
    const base = planSync({ jobstreetKeywords: ['backend', 'frontend'] })
    const jobstreet = base.runs.filter((run) => run.source === 'jobstreet')
    assert.equal(jobstreet.length, 2)
    jobstreet[0]!.maxChargeUsd = 0.5
    jobstreet[1]!.maxChargeUsd = 0.2
    const plan: SyncPlan = { ...base, runs: jobstreet, maxTotalChargeUsd: 0.6 }
    const { deps, state } = buildDeps()

    const result = await executeSync(plan, deps)

    assert.equal(state.started.length, 1)
    assert.equal(state.started[0]!.label, 'jobstreet:backend')
    assert.deepEqual(result.failures, [
      "jobstreet:frontend: remaining sync budget cannot cover the run's $0.2000 cap; run not started",
    ])
    assert.equal(result.sources[0]!.runs[1]!.status, null)
    assert.equal(result.ok, false)
  })
})

const ITEMS: Record<string, unknown> = {
  'ds-js': {
    jobId: 'js-1',
    url: 'https://id.jobstreet.com/job/js-1',
    title: 'Platform Engineer',
    description_text: 'Run the platform.',
    company: 'Example Co',
  },
  'ds-gl': {
    jobId: 'gl-1',
    url: 'https://glints.com/job/gl-1',
    title: 'Data Analyst',
    descriptionText: 'Analyse the data.',
  },
  'ds-ka': {
    id: 'ka-1',
    url: 'https://kalibrr.com/job/ka-1',
    title: 'Accountant',
    descriptionText: 'Close the books.',
    tenure: 'Full time',
    salaryInterval: 'monthly',
    salaryCurrency: 'PHP',
  },
  'ds-li': {
    id: 'li-1',
    url: 'https://linkedin.com/jobs/li-1',
    title: 'Sales Lead',
    description: 'Lead the sales team.',
    contractType: 'Full-time',
  },
}

test('drives the Apify client with the caps and the existing readers', async (t) => {
  const originalToken = process.env.APIFY_API_TOKEN
  process.env.APIFY_API_TOKEN = 'offline-test-token'
  const started: { actorId: string; input: unknown; options: unknown }[] = []
  let waited = 0
  const dataset = mock.method(ApifyClient.prototype, 'dataset', (id: string) => ({
    get: async () => ({ itemCount: id in ITEMS ? 1 : 0 }),
    listItems: async () => ({ items: id in ITEMS ? [ITEMS[id]] : [] }),
  }))
  const actor = mock.method(
    ApifyClient.prototype,
    'actor',
    (actorId: string) =>
      ({
        start: async (input: unknown, options: unknown) => {
          started.push({ actorId, input, options })
          return {
            id: `run-${started.length}`,
            defaultDatasetId: 'ds-js',
            status: 'READY',
          }
        },
      }) as never,
  )
  const run = mock.method(
    ApifyClient.prototype,
    'run',
    () =>
      ({
        waitForFinish: async (options: { waitSecs: number }) => {
          waited += 1
          assert.equal(options.waitSecs, SYNC_WAIT_SECS)
          return {
            id: 'run-1',
            defaultDatasetId: 'ds-js',
            status: 'SUCCEEDED',
            usageTotalUsd: 0.01,
          }
        },
      }) as never,
  )

  try {
    const plan = planSync({ jobstreetKeywords: ['backend'] })
    const client = new ApifyClient({ token: 'offline-test-token' })
    const deps = createApifySyncDependencies(client)
    const jobstreet = plan.runs.find((entry) => entry.source === 'jobstreet')!

    await t.test('starts the run with the cap and item guard', async () => {
      const result = await deps.startRun(jobstreet)
      assert.equal(result.id, 'run-1')
      assert.equal(result.datasetId, 'ds-js')
      assert.deepEqual(started[0]!.options, {
        maxTotalChargeUsd: jobstreet.maxChargeUsd,
        maxItems: SYNC_ITEM_CAP,
      })
      assert.equal(started[0]!.actorId, JOBSTREET_ACTOR_ID)
      assert.deepEqual(started[0]!.input, jobstreet.input)
    })

    await t.test('waits with the bounded wait window', async () => {
      const finished = await deps.waitForRun('run-1')
      assert.equal(waited, 1)
      assert.equal(finished.status, 'SUCCEEDED')
      assert.equal(finished.usageTotalUsd, 0.01)
    })

    await t.test('reads memo23 items and reports the raw item count', async () => {
      const read = await deps.readDataset('jobstreet', 'ds-js', SYNC_ITEM_CAP)
      assert.equal(read.itemCount, 1)
      assert.equal(read.jobs.length, 1)
      const job = read.jobs[0]!
      assert.equal(job.source, 'jobstreet')
      assert.equal(job.sourceId, 'js-1')
      assert.equal(job.companyName, 'Example Co')
      assert.equal(job.salaryMin, null)
    })

    await t.test('normalizes the other readers through the same boundary', async () => {
      const glints = await deps.readDataset('glints', 'ds-gl', SYNC_ITEM_CAP)
      assert.equal(glints.jobs[0]!.source, 'glints')

      const kalibrr = await deps.readDataset('kalibrr', 'ds-ka', SYNC_ITEM_CAP)
      const kalibrrJob = kalibrr.jobs[0]!
      assert.equal(kalibrrJob.source, 'kalibrr')
      assert.deepEqual(kalibrrJob.workTypes, ['Full time'])
      assert.equal(kalibrrJob.salaryPeriod, 'monthly')
      assert.equal(kalibrrJob.salaryCurrency, 'PHP')

      const linkedin = await deps.readDataset('linkedin', 'ds-li', SYNC_ITEM_CAP)
      assert.equal(linkedin.jobs[0]!.source, 'linkedin')
    })

    await t.test('an empty dataset reports zero items, not an error', async () => {
      const read = await deps.readDataset('jobstreet', 'ds-empty', SYNC_ITEM_CAP)
      assert.equal(read.itemCount, 0)
      assert.equal(read.jobs.length, 0)
    })
  } finally {
    run.mock.restore()
    actor.mock.restore()
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})

function job(
  source: SyncSource,
  sourceId: string,
  description = 'Fictional description.',
): JobUpsertInput {
  return {
    source,
    sourceId,
    url: `https://example.com/${source}/${sourceId}`,
    title: `Title ${sourceId}`,
    descriptionText: description,
    companyName: null,
    advertiserName: null,
    location: null,
    workTypes: [],
    workArrangements: [],
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    listedAt: null,
    expiresAt: null,
    scrapedAt: null,
  }
}

function pendingJob(source: SyncSource, sourceId: string): JobWithoutRequirements {
  return {
    id: `id-${sourceId}`,
    source,
    sourceId,
    title: `Title ${sourceId}`,
    descriptionText: 'Pending.',
  }
}

const REQUIREMENT: ExtractedJobRequirement = {
  text: 'Two years of experience',
  importance: 'required',
  sourceQuote: 'Pending.',
}

/** Mirrors the fields `ApifyApiError` exposes; no network involved. */
function apifyApiError(statusCode: number, type: string, message: string): Error {
  return Object.assign(new Error(message), { name: 'ApifyApiError', statusCode, type })
}

function usageLimitError(): Error {
  return apifyApiError(403, 'usage-limit-exceeded', 'Account usage limit has been reached')
}

function schemaValidationError(): Error {
  return apifyApiError(400, 'invalid-input', 'Schema validation failed')
}

type FakeState = {
  started: SyncRunPlan[]
  startAttempts: SyncRunPlan[]
  reads: { source: SyncSource; datasetId: string; limit: number }[]
  upserts: { jobs: readonly JobUpsertInput[]; options: JobUpsertOptions }[]
  saves: { jobId: string; count: number }[]
  extracted: string[]
  budgets: number[]
  attempts: ExtractionAttemptRecord[]
  recorded: { jobId: string; outcome: 'empty' | 'failed' | 'saved' }[]
  listed: number
  ingested: number
}

type FakeOptions = {
  statusFor?: (run: SyncRunPlan) => string
  /** Empty string simulates a run that reports no dataset. */
  datasetFor?: (run: SyncRunPlan) => string
  /** Return an error to throw from `startRun`; `undefined` starts normally. */
  startErrorFor?: (run: SyncRunPlan) => unknown
  /** Return an error to throw from `waitForRun`; `undefined` polls normally. */
  waitErrorFor?: (run: SyncRunPlan) => unknown
  readFor?: (run: SyncRunPlan) => SyncDatasetRead
  spendFor?: (run: SyncRunPlan) => number
  pending?: readonly JobWithoutRequirements[]
  attempts?: readonly ExtractionAttemptRecord[]
  extractFor?: (
    job: JobWithoutRequirements,
    budget: ModelRequestBudget,
  ) => Promise<readonly ExtractedJobRequirement[]>
  modelFor?: (job: JobWithoutRequirements) => string
  now?: () => number
  upsertThrows?: boolean
  recordThrows?: boolean
}

function buildDeps(options: FakeOptions = {}): { deps: SyncDependencies; state: FakeState } {
  const state: FakeState = {
    started: [],
    startAttempts: [],
    reads: [],
    upserts: [],
    saves: [],
    extracted: [],
    budgets: [],
    attempts: [...(options.attempts ?? [])],
    recorded: [],
    listed: 0,
    ingested: 0,
  }
  const runById = new Map<string, SyncRunPlan>()
  const runByDataset = new Map<string, SyncRunPlan>()

  const deps: SyncDependencies = {
    startRun: async (run) => {
      state.startAttempts.push(run)
      const startError = options.startErrorFor?.(run)
      if (startError !== undefined) throw startError
      state.started.push(run)
      const id = `run-${state.started.length}`
      const datasetId = options.datasetFor?.(run) ?? `ds-${run.label}`
      runById.set(id, run)
      if (datasetId.length > 0) runByDataset.set(datasetId, run)
      return { id, datasetId, status: 'READY' }
    },
    waitForRun: async (runId) => {
      const run = runById.get(runId)!
      const waitError = options.waitErrorFor?.(run)
      if (waitError !== undefined) throw waitError
      return {
        id: runId,
        datasetId: options.datasetFor?.(run) ?? `ds-${run.label}`,
        status: options.statusFor?.(run) ?? 'SUCCEEDED',
        usageTotalUsd: options.spendFor?.(run) ?? 0.01,
      }
    },
    readDataset: async (source, datasetId, limit) => {
      state.reads.push({ source, datasetId, limit })
      const run = runByDataset.get(datasetId)!
      return (
        options.readFor?.(run) ?? {
          itemCount: 1,
          jobs: [job(source, `id-${run.label}`)],
          rejectedItems: [],
        }
      )
    },
    upsert: (jobs, upsertOptions) => {
      if (options.upsertThrows === true) throw new Error('constraint failed with secret payload')
      state.upserts.push({ jobs, options: upsertOptions })
      return { inserted: jobs.length, updated: 0 }
    },
    listPending: () => {
      state.listed += 1
      return options.pending ?? []
    },
    listAttempts: () => state.attempts,
    extract: async (pending, requestBudget) => {
      // Mirror the real chain: one request per job before any explicit fallback.
      requestBudget.consume()
      state.extracted.push(pending.id)
      const requirements = options.extractFor
        ? [...(await options.extractFor(pending, requestBudget))]
        : [REQUIREMENT]
      state.budgets.push(requestBudget.used)
      return {
        requirements,
        modelId: options.modelFor?.(pending) ?? 'fixture-model',
      }
    },
    save: (jobId, requirements) => {
      state.saves.push({ jobId, count: requirements.length })
      return requirements.length
    },
    recordAttempt: (jobId, outcome, policy) => {
      if (options.recordThrows === true) throw new Error('attempt table unavailable')
      state.recorded.push({ jobId, outcome })
      const index = state.attempts.findIndex((record) => record.jobId === jobId)
      if (outcome === 'saved') {
        if (index >= 0) state.attempts.splice(index, 1)
        return
      }
      const previous = index >= 0 ? state.attempts[index] : undefined
      const attempts = (previous?.attempts ?? 0) + 1
      const now = options.now?.() ?? Date.now()
      const record: ExtractionAttemptRecord = {
        jobId,
        attempts,
        lastOutcome: outcome,
        lastAttemptAt: new Date(now).toISOString(),
        nextAttemptAt:
          attempts >= policy.maxAttempts ? null : new Date(now + policy.cooldownMs).toISOString(),
      }
      if (index >= 0) state.attempts[index] = record
      else state.attempts.push(record)
    },
    ingest: async () => {
      state.ingested += 1
      return { ingested: 7, skipped: 1 }
    },
  }
  if (options.now !== undefined) deps.now = options.now
  return { deps, state }
}

function planWithSources(sources: readonly SyncSource[]): SyncPlan {
  const plan = planSync({ jobstreetKeywords: ['backend', 'frontend'] })
  const runs = plan.runs.filter((run) => sources.includes(run.source))
  return {
    ...plan,
    runs,
    absoluteWorstCaseUsd: runs.reduce((total, run) => total + run.maxChargeUsd, 0),
  }
}

test('executes the full flow deterministically with injected dependencies', async (t) => {
  await t.test('imports per source, then requirements, then ingestion', async () => {
    const { deps, state } = buildDeps({
      pending: [pendingJob('glints', 'gl-1'), pendingJob('linkedin', 'li-1')],
    })
    const result = await executeSync(planSync(), deps)

    assert.equal(state.started.length, JOBSTREET_RUNS + 3)
    // Plan order is stable: every JobStreet keyword first, then the other sources.
    assert.deepEqual(
      state.started.map((run) => run.label),
      [
        ...DEFAULT_JOBSTREET_KEYWORDS.map((keyword) => `jobstreet:${keyword}`),
        'glints',
        'kalibrr',
        'linkedin',
      ],
    )
    assert.equal(state.upserts.length, 4)
    assert.equal(SYNC_UPSERT_OPTIONS.preserveExistingValues, true)
    assert.ok(state.upserts.every((call) => call.options === SYNC_UPSERT_OPTIONS))
    assert.ok(state.upserts.every((call) => call.options.preserveExistingValues === true))
    assert.equal(state.listed, 1)
    assert.equal(state.saves.length, 2)
    assert.equal(state.ingested, 1)
    assert.equal(result.requirements?.attempted, 2)
    assert.equal(result.requirements?.saved, 2)
    assert.equal(result.ingestion?.ingested, 7)
    assert.equal(result.ok, true)
    assert.deepEqual(result.failures, [])
    assert.equal(result.sources.length, 4)
    assert.equal(result.sources[0]!.source, 'jobstreet')
  })

  await t.test('deduplicates repeated listings across keyword runs', async () => {
    const { deps, state } = buildDeps({
      readFor: (run) => ({
        itemCount: 1,
        jobs: [job(run.source, 'shared-1')],
        rejectedItems: [],
      }),
    })
    const plan = planWithSources(['jobstreet'])
    const result = await executeSync(plan, deps)

    assert.equal(state.upserts.length, 1)
    assert.equal(state.upserts[0]!.jobs.length, 1)
    assert.equal(result.sources[0]!.inserted, 1)
    assert.equal(result.sources[0]!.updated, 0)
  })
})

test('never treats a failed or empty scrape as success', async (t) => {
  await t.test('a failed run without a dataset is not read or imported', async () => {
    const { deps, state } = buildDeps({
      statusFor: () => 'FAILED',
      datasetFor: () => '',
    })
    const plan = planWithSources(['glints'])
    const result = await executeSync(plan, deps)

    assert.equal(state.reads.length, 0)
    assert.equal(state.upserts.length, 0)
    assert.equal(result.sources[0]!.failed, true)
    assert.equal(result.sources[0]!.partial, false)
    assert.equal(result.sources[0]!.runs[0]!.stored, null)
    assert.equal(result.sources[0]!.runs[0]!.read, 0)
    assert.deepEqual(result.failures, [
      'glints: Actor run ended with status FAILED',
      'glints: every Actor run failed or returned no items; nothing was imported',
    ])
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
    assert.equal(result.requirements, null)
    assert.equal(result.ingestion, null)
    assert.equal(state.listed, 0)
    assert.equal(state.ingested, 0)
  })

  await t.test('a zero-item dataset is reported as a failure', async () => {
    const { deps, state } = buildDeps({
      readFor: () => ({ itemCount: 0, jobs: [], rejectedItems: [] }),
    })
    const plan = planWithSources(['kalibrr'])
    const result = await executeSync(plan, deps)

    assert.equal(state.reads.length, 1)
    assert.equal(state.upserts.length, 0)
    assert.equal(result.sources[0]!.inserted, 0)
    assert.ok(result.failures.some((line) => line.endsWith('returned 0 dataset items')))
    assert.equal(result.ok, false)
  })

  await t.test('items that all fail validation are reported, not imported', async () => {
    const { deps } = buildDeps({
      readFor: () => ({
        itemCount: 3,
        jobs: [],
        rejectedItems: [
          { index: 0, reasons: ['title: too small'] },
          { index: 1, reasons: ['url: invalid'] },
          { index: 2, reasons: ['description_text: too small'] },
        ],
      }),
    })
    const result = await executeSync(planWithSources(['linkedin']), deps)
    assert.equal(result.sources[0]!.rejected, 3)
    assert.ok(
      result.failures.some((line) => line.includes('none passed validation')),
      result.failures.join('\n'),
    )
    assert.equal(result.ok, false)
  })

  await t.test(
    'a lagging 0 metadata itemCount never discards rows listItems returned',
    async () => {
      const jobs = Array.from({ length: 50 }, (_, index) => job('kalibrr', `meta-zero-${index}`))
      const { deps, state } = buildDeps({
        readFor: () => ({ itemCount: 0, jobs, rejectedItems: [] }),
      })

      const result = await executeSync(planWithSources(['kalibrr']), deps)

      assert.equal(state.upserts.length, 1)
      assert.equal(state.upserts[0]!.jobs.length, 50)
      assert.equal(result.sources[0]!.inserted, 50)
      assert.equal(result.sources[0]!.runs[0]!.accepted, 50)
      assert.equal(result.sources[0]!.runs[0]!.stored, 50)
      assert.equal(result.sources[0]!.runs[0]!.read, 50)
      assert.deepEqual(result.failures, [])
      assert.equal(result.ok, true)
      assert.equal(syncExitCode(result), 0)
      assert.match(formatSyncReport(result), /stored=50 read=50 accepted=50/u)
    },
  )

  await t.test('one failed keyword run does not discard the source', async () => {
    const { deps, state } = buildDeps({
      statusFor: (run) => (run.label === 'jobstreet:backend' ? 'FAILED' : 'SUCCEEDED'),
      datasetFor: (run) => (run.label === 'jobstreet:backend' ? '' : `ds-${run.label}`),
    })
    const result = await executeSync(planWithSources(['jobstreet']), deps)

    assert.equal(state.reads.length, 1)
    assert.equal(state.upserts.length, 1)
    assert.equal(result.sources[0]!.failed, false)
    assert.equal(result.sources[0]!.partial, true)
    assert.equal(result.sources[0]!.inserted, 1)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
    assert.ok(result.failures.some((line) => line.startsWith('jobstreet:backend:')))
  })

  await t.test('an upsert failure marks the source failed without crashing', async () => {
    const { deps, state } = buildDeps({ upsertThrows: true })
    const result = await executeSync(planWithSources(['glints']), deps)

    assert.equal(state.upserts.length, 0)
    assert.equal(result.sources[0]!.failed, true)
    assert.ok(
      result.failures.includes('glints: database upsert failed; nothing was saved for this source'),
    )
    assert.equal(result.ok, false)
    assert.doesNotMatch(JSON.stringify(result), /secret payload/u)
  })
})

test('imports valid partial items from a failed run without reporting success', async (t) => {
  await t.test('a failed run with a dataset imports only the valid items', async () => {
    const { deps, state } = buildDeps({
      statusFor: () => 'FAILED',
      readFor: () => ({
        itemCount: 3,
        jobs: [job('kalibrr', 'partial-1'), job('kalibrr', 'partial-2')],
        rejectedItems: [{ index: 2, reasons: ['id: invalid'] }],
      }),
      pending: [pendingJob('kalibrr', 'partial-1')],
    })

    const result = await executeSync(planWithSources(['kalibrr']), deps)
    const source = result.sources[0]!
    const run = source.runs[0]!

    assert.equal(state.reads.length, 1)
    assert.equal(state.upserts.length, 1)
    assert.deepEqual(
      state.upserts[0]!.jobs.map((entry) => entry.sourceId),
      ['partial-1', 'partial-2'],
    )
    assert.equal(state.upserts[0]!.options, SYNC_UPSERT_OPTIONS)
    assert.equal(source.inserted, 2)
    assert.equal(source.rejected, 1)
    assert.equal(source.failed, false)
    assert.equal(source.partial, true)
    assert.equal(run.runId, 'run-1')
    assert.equal(run.datasetId, 'ds-kalibrr')
    assert.equal(run.status, 'FAILED')
    assert.equal(run.stored, 3)
    assert.equal(run.read, 3)
    assert.equal(run.accepted, 2)
    assert.equal(run.rejected, 1)
    assert.equal(run.partial, true)
    assert.equal(
      run.failure,
      'Actor run ended with status FAILED; imported 2 valid item(s) from the partial dataset',
    )
    // Imported jobs are eligible: extraction and ingestion still run, under limits.
    assert.equal(state.listed, 1)
    assert.equal(result.requirements?.attempted, 1)
    assert.equal(state.ingested, 1)
    // Never a success: the failed Actor run still exits non-zero.
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)

    const report = formatSyncReport(result)
    assert.match(report, /kalibrr: inserted=2 updated=0 rejected=1 PARTIAL/u)
    assert.match(
      report,
      /run=run-1 dataset=ds-kalibrr status=FAILED stored=3 read=3 accepted=2 rejected=1/u,
    )
  })

  await t.test('a failed run with zero readable items keeps the plain failure', async () => {
    const { deps, state } = buildDeps({
      statusFor: () => 'FAILED',
      readFor: () => ({ itemCount: 0, jobs: [], rejectedItems: [] }),
    })
    const result = await executeSync(planWithSources(['kalibrr']), deps)
    const source = result.sources[0]!
    const run = source.runs[0]!

    assert.equal(state.reads.length, 1)
    assert.equal(state.upserts.length, 0)
    assert.equal(run.stored, 0)
    assert.equal(run.read, 0)
    assert.equal(run.accepted, 0)
    assert.equal(run.partial, false)
    assert.equal(run.failure, 'Actor run ended with status FAILED')
    assert.equal(source.failed, true)
    assert.equal(source.partial, false)
    assert.equal(result.requirements, null)
    assert.equal(result.ingestion, null)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('repeated failed runs deduplicate through the normal upsert', async () => {
    const { deps, state } = buildDeps({
      statusFor: () => 'FAILED',
      readFor: (run) => ({
        itemCount: 1,
        jobs: [job(run.source, 'shared-1')],
        rejectedItems: [],
      }),
    })
    const result = await executeSync(planWithSources(['jobstreet']), deps)

    assert.equal(state.started.length, 2)
    assert.equal(state.reads.length, 2)
    assert.equal(state.upserts.length, 1)
    assert.equal(state.upserts[0]!.jobs.length, 1)
    assert.equal(result.sources[0]!.inserted, 1)
    assert.equal(result.sources[0]!.failed, false)
    assert.equal(result.sources[0]!.partial, true)
    assert.deepEqual(
      result.sources[0]!.runs.map((entry) => entry.accepted),
      [1, 1],
    )
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('continues with later sources after a failed run', async () => {
    const { deps, state } = buildDeps({
      statusFor: (run) => (run.source === 'glints' ? 'FAILED' : 'SUCCEEDED'),
      pending: [pendingJob('glints', 'g-1')],
    })
    const result = await executeSync(planWithSources(['glints', 'kalibrr']), deps)

    assert.deepEqual(
      state.started.map((run) => run.label),
      ['glints', 'kalibrr'],
    )
    assert.equal(state.reads.length, 2)
    assert.equal(state.upserts.length, 2)
    assert.equal(result.sources[0]!.source, 'glints')
    assert.equal(result.sources[0]!.failed, false)
    assert.equal(result.sources[0]!.partial, true)
    assert.equal(result.sources[1]!.source, 'kalibrr')
    assert.equal(result.sources[1]!.failed, false)
    assert.equal(result.sources[1]!.partial, false)
    assert.equal(result.requirements?.attempted, 1)
    assert.equal(state.ingested, 1)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
    assert.match(formatSyncReport(result), /glints: inserted=1 updated=0 rejected=0 PARTIAL/u)
  })
})

test('stops the sync when Apify reports an account usage limit', async (t) => {
  await t.test('only explicit usage-limit and suspension errors match', () => {
    const usageLimitType = apifyApiError(403, 'usage-limit-exceeded', 'blocked')
    const suspendedAccount = apifyApiError(403, 'user-account-suspended', 'blocked')
    const suspendedService = apifyApiError(403, 'service-suspended', 'blocked')
    const monthlyMessage = new Error('Your account has reached its monthly usage limit')
    const suspendedMessage = new Error('This service is suspended for your account')
    const usageAtPaymentRequired = Object.assign(new Error('Usage limit exceeded'), {
      statusCode: 402,
    })

    for (const error of [
      usageLimitType,
      suspendedAccount,
      suspendedService,
      monthlyMessage,
      suspendedMessage,
      usageAtPaymentRequired,
    ]) {
      assert.equal(isApifyUsageLimitError(error), true, String(error))
    }

    for (const error of [
      schemaValidationError(),
      apifyApiError(429, 'rate-limit-exceeded', 'Rate limit exceeded, retry later'),
      apifyApiError(403, 'insufficient-permissions', 'You cannot start this Actor'),
      Object.assign(new Error('Usage limit exceeded'), { statusCode: 400 }),
      new Error('connection reset'),
      new Error('Schema validation failed'),
      null,
      'usage limit',
    ]) {
      assert.equal(isApifyUsageLimitError(error), false, String(error))
    }
  })

  await t.test('a usage limit at start stops every later Actor start', async () => {
    const { deps, state } = buildDeps({
      startErrorFor: (run) => (run.source === 'glints' ? usageLimitError() : undefined),
    })
    const result = await executeSync(planWithSources(['glints', 'kalibrr', 'linkedin']), deps)

    assert.deepEqual(
      state.startAttempts.map((run) => run.label),
      ['glints'],
    )
    assert.equal(state.started.length, 0)
    assert.equal(state.reads.length, 0)
    assert.equal(state.upserts.length, 0)
    assert.equal(result.sources.length, 1)
    assert.equal(result.sources[0]!.failed, true)
    assert.equal(result.usageLimitReached, true)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
    assert.ok(result.failures.includes('glints: Apify usage limit reached'))
    assert.equal(result.requirements, null)
    assert.equal(result.ingestion, null)
    assert.equal(state.ingested, 0)
  })

  await t.test('a usage limit on the first keyword skips the remaining keywords', async () => {
    const { deps, state } = buildDeps({
      startErrorFor: (run) => (run.label === 'jobstreet:backend' ? usageLimitError() : undefined),
    })
    const result = await executeSync(planWithSources(['jobstreet']), deps)

    assert.deepEqual(
      state.startAttempts.map((run) => run.label),
      ['jobstreet:backend'],
    )
    assert.equal(state.started.length, 0)
    assert.equal(result.sources.length, 1)
    assert.equal(result.sources[0]!.failed, true)
    assert.equal(result.usageLimitReached, true)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('a usage limit while polling still imports the partial dataset', async () => {
    const { deps, state } = buildDeps({
      waitErrorFor: (run) => (run.source === 'glints' ? usageLimitError() : undefined),
      readFor: () => ({
        itemCount: 2,
        jobs: [job('glints', 'limit-1'), job('glints', 'limit-2')],
        rejectedItems: [],
      }),
      pending: [pendingJob('glints', 'limit-1')],
    })
    const result = await executeSync(planWithSources(['glints', 'kalibrr']), deps)
    const source = result.sources[0]!
    const run = source.runs[0]!

    // The blocked run started, its dataset was read, and no later run was started.
    assert.deepEqual(
      state.startAttempts.map((entry) => entry.label),
      ['glints'],
    )
    assert.equal(state.started.length, 1)
    assert.equal(state.reads.length, 1)
    assert.equal(state.upserts.length, 1)
    assert.equal(state.upserts[0]!.jobs.length, 2)
    assert.equal(source.inserted, 2)
    assert.equal(source.partial, true)
    assert.equal(run.status, null)
    assert.equal(run.stored, 2)
    assert.equal(run.read, 2)
    assert.equal(run.accepted, 2)
    assert.equal(run.partial, true)
    assert.equal(
      run.failure,
      'Apify usage limit reached; imported 2 valid item(s) from the partial dataset',
    )
    // Downstream work still runs for the imported jobs, within the usual limits.
    assert.equal(state.listed, 1)
    assert.equal(result.requirements?.attempted, 1)
    assert.equal(state.ingested, 1)
    assert.equal(result.usageLimitReached, true)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('a usage limit while polling the first keyword skips the rest', async () => {
    const { deps, state } = buildDeps({
      waitErrorFor: (run) => (run.label === 'jobstreet:backend' ? usageLimitError() : undefined),
    })
    const result = await executeSync(planWithSources(['jobstreet']), deps)

    assert.deepEqual(
      state.startAttempts.map((run) => run.label),
      ['jobstreet:backend'],
    )
    assert.equal(state.started.length, 1)
    assert.equal(state.reads.length, 1)
    assert.equal(result.usageLimitReached, true)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('an ordinary Actor failure does not trigger the guard', async () => {
    const { deps, state } = buildDeps({
      waitErrorFor: (run) => (run.source === 'glints' ? schemaValidationError() : undefined),
    })
    const result = await executeSync(planWithSources(['glints', 'kalibrr']), deps)

    assert.deepEqual(
      state.startAttempts.map((run) => run.label),
      ['glints', 'kalibrr'],
    )
    assert.equal(result.usageLimitReached, false)
    assert.equal(result.sources.length, 2)
    assert.equal(result.sources[0]!.failed, true)
    assert.equal(result.sources[1]!.failed, false)
    assert.equal(state.upserts.length, 1)
    assert.ok(result.failures.includes('glints: Actor run or dataset read failed'))
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
  })

  await t.test('the final report stays safe and exits non-zero', async () => {
    const secret = 'ACCOUNT-DETAILS-MUST-NOT-LEAK'
    const blocked = apifyApiError(403, 'usage-limit-exceeded', `Usage limit reached for ${secret}`)
    const { deps } = buildDeps({ startErrorFor: () => blocked })
    const result = await executeSync(planWithSources(['glints']), deps)
    const report = formatSyncReport(result)

    assert.equal(result.usageLimitReached, true)
    assert.equal(result.ok, false)
    assert.equal(syncExitCode(result), 1)
    assert.doesNotMatch(report, /ACCOUNT-DETAILS-MUST-NOT-LEAK/u)
    assert.match(report, /Apify usage limit reached/u)
    assert.match(report, /glints: inserted=0 updated=0 rejected=0 FAILED/u)
    assert.match(report, /Apify usage limit reached; no further Actor runs were started/u)
    assert.match(report, /Job sync completed with failures/u)
  })
})

test('extracts requirements only for pending jobs and keeps going after failures', async () => {
  const pending = [
    pendingJob('glints', 'ok-1'),
    pendingJob('glints', 'empty-1'),
    pendingJob('linkedin', 'fail-1'),
  ]
  const { deps, state } = buildDeps({
    pending,
    extractFor: async (pendingJobEntry) => {
      if (pendingJobEntry.sourceId === 'fail-1') {
        throw new Error('provider said: authorization failed for key sk-live-secret')
      }
      if (pendingJobEntry.sourceId === 'empty-1') return []
      return [REQUIREMENT]
    },
  })

  const result = await executeSync(planWithSources(['glints']), deps)

  assert.deepEqual(result.requirements, {
    pending: 3,
    attempted: 3,
    requests: 3,
    saved: 1,
    empty: 1,
    failed: 1,
    skippedExhausted: 0,
    skippedCoolingDown: 0,
    deferred: 0,
    modelUses: [
      {
        source: 'glints',
        sourceId: 'ok-1',
        modelId: 'fixture-model',
        outcome: 'saved',
        saved: 1,
      },
      {
        source: 'glints',
        sourceId: 'empty-1',
        modelId: 'fixture-model',
        outcome: 'empty',
        saved: 0,
      },
    ],
  })
  assert.deepEqual(
    state.saves.map((saved) => saved.jobId),
    ['id-ok-1'],
  )
  assert.deepEqual(state.recorded, [
    { jobId: 'id-ok-1', outcome: 'saved' },
    { jobId: 'id-empty-1', outcome: 'empty' },
    { jobId: 'id-fail-1', outcome: 'failed' },
  ])
  assert.equal(state.ingested, 1)
  assert.ok(
    result.failures.includes(
      'requirements linkedin:fail-1: Job requirement extraction failed with an unrecognised error; no results returned',
    ),
  )
  assert.doesNotMatch(JSON.stringify(result), /sk-live-secret/u)
})

test('bounds requirement-extraction model calls per sync', async (t) => {
  const pending = Array.from({ length: 5 }, (_, index) => pendingJob('glints', `p-${index}`))

  await t.test('only the configured number of jobs consumes a model call', async () => {
    const { deps, state } = buildDeps({ pending })
    const plan: SyncPlan = {
      ...planWithSources(['glints']),
      extraction: { ...DEFAULT_EXTRACTION_POLICY, maxCalls: 2 },
    }

    const result = await executeSync(plan, deps)

    assert.equal(state.extracted.length, 2)
    assert.deepEqual(state.extracted, ['id-p-0', 'id-p-1'])
    assert.equal(result.requirements?.pending, 5)
    assert.equal(result.requirements?.attempted, 2)
    assert.equal(result.requirements?.saved, 2)
    assert.equal(result.requirements?.deferred, 3)
    assert.equal(result.requirements?.skippedCoolingDown, 0)
  })

  await t.test('no pending job means no model call at all', async () => {
    const { deps, state } = buildDeps()
    const result = await executeSync(planWithSources(['glints']), deps)
    assert.equal(state.extracted.length, 0)
    assert.equal(result.requirements?.pending, 0)
    assert.equal(result.requirements?.attempted, 0)
    assert.equal(result.requirements?.deferred, 0)
  })
})

test('shares one request limit across fallbacks and reports the winning model', async () => {
  const pending = Array.from({ length: 5 }, (_, index) => pendingJob('glints', `f-${index}`))
  const { deps, state } = buildDeps({
    pending,
    extractFor: async (entry, budget) => {
      if (entry.sourceId === 'f-0') {
        // Simulate a failed primary: the fallback spends a second request.
        budget.consume()
      }
      return [REQUIREMENT]
    },
    modelFor: (entry) => (entry.sourceId === 'f-0' ? 'deepseek-v4.1-flash' : 'gpt-6-luna'),
  })
  const plan: SyncPlan = {
    ...planWithSources(['glints']),
    extraction: { ...DEFAULT_EXTRACTION_POLICY, maxCalls: 3 },
  }

  const result = await executeSync(plan, deps)

  assert.equal(result.requirements?.attempted, 2)
  assert.equal(result.requirements?.requests, 3)
  assert.equal(result.requirements?.saved, 2)
  // Two eligible jobs beyond the plan plus the candidate that could not start.
  assert.equal(result.requirements?.deferred, 3)
  assert.deepEqual(state.extracted, ['id-f-0', 'id-f-1'])
  assert.deepEqual(state.budgets, [2, 3])
  assert.deepEqual(
    result.requirements?.modelUses.map((use) => [use.sourceId, use.modelId]),
    [
      ['f-0', 'deepseek-v4.1-flash'],
      ['f-1', 'gpt-6-luna'],
    ],
  )

  const report = formatSyncReport(result)
  assert.match(report, /requests=3/u)
  assert.match(report, /requirements model glints:f-0 deepseek-v4\.1-flash outcome=saved saved=1/u)
  assert.match(report, /requirements model glints:f-1 gpt-6-luna outcome=saved saved=1/u)
})

test('bounds and cools down retries for zero-result and failed extractions', async (t) => {
  const start = Date.parse('2026-11-30T00:00:00.000Z')
  const policy: ExtractionPolicy = {
    maxCalls: 10,
    maxAttempts: 2,
    cooldownMs: 24 * 60 * 60 * 1000,
  }

  await t.test('selects eligible jobs and reports why others are skipped', () => {
    const pending = [
      pendingJob('glints', 'fresh'),
      pendingJob('glints', 'cooling'),
      pendingJob('glints', 'exhausted'),
      pendingJob('glints', 'due'),
    ]
    const attempts: ExtractionAttemptRecord[] = [
      {
        jobId: 'id-cooling',
        attempts: 1,
        lastOutcome: 'empty',
        lastAttemptAt: new Date(start - 1_000).toISOString(),
        nextAttemptAt: new Date(start + 60_000).toISOString(),
      },
      {
        jobId: 'id-exhausted',
        attempts: 2,
        lastOutcome: 'failed',
        lastAttemptAt: new Date(start - 1_000).toISOString(),
        nextAttemptAt: null,
      },
      {
        jobId: 'id-due',
        attempts: 1,
        lastOutcome: 'failed',
        lastAttemptAt: new Date(start - 1_000).toISOString(),
        nextAttemptAt: new Date(start - 1).toISOString(),
      },
    ]

    const batch = planExtractionBatch(pending, attempts, policy, start)

    assert.deepEqual(
      batch.candidates.map((job) => job.sourceId),
      ['fresh', 'due'],
    )
    assert.equal(batch.coolingDown, 1)
    assert.equal(batch.exhausted, 1)
    assert.equal(batch.deferred, 0)
  })

  await t.test('the call limit defers eligible jobs without losing them', () => {
    const pending = Array.from({ length: 4 }, (_, index) => pendingJob('glints', `p-${index}`))
    const batch = planExtractionBatch(pending, [], { ...policy, maxCalls: 1 }, start)
    assert.equal(batch.candidates.length, 1)
    assert.equal(batch.deferred, 3)
  })

  await t.test('a daily run does not re-bill until the cooldown elapses, then stops', async () => {
    let clock = start
    const pending = [pendingJob('glints', 'empty-1'), pendingJob('glints', 'fail-1')]
    const { deps, state } = buildDeps({
      pending,
      now: () => clock,
      extractFor: async (entry) => {
        if (entry.sourceId === 'fail-1') throw new Error('provider unavailable')
        return []
      },
    })
    const plan: SyncPlan = { ...planWithSources(['glints']), extraction: policy }

    const first = await executeSync(plan, deps)
    assert.equal(first.requirements?.attempted, 2)
    assert.equal(first.requirements?.empty, 1)
    assert.equal(first.requirements?.failed, 1)
    assert.equal(state.attempts.length, 2)
    assert.ok(state.attempts.every((record) => record.attempts === 1))

    // The same day: both jobs are cooling down, so no second model call is billed.
    const second = await executeSync(plan, deps)
    assert.equal(state.extracted.length, 2)
    assert.equal(second.requirements?.attempted, 0)
    assert.equal(second.requirements?.skippedCoolingDown, 2)

    // After the cooldown they are retried once, reaching the attempt budget.
    clock = start + policy.cooldownMs + 1
    const third = await executeSync(plan, deps)
    assert.equal(third.requirements?.attempted, 2)
    assert.ok(state.attempts.every((record) => record.attempts === 2))
    assert.ok(state.attempts.every((record) => record.nextAttemptAt === null))

    // Exhausted jobs are never retried again, even long after the cooldown.
    clock = start + 10 * policy.cooldownMs
    const fourth = await executeSync(plan, deps)
    assert.equal(state.extracted.length, 4)
    assert.equal(fourth.requirements?.attempted, 0)
    assert.equal(fourth.requirements?.skippedExhausted, 2)
  })

  await t.test('a later success clears the retry record', async () => {
    let clock = start
    let calls = 0
    const pending = [pendingJob('glints', 'flaky')]
    const { deps, state } = buildDeps({
      pending,
      now: () => clock,
      extractFor: async () => {
        calls += 1
        return calls === 1 ? [] : [REQUIREMENT]
      },
    })
    const plan: SyncPlan = { ...planWithSources(['glints']), extraction: policy }

    await executeSync(plan, deps)
    assert.equal(state.attempts.length, 1)

    clock = start + policy.cooldownMs + 1
    const retried = await executeSync(plan, deps)
    assert.equal(retried.requirements?.saved, 1)
    assert.equal(state.attempts.length, 0)
  })

  await t.test('an unreadable attempt history skips extraction instead of re-billing', async () => {
    const pending = [pendingJob('glints', 'p-1')]
    const { deps, state } = buildDeps({
      pending,
      extractFor: async () => [REQUIREMENT],
    })
    deps.listAttempts = () => {
      throw new Error('attempt table unavailable')
    }

    const result = await executeSync(planWithSources(['glints']), deps)

    assert.equal(state.extracted.length, 0)
    assert.equal(result.requirements?.attempted, 0)
    assert.ok(
      result.failures.includes('could not read extraction attempt history; extraction skipped'),
    )
  })
})

test('reports only safe counts and statuses', async () => {
  const secret = 'UNIQUE-SECRET-DESCRIPTION'
  const { deps } = buildDeps({
    readFor: (run) => ({
      itemCount: 1,
      jobs: [job(run.source, run.label, secret)],
      rejectedItems: [],
    }),
  })
  const plan = planSync({ jobstreetKeywords: ['backend'] })
  const result = await executeSync(plan, deps)

  const report = formatSyncReport(result)
  const planText = formatSyncPlan(plan)
  assert.doesNotMatch(report, /UNIQUE-SECRET-DESCRIPTION/u)
  assert.doesNotMatch(planText, /UNIQUE-SECRET-DESCRIPTION/u)
  assert.match(report, /inserted=/u)
  assert.match(report, /requirements: pending=/u)
  assert.match(report, /coolingDown=\d+ exhausted=\d+ deferred=\d+/u)
  assert.match(report, /Actor spend this run: \$/u)
  assert.match(planText, /Aggregate charge cap: \$/u)
  assert.match(planText, /budget \$0\.6000/u)
  assert.match(planText, /Extraction: at most \d+ model call/u)
})
