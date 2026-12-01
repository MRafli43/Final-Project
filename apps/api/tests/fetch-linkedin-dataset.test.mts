import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import { fetchLinkedInDataset } from '../src/services/fetch-linkedin-dataset.js'

test('reads and validates LinkedIn datasets without live Apify requests', async (t) => {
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
    id: 'li-1',
    url: 'https://www.linkedin.com/jobs/view/1',
    title: 'Platform Engineer',
    description: 'Run the platform.',
  }

  try {
    await t.test('imports without a token and fails lazily before dataset access', async () => {
      delete process.env.APIFY_API_TOKEN
      await assert.rejects(fetchLinkedInDataset('dataset'), /APIFY_API_TOKEN/)
      assert.equal(calls.length, 0)
    })

    process.env.APIFY_API_TOKEN = 'offline-test-token'

    await t.test('rejects invalid arguments before dataset access', async () => {
      await assert.rejects(fetchLinkedInDataset(' '))
      for (const limit of [0, -1, 1.5, Infinity, NaN]) {
        await assert.rejects(fetchLinkedInDataset('dataset', limit))
      }
      assert.equal(calls.length, 0)
    })

    await t.test('maps available fields and fills unavailable ones', async () => {
      items = [{ ...valid, unknownMetadata: { debug: true }, source: 'untrusted' }]
      const result = await fetchLinkedInDataset(' dataset ')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 5 })
      assert.deepEqual(result, {
        jobs: [
          {
            source: 'linkedin',
            sourceId: 'li-1',
            url: valid.url,
            title: valid.title,
            companyName: null,
            advertiserName: null,
            descriptionText: valid.description,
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

    await t.test('preserves supplied values', async () => {
      items = [
        {
          ...valid,
          id: 7,
          companyName: 'Example Co',
          location: 'Remote, ID',
          contractType: 'Full-time',
          postedDate: '2026-11-20',
        },
      ]
      const { jobs } = await fetchLinkedInDataset('dataset', 1)
      assert.equal(jobs[0]!.sourceId, '7')
      assert.equal(jobs[0]!.companyName, 'Example Co')
      assert.equal(jobs[0]!.location, 'Remote, ID')
      assert.deepEqual(jobs[0]!.workTypes, ['Full-time'])
      assert.equal(jobs[0]!.listedAt, '2026-11-20')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 1 })
    })

    await t.test('normalizes contract type and drops blank entries', async () => {
      items = [
        { ...valid, contractType: ['  Contract ', ''] },
        { ...valid, contractType: '   ' },
        { ...valid, contractType: [] },
      ]
      const { jobs } = await fetchLinkedInDataset('dataset')
      assert.deepEqual(
        jobs.map(({ workTypes }) => workTypes),
        [['Contract'], [], []],
      )
    })

    await t.test('never infers salary or work arrangement from other fields', async () => {
      items = [
        {
          ...valid,
          salary: 'USD 100,000',
          salaryRange: '$90k-$120k',
          workplaceType: 'Remote',
          remote: true,
        },
      ]
      const { jobs } = await fetchLinkedInDataset('dataset')
      const job = jobs[0]!
      assert.equal(job.salaryMin, null)
      assert.equal(job.salaryMax, null)
      assert.equal(job.salaryCurrency, null)
      assert.equal(job.salaryPeriod, null)
      assert.deepEqual(job.workArrangements, [])
    })

    await t.test('returns valid jobs separately from field-specific rejections', async () => {
      items = [
        valid,
        ...[
          { id: undefined },
          { id: ' ' },
          { url: 'invalid' },
          { url: 'ftp://example.com' },
          { title: '' },
          { description: '   ' },
          { description: undefined },
        ].map((override) => ({ ...valid, ...override })),
        null,
      ]
      const { jobs, rejectedItems } = await fetchLinkedInDataset('dataset', 9)
      assert.equal(jobs.length, 1)
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [1, 2, 3, 4, 5, 6, 7, 8],
      )
      assert.match(rejectedItems[0]!.reasons.join(), /id:/)
      assert.match(rejectedItems[2]!.reasons.join(), /url:/)
      assert.match(rejectedItems[4]!.reasons.join(), /title:/)
      assert.match(rejectedItems[5]!.reasons.join(), /description:/)
      assert.match(rejectedItems[6]!.reasons.join(), /description:/)
      assert.ok(rejectedItems.every(({ reasons }) => reasons.length > 0))
    })

    await t.test('handles an empty dataset', async () => {
      items = []
      assert.deepEqual(await fetchLinkedInDataset('dataset'), { jobs: [], rejectedItems: [] })
    })

    await t.test('rejects malformed response envelopes', async () => {
      items = null as unknown as unknown[]
      await assert.rejects(fetchLinkedInDataset('dataset'))
    })

    await t.test('propagates dataset access failures', async () => {
      dataset.mock.mockImplementation(() => ({
        listItems: async () => {
          throw new Error('Dataset unavailable')
        },
      }))
      await assert.rejects(fetchLinkedInDataset('dataset'), /Dataset unavailable/)
    })
  } finally {
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
