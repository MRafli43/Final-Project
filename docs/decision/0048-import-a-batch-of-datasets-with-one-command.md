# 0048: Import a batch of datasets with one command

Status: accepted

## Context

The charge-capped backfill produced four new datasets, but each existing
`db:import-*` command hard-codes the ID of the original five-item dataset and a
`limit` of 5. Importing the new batch would have meant editing four scripts or
running four commands with duplicated arguments.

The Kalibrr field mapping (`salaryInterval` → `salaryPeriod`, `publishDateISO` →
`listedAt`, `closingDate` → `expiresAt`, `tenure` → `workTypes`) lived inside
`scripts/import-kalibrr.mts`, so a second importer would have had to copy it.

## Decision

- Add `scripts/import-datasets.mts` with the root `db:import-datasets` command. It
  lists the four dataset IDs, reads each at `limit 50` through the existing readers,
  and prints `inserted`, `updated`, `rejected`, and `read` per source plus a total.
- Call `upsertJobs()` once per source rather than once for the batch. Each call is
  its own immediate transaction, so a failure on one source leaves the other three
  committed; a batch-wide transaction would roll back successful sources.
- Move the Kalibrr mapping to `apps/api/src/services/kalibrr-job.ts` and import it
  from both `db:import-datasets` and `db:import-kalibrr`, so the rename map exists
  once. The other three readers already emit `JobUpsertInput` and pass through
  unchanged.
- Keep the per-source importers as they are. Parameterizing them would have spread
  the same dataset IDs and limit across four argument parsers for one batch.
- Print counts only. Import failures print fixed text naming the likely cause,
  never the SDK or database error, because those can carry credentials or payloads.
- Preserve `salaryCurrency` by passing the reader value straight through; nothing in
  the import path trims, converts, or defaults a currency.

## Consequences

The dataset IDs and the 50-item limit are baked into the new command, so importing a
different batch still means editing the script, exactly like the per-source
importers. A source whose dataset is empty reports `inserted=0 updated=0 rejected=0
read=0` and still exits successfully, which is correct for a transport-level import
but easy to miss: the JobStreet dataset in this batch was empty. Counts describe
this run only and do not say how many rows the source now has in total, since
pre-existing rows are updated rather than counted.

Imported jobs arrive without saved requirements, so `db:extract-requirements` must
run before `db:ingest-jobs` will embed them. Nothing is written to Qdrant and no
model is called by the import itself.

## Notes

Ran `pnpm db:import-datasets` against
`5LQlGR93FSbiNJMa8` (JobStreet), `ye0VLKKpW91HTC8qd` (Glints),
`aDOUj9Dt8bE1FY3Th` (Kalibrr), `duVZcxjtid31C7zmG` (LinkedIn): 150 inserted, 0
updated, 0 rejected. JobStreet returned zero items; its run metadata shows
`SUCCEEDED`, no scraped events, and zero cost, so the Actor matched nothing for that
input rather than failing. `pnpm typecheck`, standalone strict `tsc`, `oxlint
--deny-warnings`, and `oxfmt --check` pass.
