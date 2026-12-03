# 0077: Add an opt-in per-job recommendation debug trace

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
trace is still opt-in and per job, but it now describes the validated assessment
and final card selection. The `modelScoreRaw`, `cappedBy`, and `computedScore`
fields are removed; `status` includes `partial` and downgrade reasons are
recorded on the validated item. Each entry now carries `sourceRequirementIds` and
`conceptIds`, an `excludedReason` for a non-skill criterion, and a `dropReason`
when a skill loses a display slot to the four/three cap. This lets a displayed
skill trace back to the stored source requirement.

## Context

The recommendation payload shows the final strengths, gaps, and experience
notes, but not why a requirement disappeared before display. Diagnosing a
personality reclassification, an evidence-quote downgrade, or an item that was
dropped from every list required reading the pipeline code or replaying the
model call. The existing per-job score fields explain the number but not the
fate of each requirement.

## Decision

- Read `RECOMMEND_DEBUG` from the server environment once at the start of each
  recommendation run. Only the exact string `true` enables the diagnostic;
  unset, `false`, or any other value leaves it off.
- When enabled, add a `debugTrace` array to each recommended job with one entry
  per extracted requirement:
  - `text`, truncated to 80 characters
  - `kind` and `importance`
  - `status`, using `not_compared` for requirements that never reached
    comparison
  - `reclassified`, plus `reclassifyReason` only when the personality guard
    fired
  - `downgraded`, reflecting the evidence-quote check
  - `shownIn`: `strengths`, `gaps`, `experienceNotes`, or `dropped`
- Build the trace from the same classified requirements and final display lists
  as the rest of the response. It must not call a model or change scoring,
  verdicts, strengths, gaps, or experience notes.
- Keep the existing per-job `modelScoreRaw`, `cappedBy`, and `computedScore`
  fields unchanged.
- When the flag is off, omit the `debugTrace` key entirely so the response is
  byte-identical to the payload without this diagnostic. Do not emit an empty
  array or a `null` placeholder.
- Document the flag in `.env.example` as opt-in and server-only. Do not expose it
  through a client variable or enable it by default.
- Cover the full trace and the unchanged disabled payload with mocked tests.

## Consequences

- Requirement-level behaviour can be inspected from the API response without a
  live model call or extra logging.
- Debug payloads can contain requirement text that the normal response hides,
  including personality wording removed by the guard. The flag stays off unless
  an operator explicitly opts in.
- The same tool output feeds the chat agent as well as the API routes, so an
  enabled flag can expose the trace to an agent model call. Keep it off outside
  local diagnostics.
- The trace is per request and never persisted.
- Disabled responses keep their previous shape, so existing clients see no
  change.
- The flag is process-wide. Changing it requires restarting the API process.

## Notes

Revised by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md).

Related records:
[0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md)
(score fields and filtered verdicts),
[0074](0074-drop-non-skill-requirements-and-guard-personality-leaks.md)
(requirement kinds and the personality guard), and
[0066](0066-verify-evidence-quotes-before-trusting-a-match.md) (evidence-quote
downgrades). Product record 0002 describes the visible card. Mocked tests were
run; no live model call or dev server was used while implementing this record.
