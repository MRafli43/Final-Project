# 0030: Ingest job requirements into the vector store

Status: superseeded

Replaced by [0038](0038-ingest-every-job-with-saved-requirements.md) for the manual
runner's scope, which now ingests every job with saved requirements instead of one
hard-coded posting. The ingestion, document, metadata, id, and diagnostics decisions
below remain in effect.

## Context

Jobs and their extracted requirements are already persisted in SQLite, and an
embedding model plus a Qdrant collection are configured. Retrieval needs those
jobs embedded as one document per posting, without duplicating rows on repeated
runs and without risking silent truncation.

## Decision

- Add `ingestJobs()` in `packages/agents/src/rag/ingest-jobs.ts` and re-export it
  from the agents package entry point. It uses `ingestVectorDocuments` from
  `@anvia/core/vector-store` with the existing embedding model and job vector
  store.
- Read jobs joined with their saved requirements from SQLite. Each document
  contains the title, location, required requirements, and optional requirements;
  empty sections are omitted and whitespace is collapsed to one line per entry.
  Requirement lists are sorted so the text is deterministic.
- Use the stable document id `job:<source>:<sourceId>`, which survives database
  reimports, and `chunking: { strategy: 'none' }` with document granularity.
- Store `jobId`, `source`, `sourceId`, `title`, `url`, `embeddingModelId`, and
  `contentHash` (SHA-256 of the document text) as metadata.
- Skip jobs without saved requirements, returning their ids as `skippedJobIds`
  instead of embedding empty documents.
- Reject oversized documents: building and validation happen for every document
  before any embedding request or write, and a document over the 8000-character
  default budget throws instead of being truncated.
- Call `store.ensure()` before writing so a missing collection is created and an
  incompatible one fails clearly. Stable ids make reingestion update existing
  documents; no code path deletes the collection. When the default store is used,
  ingestion runs `setupJobVectorStore()` instead so the `__anvia_document_id`
  keyword index exists before the first filtered write.
- Tag every failure with the phase that produced it: `load-jobs`,
  `build-documents`, `embedding`, or `qdrant-upsert`. Failures are thrown as
  `IngestJobsError` with the original error preserved as `cause`; collection
  errors are tagged at `store.ensure`/`store.upsert` so they are not misreported
  as embedding failures. Qdrant failures append the server's `data.status.error`
  description (single line, truncated, no headers or payloads).
- Reject an embedding model that declares a dimension other than the collection's
  2048 before any request is made.
- Add a manual `pnpm db:ingest-jobs` runner targeting JobStreet source id
  `96012579` that prints only ingested and skipped counts, and on failure prints
  the stage, safe error name, message, HTTP status, and validation issues plus a
  bounded `cause` chain. Credentials, headers, payloads, and vectors are never
  printed, and failures are not retried automatically.

## Consequences

Ingestion performs real embedding and Qdrant requests, so it is a manual step and
is not executed by typecheck or tests. Because chunking is disabled, a job whose
text exceeds the character budget fails the whole run until the limit or the
document shape is revisited. Metadata is denormalized into the vector payload, so
changing the title or URL requires reingestion to stay consistent.

## Notes

Related: [0028](0028-add-openrouter-embedding-model.md),
[0029](0029-add-qdrant-job-vector-store.md). The 8000-character budget is a
conservative guard, not a model-derived token limit. No embedding or Qdrant
request was made while implementing this record.

### Qdrant 400 diagnosis

Document ids are `job:<source>:<sourceId>`, but `@anvia/qdrant` 1.3.0 hashes every
logical id with SHA-256 and formats the first 32 hex characters as an 8-4-4-4-12
UUID before sending points, so Qdrant never receives the raw `job:` string. That
derived id is deterministic per source pair and was verified accepted by the
server; no id change was needed, and the SQLite `jobId` stays in the payload.

Vector length is not a source of Qdrant 400s either: the adapter compares each
vector against the collection's configured size and throws locally, without an
HTTP status, before any point is sent.

The gap was diagnostics. Qdrant's thrown message is only `Bad Request`; the
actionable text lives in `data.status.error`. Ingestion now surfaces that single
string, so a genuine 400 explains itself on the next run.
