import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunAgentOptions } from '@kerja-woy/agents'
import { Hono } from 'hono'
import { createChatRoute } from '../src/routes/chat.js'

test('demo chat validates, scopes memory, awaits text, and redacts failures offline', async () => {
  const originalEnvironment = process.env.NODE_ENV
  const calls: RunAgentOptions[] = []
  let fail = false
  const app = new Hono().route(
    '/api/chat',
    createChatRoute((options) => {
      calls.push(options)
      return {
        text: fail
          ? Promise.reject(new Error('sensitive internal details'))
          : Promise.resolve('Fictional demo answer'),
      }
    }),
  )
  const post = (body: unknown, signal?: AbortSignal) =>
    app.request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  try {
    process.env.NODE_ENV = 'development'
    for (const body of [
      {},
      { message: '' },
      { message: ' ' },
      { message: 1 },
      { message: 'Hi', sessionId: 'invalid' },
      { message: 'Hi', userId: 'attacker' },
    ]) {
      assert.equal((await post(body)).status, 400)
    }
    const malformed = await app.request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    })
    assert.equal(malformed.status, 400)
    assert.equal(calls.length, 0)
    const response = await post({ message: ' Hello ' })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const result = (await response.json()) as { sessionId: string; answer: string }
    assert.match(result.sessionId, /^[0-9a-f-]{36}$/)
    assert.equal(result.answer, 'Fictional demo answer')
    const first = calls[0]!
    assert.equal(first.prompt, 'Hello')
    assert.equal(first.session?.sessionId, result.sessionId)
    assert.equal(first.context.userId, first.session?.userId)
    assert.match(first.context.requestId, /^[0-9a-f-]{36}$/)
    assert.ok(first.memory)
    assert.ok(first.jobDataAdapter)
    await post({ message: 'Continue', sessionId: result.sessionId })
    assert.equal(calls[1]!.memory?.store, first.memory?.store)
    assert.equal(calls[1]!.session?.sessionId, result.sessionId)
    assert.notEqual(calls[1]!.context.requestId, first.context.requestId)

    const controller = new AbortController()
    controller.abort()
    assert.equal((await post({ message: 'Cancelled' }, controller.signal)).status, 408)
    assert.equal(calls.length, 2)
    fail = true
    const failed = await post({ message: 'Fail' })
    assert.equal(failed.status, 500)
    assert.deepEqual(await failed.json(), { error: 'Chat request failed' })

    process.env.NODE_ENV = 'production'
    const blocked = await post({ message: 'Blocked' })
    assert.equal(blocked.status, 403)
    assert.equal(calls.length, 3)
  } finally {
    if (originalEnvironment === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalEnvironment
  }
})
