# 0021: Persist user-scoped Anvia memory

Status: accepted

## Context

Agent callers already inject SDK memory/session options, but need persistent,
replayable conversations in the existing SQLite database without model calls.

## Decision

- Implement the installed `@anvia/core` 1.23.0 `MemoryStore` contract in
  `src/db/memory.ts`: required `load`, `append`, `clear`, plus optional
  `loadVersioned`. Do not invent SDK operations, enable compaction, implement
  inspection, or add an in-memory fallback.
- Export `createAgentMemoryStore({ userId, db? })` from the agents entry point.
  Bind each store to a trusted authenticated user ID and require an exact matching
  nonblank `scope.userId` and nonblank `scope.sessionId` on every operation.
  Keep the existing `runAgent` memory/session injection unchanged. Session IDs
  still require caller authorization within the authenticated user's scope.
- Use the existing lazy SQLite connection by default. Allow an existing
  schema-aware Drizzle connection for isolated file-backed tests; this does not
  change the production path or provide any fallback.
- Add `memory_sessions` keyed by `(userId, sessionId)`, `memory_messages` keyed
  by `(userId, sessionId, position)`, and `memory_writes` keyed by
  `(userId, sessionId, idempotencyKey)`. Composite foreign keys retain user scope.
- Store each complete SDK `Message` as JSON, preserving content parts, metadata,
  reasoning/signatures, tool calls and tool results. Retain run ID, turn, creation
  timestamp and ordered per-session positions. Do not reduce messages to text.
- Append atomically under an immediate SQLite transaction. Persist idempotency
  payloads (run ID, turn, full messages), returning duplicate for identical retries
  and conflict for changed content. Check duplicates before stale versions so a
  successful retry remains duplicate. Reject stale `expectedVersion` writes.
- Use opaque UUID revisions, with `0` for nonexistent sessions. Clear only the
  scoped history and idempotency records, retaining a new session revision to
  reject stale writers, including writers that loaded an empty session earlier.
- Apply an additive migration without rebuilding jobs or resetting data. Use a
  package-relative Drizzle migration output directory: installed Kit prefixes
  snapshot paths with `./` and fails on existing Windows absolute output paths.
  Root commands already run Kit from the agents package; the database path remains
  independent of working directory.

## Consequences

Conversation data is persisted unencrypted locally and should be treated as
sensitive. No automatic retention or history compaction is provided. Clear removes
conversation content but keeps a small revision tombstone. Complete message JSON
and retry payloads consume additional disk space. SQLite serializes writes and
version checks prevent silent concurrent stale appends. SDK messages are expected
to be JSON-serializable per their declared types. Caller identity must come from
trusted server context; the memory store does not authenticate users itself.

## Notes

Extends [0020](0020-store-jobs-with-drizzle-sqlite.md); the jobs schema and database
path are unchanged. No API route, Apify import, or model execution is introduced.
File-backed fictional tests write complete messages, close and reopen SQLite,
then check replay order, user isolation, retries, version conflicts and clear.
