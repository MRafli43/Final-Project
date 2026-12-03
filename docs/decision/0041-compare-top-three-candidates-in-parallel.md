# 0041: Compare the top three candidates in parallel

Status: superseeded

## Context

The recommendation pipeline retrieved five candidates and compared them one at a
time with a sequential `for` loop. A run therefore cost one model round-trip of
latency per job, and ties in the final score were broken by job ID, which could
reorder jobs that retrieval had ranked differently.

## Decision

- Retrieve and compare at most three candidates. A single `candidateLimit` constant
  drives both the adapter `limit` and the "adapter exceeded candidate limit" guard,
  and the scoring step slices to the same number, so the retrieval cap and the
  output cap can no longer drift apart.
- Compare jobs with `mapWithConcurrency`, a small helper capped by
  `comparisonConcurrency = 3` that keeps results aligned with input order. The cap
  equals the candidate limit, so every retrieved job is in flight at once, but the
  cap still bounds concurrency if the limit ever grows.
- Fail closed. The first failing comparison cancels the remaining in-flight calls
  through a private `AbortController` and is rethrown as the original error, so no
  partial set can be scored or returned. The private abort never touches the run's
  outer signal, so a sibling being abandoned is not reported as a user cancellation.
- Break score ties by retrieval position instead of job ID. Positions come from the
  compared list, which is in retrieval order, so equal scores keep the ranking the
  adapter produced.
- Classify comparison output failures with `ComparisonOutputError` and a new
  `isInvalidOutputError` that walks the `cause` chain. Stage tagging wraps the
  original failure, so testing only the outermost error could not tell "the model
  answered badly" from "the request failed". This also removes the `model-output`
  run phase, whose value was racy once comparisons ran concurrently.
- Report a failed comparison as `Job recommendation comparison failed; no
  recommendations returned`, which names the stage without exposing payloads.
- Keep the requirement assessments, the 2/1 weights, the 1/0.5/0 match values, the
  score formula, the prompts, the adapters, and the database and Qdrant code
  unchanged.

## Consequences

A run now makes at most three model calls in the time of one, so wall-clock latency
drops but peak request rate rises. Cancelling siblings saves spend on jobs whose
results can never be used. Fewer candidates means a broader database search may
return fewer alternatives per run, which is a recall/product trade-off rather than a
scoring change.

## Notes

Superseded by
[0078](0078-filter-junior-titles-and-separate-recommendation-pool-limits.md),
which replaces the shared three-candidate limit with independent retrieval,
assessment, and display limits. The concurrency, fail-closed comparison, and
retrieval tie-break decisions here remain in effect.

Replaces [0018](0018-add-job-recommendation-pipeline.md)'s candidate count, sequential
comparison, and ID tie-break only; its scoring weights, coverage rules, error
redaction, and adapter contract remain in effect. Related:
[0034](0034-bound-requirement-comparison-output.md),
[0033](0033-report-recommendation-failures-by-stage.md). Covered by
`packages/agents/tests/recommend-jobs-parallel.test.mts`, which drives an offline
stub model: it asserts the adapter sees limit 3, that three comparisons overlap, that
equal scores keep retrieval order, that one failed comparison yields no output, and
that invalid coverage is reported as invalid model output. Mutation-checked by
forcing concurrency to 1, restoring the ID tie-break, and dropping the cause walk,
each of which fails the suite. No live model call was made.
