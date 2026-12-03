# 0070: Screen candidate field relevance before comparison

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
screen still runs once before per-job assessment. For a blank target role, a
deterministic CV-anchor gate now runs first, and the model receives short CV
evidence excerpts instead of only `additionalSkills`. A failed screen may keep
only candidates that passed the deterministic gate and may never widen the pool.

## Context

Semantic retrieval returns candidates by vector similarity, so a query for a
software role can still surface a housekeeping or driving posting. Comparing
every retrieved candidate is expensive and can make an unrelated job look like a
weak match instead of a retrieval mistake. The comparison prompt also only sees
requirements, not the posting's title or description, so it cannot reject a job
for being in the wrong field.

## Decision

- Add a `filter-relevance` pipeline step after retrieval and before comparison.
  Make exactly one structured completion for all candidates, never one call per
  job.
- Send only `title`, `company`, `location`, and the first 1200 characters of
  `descriptionText` per candidate. The CV text is never sent.
- Send the target role and the explicit additional skills as the profile context.
  When the target role is empty, the model judges field relevance against those
  evidenced skills.
- Require one response entry per candidate, matched by `jobId`, with:
  - `sameField`: boolean. Set it to false only when the role is clearly in a
    different field, such as software engineering versus housekeeping or
    accounting versus truck driving. When uncertain, it must be true.
  - `reason`: a few words in Bahasa Indonesia.
- Drop candidates whose `sameField` is false and append `{ id, reason }` to the
  existing `rejectedJobs` list. Keep every other candidate in retrieval order.
- Treat a failed call, a schema-invalid response, a missing entry, a duplicate
  entry, or an unknown `jobId` as a filter failure. Keep all candidates, continue
  to comparison, and set `relevanceFilterFallback: true` in the result. A
  successful screen, or a run with no candidates, sets it to false.
- Strip `descriptionText` after the screen so the full posting is never sent to a
  comparison or explainer call and never returned to the client. `location`
  remains available to the result and card.
- Add `descriptionText` and `location` to the database-backed adapter's job
  boundary so the screen has the posting facts it needs.
- Keep the existing aborts and pipeline deadline unchanged. The screen is one
  additional serial model call; an aborted filter is rethrown rather than
  converted into a fallback.

## Consequences

- Clearly unrelated jobs are rejected before any requirement comparison, which
  saves comparison calls and avoids presenting a misleading low score.
- One extra model call is added to every run with at least one candidate. The
  request now makes at most one screen, three comparisons, and one explanation
  call.
- Field screening is heuristic. A relevant-looking title with a misleading
  description can be dropped, and an uncertain case is intentionally kept.
- Filter failure degrades safely: every candidate still reaches comparison, and
  `relevanceFilterFallback` makes the degradation visible to callers.
- The full posting description stays local to the filter step. Comparison and
  explanation payloads keep their previous shape.

## Notes

Related records: 0018 and 0041 (pipeline and parallel comparison), 0034 (bounded
comparison output), 0060 (API route timeout), 0067 (single skills explanation
call), and 0068 (skill-only comparison and rejected jobs). Product record 0002
describes the rejected-job count shown by the home page. No live model call or
eval was run while implementing this record.
