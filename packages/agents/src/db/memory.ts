import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { MemoryScope, MemoryStore } from '@anvia/core'
import { and, asc, eq } from 'drizzle-orm'
import { getDb } from './index.js'
import { memoryMessages, memorySessions, memoryWrites } from './schema.js'

type AgentDatabase = ReturnType<typeof getDb>

export type AgentMemoryStoreOptions = {
  /** Trusted authenticated identity, never model-generated input. */
  userId: string
  /** Optional existing connection, e.g. for isolated on-disk persistence tests. */
  db?: AgentDatabase
}

function requireIdentifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error('Memory requires a user and session scope')
}

/** SQLite-backed SDK memory. The store and every operation must share a user scope. */
export function createAgentMemoryStore(options: AgentMemoryStoreOptions): MemoryStore {
  if ('window' in globalThis) throw new Error('Agent memory is server-only')
  const userId = options?.userId
  requireIdentifier(userId)
  const connection = options.db
  const database = () => connection ?? getDb()

  function authorize(scope: MemoryScope) {
    requireIdentifier(scope?.userId)
    requireIdentifier(scope?.sessionId)
    if (scope.userId !== userId) throw new Error('Memory scope violation')
    return { userId, sessionId: scope.sessionId }
  }

  const sessionWhere = (scope: { userId: string; sessionId: string }) =>
    and(eq(memorySessions.userId, scope.userId), eq(memorySessions.sessionId, scope.sessionId))
  const messagesWhere = (scope: { userId: string; sessionId: string }) =>
    and(eq(memoryMessages.userId, scope.userId), eq(memoryMessages.sessionId, scope.sessionId))

  const loadVersioned: NonNullable<MemoryStore['loadVersioned']> = async ({ scope }) => {
    const key = authorize(scope)
    return database().transaction((tx) => {
      const session = tx.select().from(memorySessions).where(sessionWhere(key)).get()
      const rows = tx
        .select()
        .from(memoryMessages)
        .where(messagesWhere(key))
        .orderBy(asc(memoryMessages.position))
        .all()
      return { messages: rows.map((row) => row.message), version: session?.version ?? '0' }
    })
  }

  return {
    loadVersioned,
    async load(options) {
      return (await loadVersioned(options)).messages
    },
    async append({ scope, runId, turn, messages, idempotencyKey, expectedVersion }) {
      const key = authorize(scope)
      // Serialize complete SDK objects, without projecting text or stripping content parts.
      const payload = JSON.stringify({ runId, turn, messages })
      return database().transaction(
        (tx) => {
          const session = tx.select().from(memorySessions).where(sessionWhere(key)).get()
          const currentVersion = session?.version ?? '0'
          if (idempotencyKey !== undefined) {
            const prior = tx
              .select()
              .from(memoryWrites)
              .where(
                and(
                  eq(memoryWrites.userId, key.userId),
                  eq(memoryWrites.sessionId, key.sessionId),
                  eq(memoryWrites.key, idempotencyKey),
                ),
              )
              .get()
            if (prior)
              return {
                status: isDeepStrictEqual(JSON.parse(prior.payload), JSON.parse(payload))
                  ? ('duplicate' as const)
                  : ('conflict' as const),
                version: currentVersion,
              }
          }
          if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
            return { status: 'conflict' as const, version: currentVersion }
          }

          const version = randomUUID()
          const position = session?.nextPosition ?? 0
          tx.insert(memorySessions)
            .values({
              ...key,
              version,
              nextPosition: position + messages.length,
            })
            .onConflictDoUpdate({
              target: [memorySessions.userId, memorySessions.sessionId],
              set: {
                version,
                nextPosition: position + messages.length,
                updatedAt: new Date().toISOString(),
              },
            })
            .run()
          // Individual inserts avoid SQLite's parameter limit for long histories.
          for (const [offset, message] of messages.entries()) {
            tx.insert(memoryMessages)
              .values({ ...key, position: position + offset, runId, turn, message })
              .run()
          }
          if (idempotencyKey !== undefined) {
            tx.insert(memoryWrites)
              .values({ ...key, key: idempotencyKey, payload })
              .run()
          }
          return { status: 'committed' as const, version }
        },
        { behavior: 'immediate' },
      )
    },
    async clear({ scope }) {
      const key = authorize(scope)
      database().transaction(
        (tx) => {
          // Keep a new revision even for cleared sessions, rejecting stale writers.
          tx.insert(memorySessions)
            .values({ ...key, version: randomUUID() })
            .onConflictDoUpdate({
              target: [memorySessions.userId, memorySessions.sessionId],
              set: { version: randomUUID(), nextPosition: 0, updatedAt: new Date().toISOString() },
            })
            .run()
          tx.delete(memoryMessages).where(messagesWhere(key)).run()
          tx.delete(memoryWrites)
            .where(
              and(eq(memoryWrites.userId, key.userId), eq(memoryWrites.sessionId, key.sessionId)),
            )
            .run()
        },
        { behavior: 'immediate' },
      )
    },
  }
}
