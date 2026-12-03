# 0078: Filter junior titles and separate recommendation pool limits

Status: superseeded

## Context

The home form has a level selector (blank, junior, mid, senior), but the CV route
validated the value and then dropped it. The recommendation pipeline never saw
the visitor's level, so a junior search could return a Senior or Manager posting.

The pipeline also used one `candidateLimit` of 3 for the adapter request, the
adapter overflow guard, and the displayed result slice. Retrieval, model
assessment, and display therefore shared a single number: widening the pool would
have increased comparison calls and displayed results together, while keeping the
number small limited recall.

## Decision

- Add an optional `level` enum (`junior`, `mid`, `senior`) to the recommendation
  input schema and the JSON recommendation route. The CV route validates and
  trims the submitted value, then forwards it to the runner instead of dropping
  it.
- Apply a deterministic title guard in the retrieval step, before the relevance
  screen and before requirement comparison. It runs only when `level` is
  `junior`. A title is excluded only when it contains a whole word from the
  seniority or leadership list: `senior`, `sr`, `lead`, `manager`, `head`,
  `director`, `principal`, or `staff`.
- Keep every other title, including titles with no level marker or with wording
  that only looks similar. The guard does not classify level with a model and
  does not look at the description, requirements, company, or salary.
- Report excluded postings through `rejectedJobs` with a fixed reason instead of
  silently dropping them.
- Split the single limit into three independent constants:
  - `retrievalPoolLimit = 15` for the adapter request and the adapter overflow
    guard.
  - `assessmentLimit = 5` candidates that reach requirement comparison after the
    relevance screen.
  - `displayLimit = 3` ranked jobs returned to the client.
- Do not backfill display slots. If fewer than three jobs pass the score
  threshold, return fewer. The existing minimum-score rule and all scoring,
  classification, and explanation behavior stay unchanged.

## Consequences

- A junior search can no longer surface an explicitly senior or leadership
  role, while ambiguous titles stay eligible rather than being guessed away.
- Each run may make up to five comparison calls instead of three, while still
  returning at most three jobs. The relevance screen remains one call for the
  whole retrieval pool.
- The larger retrieval pool improves the chance of finding three strong matches
  without showing weak results just to fill the card list.
- The guard is title-only and word-based. A posting whose seniority appears only
  in its description still passes, and a title using an unlisted synonym (for
  example "Supervisor") is treated as ambiguous. This is deliberate: a wrong
  exclusion is worse than an unclear result.
- The level is advisory filtering, not a guarantee about the role's actual
  seniority.

## Notes

Superseded by
[0081](0081-apply-experience-band-compatibility-to-every-selected-level.md),
which applies experience bands to all three levels and replaces the Junior-only
title guard. The independent retrieval, assessment, and display limits introduced
here remain in effect and are restated in 0081.

Supersedes [0041](0041-compare-top-three-candidates-in-parallel.md)'s shared
three-candidate limit; its concurrency, fail-closed comparison, and retrieval
tie-break decisions remain in effect. Related:
[0018](0018-add-job-recommendation-pipeline.md),
[0070](0070-screen-candidate-field-relevance-before-comparison.md),
[0072](0072-drop-jobs-below-a-minimum-displayed-score.md), and
[0077](0077-add-an-opt-in-per-job-recommendation-debug-trace.md).

Covered by `packages/agents/tests/recommend-jobs-parallel.test.mts` (junior title
exclusion, ambiguous title retention, level forwarding before comparison, and
independent retrieval/assessment/display limits), `packages/agents/tests/factories.test.mts`,
`apps/api/tests/cv-recommend.test.mts`, and `apps/api/tests/recommend.test.mts`.
All tests use offline stub models and no live retrieval.
