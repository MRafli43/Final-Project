# 0034: Bound requirement comparison output

Status: accepted

## Context

The comparison call asked the model to "explain support and uncertainty" with a
4000-token budget. That wording invited multi-sentence explanations, and the budget
was tight for a job with many requirements plus learning suggestions. Because
retries are disabled, a truncated response fails the whole run.

## Decision

- Raise the comparison call's `maxTokens` from 4000 to 8000. The extra budget is
  headroom for one sentence per requirement plus learning text, not permission to
  write longer explanations.
- Constrain the output shape in the instructions instead of the schema: each
  explanation is one short sentence, and `suggestedLearning` is one short
  actionable sentence, or an empty string when the requirement is fully matched.
  An empty string was already accepted by the schema, so no validation changes.
- Keep `retries: false` and never persist partial comparisons. A truncated or
  malformed response still fails the run through the existing coverage and
  evidence-reference checks, tagged `compare-requirements`.
- Leave requirement coverage, evidence-reference validation, the scoring formula,
  and the stage tagging untouched.

## Consequences

Each job comparison now has a larger token ceiling, so worst-case cost per
recommendation rises if a model uses the budget. Terseness is enforced by prompt
instruction only, so a verbose model can still return longer sentences within the
2000-character schema limit; tightening that would risk failing runs with no
retry. Empty learning text for matched requirements means callers must treat an
empty string as "nothing to learn", which the RAG runner already does by skipping
empty suggestions.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md),
[0033](0033-report-recommendation-failures-by-stage.md). Record 0065 adds
`shortLabel`, `kind`, and a per-job `verdict` to the comparison output; record
0066 adds a verified `evidenceQuote`. The prompt-only terseness policy above
still applies. No model call was made while implementing this record.
