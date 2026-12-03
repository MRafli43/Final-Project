# 0052: Bound sync spend and requirement-extraction retries

Status: accepted

## Context

Decision 0051 introduced `sync:jobs` with a `$0.10` per-run cap and a `$0.60`
total budget, but only compared the _estimate_ with the budget. Eight runs at
their individual caps could still spend `$0.80`, and nothing stopped a hand-built
plan or an under-reported charge from crossing the aggregate limit. The execution
loop also had no per-run check: it trusted the plan and started every run.

Requirement extraction had a different problem. `listJobsWithoutRequirements()`
returns every job with a description and no saved requirements, and the runner
called the model for all of them. Nothing persisted why an attempt ended, so the
nine known pending jobs were re-billed on every run, including the six that
already returned zero requirements. The actor budget bounded Apify spend only;
model spend was effectively unbounded.

## Decision

### Aggregate Actor budget

- Keep `SYNC_MAX_TOTAL_CHARGE_USD = 0.6` as a hard ceiling and
  `SYNC_MAX_CHARGE_USD = 0.1` as the configured per-run ceiling.
- `planSync()` allocates each run's cap from the budget in integer micro-dollars:
  `cap = min(perRunCeiling, floor(remaining / runsLeft))`. The caps therefore sum
  to at most the budget by construction, and the plan exposes that sum as
  `absoluteWorstCaseUsd`.
- The default eight-run plan receives `$0.075` per run and exactly `$0.60` in
  total. A longer plan squeezes every share; a run whose estimate no longer fits
  its allocated cap puts the plan in `overBudget`, and `assertSyncCanStart()`
  refuses to start with the run, estimate, and cap in the message.
- `assertSyncCanStart()` also rejects a plan whose allocated caps exceed the
  aggregate budget (defence against a hand-built plan), a total estimate above the
  budget, and a non-positive cap.
- During execution, a run's full cap is reserved before `actor.start`. The next
  run starts only when `remaining = budget - max(reserved, actualSpent)` covers
  its full cap; otherwise it is reported as `remaining sync budget cannot cover the
  run's $X cap; run not started` and skipped. Actual `usageTotalUsd` is reconciled
  into the same counter, so an over-cap or unreported charge cannot make room for
  another run.

### Extraction call limit

- `SYNC_MAX_EXTRACTION_CALLS = 10` is the per-sync maximum number of provider
  requests, shared by every model and every fallback as refined by
  [0054](0054-fallback-model-chain-with-shared-request-budget.md).
  `SYNC_MAX_EXTRACTION_CALLS`, `SYNC_EXTRACTION_MAX_ATTEMPTS`, and
  `SYNC_EXTRACTION_COOLDOWN_HOURS` override the defaults from the environment.
- `planExtractionBatch()` takes the first `maxCalls` eligible jobs in the stable
  order returned by `listJobsWithoutRequirements()`. Eligible jobs beyond the
  limit are counted as `deferred` and remain pending for a later run; they are
  never silently dropped. The selection is an upper bound: the shared request
  budget is the hard ceiling because a fallback can spend more than one request on
  a job.

### Retry and cooldown policy

- Add `job_extraction_attempts` (migration `0003_shallow_rhodey.sql`): one row per
  job, `attempts`, `last_outcome` (`empty` or `failed`), `last_attempt_at`, and
  `next_attempt_at`, with a cascading foreign key to `jobs`.
- Defaults: at most `3` unsuccessful attempts, then the job is `exhausted` and
  never retried automatically; a `7`-day cooldown between attempts, so a daily run
  does not re-bill a stuck job every day.
- Only `empty` and `failed` outcomes are recorded. A successful extraction deletes
  the row, so a later requirement deletion starts with a clean history.
- A save failure after a successful model call does not consume a retry slot: the
  extraction worked, so the job stays eligible instead of being abandoned for a
  local write error.
- If the attempt history cannot be read, extraction is skipped for that run and
  reported; the conservative choice is to spend nothing rather than ignore the
  policy.
- Dry run is unchanged: it prints the extraction limit and retry policy but reads
  no attempt rows and makes no model call.

## Consequences

The default plan's aggregate is `$0.60`, not the `$0.80` upper bound described in 0051. Five JobStreet keywords remain the practical maximum with 50-item runs:
adding a sixth keyword produces nine runs, each allocated `$0.0666`, which is
below Kalibrr's `$0.07005` estimate, so the plan is refused up front rather than
starting and failing part-way.

The nine known pending jobs will be attempted once by the first live run (within
the ten-call limit), recorded, and then held for seven days. Each is retried at
most three times in total before being marked exhausted. New jobs still enter the
pending set normally; the limit only changes how many are processed per run and
how often failures recur.

Requirement text is never altered by this policy, and the table stores no
descriptions, quotes, or model output; only counts, timestamps, and the outcome
label. `db:extract-requirements` remains a manual command and is not covered by
this policy.

## Notes

Covered by `apps/api/tests/job-sync.test.mts` (50 assertions): aggregate-cap sums
and whole micro-dollar caps, the nine-run squeeze and refusal, a hand-built
over-budget plan, the runtime refusal of a run the remaining budget cannot cover,
the model call limit with `deferred` accounting, pure selection across fresh/
cooling/exhausted/due jobs, a four-run simulation showing one attempt, a no-op
cooldown run, the second attempt, exhaustion, a success that clears the record, and
an unreadable history that skips extraction. Mutation checked five times: removing
the fair-share allocation (8 failures), removing the runtime budget guard (2),
ignoring stored attempts (3), dropping the call-limit slice (4), and ignoring the
cooldown (3). All Actor, database, model, and Qdrant dependencies remain mocked; no
Actor was started, no model was called, and nothing was written to SQLite or
Qdrant while implementing this record.
