# 0053: Trust the dataset read over sync metadata counts

Status: accepted

## Context

Decision 0051 read `dataset.get().itemCount` before listing items and treated a zero
as a failed run. The live `sync:jobs` run on 2026-11-30 showed that this metadata
field can trail the items it describes. Five memo23 runs each returned 50 valid rows
and charged `$0.05`, but the software-engineer and data-analyst runs printed
`items=0 accepted=50 rejected=0`. The guard `if (read.itemCount === 0)` then threw
away the 50 rows each run had just validated, so only 150 of the 250 rows reached
SQLite. Those two batches were paid for and lost, while the report's `inserted=150`
still looked correct.

`readDataset()` maps a missing `itemCount` to `0`, so "metadata absent" and
"metadata says zero" were indistinguishable at the guard, and both overrode a
successful `listItems()`. Reading the same datasets afterwards returned
`itemCount: 50`, confirming lag rather than an empty scrape.

## Decision

- The dataset read is the only authority on whether a run produced jobs. After
  `listItems()` and validation, `readCount = jobs.length + rejectedItems.length`
  decides the outcome.
- Report `items` as `max(metadata itemCount, readCount)`. The printed count reflects
  what was actually read and never understates it when metadata lags.
- Fail a run only when `readCount === 0`. Keep three distinct messages:
  `Actor run returned 0 dataset items` (nothing read and no metadata claim),
  `Actor run reported N item(s) but none could be read` (metadata claims rows the
  read could not fetch), and `Actor run produced N item(s) but none passed
  validation` (rows read, all rejected).
- Keep `itemCap` as the read bound and keep reading metadata, now as diagnostics
  only. It no longer gates import, and its absence maps to `0` without consequence.
- Change nothing else: caps and the aggregate budget (decision 0052), per-source
  deduplication with one `upsertJobs()` per source, `preserveExistingValues`,
  extraction limits, ingestion, the `--execute` gate, and the non-zero exit on any
  failure.

## Consequences

A lagging or missing metadata count can no longer destroy a batch the command has
already paid for. After normalisation, `items` equals `accepted + rejected` whenever
metadata trails, so the two report fields form one invariant; a mismatch now means
the read itself returned fewer rows than the dataset claims.

The 0051 guarantee survives: a genuinely empty dataset still fails with
`returned 0 dataset items`, still marks the source failed when every run fails, and
still exits non-zero.

The lost rows were recovered once with the existing reader and
`upsertJobs({ preserveExistingValues: true })`, without an Actor start: 100 read, 0
rejected, 92 inserted, 8 updated, and both datasets' source ids present afterwards.
JobStreet rows went from 160 to 252; requirement rows, extraction attempts, and
Qdrant points were unchanged.

## Notes

Covered by `apps/api/tests/job-sync.test.mts` (50 assertions), including
`a lagging 0 metadata itemCount never discards rows listItems returned`: 50 valid
rows with `itemCount: 0` produce one upsert of 50, `inserted=50`,
`items=50 accepted=50`, and no failure. Mutation checked twice: restoring the
metadata-only guard fails that test and the suite exits non-zero, and dropping
`max(read.itemCount, readCount)` reports `items=0` and fails the same test.
`pnpm typecheck`, `oxlint --deny-warnings`, and `oxfmt --check` pass, and the memo23
reader tests still pass (64 tests across the two files). No Actor was started and
nothing was written to Qdrant; the only writes were the two-dataset import described
above.

[0055](0055-import-valid-partial-items-from-a-failed-run.md) keeps this read
authority for failed runs: a non-`SUCCEEDED` run is still reported as failed, but
its dataset is now read and any valid partial items are imported. The report's
`items` field became `stored` plus `read`, with `read = accepted + rejected`.
