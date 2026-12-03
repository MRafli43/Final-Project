# 0065: Add compact assessment labels and a per-job verdict to recommendation comparisons

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
per-job verdict still exists, but it is generated from the displayed lists rather
than returned by the assessment model. The compact display label also remains,
but it is derived deterministically from the normalized requirement concept;
`kind` is classified deterministically outside the model, and the model's
`shortLabel`/`kind` fields are optional and ignored for display. The label and
per-job verdict concepts still apply; the model-supplied label and verdict
implementation below does not.

Revised by [0071](0071-let-the-comparison-model-decide-the-displayed-score.md):
the comparison now returns a model-decided 0-100 `modelScore` for display, so
the "no model score" rule and the claim that the code-computed score remains
authoritative no longer describe the displayed score. The weighted formula is
retained as `computedScore`; the label and verdict decisions below still apply.

## Context

The comparison output already returns one assessment per requirement with a
status, cited evidence IDs, an explanation, and optional learning text. Requirement
text can be long, and a reader has to reconstruct the overall fit from many
individual explanations. Clients also need a stable machine-readable category and
a short label for each requirement, plus one human-readable summary per job.
Scoring must remain deterministic: the model's comparison is evidence for the
score, not the score itself.

## Decision

- Extend the comparison output schema with two per-assessment fields:
  - `shortLabel`: 1..100 characters in the schema, with the prompt asking for
    2-4 words that name only the skill, tool, or qualification.
  - `kind`: one of `skill`, `experience`, `education`, or `other`.
- Add one per-job `verdict`: 1..600 characters in the schema, with the prompt
  asking for a short paragraph in casual Bahasa Indonesia that uses "kamu", has
  at most two sentences, names at most two reasons, and explains why the fit is
  strong or weak.
- Instruct the comparison model to classify personality or attitude
  requirements, including teamwork, detail-oriented, self-motivated, and eager to
  learn, as `other`.
- Tell the model not to state or assign a numeric score. The comparison schema is
  strict, so an extra model `score` field is rejected as invalid output. The
  score continues to be computed in code from required weight 2 / optional weight
  1 and match 1 / partial 0.5 / missing evidence 0.
- Pass `verdict` through the comparison, scoring/ranking, and explanation steps.
  Keep statuses, evidence IDs, the existing `explanation` field, the scoring
  formula, weights, and ranking order unchanged.
- Because the verdict is generated during comparison and the score is computed
  afterwards, the verdict explains the fit qualitatively rather than quoting the
  final numeric score. The computed score remains authoritative.
- Keep terseness, word count, and sentence count as prompt constraints, bounded
  only by the schema's character limits. This follows the existing
  no-retry comparison policy in record 0034 instead of risking a failed run for a
  slightly long label or verdict.
- Cover the change with a mocked comparison test that asserts the new fields are
  present, the score is still recomputed from weights, and a personality
  requirement has kind `other`. The test makes no model call.

## Consequences

- Responses are larger and more useful to both humans and clients, but the number
  of model calls per recommendation is unchanged.
- Existing consumers can ignore the new fields; `explanation` and the score keep
  their previous meaning.
- A model can still return a label longer than four words or a verdict that is not
  perfectly idiomatic, because those constraints are prompt-only. The enum kind
  and length bounds are enforced by the schema.
- The verdict cannot cite the final numeric score without a second model call or
  code-composed text. If a future product requirement needs the number in the
  verdict, that is a separate decision.
- Personality classification depends on model compliance with the prompt. A
  deterministic keyword override would trade flexibility for stronger guarantees
  and is intentionally not added here.

## Notes

Related records: 0034 (bounded comparison output and prompt-only terseness), 0041
(parallel top-three comparison), 0060 (the API route forwards the tool's
response shape unchanged), 0066 (evidence quotes are verified before a match is
trusted), and 0067 (a single skills-only explanation call replaces the per-job
verdict in the final output). No live model call or eval was run while
implementing this record.
