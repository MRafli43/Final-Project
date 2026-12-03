import { randomUUID } from 'node:crypto'
import { zValidator } from '@hono/zod-validator'
import {
  createAgentMemoryStore,
  createFictionalJobDataAdapter,
  runAgent,
  type RunAgentOptions,
} from '@kerja-woy/agents'
import { Hono } from 'hono'
import { z } from 'zod'

// DEMO ONLY: every local caller shares this identity. This is not authentication.
const developmentUserId = 'development-chat-demo-user'
const memoryStore = createAgentMemoryStore({ userId: developmentUserId })
const demoJobDataAdapter = createFictionalJobDataAdapter()
const bodySchema = z.strictObject({
  message: z.string().trim().min(1),
  sessionId: z.uuid().optional(),
})

type ChatRunner = (options: RunAgentOptions) => Pick<ReturnType<typeof runAgent>, 'text'>

/** Runner injection allows offline route tests without model calls. */
export function createChatRoute(runner: ChatRunner = runAgent) {
  const route = new Hono()

  route.use('*', async (c, next) => {
    if (process.env.NODE_ENV === 'production') {
      return c.json({ error: 'Demo chat is unavailable in production' }, 403)
    }
    c.header('Cache-Control', 'no-store')
    await next()
  })

  route.post(
    '/',
    zValidator('json', bodySchema, (result, c) => {
      if (!result.success) return c.json({ error: 'Invalid chat request' }, 400)
    }),
    async (c) => {
      const { message, sessionId = randomUUID() } = c.req.valid('json')
      const requestId = randomUUID()
      const signal = c.req.raw.signal

      try {
        signal.throwIfAborted()
        const stream = runner({
          prompt: message,
          context: { userId: developmentUserId, requestId },
          memory: { store: memoryStore },
          session: { userId: developmentUserId, sessionId },
          abortSignal: signal,
          // Fictional demo jobs only; no Apify or database job retrieval.
          jobDataAdapter: demoJobDataAdapter,
        })
        const answer = await stream.text
        signal.throwIfAborted()
        return c.json({ sessionId, answer })
      } catch {
        // Never log or return SDK errors, credentials, prompts, or stack traces.
        return signal.aborted
          ? c.json({ error: 'Chat request cancelled' }, 408)
          : c.json({ error: 'Chat request failed' }, 500)
      }
    },
  )

  route.onError(
    () =>
      new Response(JSON.stringify({ error: 'Invalid chat request' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      }),
  )

  return route
}

export const chat = createChatRoute()
