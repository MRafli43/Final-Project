import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { ApifyClient } from 'apify-client'
import { fetchKalibrrDataset } from '../src/services/fetch-kalibrr-dataset.js'

test('reads and validates Kalibrr datasets without live Apify requests', async (t) => {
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
    id: 'k1',
    url: 'https://www.kalibrr.com/c/example/jobs/1',
    title: 'Backend Engineer',
    descriptionText: 'Build services.',
  }

  try {
    await t.test('imports without a token and fails lazily before dataset access', async () => {
      delete process.env.APIFY_API_TOKEN
      await assert.rejects(fetchKalibrrDataset('dataset'), /APIFY_API_TOKEN/)
      assert.equal(calls.length, 0)
    })

    process.env.APIFY_API_TOKEN = 'offline-test-token'

    await t.test('rejects invalid arguments before dataset access', async () => {
      await assert.rejects(fetchKalibrrDataset(' '))
      for (const limit of [0, -1, 1.5, Infinity, NaN]) {
        await assert.rejects(fetchKalibrrDataset('dataset', limit))
      }
      assert.equal(calls.length, 0)
    })

    await t.test('allowlists fields and preserves missing values as null', async () => {
      items = [{ ...valid, scrapedAt: 'ignored', source: 'untrusted', raw: { debug: 'x' } }]
      const result = await fetchKalibrrDataset(' dataset ')
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 5 })
      assert.deepEqual(result, {
        jobs: [
          {
            source: 'kalibrr',
            sourceId: 'k1',
            url: valid.url,
            title: valid.title,
            companyName: null,
            descriptionText: 'Description:\nBuild services.',
            location: null,
            tenure: null,
            publishDateISO: null,
            closingDate: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            salaryInterval: null,
          },
        ],
        rejectedItems: [],
      })
    })

    await t.test('preserves supplied values including zero', async () => {
      items = [
        {
          ...valid,
          id: 42,
          company: 'Example Co',
          location: 'Jakarta',
          tenure: 'Full time',
          publishDateISO: '2026-11-01',
          closingDate: '2026-12-01',
          salaryMin: 0,
          salaryMax: 100,
          salaryCurrency: 'IDR',
          salaryInterval: 'month',
        },
      ]
      const { jobs } = await fetchKalibrrDataset('dataset', 1)
      assert.deepEqual(jobs, [
        {
          source: 'kalibrr',
          sourceId: '42',
          url: valid.url,
          title: valid.title,
          companyName: 'Example Co',
          descriptionText: 'Description:\nBuild services.',
          location: 'Jakarta',
          tenure: 'Full time',
          publishDateISO: '2026-11-01',
          closingDate: '2026-12-01',
          salaryMin: 0,
          salaryMax: 100,
          salaryCurrency: 'IDR',
          salaryInterval: 'month',
        },
      ])
      assert.deepEqual(calls.at(-1), { id: 'dataset', limit: 1 })
    })

    await t.test('builds labeled sections in order and drops blank ones', async () => {
      items = [
        { ...valid, qualificationsText: '  TypeScript.  ', dutiesText: 'Design APIs.' },
        { ...valid, qualificationsText: '   ', dutiesText: '' },
      ]
      const { jobs } = await fetchKalibrrDataset('dataset')
      assert.equal(
        jobs[0]!.descriptionText,
        'Description:\nBuild services.\n\nQualifications:\nTypeScript.\n\nDuties:\nDesign APIs.',
      )
      // Whitespace-only sections contribute no heading.
      assert.equal(jobs[1]!.descriptionText, 'Description:\nBuild services.')
    })

    await t.test('falls back to `description` only when the primary text is blank', async () => {
      items = [
        { ...valid, descriptionText: undefined, description: 'Fallback body.' },
        { ...valid, descriptionText: '   ', description: 'Also used.' },
        { ...valid, descriptionText: 'Primary.', description: 'Ignored.' },
      ]
      const { jobs } = await fetchKalibrrDataset('dataset')
      assert.equal(jobs[0]!.descriptionText, 'Description:\nFallback body.')
      assert.equal(jobs[1]!.descriptionText, 'Description:\nAlso used.')
      assert.equal(jobs[2]!.descriptionText, 'Description:\nPrimary.')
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
          { salaryMin: '100' },
        ].map((override) => ({ ...valid, ...override })),
        null,
      ]
      const { jobs, rejectedItems } = await fetchKalibrrDataset('dataset', 9)
      assert.equal(jobs.length, 1)
      assert.deepEqual(
        rejectedItems.map(({ index }) => index),
        [1, 2, 3, 4, 5, 6, 7],
      )
      assert.match(rejectedItems[0]!.reasons.join(), /id:/)
      assert.match(rejectedItems[2]!.reasons.join(), /url:/)
      assert.match(rejectedItems[4]!.reasons.join(), /title:/)
      assert.match(rejectedItems[5]!.reasons.join(), /salaryMin:/)
      assert.ok(rejectedItems.every(({ reasons }) => reasons.length > 0))
    })

    await t.test('rejects records whose sections are all missing or blank', async () => {
      items = [{ ...valid, descriptionText: undefined }]
      items.push({ ...valid, descriptionText: '  ', qualificationsText: '\n', dutiesText: '' })
      const { jobs, rejectedItems } = await fetchKalibrrDataset('dataset')
      assert.deepEqual(jobs, [])
      assert.equal(rejectedItems.length, 2)
      assert.ok(
        rejectedItems.every(({ reasons }) =>
          reasons.some((reason) => reason.startsWith('descriptionText:')),
        ),
      )
    })

    await t.test('keeps a record whose only text is qualifications or duties', async () => {
      items = [
        { ...valid, descriptionText: undefined, qualificationsText: 'Only qualifications.' },
        { ...valid, descriptionText: undefined, dutiesText: 'Only duties.' },
      ]
      const { jobs } = await fetchKalibrrDataset('dataset')
      assert.deepEqual(
        jobs.map(({ descriptionText }) => descriptionText),
        ['Qualifications:\nOnly qualifications.', 'Duties:\nOnly duties.'],
      )
    })

    await t.test('handles an empty dataset', async () => {
      items = []
      assert.deepEqual(await fetchKalibrrDataset('dataset'), { jobs: [], rejectedItems: [] })
    })

    await t.test('rejects malformed response envelopes', async () => {
      items = null as unknown as unknown[]
      await assert.rejects(fetchKalibrrDataset('dataset'))
    })

    await t.test('propagates dataset access failures', async () => {
      dataset.mock.mockImplementation(() => ({
        listItems: async () => {
          throw new Error('Dataset unavailable')
        },
      }))
      await assert.rejects(fetchKalibrrDataset('dataset'), /Dataset unavailable/)
    })
  } finally {
    dataset.mock.restore()
    if (originalToken === undefined) delete process.env.APIFY_API_TOKEN
    else process.env.APIFY_API_TOKEN = originalToken
  }
})
