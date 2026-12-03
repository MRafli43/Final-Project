# 0047: Backfill datasets with a charge-capped Actor runner

Status: accepted

## Context

Every reader in this project consumes a pre-existing Apify dataset, and all four
existing datasets hold exactly five items. The readers, importers, and the
`db:import-*` commands hard-code those dataset IDs, so widening the corpus means
running the four third-party Actors again and consuming their new datasets.

The installed `apify-client` is 2.26.0, which types `maxTotalChargeUsd` on
`ActorStartOptions` (added in 2.9.7) and `maxItems` for per-result pricing. The SDK
can only forward those values; Apify enforces them server-side. Nothing in the repo
started an Actor before, so there was no existing cost guard.

## Decision

- Add `apps/api/src/services/apify-backfill.ts` rather than putting the logic in
  `scripts/`: the root workspace cannot resolve `apify-client`, and the service also
  needs the package's own `package.json` for the version gate. The CLI stays a thin
  `scripts/backfill-jobs.mts` with the root `backfill:jobs` command.
- Separate the pure plan from the network start. `planBackfill()` is synchronous,
  takes no credentials, and returns the four Actor inputs, the item cap, the
  per-run cap, and a worst-case estimate. The dry run prints that and stops.
- Require the explicit `--execute` flag to start anything. `--wait` is accepted only
  together with `--execute` and blocks on each run for up to 900 seconds so the
  dataset ID of a finished run is reported before the next one starts.
- Cap each run at `$0.10` via `maxTotalChargeUsd`, and additionally pass
  `maxItems: 50` as a guard for per-result pricing, where the USD cap does not
  apply. Inputs already cap items at 50 (`maxItems`/`maxResults`/`limit`).
- Fail closed before any client is constructed: refuse to start when the installed
  SDK is older than 2.9.7, its version cannot be read, or any source's worst-case
  estimate exceeds the cap. The gate lives in `assertBackfillCanStart()` and runs
  before the token is read.
- Keep estimates static, observed from Actor pricing metadata on 2026-11-30 at the
  least favourable tier: JobStreet `$0.02` (listing plus detail event), Glints
  `$0.0455`, Kalibrr `$0.07005`, LinkedIn `$0.021`, `$0.1565` across four runs.
- Start runs sequentially so one run's spend is settled before the next begins, and
  report each run as it starts so a later failure cannot hide earlier run IDs.
- Read nothing else: the runner never lists dataset items, imports jobs, calls a
  model, or writes to SQLite or Qdrant. Existing readers and importers are
  untouched, so their baked-in dataset IDs still point at the original five-item
  datasets.

## Consequences

Per-run exposure is bounded twice: the USD cap for pay-per-event pricing and the
50-item guard for per-result pricing, with the whole backfill estimated under
`$0.16`. The cap is only as good as Apify's server-side enforcement; if it is
ignored, the item caps still bound the charge. Runs are not idempotent: each
`--execute` creates four new datasets and charges again, so re-running needs the
same approval as the first. New datasets are unnamed and their IDs exist only in the
runner's output, so importing them requires an explicitly approved follow-up that
supplies those IDs; nothing records the new provenance in the repository. A
50-item sample still does not prove the output field shapes that the readers assume.

## Notes

`sync:jobs` (decision 0051) supersedes this runner for ongoing operation and uses
the memo23 JobStreet Actor instead; `backfill:jobs` is retained unchanged for
historical use and must not be used to scrape JobStreet.

Covered by `apps/api/tests/apify-backfill.test.mts` (11 subtests, `ApifyClient`
mocked): the exact four inputs, the item and USD caps passed to every start, the
version gate thresholds, the fail-closed paths, that no dataset is read, that a
later start failure still reports earlier runs, and the `--wait` path. Mutation
checked by removing `maxTotalChargeUsd` (2 failures) and by raising JobStreet's
`maxItems` to 100 (4 failures). `pnpm typecheck`, standalone strict `tsc` on the
script and test, `oxlint --deny-warnings`, and `oxfmt --check` all pass. Only the
dry run was executed; no Actor was started, no dataset was read, and no database or
model call was made while implementing this record.
