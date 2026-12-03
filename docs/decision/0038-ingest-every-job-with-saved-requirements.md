# 0038: Ingest every job that has saved requirements

Status: accepted

## Context

The manual ingestion runner was pinned to one hard-coded JobStreet posting
(`96012579`). Requirements now exist for every stored job, so ingesting the
database meant editing the script per job. `ingestJobs()` already accepts optional
`source`/`sourceIds` filters and skips requirement-less jobs when no filter is
given, so the runner only needed to stop narrowing the call.

## Decision

- Call `ingestJobs()` with no filters so every stored job that has saved
  requirements is embedded. Jobs without saved requirements are skipped by the
  existing logic and counted in `skipped`.
- Keep the existing SQLite → document → embedding → Qdrant flow untouched, along
  with the stable `job:<source>:<sourceId>` document ids, the `contentHash`
  metadata, the 8000-character guard, and the stage-tagged diagnostics.
- Print only the ingested and skipped counts. When nothing is stored, say so
  explicitly; when jobs were skipped, note that they lack saved requirements and
  point at `db:extract-requirements` instead of silently under-reporting.
- Never delete or recreate the collection, and never call Apify. Rerunning is safe
  because the stable ids update existing vectors rather than duplicating them.

## Consequences

One run now performs one embedding request per job with requirements, so cost and
duration scale with the database. A single oversized document still fails the
whole run before any write, because all documents are built and validated before
the first embedding call. Skipped jobs are reported as a count only; the underlying
`skippedJobIds` are internal SQLite ids, which are not printed because they mean
nothing to a reader.

## Notes

Replaces [0030](0030-ingest-job-requirements-into-vector-store.md)'s single-job
runner scope only; its ingestion, document, metadata, id, and diagnostics decisions
remain in effect. Related: [0037](0037-batch-extract-requirements-for-pending-jobs.md),
[0031](0031-search-jobs-by-semantic-similarity.md). No embedding or Qdrant request
was made while implementing this record; ingestion was not run.
