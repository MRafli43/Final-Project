import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { createCvRecommendRoute, type CvTextExtractor } from '../src/routes/cv-recommend.js'
import type {
  RecommendationInput,
  RecommendationResult,
  RecommendationRunner,
} from '../src/routes/recommend.js'

const fakeResult = {
  jobs: [{ id: 'job-1', title: 'Backend Engineer', score: 75 }],
  rejectedJobs: [{ id: 'job-2', reason: 'No usable requirements' }],
  notice: 'Evidence-fit estimates, not verified qualifications.',
} as unknown as RecommendationResult

const missingCv = 'Upload a PDF file in the cv field.'
const notPdf = 'The uploaded file must be a PDF.'
const tooLarge = 'The PDF must be 5 MB or smaller.'
const invalidFields = 'Invalid CV recommendation request.'
const noText =
  'The PDF has no readable text. It may be a scanned image; upload a text-based PDF instead.'

function pdfFile(bytes = 16): File {
  return new File([new Uint8Array(bytes)], 'cv.pdf', { type: 'application/pdf' })
}

function paragraph(label: string, length = 250): string {
  return `${label} ${'x'.repeat(Math.max(1, length - label.length - 1))}`
}

function post(app: Hono, fields: { cv?: string | File; targetRole?: string; level?: string } = {}) {
  const form = new FormData()
  if (fields.cv !== undefined) form.append('cv', fields.cv)
  if (fields.targetRole !== undefined) form.append('targetRole', fields.targetRole)
  if (fields.level !== undefined) form.append('level', fields.level)
  return app.request('/api/cv-recommend', { method: 'POST', body: form })
}

