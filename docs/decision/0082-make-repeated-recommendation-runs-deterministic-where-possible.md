# 0082: Make repeated recommendation runs deterministic where possible

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
explainer, model score, and score cap below are removed. Deterministic
normalization now owns the displayed labels, the score is required-skill
coverage, and the card lists are hard-capped at four/three. The retrieval-order,
concurrency, and no-extra-model-call decisions remain.

## Context

The same CV and form input can produce a different job order or a different set
of cards across runs. The pipeline has several sources of variation, and they
need to be separated instead of being blamed on one another.

- **Retrieval.** Qdrant returns candidates in descending cosine similarity, but
  it does not promise an order for equal scores. The adapter preserved whatever
  order the vector store returned, so tied candidates could swap between runs.
- **Relevance screening.** One model call decides `sameField` per candidate. The
  same prompt can return a different decision or a different reason, and a false
  negative removes a candidate before comparison.
- **Requirement comparison.** One model call per candidate returns statuses,
  labels, learning text, and `modelScore`. Those values can change between runs,
  which can change the ranking and the displayed score.
- **Explanation and verdict.** The explainer and verdict model calls can produce
  different prose on every run.

## Decision

- Stabilize the adapter's retrieval order with a deterministic score-then-id
  sort: descending `retrievalScore`, then ascending `jobId` as the tie-break.
  This changes only tied order, never which candidates are retrieved.
- Preserve that order through the pipeline. Comparisons run concurrently but
  results are collected in retrieval order, and the ranking tie-break uses that
  position rather than an ID or completion order.
- Keep deterministic requirement normalization, canonical labels, strength/gap
  selection, and the hard four/three caps. They make the card stable for a given
  set of model outputs and prevent a model label from renaming or reordering
  facts.
- Do not add a model call for determinism. Do not retry the relevance or
  assessment calls to force agreement.
- Accept that model-produced decisions remain inherently variable. Retrieval
  score ties and pipeline ordering are now deterministic, but a changed
  `sameField` or assessment status can still change the result.

## Consequences

- Repeated runs against the same vector-store result and the same model outputs
  keep the same order, scores, strengths, and gaps.
- Repeated runs can still differ when the relevance screen or comparison model
  answers differently. The variation is then attributable to those model steps,
  not to unordered retrieval ties or concurrent completion order.
- A tie-break by `jobId` is stable but arbitrary. It is used only after the
  semantic score, so it does not claim that one tied job is a better match.
- Provider-level embedding or completion nondeterminism is outside this
  pipeline's control.

## Notes

Related:
[0041](0041-compare-top-three-candidates-in-parallel.md),
[0070](0070-screen-candidate-field-relevance-before-comparison.md),
[0078](0078-filter-junior-titles-and-separate-recommendation-pool-limits.md),
[0079](0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md),
and [0081](0081-apply-experience-band-compatibility-to-every-selected-level.md).

Covered by `packages/agents/tests/job-data-adapter.test.mts` (equal retrieval
scores produce a stable job-id order) and
`packages/agents/tests/recommend-jobs-parallel.test.mts` (repeated runs with the
same candidates and model keep the same order and scores, and reversed relevance
output does not reorder the retrieval pool). All tests are offline; no live
retrieval or model call is used.
