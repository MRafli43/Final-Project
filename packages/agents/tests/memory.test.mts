import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { MemoryScope, Message } from '@anvia/core'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { createAgentMemoryStore } from '../src/index.js'
import * as schema from '../src/db/schema.js'

test('memory survives reopening with ordered complete messages and isolated user scopes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'kerja-woy-memory-'))
  const path = join(directory, 'persistence.db')
  const open = () => {
    const sqlite = new Database(path)
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    return drizzle(sqlite, { schema })
  }
  let db = open()
  const scope = { userId: 'fictional-alice', sessionId: 'shared-session-id' }
  const otherScope = { userId: 'fictional-bob', sessionId: scope.sessionId }
  const messages: Message[] = [
    { role: 'system', content: 'Fictional persistence test.', metadata: { fixture: true } },
    { role: 'user', content: [{ type: 'text', text: 'Find fictional jobs.' }] },
    {
      role: 'assistant',
      id: 'assistant-fixture',
      content: [
        {
          type: 'reasoning',
          text: 'Fictional reasoning.',
          details: [{ type: 'encrypted', data: 'fixture' }],
        },
        {
          type: 'tool-call',
          toolCallId: 'tool-1',
          callId: 'call-1',
          toolName: 'fictional_tool',
          input: { role: 'engineer' },
          signature: 'fictional-signature',
        },
      ],
      metadata: { provider: { fixture: true } },
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'tool-1',
          callId: 'call-1',
          toolName: 'fictional_tool',
          output: { type: 'json', value: { jobs: [], fictional: true } },
        },
      ],
    },
    { role: 'assistant', content: 'No fictional matches.' },
  ]

  try {
    migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)) })
    db.insert(schema.jobs)
      .values({
        id: 'keep-job',
        source: 'fixture',
        sourceId: 'keep',
        url: 'https://example.com',
        title: 'Fictional',
        descriptionText: 'Preserve me.',
      })
      .run()
    assert.throws(() => createAgentMemoryStore({ userId: '', db }))
    let alice = createAgentMemoryStore({ userId: scope.userId, db })
    const initial = await alice.loadVersioned!({ scope })
    assert.deepEqual(initial.messages, [])
    const first = await alice.append({
      scope,
      runId: 'run-1',
      turn: 0,
      messages: messages.slice(0, 2),
      idempotencyKey: 'first',
      expectedVersion: initial.version,
    })
    assert.equal(first?.status, 'committed')
    await alice.append({
      scope,
      runId: 'run-1',
      turn: 1,
      messages: messages.slice(2),
      idempotencyKey: 'tools',
    })
    db.$client.close()
    db = open()
    alice = createAgentMemoryStore({ userId: scope.userId, db })
    const bob = createAgentMemoryStore({ userId: otherScope.userId, db })
    assert.deepEqual(await alice.load({ scope }), messages)
    assert.deepEqual(await bob.load({ scope: otherScope }), [])
    await bob.append({
      scope: otherScope,
      runId: 'bob-run',
      turn: 0,
      messages: [{ role: 'user', content: 'Only Bob can read this fixture.' }],
    })
    assert.deepEqual(await alice.load({ scope }), messages)

    for (const invalidScope of [
      { sessionId: scope.sessionId },
      otherScope,
      { userId: scope.userId, sessionId: ' ' },
    ]) {
      await assert.rejects(alice.load({ scope: invalidScope as MemoryScope }))
      await assert.rejects(alice.loadVersioned!({ scope: invalidScope as MemoryScope }))
      await assert.rejects(
        alice.append({ scope: invalidScope as MemoryScope, runId: 'denied', turn: 0, messages }),
      )
      await assert.rejects(alice.clear({ scope: invalidScope as MemoryScope }))
    }
    const duplicate = await alice.append({
      scope,
      runId: 'run-1',
      turn: 0,
      messages: messages.slice(0, 2),
      idempotencyKey: 'first',
      expectedVersion: initial.version,
    })
    assert.equal(duplicate?.status, 'duplicate')
    const conflict = await alice.append({
      scope,
      runId: 'different',
      turn: 0,
      messages,
      idempotencyKey: 'first',
    })
    assert.equal(conflict?.status, 'conflict')
    assert.equal(
      (
        await alice.append({
          scope,
          runId: 'stale',
          turn: 0,
          messages,
          expectedVersion: initial.version,
        })
      )?.status,
      'conflict',
    )
    assert.deepEqual(await alice.load({ scope }), messages)
    const beforeClear = await alice.loadVersioned!({ scope })
    await alice.clear({ scope })
    assert.deepEqual(await alice.load({ scope }), [])
    assert.equal(
      (
        await alice.append({
          scope,
          runId: 'stale-clear',
          turn: 0,
          messages,
          expectedVersion: beforeClear.version,
        })
      )?.status,
      'conflict',
    )
    assert.equal((await bob.load({ scope: otherScope })).length, 1)
    assert.equal(db.select().from(schema.memoryWrites).all().length, 0)
    assert.equal(db.select().from(schema.jobs).all().length, 1)
    await alice.append({
      scope,
      runId: 'new-run',
      turn: 0,
      messages: [messages[0]!],
      idempotencyKey: 'first',
    })
    assert.deepEqual(await alice.load({ scope }), [messages[0]])
  } finally {
    db.$client.close()
    rmSync(directory, { recursive: true })
  }
})
