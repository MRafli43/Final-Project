import { zValidator } from '@hono/zod-validator'
import {
  createCompletionModel,
  createDatabaseJobDataAdapter,
  createRecommendJobsTool,
} from '@kerja-woy/agents'
import { Hono } from 'hono'
import { z } from 'zod'

// DEMO ONLY: every local caller shares this identity. This is not authentication.
const developmentUserId = 'development-recommend-demo-user'

/**
 * The pipeline caps itself at 80s. It makes one relevance-filter call and one
 * bounded assessment call per job (with at most one repair), so the route aborts
 * a little sooner than the internal backstop.
 */
export const recommendationTimeoutMs = 75_000

/** Cheap envelope guard before JSON parsing. Per-field bounds do the real work. */
const maxRequestBodyBytes = 2 * 1024 * 1024

// One evidence fact is bounded exactly like the tool's own schema, so a
// route-valid body can never fail later inside the pipeline for size.
const evidenceText = z.string().trim().min(1).max(2000)

const experienceSchema = z.strictObject({
  description: evidenceText,
  responsibilities: z.array(evidenceText).max(30),
  achievements: z.array(evidenceText).max(30),
})

const bodySchema = z
  .strictObject({
    targetRole: z.string().trim().max(120).optional(),
    level: z.enum(['junior', 'mid', 'senior']).optional(),
    experience: z.array(experienceSchema).max(10),
    additionalSkills: z.array(evidenceText).max(30),
  })
  .refine(
    (value) => value.experience.length > 0 || value.additionalSkills.length > 0,
    'Provide experience or additional skills as evidence',
  )

export type RecommendationInput = z.infer<typeof bodySchema>

type RecommendJobsTool = ReturnType<typeof createRecommendJobsTool>
/** The tool's output, forwarded unchanged: jobs, rejectedJobs, and notice. */
export type RecommendationResult = Awaited<ReturnType<RecommendJobsTool['call']>>

/**
 * Runner injection keeps route tests offline. The default runner uses the real
 * SQLite + Qdrant adapter; the fictional adapter is never wired here.
 */
export type RecommendationRunner = (
  input: RecommendationInput,
  abortSignal: AbortSignal,
) => Promise<RecommendationResult>

export const runRecommendJobs: RecommendationRunner = async (input, abortSignal) => {
  const tool = createRecommendJobsTool({
    userId: developmentUserId,
    jobs: createDatabaseJobDataAdapter(),
    model: () => createCompletionModel(),
    abortSignal,
  })
  return tool.call(input, { abortSignal })
}

/** Reject as soon as `signal` aborts, even if the runner ignores the signal. */
export function raceAbort<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    run.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * POST /api/recommend. Validation, production gating, and error text mirror the
 * chat route; the recommendation itself is delegated to the existing tool so the
 * route never reshapes or recomputes scores.
 */
export function createRecommendRoute(
  runner: RecommendationRunner = runRecommendJobs,
  options: { timeoutMs?: number } = {},
) {
  const timeoutMs = options.timeoutMs ?? recommendationTimeoutMs
  const route = new Hono()

  route.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    // Demo guard with an explicit opt-in for a deliberate deployment. The route
    // is unauthenticated, so production stays closed by default.
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.RECOMMEND_ALLOW_PRODUCTION !== 'true'
    ) {
      return c.json({ error: 'Job recommendations are unavailable in production' }, 403)
    }
    await next()
  })

  route.post(
    '/',
    async (c, next) => {
      const declaredLength = Number(c.req.header('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > maxRequestBodyBytes) {
        return c.json({ error: 'Invalid recommendation request' }, 400)
      }
      await next()
    },
    zValidator('json', bodySchema, (result, c) => {
      if (!result.success) return c.json({ error: 'Invalid recommendation request' }, 400)
    }),
    async (c) => {
      const input = c.req.valid('json')
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = AbortSignal.any([timeout, c.req.raw.signal])

      try {
        signal.throwIfAborted()
        const result = await raceAbort(runner(input, signal), signal)
        return c.json(result)
      } catch {
        // Fixed messages only: never surface SDK errors, prompts, job text, or stacks.
        if (timeout.aborted) return c.json({ error: 'Job recommendation timed out' }, 504)
        if (c.req.raw.signal.aborted) return c.json({ error: 'Job recommendation cancelled' }, 408)
        return c.json({ error: 'Job recommendation failed' }, 500)
      }
    },
  )

  route.onError(
    () =>
      new Response(JSON.stringify({ error: 'Invalid recommendation request' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      }),
  )

  return route
}

export const recommend = createRecommendRoute()
