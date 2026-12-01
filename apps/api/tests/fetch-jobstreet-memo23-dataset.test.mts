import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import { fetchJobstreetMemo23Dataset } from '../src/services/fetch-jobstreet-memo23-dataset.js'

test('reads and validates memo23 JobStreet datasets without live Apify requests', async (t) => {
  const originalToken = process.env.APIFY_API_TOKEN
  let items: unknown[] = []
  const calls: unknown[] = []
  const dataset = mock.method(ApifyClient.prototype, 'dataset', (id: string) => ({
    listItems: async (options: { limit: number }) => {
      calls.push({ id, ...options })
      return { items }
    },
  }))
  const valid = {
    jobId: '92618062',
    url: 'https://id.jobstreet.com/job/92618062',
    title: 'Platform Engineer',
    description_text: 'Run the platform.',
  }

  try {
    await t.test('imports without a token and fails lazily before dataset access', async () => {
      delete process.env.APIFY_API_TOKEN
      await assert.rejects(fetchJobstreetMemo23Dataset('dataset'), /APIFY_API_TOKEN/)
      assert.equal(calls.length, 0)
    })

    process.env.APIFY_API_TOKEN = 'offline-test-token'

    await t.test('rejects invalid arguments before dataset access', async () => {
      await assert.rejects(fetchJobstreetMemo23Dataset(' '))
      for (const limit of [0, -1, 1.5, Infinity, NaN]) {
        await assert.rejects(fetchJobstreetMemo23Dataset('dataset', limit))
      }
      assert.equal(calls.length, 0)
    })

    await t.test('maps available fields and fills unavailable ones', async () => {
      items = [{ ...valid, unknownMetadata: { debug: true }, source: 'untrusted' }]
      const result = await fetchJobstreetMemo23Dataset(' dataset ')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 5 })
      assert.deepEqual(result, {
        jobs: [
          {
            source: 'jobstreet',
            sourceId: '92618062',
            url: valid.url,
            title: valid.title,
            companyName: null,
            advertiserName: null,
            descriptionText: valid.description_text,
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
          },
        ],
        rejectedItems: [],
      })
    })

    await t.test('preserves supplied values including an exact salary-free shape', async () => {
      items = [
        {
          ...valid,
          jobId: 42,
          company: 'Example Co',
          location: 'Jakarta, Indonesia',
          workType: 'Full time',
          workArrangements: ['On-site', 'Hybrid'],
          postedAt_iso: '2026-11-20T03:00:00Z',
          scrapedAt: '2026-11-21T03:00:00Z',
        },
      ]
      const { jobs } = await fetchJobstreetMemo23Dataset('dataset', 1)
      const job = jobs[0]!
      assert.equal(job.sourceId, '42')
      assert.equal(job.companyName, 'Example Co')
      assert.equal(job.location, 'Jakarta, Indonesia')
      assert.deepEqual(job.workTypes, ['Full time'])
      assert.deepEqual(job.workArrangements, ['On-site', 'Hybrid'])
      assert.equal(job.listedAt, '2026-11-20T03:00:00Z')
      assert.equal(job.scrapedAt, '2026-11-21T03:00:00Z')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 1 })
    })

    await t.test('accepts id or jobId and prefers id when both exist', async () => {
      items = [
        { ...valid, id: 'id-only', jobId: undefined },
        { ...valid, id: 'id-wins', jobId: 'job-id-loses' },
        { ...valid, id: undefined, jobId: 7 },
        { ...valid, id: undefined, jobId: undefined, sourceId: 'untrusted-source-id' },
      ]
      const { jobs, rejectedItems } = await fetchJobstreetMemo23Dataset('dataset', 4)
      assert.deepEqual(
        jobs.map(({ sourceId }) => sourceId),
        ['id-only', 'id-wins', '7'],
      )
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [3],
      )
      assert.match(rejectedItems[0]!.reasons.join(), /Expected a non-empty id or jobId/)
    })

    await t.test('never falls back to jobId when id is malformed', async () => {
      items = [
        { ...valid, id: '   ', jobId: 'fallback' },
        { ...valid, id: '', jobId: 'fallback' },
        { ...valid, id: 1.5, jobId: 'fallback' },
      ]
      const { jobs, rejectedItems } = await fetchJobstreetMemo23Dataset('dataset')
      assert.equal(jobs.length, 0)
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [0, 1, 2],
      )
      assert.ok(rejectedItems.every(({ reasons }) => reasons.join().includes('id:')))
    })

    await t.test('normalizes list-like fields and drops blank entries', async () => {
      items = [
        { ...valid, workType: ['  Contract ', ''], workArrangements: 'Remote' },
        { ...valid, workType: '   ', workArrangements: [] },
        { ...valid, workType: null, workArrangements: null },
      ]
      const { jobs } = await fetchJobstreetMemo23Dataset('dataset')
      assert.deepEqual(
        jobs.map(({ workTypes, workArrangements }) => ({ workTypes, workArrangements })),
        [
          { workTypes: ['Contract'], workArrangements: ['Remote'] },
          { workTypes: [], workArrangements: [] },
          { workTypes: [], workArrangements: [] },
        ],
      )
    })

    await t.test('never reads apiSearchToken or raw', async () => {
      items = [
        {
          ...valid,
          apiSearchToken: 'secret-token-value',
          raw: { token: 'secret-raw-value', nested: { deep: true } },
        },
      ]
      const { jobs } = await fetchJobstreetMemo23Dataset('dataset')
      assert.equal(jobs.length, 1)
      const serialized = JSON.stringify(jobs)
      assert.ok(!serialized.includes('secret-token-value'))
      assert.ok(!serialized.includes('secret-raw-value'))
      assert.ok(!serialized.includes('apiSearchToken'))
      assert.ok(!('raw' in jobs[0]!))
    })

    await t.test('never infers salary from salary-like fields', async () => {
      items = [
        {
          ...valid,
          salary: 'IDR 10,000,000',
          salaryLabel: 'Rp 10-15 juta per bulan',
          salaryCurrency: 'IDR',
        },
      ]
      const { jobs } = await fetchJobstreetMemo23Dataset('dataset')
      const job = jobs[0]!
      assert.equal(job.salaryMin, null)
      assert.equal(job.salaryMax, null)
      assert.equal(job.salaryCurrency, null)
      assert.equal(job.salaryPeriod, null)
    })

    await t.test('returns valid jobs separately from field-specific rejections', async () => {
      items = [
        valid,
        ...[
          { jobId: undefined },
          { jobId: ' ' },
          { url: 'invalid' },
          { url: 'ftp://example.com/job/1' },
          { title: '' },
          { description_text: '   ' },
          { description_text: undefined },
        ].map((override) => ({ ...valid, ...override })),
        null,
      ]
      const { jobs, rejectedItems } = await fetchJobstreetMemo23Dataset('dataset', 9)
      assert.equal(jobs.length, 1)
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [1, 2, 3, 4, 5, 6, 7, 8],
      )
      assert.match(rejectedItems[0]!.reasons.join(), /jobId:/)
      assert.match(rejectedItems[2]!.reasons.join(), /url:/)
      assert.match(rejectedItems[4]!.reasons.join(), /title:/)
      assert.match(rejectedItems[5]!.reasons.join(), /description_text:/)
      assert.match(rejectedItems[6]!.reasons.join(), /description_text:/)
      assert.ok(rejectedItems.every(({ reasons }) => reasons.length > 0))
    })

    await t.test('handles an empty dataset', async () => {
      items = []
      assert.deepEqual(await fetchJobstreetMemo23Dataset('dataset'), {
        jobs: [],
        rejectedItems: [],
      })
    })

    await t.test('rejects malformed response envelopes', async () => {
      items = null as unknown as unknown[]
      await assert.rejects(fetchJobstreetMemo23Dataset('dataset'))
    })

    await t.test('propagates dataset access failures', async () => {
      dataset.mock.mockImplementation(() => ({
        listItems: async () => {
          throw new Error('Dataset unavailable')
        },
      }))
      await assert.rejects(fetchJobstreetMemo23Dataset('dataset'), /Dataset unavailable/)
    })
  } finally {
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