test('cv upload rejects non-PDF files, invalid fields, and missing uploads', async () => {
  const originalEnvironment = process.env.NODE_ENV
  let extracted = 0
  let recommended = 0
  const extractor: CvTextExtractor = async () => {
    extracted++
    return paragraph('Valid CV')
  }
  const runner: RecommendationRunner = async () => {
    recommended++
    return fakeResult
  }
  const app = new Hono().route('/api/cv-recommend', createCvRecommendRoute(extractor, runner))
  try {
    process.env.NODE_ENV = 'test'
    const cases: { fields: Parameters<typeof post>[1]; error: string }[] = [
      { fields: {}, error: missingCv },
      { fields: { cv: 'not a file' }, error: missingCv },
      {
        fields: { cv: new File(['text'], 'cv.txt', { type: 'text/plain' }) },
        error: notPdf,
      },
      { fields: { cv: pdfFile(), level: 'lead' }, error: invalidFields },
      { fields: { cv: pdfFile(), targetRole: 'a'.repeat(121) }, error: invalidFields },
      {
        fields: {
          cv: new File(['role'], 'role.txt', { type: 'text/plain' }),
          targetRole: undefined,
        },
        error: notPdf,
      },
    ]
    for (const { fields, error } of cases) {
      const response = await post(app, fields)
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error })
    }
    assert.equal(extracted, 0)
    assert.equal(recommended, 0)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('cv upload rejects oversized PDFs before extraction', async () => {
  const originalEnvironment = process.env.NODE_ENV
  let extracted = 0
  let recommended = 0
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(
      async () => {
        extracted++
        return paragraph('Valid CV')
      },
      async () => {
        recommended++
        return fakeResult
      },
    ),
  )
  try {
    process.env.NODE_ENV = 'test'
    const response = await post(app, { cv: pdfFile(5 * 1024 * 1024 + 1) })
    assert.equal(response.status, 413)
    assert.deepEqual(await response.json(), { error: tooLarge })
    assert.equal(extracted, 0)
    assert.equal(recommended, 0)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('cv upload rejects PDFs with no readable text', async () => {
  const originalEnvironment = process.env.NODE_ENV
  let recommended = 0
  const runner: RecommendationRunner = async () => {
    recommended++
    return fakeResult
  }
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(async () => paragraph('Short', 199), runner),
  )
  try {
    process.env.NODE_ENV = 'test'
    const short = await post(app, { cv: pdfFile() })
    assert.equal(short.status, 422)
    assert.deepEqual(await short.json(), { error: noText })

    const unreadable = new Hono().route(
      '/api/cv-recommend',
      createCvRecommendRoute(async () => {
        throw new Error('parser internals and a private path')
      }, runner),
    )
    const failed = await post(unreadable, { cv: pdfFile() })
    assert.equal(failed.status, 422)
    const failureText = await failed.text()
    assert.doesNotMatch(failureText, /parser internals|private path/)
    assert.equal(recommended, 0)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('cv upload truncates to ten chunks and passes the result through', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const text = Array.from({ length: 12 }, (_, index) => paragraph(`Section ${index + 1}`)).join(
    '\n\n',
  )
  const calls: { input: RecommendationInput; signal: AbortSignal }[] = []
  const runner: RecommendationRunner = async (input, signal) => {
    calls.push({ input, signal })
    return fakeResult
  }
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(async () => text, runner),
  )
  try {
    process.env.NODE_ENV = 'test'
    const response = await post(app, {
      cv: pdfFile(),
      targetRole: ' Backend Engineer ',
      level: 'senior',
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await response.json(), {
      ...fakeResult,
      truncated: true,
      cvChars: text.length,
    })
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]!.input, {
      targetRole: 'Backend Engineer',
      level: 'senior',
      experience: Array.from({ length: 10 }, (_, index) => ({
        description: paragraph(`Section ${index + 1}`),
        responsibilities: [],
        achievements: [],
      })),
      additionalSkills: [],
    })
    assert.equal(calls[0]!.signal.aborted, false)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('cv upload splits long paragraphs under the 2000-character cap without truncation', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const text = 'a'.repeat(4500)
  const calls: RecommendationInput[] = []
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(
      async () => text,
      async (input) => {
        calls.push(input)
        return fakeResult
      },
    ),
  )
  try {
    process.env.NODE_ENV = 'test'
    const response = await post(app, { cv: pdfFile() })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      ...fakeResult,
      truncated: false,
      cvChars: 4500,
    })
    const descriptions = calls[0]!.experience.map((entry) => entry.description)
    assert.deepEqual(
      descriptions.map((description) => description.length),
      [2000, 2000, 500],
    )
    assert.ok(descriptions.every((description) => description.length <= 2000))
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('cv upload keeps the production guard behind the shared opt-in', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const originalOptIn = process.env.RECOMMEND_ALLOW_PRODUCTION
  let extracted = 0
  let recommended = 0
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(
      async () => {
        extracted++
        return paragraph('Valid CV')
      },
      async () => {
        recommended++
        return fakeResult
      },
    ),
  )
  try {
    process.env.NODE_ENV = 'production'
    delete process.env.RECOMMEND_ALLOW_PRODUCTION
    const blocked = await post(app, { cv: pdfFile() })
    assert.equal(blocked.status, 403)
    assert.equal(extracted, 0)
    assert.equal(recommended, 0)

    process.env.RECOMMEND_ALLOW_PRODUCTION = 'true'
    assert.equal((await post(app, { cv: pdfFile() })).status, 200)
    assert.equal(extracted, 1)
    assert.equal(recommended, 1)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
    if (originalOptIn === undefined) delete process.env.RECOMMEND_ALLOW_PRODUCTION
    else process.env.RECOMMEND_ALLOW_PRODUCTION = originalOptIn
  }
})

test('cv upload logs retrieval query counters without logging query or file text', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const originalError = console.error
  const logs: string[] = []
  const retrievalError = new Error('Semantic job retrieval failed')
  Object.defineProperties(retrievalError, {
    queryCharsUsed: { value: 1200 },
    queryCharsOriginal: { value: 20_009 },
  })
  const app = new Hono().route(
    '/api/cv-recommend',
    createCvRecommendRoute(
      async () => paragraph('Valid CV'),
      async () => {
        throw new Error('Job recommendation adapter failure; no recommendations returned', {
          cause: retrievalError,
        })
      },
    ),
  )
  try {
    process.env.NODE_ENV = 'test'
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    }
    const response = await post(app, { cv: pdfFile() })
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { error: 'CV recommendation failed' })
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /stage=recommend-run/)
    assert.match(logs[0]!, /queryCharsUsed=1200/)
    assert.match(logs[0]!, /queryCharsOriginal=20009/)
    assert.doesNotMatch(logs[0]!, /cv\.pdf/)
    assert.doesNotMatch(logs[0]!, /Valid CV/)
  } finally {
    console.error = originalError
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})
