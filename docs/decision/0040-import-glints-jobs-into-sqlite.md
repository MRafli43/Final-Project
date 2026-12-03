# 0040: Import Glints jobs into SQLite

Status: accepted

## Context

[0039](0039-read-existing-glints-datasets.md) added a read-only Glints reader that
normalizes dataset items into the jobs-table shape, but nothing wrote those jobs to
SQLite. The JobStreet importer ([0023](0023-import-jobstreet-jobs-with-transactional-upserts.md))
is source-specific by design, so a second runner was needed.

## Decision

- Add `scripts/import-glints.mts` and the root `db:import-glints` command
  (`tsx --env-file=.env`). It reads dataset `yEhW79tlhlyace8N8` with `limit 5`,
  passes the accepted jobs straight to the existing `upsertJobs()`, and prints only
  the `inserted`, `updated`, and `rejected` counts.
- Reuse `upsertJobs()` exactly as-is: no Glints-specific database code, no schema
  change, and no second write path. Rows are matched on `(source, sourceId)` with
  `source = 'glints'`, so rerunning the import updates existing jobs instead of
  duplicating them, and Glints rows can never collide with JobStreet rows.
- Keep the runner read-then-write in one call with no filtering: rejection already
  happens in the dataset boundary, so anything that reaches `upsertJobs()` is valid.
- Import requirements nowhere: extraction stays a separate manual command
  ([0037](0037-batch-extract-requirements-for-pending-jobs.md)), and the runner
  starts no Actor and performs no other Apify call.
- On failure print a fixed message naming the likely causes and set a non-zero exit
  code, because SDK and database errors can carry credentials or job payloads.

## Consequences

Imported Glints jobs initially have no saved requirements, so `db:extract-requirements`
must run before `db:ingest-jobs` will embed them; ingestion skips requirement-less
jobs by design. The whole batch is one immediate transaction, so a single failing row
rolls back the entire import rather than leaving a partial result. Because the limit
is fixed at five, importing more of the dataset requires editing the runner.

## Notes

Companion to [0039](0039-read-existing-glints-datasets.md); the JobStreet importer and
`upsertJobs()` are unchanged. No dataset read, Apify call, or database write was
performed while implementing this record; the runner was not executed.
