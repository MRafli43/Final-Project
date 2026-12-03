# 0037: Batch-extract requirements for pending jobs

Status: accepted

## Context

The extraction runner targeted one hard-coded JobStreet job. Populating the whole
database meant editing and re-running the script per posting, and there was no
guard against re-extracting jobs that already had requirements. A batch run also
needs to survive a single bad posting instead of aborting everything.

## Decision

- Add `listJobsWithoutRequirements(db?)` to the agents database layer and export
  it from the package entry point. It returns jobs that have a non-blank
  `descriptionText` and no row in `job_requirements`, in stable source/sourceId
  order, selecting only `id`, `source`, `sourceId`, `title`, and `descriptionText`.
  A left join plus a null requirement id expresses "no saved requirements", and the
  blank-description rule is applied with `trim()` because a `ne('')` filter would
  still admit whitespace-only descriptions. The query is read-only.
- Put the query in the package rather than the script because workspace root
  scripts cannot resolve `drizzle-orm`; root scripts only import through relative
  paths into `packages/agents`.
- Rewrite `scripts/extract-job-requirements.mts` as a batch runner over that list.
  Per job it extracts with the existing model function, re-checks that every
  `sourceQuote` is an exact substring of the job's `descriptionText`, and saves the
  complete set with `replaceJobRequirements()`. Each job is wrapped in its own
  try/catch so one failure is reported and the batch continues.
- Treat an empty extraction as a skip, not a write: replacing with an empty set
  would be a no-op and the store already rejects empty replacements without
  explicit opt-in.
- Print one JSON line per job containing only `sourceId`, `title`, the winning
  `modelId` when a model produced output, `extractedCount`, `savedCount`, and an
  optional redacted `reason`, plus a final count summary. Failure reasons come from
  the existing `extractionFailure` redaction and name the stage (`extract` or
  `save`) without quote text, descriptions, credentials, or payloads.
- Never re-extract a job that already has requirements, never call Apify, and never
  modify a job description.

## Consequences

A rerun is incremental: only newly imported or previously failed jobs are
processed, so a partly failed batch can simply be re-run. A job whose extraction
consistently fails is retried on every run, since nothing records the failure.
One request per pending job on the primary model means a full batch is slow and
billable; a transient failure can add fallback requests within the shared budget
described by [0054](0054-fallback-model-chain-with-shared-request-budget.md).
Because the job list is read once at start, jobs imported during a run are picked
up on the next run rather than the current one.

## Notes

Replaces [0025](0025-extract-quoted-job-requirements.md)'s single-job manual runner
only; its extraction, quoting, validation, and error-boundary decisions remain in
effect. Related: [0024](0024-persist-quoted-job-requirements.md) and
[0054](0054-fallback-model-chain-with-shared-request-budget.md), which adds the
per-job `modelId` field and the fallback chain. Covered by a database test that
asserts only non-blank, requirement-free jobs are listed and that the query writes
nothing. No model call, extraction, or write was performed while implementing this
record; the script was not run.
