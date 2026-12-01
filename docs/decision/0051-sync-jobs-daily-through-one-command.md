# 0051: Sync jobs daily through one deterministic command

Status: accepted

## Context

Scraping, importing, requirement extraction, and vector ingestion were four
separate manual steps. `backfill:jobs` only starts four Actor runs and prints their
dataset IDs; importing those datasets needs another command, extraction a third,
and ingestion a fourth. Nothing recorded which run produced which dataset, so a
daily repeat was not reproducible.

Two facts forced a change. The SEEK-API JobStreet Actor (`YVDQxTh7eo3OikwOk`)
returned twelve consecutive HTTP 403s for Indonesia and exited `SUCCEEDED` with an
empty dataset, which the importer then read as a legitimate empty scrape. The memo23
Actor (`f7ggUvGaOrrUuPkZQ`) exposes `country: "id"`, a keyword search, a documented
403 FAQ, and a real dataset, and its content is already read by
`fetch-jobstreet-memo23-dataset.ts`. JobStreet also has no documented "all jobs"
input: `keyword` is a single term that defaults to `developer`, so an empty keyword
is not a wildcard.

## Decision

- Add `apps/api/src/services/job-sync.ts` for the plan and the orchestration, plus a
  thin `scripts/sync-jobs.mts` and the root `sync:jobs` command. The service holds
  the logic because the root workspace cannot resolve `apify-client`; the CLI only
  parses `--execute` and prints.
- Keep `planSync()` pure and synchronous. It reads no credentials, constructs no
  client, and prints the run count, every input label, the per-run cap, the
  estimated maximum spend, and the absolute worst case before anything starts.
- Dry run is the default. `--execute` is the only accepted flag and is required for
  any Actor start or write. There is no scheduling: the command is built to be
  invoked by an external scheduler later, and Multica is deliberately not wired up.
- Replace the JobStreet Actor with memo23 `f7ggUvGaOrrUuPkZQ` **inside this command**.
  `backfill:jobs` is left untouched because removing it would break its existing
  behaviour and tests, but it must not be used for JobStreet any more.
- One Actor run per configured JobStreet keyword. The default list lives in
  `DEFAULT_JOBSTREET_KEYWORDS`; `SYNC_JOBSTREET_KEYWORDS` overrides it with a
  comma-separated list. An empty list, a blank entry, or a case-insensitive
  duplicate is an error, and an empty keyword is never treated as "all jobs".
  JobStreet inputs use only documented fields (`country`, `keyword`, `location`,
  `posted_date`, `results_wanted`, `proxyConfiguration`) because the memo23 schema
  sets `additionalProperties: false`.
- Glints, Kalibrr, and LinkedIn keep their existing input shapes, one run each.
- Run order is fixed: every JobStreet keyword in configured order, then glints,
  kalibrr, linkedin. Results are read per source, deduplicated by
  `(source, sourceId)` with the first copy winning, and written with one
  `upsertJobs()` call per source in one transaction.
- Pass `preserveExistingValues: true` (decision 0050) so a source that cannot supply
  a salary, location, or work arrangement never writes `null` over a stored value.
  Salaries and currencies pass through the readers unchanged; nothing is converted.
- Wait for each run with `waitForFinish({ waitSecs: 900 })`, then read the run's own
  `defaultDatasetId`. No dataset id is hard-coded.
- Read the dataset before judging the run: the rows returned by `listItems()` are
  authoritative, and metadata counts are diagnostics only (decision 0053). A
  lagging `itemCount` no longer discards a batch that was actually read.
- Treat a run as unsuccessful when its status is not `SUCCEEDED`, it reports no
  dataset, the dataset holds zero items, every item fails validation, or the read
  throws. Those runs are reported and make the process exit non-zero. A source is
  marked failed only when all of its runs failed and nothing was imported, or its
  upsert failed, so one bad keyword does not discard the other JobStreet results.
  Since [0055](0055-import-valid-partial-items-from-a-failed-run.md), a non-
  `SUCCEEDED` run that still has a dataset is read, its valid partial items are
  imported with the same upsert rules, and the run/source stays reported as
  `PARTIAL`, never successful. Any failure makes the process exit non-zero.
  Since [0056](0056-stop-sync-on-apify-usage-limit.md), an explicit Apify account
  usage-limit or service-suspended error stops every later Actor start in the same
  sync; datasets already produced are still read and imported, and the process
  still exits non-zero.
