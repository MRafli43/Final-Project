# 0071: Let the comparison model decide the displayed job-fit score

Status: superseeded

Superseded by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
assessment model no longer returns a score, and the displayed score is required
skill coverage derived from validated assessments.

Revised by
[0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md):
the model score is now capped deterministically from required-skill gaps before
display, and the raw value is retained as `modelScoreRaw`. The remaining scoring
rules still apply.

## Context

The displayed job-fit percentage used to be pure arithmetic: required weight 2,
optional weight 1, then match 1 / partial 0.5 / missing evidence 0 divided by the
total weight. That is reproducible, but it cannot judge how well a candidate's
evidenced skills cover a particular posting. It also treats every requirement as
an independent checklist item, so a brief CV or one optional gap can produce a
number that reads worse than the actual fit.

The comparison model already reads each requirement and the supporting evidence.
Asking it for one holistic 0-100 score keeps the score aligned with the same
skill-only assessment it just produced, while the weighted arithmetic stays
available for debugging, regression tests, and evals.

## Decision

- Extend the per-job comparison output with `modelScore`: an integer from 0 to
  100 computed by the model. Keep the existing per-requirement assessments and
  the job verdict in the same completion.
- Replace the comparison instructions with a product-specific system prompt:
  - Score only how much of the job's required skill set the evidence supports,
    with required skills weighted far more than optional ones.
  - Never reward an unshown skill and never penalize a skill merely because the
    CV is brief.
  - Count only skills explicitly present in the candidate evidence, and require
    a verbatim evidence quote for every match or partial status.
  - Keep the verdict in casual Bahasa Indonesia using "kamu", 1-2 sentences,
    explaining the score. Skill fields stay short skill names.
  - Ignore personality, attitude, teamwork, communication, self-motivation,
    attention to detail, years of experience, and education.
- Keep the output contract: one assessment per skill requirement, existing
  evidence IDs, quote verification, statuses, labels, and learning suggestions.
- Keep the weighted calculation unchanged and expose it as `computedScore`
  (required 2 / optional 1; match 1 / partial 0.5 / missing evidence 0; only
  skill requirements). Do not remove `weightedPoints` or `totalWeights`.
- Set the payload's `score` to `modelScore`. When `modelScore` is missing,
  non-numeric, non-integer, below 0, or above 100, use `computedScore` for the
  displayed score and set `scoreFallback: true`. A valid model score sets
  `scoreFallback: false`.
- Treat an unusable `modelScore` as a field-level fallback, not an invalid
  comparison. The assessment coverage, evidence references, and quote
  verification rules still fail or downgrade as before, so a bad score never
  hides a malformed comparison.
- Rank and explain results with the displayed `score`. The skills explainer
  receives that score and must explain it without changing either number.
- Update the matching eval assertions: deterministic score-arithmetic checks and
  required-versus-optional ranking expectations now read `computedScore`, not
  the displayed `score`. The displayed score remains available to qualitative
  judge metrics. No eval is run as part of this change.
- Cover the behavior with mocked tests: a present model score becomes the
  displayed score, a missing score falls back, an out-of-range score falls back,
  and `computedScore` stays unchanged in every case.

## Consequences

- The displayed score is no longer deterministic for the same evidence. It is a
  model judgment bounded to 0-100, not a recomputable formula.
- The weighted arithmetic is retained under `computedScore` for debugging,
  regression checks, and evals, so its behavior and weights are unchanged.
- A model score can disagree with the assessments. Evidence-quote verification
  still downgrades unsupported matches before scoring, but the model's own
  `modelScore` is accepted as-is when it is a valid integer. `scoreFallback` only
  flags a missing or invalid value, not a disagreement.
- Eval score-consistency checks no longer validate the displayed score; they
  validate `computedScore`. A displayed score that diverges from the arithmetic
  is expected rather than a test failure.
- Clients that only read `score` keep working and now receive the model-decided
  number. Clients that need the old arithmetic can read `computedScore`.
- One comparison completion still serves each job. The prompt grows by the
  scoring and output-contract rules, but the number of model calls is unchanged.

## Notes

Superseded by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md),
which replaces the model score with deterministic required-skill coverage.

This record revises the score clauses of records
[0018](0018-add-job-recommendation-pipeline.md),
[0065](0065-add-compact-assessment-labels-and-per-job-verdicts.md),
[0067](0067-add-one-skills-only-explanation-call-per-result-set.md), and
[0068](0068-compare-only-classified-skill-requirements.md) without replacing
their other decisions. Related: 0034 (bounded comparison output) and 0070
(candidate relevance screening). Product record 0002 describes the score shown
by the home page. No live model call or eval was run while implementing this
record.
