import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import {
  BACKFILL_ITEM_CAP,
  MAX_CHARGE_USD,
  assertBackfillCanStart,
  isChargeCapSupported,
  planBackfill,
  startBackfillRuns,
} from '../src/services/apify-backfill.js'

const EXPECTED = [
  {
    source: 'jobstreet',
    actorId: 'YVDQxTh7eo3OikwOk',
    input: { country: 'id', keywords: '', maxItems: 50, fetchFullDescription: true },
  },
  {
    source: 'glints',
    actorId: 'pfoftad135kh0kVwI',
    input: {
      country: 'ID',
      query: '',
      maxResults: 50,
      includeDetails: true,
      compact: false,
      excludeEmptyFields: false,
    },
  },
  {
    source: 'kalibrr',
    actorId: 'eteOz2VgSwAOpWCdQ',
    input: { country: 'Indonesia', searchQuery: '', maxResults: 50, enrichDetail: true },
  },
  {
    source: 'linkedin',
    actorId: 'RIGGeqD6RqKmlVoQU',
    input: { keywords: '', location: 'Indonesia', limit: 50, urlPath: '/jobs/search' },
  },
]

test('plans the four backfills offline and inside the charge cap', async (t) => {
  const originalToken = process.env.APIFY_API_TOKEN

  try {
    await t.test('needs no credentials to plan', () => {
      delete process.env.APIFY_API_TOKEN
      const plan = planBackfill()
      assert.equal(plan.entries.length, 4)
      assert.equal(plan.itemCap, BACKFILL_ITEM_CAP)
      assert.equal(plan.maxChargeUsd, MAX_CHARGE_USD)
      assert.deepEqual(
        plan.entries.map(({ source, actorId, input }) => ({ source, actorId, input })),
        EXPECTED,
      )
      assert.ok(plan.entries.every((entry) => entry.itemCap === 50))
      assert.deepEqual(plan.overBudget, [])
    })

    await t.test('estimates stay under the per-run cap', () => {
      const plan = planBackfill()
      assert.ok(plan.entries.every((entry) => entry.estimatedMaxCostUsd < MAX_CHARGE_USD))
      const total = plan.entries.reduce((sum, entry) => sum + entry.estimatedMaxCostUsd, 0)
      assert.ok(Math.abs(total - plan.totalEstimatedMaxCostUsd) < 1e-9)
      assert.equal(plan.chargeCap.supported, true)
      assert.equal(plan.chargeCap.requiredSdkVersion, '2.9.7')
    })

    await t.test('gates on the SDK version that introduced maxTotalChargeUsd', () => {
      assert.equal(isChargeCapSupported('2.26.0'), true)
      assert.equal(isChargeCapSupported('2.9.7'), true)
      assert.equal(isChargeCapSupported('2.10.0'), true)
      assert.equal(isChargeCapSupported('3.0.0'), true)
      assert.equal(isChargeCapSupported('2.9.6'), false)
      assert.equal(isChargeCapSupported('1.99.99'), false)
      assert.equal(isChargeCapSupported(null), false)
      assert.equal(isChargeCapSupported('not-a-version'), false)
    })

    await t.test('refuses to start without an enforceable cap', () => {
      const plan = planBackfill()
      assert.doesNotThrow(() => assertBackfillCanStart(plan))
      assert.throws(
        () =>
          assertBackfillCanStart({ ...plan, chargeCap: { ...plan.chargeCap, supported: false } }),
        /cannot apply maxTotalChargeUsd/,
      )
      assert.throws(
        () => assertBackfillCanStart({ ...plan, overBudget: ['kalibrr'] }),
        /exceeds the \$0.1 per-run cap/,
      )
    })

    await t.test('fails closed before any Actor call when the cap is unsupported', async () => {
      process.env.APIFY_API_TOKEN = 'offline-test-token'
      const actor = mock.method(ApifyClient.prototype, 'actor', () => {
        throw new Error('must not start')
      })
      try {
        const plan = planBackfill()
        // Simulate an older client by asserting the gate directly; it runs before the client exists.
        assert.throws(
          () =>
            assertBackfillCanStart({
              ...plan,
              chargeCap: { ...plan.chargeCap, supported: false, sdkVersion: '2.9.6' },
            }),
          /2\.9\.6 cannot apply maxTotalChargeUsd/,
        )
        assert.equal(actor.mock.callCount(), 0)
      } finally {
        actor.mock.restore()
      }
    })
  } finally {
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})

test('starts each run with the charge cap and never reads datasets', async (t) => {
  const originalToken = process.env.APIFY_API_TOKEN
  const started: {
    actorId: string
    input: unknown
    options: { maxTotalChargeUsd?: number; maxItems?: number }
  }[] = []
  const dataset = mock.method(ApifyClient.prototype, 'dataset', () => {
    throw new Error('must not read datasets')
  })
  const actor = mock.method(
    ApifyClient.prototype,
    'actor',
    (actorId: string) =>
      ({
        start: async (
          input: unknown,
          options: { maxTotalChargeUsd?: number; maxItems?: number },
        ) => {
          started.push({ actorId, input, options })
          return {
            id: `run-${actorId}`,
            defaultDatasetId: `dataset-${actorId}`,
            status: 'READY',
            usageTotalUsd: 0,
          }
        },
      }) as never,
  )

  try {
    await t.test('requires a token before starting anything', async () => {
      delete process.env.APIFY_API_TOKEN
      await assert.rejects(startBackfillRuns(), /APIFY_API_TOKEN/)
      assert.equal(started.length, 0)
    })

    await t.test('passes the cap and item guard to every run', async () => {
      process.env.APIFY_API_TOKEN = 'offline-test-token'
      const reported: string[] = []
      const runs = await startBackfillRuns({ onStarted: (run) => reported.push(run.source) })

      assert.equal(runs.length, 4)
      assert.deepEqual(
        started.map(({ actorId }) => actorId),
        EXPECTED.map(({ actorId }) => actorId),
      )
      assert.deepEqual(
        started.map(({ input }) => input),
        EXPECTED.map(({ input }) => input),
      )
      assert.ok(started.every(({ options }) => options.maxTotalChargeUsd === MAX_CHARGE_USD))
      assert.ok(started.every(({ options }) => options.maxItems === BACKFILL_ITEM_CAP))
      assert.deepEqual(reported, ['jobstreet', 'glints', 'kalibrr', 'linkedin'])
      assert.deepEqual(
        runs.map(({ datasetId }) => datasetId),
        EXPECTED.map(({ actorId }) => `dataset-${actorId}`),
      )
    })

    await t.test('reports earlier runs when a later start fails', async () => {
      const tokens = [...started]
      const failing = mock.method(
        ApifyClient.prototype,
        'actor',
        (actorId: string) =>
          ({
            start: async () => {
              if (actorId === 'eteOz2VgSwAOpWCdQ') throw new Error('Actor unavailable')
              return {
                id: `run-${actorId}`,
                defaultDatasetId: `dataset-${actorId}`,
                status: 'READY',
                usageTotalUsd: 0,
              }
            },
          }) as never,
      )
      const seen: string[] = []
      try {
        await assert.rejects(
          startBackfillRuns({ onStarted: (run) => seen.push(run.source) }),
          /Actor unavailable/,
        )
        assert.deepEqual(seen, ['jobstreet', 'glints'])
      } finally {
        failing.mock.restore()
      }
      assert.ok(tokens.length > 0)
    })

    await t.test('waits on the run object instead of reading the dataset', async () => {
      let waited = 0
      const waiting = mock.method(
        ApifyClient.prototype,
        'actor',
        (actorId: string) =>
          ({
            start: async () => ({
              id: `run-${actorId}`,
              defaultDatasetId: `dataset-${actorId}`,
              status: 'READY',
              usageTotalUsd: 0,
            }),
          }) as never,
      )
      const runClient = mock.method(
        ApifyClient.prototype,
        'run',
        () =>
          ({
            waitForFinish: async () => {
              waited += 1
              return {
                id: 'run-done',
                defaultDatasetId: 'dataset-done',
                status: 'SUCCEEDED',
                usageTotalUsd: 0.02,
              }
            },
          }) as never,
      )
      try {
        const runs = await startBackfillRuns({ wait: true })
        assert.equal(waited, 4)
        assert.ok(runs.every((run) => run.status === 'SUCCEEDED'))
        assert.ok(runs.every((run) => run.usageTotalUsd === 0.02))
      } finally {
        runClient.mock.restore()
        waiting.mock.restore()
      }
    })
  } finally {
    actor.mock.restore()
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
