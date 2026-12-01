# 0023: Import JobStreet jobs with transactional upserts

Status: accepted

## Context

Validated dataset jobs need an explicit manual path into the existing jobs table,
without connecting the demo agent to real job retrieval or exposing descriptions
in import logs.

## Decision

- Export `upsertJobs(jobs)` from the agents entry point. Derive its normalized
  input type from the jobs schema, excluding internal ID and timestamps. Keep the
  agents package independent of the API dataset service. An optional existing
  Drizzle connection supports isolated database tests.
- Process the batch in one immediate SQLite transaction, matching each job by
  `(source, sourceId)`. Generate UUID internal IDs for inserts. Explicitly
  allowlist mutable fields on updates, preserving internal ID and `createdAt`.
  Set `updatedAt` to the current UTC ISO timestamp and preserve optional nulls,
  zero salaries and empty arrays. Incoming records are complete normalized
  snapshots, not partial patches: missing optional fields become null.
- Return `{ inserted, updated }` after commit. Count each input operation;
  repeated identities within a batch insert once and subsequently update, with
  the last record winning. A failed write rolls back the entire batch.
- Add root `pnpm db:import-jobstreet`, loading root `.env` with tsx. The script
  uses the existing API service to read five items from dataset
  `CgUZcFUaLocPyfm4p`, then saves valid jobs. Print inserted/updated/rejected
  counts and rejected item indexes/reasons only, never full job descriptions.
  Use a fixed error message rather than logging SDK errors or database payloads.

## Consequences

Manual import requires the token, dataset access, and applied database migrations.
It performs real Apify reads and local writes only when explicitly invoked; no
Actor execution, new API route, or database-backed agent retrieval is introduced.
Validation remains the dataset service's responsibility. The import is not run
as part of automated checks.

## Notes

Related: [0019](0019-read-existing-jobstreet-datasets.md),
[0020](0020-store-jobs-with-drizzle-sqlite.md). No schema migration is required.
Offline database tests cover inserts, updates, nulls, internal-field preservation,
source isolation, and transaction rollback.
