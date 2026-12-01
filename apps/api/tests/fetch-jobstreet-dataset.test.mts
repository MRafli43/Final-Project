import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import { fetchJobstreetDataset } from '../src/services/fetch-jobstreet-dataset.js'

test('reads and validates existing datasets without live Apify requests', async (t) => {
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
    id: '123',
    url: 'https://id.jobstreet.com/job/123',
    title: 'Software Engineer',
    description_text: 'Build software.',
  }

  try {
    await t.test('imports without a token and fails lazily before dataset access', async () => {
      delete process.env.APIFY_API_TOKEN
      await assert.rejects(fetchJobstreetDataset('dataset'), /APIFY_API_TOKEN/)
      assert.equal(calls.length, 0)
    })

    process.env.APIFY_API_TOKEN = 'offline-test-token'

    await t.test('rejects invalid arguments before dataset access', async () => {
      await assert.rejects(fetchJobstreetDataset(' '))
      for (const limit of [0, -1, 1.5, Infinity, NaN]) {
        await assert.rejects(fetchJobstreetDataset('dataset', limit))
      }
      assert.equal(calls.length, 0)
    })

    await t.test('allowlists fields and preserves missing values as null', async () => {
      items = [{ ...valid, raw: { debug: 'excluded' }, source: 'untrusted' }]
      const result = await fetchJobstreetDataset(' dataset ')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 5 })
      assert.deepEqual(result, {
        jobs: [
          {
            source: 'jobstreet',
            sourceId: '123',
            url: valid.url,
            title: valid.title,
            descriptionText: valid.description_text,
            companyName: null,
            advertiserName: null,
            location: null,
            workTypes: null,
            workArrangements: null,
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

    await t.test('preserves supplied values including zero and empty arrays', async () => {
      const optional = {
        companyName: 'Company',
        advertiserName: 'Advertiser',
        location: 'Jakarta',
        workTypes: ['Full time'],
        workArrangements: [],
        salaryMin: 0,
        salaryMax: 100,
        salaryCurrency: 'IDR',
        salaryPeriod: 'month',
        listedAt: '2026-11-01',
        expiresAt: null,
        scrapedAt: '2026-11-26',
      }
      items = [
        {
          ...valid,
          id: 123,
          company_name: optional.companyName,
          advertiser_name: optional.advertiserName,
          location: optional.location,
          work_types: optional.workTypes,
          work_arrangements: optional.workArrangements,
          salary_min: optional.salaryMin,
          salary_max: optional.salaryMax,
          salary_currency: optional.salaryCurrency,
          salary_period: optional.salaryPeriod,
          listing_date: optional.listedAt,
          expires_at: optional.expiresAt,
          scraped_at: optional.scrapedAt,
        },
      ]
      const { jobs } = await fetchJobstreetDataset('dataset', 1)
      assert.deepEqual(jobs, [
        {
          source: 'jobstreet',
          sourceId: '123',
          url: valid.url,
          title: valid.title,
          descriptionText: valid.description_text,
          ...optional,
        },
      ])
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 1 })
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
          { description_text: ' ' },
          { salary_min: '100' },
        ].map((override) => ({ ...valid, ...override })),
        null,
      ]
      const { jobs, rejectedItems } = await fetchJobstreetDataset('dataset', 9)
      assert.equal(jobs.length, 1)
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [1, 2, 3, 4, 5, 6, 7, 8],
      )
      assert.match(rejectedItems[0]!.reasons.join(), /id:/)
      assert.match(rejectedItems[2]!.reasons.join(), /url:/)
      assert.match(rejectedItems[5]!.reasons.join(), /description_text:/)
      assert.ok(rejectedItems.every(({ reasons }) => reasons.length > 0))
    })

    await t.test(
      'rejects missing or null source descriptions despite camelCase values',
      async () => {
        items = [undefined, null, ''].map((description_text) => ({
          ...valid,
          description_text,
          descriptionText: 'Must not be used as a fallback.',
        }))
        const { jobs, rejectedItems } = await fetchJobstreetDataset('dataset')
        assert.deepEqual(jobs, [])
        assert.equal(rejectedItems.length, 3)
        assert.ok(
          rejectedItems.every(({ reasons }) =>
            reasons.some((reason) => reason.startsWith('description_text:')),
          ),
        )
      },
    )

    await t.test('handles an empty dataset', async () => {
      items = []
      assert.deepEqual(await fetchJobstreetDataset('dataset'), { jobs: [], rejectedItems: [] })
    })

    await t.test('rejects malformed response envelopes', async () => {
      items = null as unknown as unknown[]
      await assert.rejects(fetchJobstreetDataset('dataset'))
    })

    await t.test('propagates dataset access failures', async () => {
      dataset.mock.mockImplementation(() => ({
        listItems: async () => {
          throw new Error('Dataset unavailable')
        },
      }))
      await assert.rejects(fetchJobstreetDataset('dataset'), /Dataset unavailable/)
    })
  } finally {
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
