# 0029: Add a Qdrant job vector store

Status: accepted

## Context

Job embeddings need persistent vector storage shared across processes, but no
vector database is configured yet. The embedding model produces 2048-dimensional
vectors, and retrieval will use cosine similarity. Existing chat and embedding
configuration must stay unchanged.

## Decision

- Pin `@anvia/qdrant` 1.3.0 as an agents dependency. Its peer range
  `@anvia/core ^1.23.0` matches the installed core 1.23.0, and it depends on
  `@qdrant/js-client-rest` 1.20.0.
- Add `createJobVectorStore()` in `packages/agents/src/rag/vector-store.ts` and
  re-export it from the agents package entry point. It lazily builds one
  `QdrantVectorClient` and dense vector store with `dimensions: 2048` and
  `metric: 'cosine'`.
- Read `QDRANT_URL`, optional `QDRANT_API_KEY`, and `QDRANT_COLLECTION` at
  creation time. Require an http(s) URL without credentials, query, or fragment,
  treat a blank API key as absent so local unauthenticated instances work, and
  require a non-empty collection name. Reject browser-like environments and throw
  fixed messages that omit configuration values.
- Never delete or recreate collections. `ensure()` creates the collection only
  when missing and validates size and distance, failing with the adapter's
  explicit mismatch error when an existing collection is incompatible.
- Add `setupJobVectorStore()` alongside it. It ensures the collection, then makes
  sure the reserved `__anvia_document_id` payload field has a `keyword` index
  using the installed client's `createPayloadIndex(..., { wait: true })`, and
  polls `getCollection().payload_schema` until the index is queryable. The index
  is required because the adapter's write path deletes-then-upserts through a
  filter on that field. It is idempotent: an existing `keyword` index returns
  `createdIndex: false` without a write, and an index of another type fails with
  an explicit error instead of being replaced. Points and the collection are
  never modified or removed.
- Add `QDRANT_*` placeholders to root `.env.example` and a manual
  `pnpm test:qdrant` smoke runner that calls `setupJobVectorStore()` and prints a
  credential-free success message.

## Consequences

Retrieval depends on a reachable Qdrant instance and matching collection
settings. Changing dimensions or metric requires a new collection rather than an
in-place migration, because the store intentionally refuses to modify existing
collections. The cached store means URL, key, or collection changes require a
process restart. Creating a payload index rewrites no points but does occupy
server resources while it builds, so setup is run explicitly rather than on every
request. The smoke runner performs real network calls and is not executed by
typecheck or tests.

## Notes

Related: [0028](0028-add-openrouter-embedding-model.md),
[0030](0030-ingest-job-requirements-into-vector-store.md). No Qdrant instance or
network call was used during implementation; only read-only shape checks and
offline logic checks with fake clients.
