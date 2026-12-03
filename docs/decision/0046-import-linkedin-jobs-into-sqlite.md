# 0046: Import LinkedIn jobs into SQLite

Status: accepted

## Context

[0045](0045-read-existing-linkedin-datasets.md) added a LinkedIn reader whose output
already matches the jobs table and asserts `JobUpsertInput` compatibility. Importing
therefore needs no field mapping, only a runner.

## Decision

- Add `scripts/import-linkedin.mts` with the root `db:import-linkedin` command
  (`tsx --env-file=.env`). It reads dataset `FmGfmVKuPnDEt0CTB` with `limit 5`,
  passes the accepted jobs straight to the existing `upsertJobs()`, and prints only
  the `inserted`, `updated`, and `rejected` counts.
- Pass the reader's jobs through unchanged. Unlike Kalibrr, this source needs no
  rename map, so adding one would be dead code that could drift from the reader's
  `satisfies` assertion.
- Reuse `upsertJobs()` as-is: rows match on `(source, sourceId)` with
  `source = 'linkedin'`, so reruns update instead of duplicating and cannot collide
  with the JobStreet, Glints, or Kalibrr rows.
- Extract nothing: requirement extraction stays a separate manual command, and the
  runner starts no Actor and makes no other Apify call.
- On failure print a fixed message naming the likely causes and set a non-zero exit
  code, because SDK and database errors can carry credentials or job payloads.

## Consequences

LinkedIn rows persist with `salaryMin`/`salaryMax`/`salaryCurrency` unset rather
than guessed, so any salary comparison must skip them instead of treating them as
zero. Imported jobs have no saved requirements, so `db:extract-requirements` must run
before `db:ingest-jobs` will embed them. The batch is one immediate transaction, so a
single failing row rolls back the entire import. The limit is fixed at five, so
importing more of the dataset requires editing the runner.

## Notes

Companion to [0045](0045-read-existing-linkedin-datasets.md) and
[0040](0040-import-glints-jobs-into-sqlite.md); the reader and `upsertJobs()` are
unchanged. No dataset read, Apify call, database write, or model call was performed
while implementing this record; the runner was not executed.
