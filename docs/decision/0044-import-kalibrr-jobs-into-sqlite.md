# 0044: Import Kalibrr jobs into SQLite

Status: accepted

## Context

[0043](0043-read-existing-kalibrr-datasets.md) added a read-only Kalibrr reader and
deliberately kept the source field names (`tenure`, `publishDateISO`, `closingDate`,
`salaryInterval`), which do not match the jobs table. Importing therefore needs an
explicit mapping step, and the pay currency must survive unchanged.

## Decision

- Add `scripts/import-kalibrr.mts` with the root `db:import-kalibrr` command
  (`tsx --env-file=.env`). It reads dataset `nt3CqoH7qTbBX42ZC` with `limit 5`, maps
  the accepted jobs, passes them to the existing `upsertJobs()`, and prints only the
  `inserted`, `updated`, and `rejected` counts.
- Keep the rename map in the script, not in the service, so the reader stays a
  faithful, source-shaped view and the storage-specific naming stays at the storage
  boundary. `toJobUpsertInput` returns `JobUpsertInput`, so a missing or misnamed
  column fails typecheck instead of silently dropping data.
- Map `salaryInterval` → `salaryPeriod`, `publishDateISO` → `listedAt`,
  `closingDate` → `expiresAt`, and `tenure` → a single-entry `workTypes` list, or
  `null` when absent. Kalibrr has no advertiser, work arrangement, or scrape
  timestamp, so those columns are `null`.
- Pass `salaryCurrency` through exactly as provided. No conversion, case
  normalization, or inference from `salaryMin`/`salaryMax`, and the amounts are
  stored as given. A job priced in a different currency stays in that currency.
- Reuse `upsertJobs()` unchanged: rows match on `(source, sourceId)` with
  `source = 'kalibrr'`, so reruns update instead of duplicating and cannot collide
  with the JobStreet or Glints rows.
- Extract nothing: requirement extraction stays a separate manual command, and the
  runner starts no Actor and makes no other Apify call.

## Consequences

Kalibrr rows now persist with a stable identity and a single composed description.
Imported jobs have no saved requirements, so `db:extract-requirements` must run
before `db:ingest-jobs` will embed them. The whole batch is one immediate
transaction, so a single failing row rolls back the entire import. `tenure` is now
modelled as an employment type; if Kalibrr uses it to mean contract length instead,
the column will hold a duration string and should be revisited. Salary ranges in
mixed currencies are stored side by side, so any later comparison of `salaryMin`
across jobs must check `salaryCurrency` first.

## Notes

Companion to [0043](0043-read-existing-kalibrr-datasets.md) and
[0040](0040-import-glints-jobs-into-sqlite.md); the reader and `upsertJobs()` are
unchanged. No dataset read, Apify call, database write, or model call was performed
while implementing this record; the runner was not executed.