- Run requirement extraction only when at least one source imported jobs, including
  a partial import from a failed run. The pending set comes from
  `listJobsWithoutRequirements()`, which already requires a non-blank description
  and no saved requirements. The run is bounded by a per-sync model-call limit and a
  retry/cooldown policy (decision 0052): an extraction that returns no requirements
  is counted and not saved, and a per-job failure is reported while the batch
  continues.
- Ingest once, after extraction, through `ingestJobs()`: stable document ids update
  points and the collection is never deleted or recreated.
- Budgets: `SYNC_ITEM_CAP = 50`, `SYNC_MAX_CHARGE_USD = 0.1` per run,
  `SYNC_MAX_RUNS = 12`, `SYNC_MAX_TOTAL_CHARGE_USD = 0.6`. Decision 0052 replaces
  the flat per-run cap with an allocation whose sum can never exceed the aggregate
  budget. Every run receives `maxTotalChargeUsd` and `maxItems` in the SDK run
  options (never the input). Start is refused when `apify-client` is older than
  2.9.7 or unreadable, when the plan exceeds the run limit, when a run's estimate
  exceeds its allocated cap, or when the total estimate exceeds the sync budget.
- Print counts, labels, statuses, dataset ids, and spend only. No credentials, no
  dataset payloads, no job descriptions, and no raw SDK or database errors: failures
  are reduced to fixed strings, and extraction messages are printed only when they
  match the extractor's own fixed messages.

## Consequences

With the default five keywords the plan is eight runs and `$0.38655` estimated
maximum. Decision 0052 caps every per-run allocation so the aggregate is at most
`$0.60`: the default plan gets `$0.075` per run and `$0.60` in total, and a larger
keyword list squeezes each share until a run's estimate no longer fits. Memo23
pricing is `$0.0005` start plus `$0.00099` per item, so 50 JobStreet items cost
`$0.05` per keyword, about 2.5× the retired actor's estimate while actually
returning rows.

Requirement extraction and embedding cost are outside the Actor budget: this
command bounds only Apify spend. Decision 0052 adds a per-sync model-call limit and
persists unsuccessful extraction attempts, so a zero-result or failing job is
retried on a cooldown and then abandoned instead of being re-billed every day.
Jobs inserted by memo23 keep `null` salary, because its `salary` field is a display
string and mapping it to numeric columns would require a parser and a new decision.

The zero-item check converts the previous silent-success failure mode into a
reported one: a blocked JobStreet run now fails the command instead of importing
nothing quietly. Decision 0053 keeps that check but bases it on what the dataset
read actually returned, so a lagging metadata count cannot trigger it. The cost is
that a genuinely empty search also makes the day's run report a failure.

## Notes

Covered by `apps/api/tests/job-sync.test.mts` (originally 35 assertions; extended by
decisions 0052 and 0053, `ApifyClient` and all database/model/Qdrant dependencies
mocked): offline planning and estimates, the memo23 actor id, one explicit keyword
per run,
rejection of empty/blank/duplicate keywords, every budget gate, the exact run
options passed to `actor.start`, the bounded wait window, all four readers through
one boundary, the zero-item and all-rejected failure paths, per-keyword partial
failure, upsert failure, deduplication across keyword runs, ordering, extraction
counts, skipping extraction when nothing imported, and that neither the plan nor
the report contains a description. Mutation checked by dropping `maxItems` (4
failures), by disabling the zero-item check (2), and by turning off
`preserveExistingValues` (2). `pnpm typecheck`, standalone strict `tsc` on the
script, `oxlint --deny-warnings`, and `oxfmt --check` pass. No Actor was started,
no dataset was read, no model was called, and nothing was written to SQLite or
Qdrant while implementing this record.
