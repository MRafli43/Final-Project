import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import {
  createRecommendRoute,
  type RecommendationInput,
  type RecommendationResult,
  type RecommendationRunner,
} from '../src/routes/recommend.js'

const experience = {
  description: 'Built a personal full-stack project.',
  responsibilities: ['Built REST APIs with TypeScript.'],
  achievements: ['Shipped the project to production.'],
}

const validBody = {
  targetRole: ' Backend Engineer ',
  level: 'junior',
  experience: [experience],
  additionalSkills: [' TypeScript '],
}

/** Minimal tool-shaped result; the route must forward it without reshaping. */
const fakeResult = {
  jobs: [{ id: 'job-1', title: 'Backend Engineer', score: 75 }],
  rejectedJobs: [{ id: 'job-2', reason: 'No usable requirements' }],
  notice: 'Evidence-fit estimates, not verified qualifications.',
} as unknown as RecommendationResult

function post(app: Hono, body: unknown, signal?: AbortSignal) {
  return app.request('/api/recommend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal,
  })
}

test('recommend rejects unknown keys, oversized fields, and missing evidence offline', async () => {
  const originalEnvironment = process.env.NODE_ENV
  let calls = 0
  const runner: RecommendationRunner = async () => {
    calls++
    return fakeResult
  }
  const app = new Hono().route('/api/recommend', createRecommendRoute(runner))
  try {
    process.env.NODE_ENV = 'test'
    const invalidBodies: unknown[] = [
      {},
      { ...validBody, extra: true },
      { ...validBody, experience: [{ ...experience, extra: true }] },
      { ...validBody, targetRole: 'a'.repeat(121) },
      { ...validBody, level: 'lead' },
      {
        ...validBody,
        experience: Array.from({ length: 11 }, () => experience),
      },
      { ...validBody, additionalSkills: Array.from({ length: 31 }, (_, i) => `skill ${i}`) },
      {
        ...validBody,
        experience: [{ ...experience, responsibilities: Array.from({ length: 31 }, () => 'x') }],
      },
      {
        ...validBody,
        experience: [{ ...experience, achievements: ['a'.repeat(2001)] }],
      },
      { targetRole: 'Backend Engineer', experience: [], additionalSkills: [] },
    ]
    for (const body of invalidBodies) {
      const response = await post(app, body)
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error: 'Invalid recommendation request' })
    }
    assert.equal((await post(app, '{')).status, 400)
    assert.equal(calls, 0)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('recommend forwards trimmed input and returns the tool result unchanged', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const calls: { input: RecommendationInput; signal: AbortSignal }[] = []
  const runner: RecommendationRunner = async (input, signal) => {
    calls.push({ input, signal })
    return fakeResult
  }
  const app = new Hono().route('/api/recommend', createRecommendRoute(runner))
  try {
    process.env.NODE_ENV = 'test'
    const response = await post(app, validBody)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await response.json(), fakeResult)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]!.input, {
      targetRole: 'Backend Engineer',
      level: 'junior',
      experience: [
        {
          description: experience.description,
          responsibilities: experience.responsibilities,
          achievements: experience.achievements,
        },
      ],
      additionalSkills: ['TypeScript'],
    })
    assert.equal(calls[0]!.signal.aborted, false)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('recommend returns fixed error text for failures and timeouts', async () => {
  const originalEnvironment = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = 'test'
    const failing = new Hono().route(
      '/api/recommend',
      createRecommendRoute(async () => {
        throw new Error('sensitive prompt, MODEL_API_KEY, and stack trace')
      }),
    )
    const failed = await post(failing, validBody)
    assert.equal(failed.status, 500)
    const failureText = await failed.text()
    assert.deepEqual(JSON.parse(failureText), { error: 'Job recommendation failed' })
    assert.doesNotMatch(failureText, /sensitive|MODEL_API_KEY|stack/i)

    // The runner never settles, so only the route's abort timeout can end the run.
    const timingOut = new Hono().route(
      '/api/recommend',
      createRecommendRoute(() => new Promise<never>(() => {}), { timeoutMs: 20 }),
    )
    const timedOut = await post(timingOut, validBody)
    assert.equal(timedOut.status, 504)
    assert.deepEqual(await timedOut.json(), { error: 'Job recommendation timed out' })
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})

test('recommend gates production behind an explicit opt-in and skips cancelled runs', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const originalOptIn = process.env.RECOMMEND_ALLOW_PRODUCTION
  let calls = 0
  const runner: RecommendationRunner = async () => {
    calls++
    return fakeResult
  }
  const app = new Hono().route('/api/recommend', createRecommendRoute(runner))
  try {
    process.env.NODE_ENV = 'production'
    delete process.env.RECOMMEND_ALLOW_PRODUCTION
    const blocked = await post(app, validBody)
    assert.equal(blocked.status, 403)
    assert.equal(calls, 0)

    process.env.RECOMMEND_ALLOW_PRODUCTION = 'true'
    assert.equal((await post(app, validBody)).status, 200)
    assert.equal(calls, 1)

    process.env.NODE_ENV = 'test'
    const controller = new AbortController()
    controller.abort()
    const cancelled = await post(app, validBody, controller.signal)
    assert.equal(cancelled.status, 408)
    assert.equal(calls, 1)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
    if (originalOptIn === undefined) delete process.env.RECOMMEND_ALLOW_PRODUCTION
    else process.env.RECOMMEND_ALLOW_PRODUCTION = originalOptIn
  }
})
