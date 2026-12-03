# 0056: Stop sync starts on an Apify account usage limit

Status: accepted

## Context

An Apify account usage limit or a suspended account surfaces as an API error on
`actor.start` or on run polling, not as an Actor run status. Without a guard,
`sync:jobs` would keep starting the remaining planned runs after the first block,
paying for failed API calls and reporting each as a generic
`Actor run or dataset read failed`. The operator would see no explicit signal that
the account, not the source, is blocked.

The distinction matters because the sync also handles ordinary failures that must
not stop the rest of the run. The live Kalibrr failure
`3eSejeIwNpfN1AhA6` is a dataset schema-validation error, not an account limit;
it must keep its per-run treatment and let later sources proceed.

## Decision

- Add `isApifyUsageLimitError()` and match only explicit platform errors:
  - API error types whose normalized form contains `usagelimit`,
    `accountsuspended`, or `servicesuspended`, regardless of status.
  - Message wording about a usage limit, a suspended service, or a suspended
    account, but only when the status is 402/403 or the error carries no status.
- Apply the classifier to errors thrown from `startRun`, `waitForRun`, and a
  dataset read. On a match, set `usageLimitReached`, use the fixed failure text
  `Apify usage limit reached`, and stop starting further Actor runs.
- Finish the current run first: if polling was interrupted by the limit but the
  run already has a dataset id, read it and import its valid items through the
  decision 0055 partial-import path. The failure becomes
  `Apify usage limit reached; imported N valid item(s) from the partial dataset`.
  Then upsert whatever the source already collected and leave the source loop.
- Do not retry the blocked Actor and never start a replacement run.
- Keep downstream processing gated on data that was actually imported. A partial
  import still allows requirement extraction and one Qdrant ingestion pass under
  the existing request, attempt/cooldown, item, and charge limits.
- Add `SyncResult.usageLimitReached`, print
  `Apify usage limit reached; no further Actor runs were started.` in the report,
  and keep `ok: false` so `syncExitCode()` returns 1.
- Treat every other failure exactly as before. A rate limit, a generic 403, an
  invalid-input or schema-validation error, and a network error are not usage
  limits and never trip the guard.

## Consequences

A blocked account stops the sync at the first signal instead of burning through
the rest of the plan, while previously paid partial datasets are still imported
and can feed extraction and ingestion. The report names the account limit, so the
non-zero exit is actionable rather than a generic Actor failure. Ordinary source
failures, including Kalibrr's schema-validation error, keep their per-run handling
and do not prevent later sources from running.

The main tradeoff is that message-based detection can only be trusted for 402/403
or status-less errors; a provider that returns a usage-limit phrase with another
status is treated as an ordinary failure. This is deliberate to avoid stopping the
sync on unrelated errors.

## Notes

Refines the failure handling of
[0051](0051-sync-jobs-daily-through-one-command.md) and builds on the partial
import of [0055](0055-import-valid-partial-items-from-a-failed-run.md).

Covered by `apps/api/tests/job-sync.test.mts`: the classifier accepts usage-limit
and suspension types/messages and rejects rate limits, generic 403s, invalid
input, schema validation, network errors, and non-objects; a usage limit on start
stops every later start; a usage limit while polling still imports that run's
partial dataset and runs downstream work; a schema-validation error keeps the
sync going to later sources; and the report stays free of the provider message
and exits non-zero. All Actor, database, model, and Qdrant dependencies are
mocked. No Actor was started, no model was called, and nothing was written to
SQLite or Qdrant while implementing this record.
