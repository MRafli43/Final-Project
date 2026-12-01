# 0055: Import valid partial items from a failed Actor run

Status: accepted

## Context

The `sync:jobs` design treated any Actor status other than `SUCCEEDED` as a run
with nothing to import (decisions 0051 and 0053). The live Kalibrr run
`3eSejeIwNpfN1AhA6` showed the cost of that rule: the Actor failed with exit code
91 because its own `push_data` call was rejected with "Schema validation failed",
yet it had already stored 35 dataset items in dataset `gJjNcwUhCpUTYwBUM`.

A read-only shape check against the build's declared output schema found all 35
stored items complete and fully valid: the same 49 fields on every item, no
extras, and only schema-conforming types. Only the item that triggered the
rejection was missing. Under the old rule those 35 valid jobs were ignored and
would have to be scraped again, paying for a second Actor run, even though the
data was already paid for and readable.

## Decision

- Read the run's dataset whenever the run has a dataset id, regardless of the
  final Actor status. Validate and import its valid items with the existing
  per-source `(source, sourceId)` deduplication, one `upsertJobs()` call per
  source, and `preserveExistingValues: true`.
- Keep the failed verdict. A non-`SUCCEEDED` status still adds a failure line and
  keeps `ok: false`, so the process exits non-zero. `SyncRunResult.partial` and
  `SyncSourceResult.partial` mark a run or source whose items were imported while
  at least one run failed.
- Report `run=`, `dataset=`, `stored=`, `read=`, `accepted=`, and `rejected=`
  per run. `stored` is `max(metadata itemCount, readCount)` and `read` is
  `accepted + rejected`. The failure reason stays fixed text:
  `Actor run ended with status <STATUS>; imported N valid item(s) from the partial
  dataset`. No item values, prompts, credentials, or payloads are printed.
- If the run has no dataset id or the read yields zero items, keep the previous
  behaviour: report the Actor status (or the existing zero-item message where the
  run succeeded), import nothing, and do not retry or start a replacement run.
- Count a partial source as an importer for the extraction/ingestion gate, so its
  imported jobs can be processed. All existing bounds still apply: the shared
  10-request extraction budget, attempt/cooldown policy, `itemCap`, per-run and
  aggregate charge caps, and the single ingestion pass.
- Return the exit status through `syncExitCode()`: `0` only when there are no
  failures, `1` otherwise, including every partial import.

## Consequences

A failed run no longer destroys output it already produced. In the motivating
case the 35 valid Kalibrr items of the first 50 fetched are importable without a
new Actor start, while the command still reports the source as `PARTIAL` and exits
non-zero so a scheduler cannot mistake it for a clean run. Because the status
failure is preserved, an operator still sees that the run needs attention; the
dataset is a salvage path, not a retry mechanism.

Requirement extraction and Qdrant ingestion can spend their existing budgets on
the salvaged jobs in the same run, so a partial sync can still make useful
progress. The tradeoff is that a partial dataset can enter the database while the
run is failed, which is acceptable because every imported item passed the same
validation as a successful run and is stored with the same upsert rules.

## Notes

Refines the failed-run clause of
[0051](0051-sync-jobs-daily-through-one-command.md) and extends the dataset-read
authority of [0053](0053-trust-dataset-reads-over-metadata-counts.md).

Covered by `apps/api/tests/job-sync.test.mts`: a failed run with two valid and one
rejected item imports both valid items, reports `stored=3 read=3 accepted=2
rejected=1`, marks the source `PARTIAL`, still runs extraction and ingestion, and
exits non-zero; a failed run with zero readable items keeps the plain status
failure and imports nothing; repeated failed keyword runs deduplicate to one
upsert; and a failed source does not stop a later source from being processed.
All Actor, database, model, and Qdrant dependencies are mocked. No Actor was
started, no dataset was imported, no model was called, and nothing was written to
SQLite or Qdrant while implementing this record.
