# 0066: Verify evidence quotes before trusting a requirement match

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): quote
verification still applies, now together with strict evidence-ID and
requirement-coverage validation before scoring. The downgrade reason is
`quote not found in cited evidence`, and unknown or missing evidence references
are downgraded separately.

## Context

The comparison model can claim a requirement is matched and cite an existing
evidence ID while describing a fact that is not in the supplied profile. Citing
any known ID satisfied the previous validation, so an invented claim could raise
the score even though the evidence text did not support it. Scores are used to
rank and display job fit, so a false match is a correctness problem rather than a
wording problem.

## Decision

- Add `evidenceQuote` to every assessment. For `match` and `partial`, it must be a
  verbatim substring of the supplied profile evidence text. For
  `missing_evidence`, it is an empty string. The prompt requires the quote, but
  the prompt is not the enforcement point.
- After the comparison returns and the existing coverage/citation checks pass,
  verify each quote in code with a case-insensitive substring check against the
  supplied evidence texts.
- If a quote is empty or not found, downgrade that assessment to
  `missing_evidence`, clear `evidenceIds` and `evidenceQuote`, set
  `downgraded: true`, and set `downgradeReason` to the fixed string
  `quote not found in profile`.
- Assessments that pass keep their status, evidence IDs, quote, explanation, and
  scoring contribution exactly as before.
- Keep the scoring formula, weights, ranking, and all unrelated response fields
  unchanged. Downgrading happens before scoring, so the existing formula
  naturally gives the downgraded assessment no points.
- Do not fail the whole run when only a quote is unsupported. Downgrading is a
  safe, local correction; a malformed or incomplete comparison still fails through
  the existing invalid-output checks.
- Cover the behavior with a mocked comparison where the model claims a match for
  cloud platforms and quotes text absent from the profile. The test asserts the
  assessment becomes `missing_evidence` with cleared evidence and that the score
  drops to zero.

## Consequences

- A hallucinated quote can no longer inflate a score. False positives require the
  model to copy real profile text, which is a higher and inspectable bar.
- A genuine match phrased with different wording than the profile is downgraded
  rather than accepted. That is intentional: the quote must be verbatim, and the
  profile text remains available to the model.
- The response gains `evidenceQuote`, `downgraded`, and `downgradeReason` per
  assessment. Consumers that ignore them are unaffected.
- Verification is deterministic and needs no extra model call or eval.

## Notes

Related records: 0018 and 0041 (pipeline and parallel comparison), 0034 (bounded
comparison output), and 0065 (short labels, kinds, and verdicts). No live model
call or eval was run while implementing this record.
