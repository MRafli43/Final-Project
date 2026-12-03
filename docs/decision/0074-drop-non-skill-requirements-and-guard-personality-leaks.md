# 0074: Drop non-skill requirements and guard against personality leaks

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
classification, display-only experience notes, and personality guard still
apply. The explainer-filter clause is removed because there is no explainer; the
guard now runs before the single validated assessment.

## Context

Requirement classification allows three kinds: `skill`, `experience`, and
`other`. The pipeline already derived experience notes from experience items, but
it merged any adapter-supplied `experienceNotes` into the result and a
skill-classified personality item could still reach comparison. That let a
personality sentence such as "Enjoys diving into master data" be compared,
scored, and displayed as a job condition or gap. The card then presented an
attitude preference as a technical requirement.

## Decision

- Keep the three-kind classifier, but drop every `other` requirement at
  retrieval. An `other` requirement is never compared, scored, included in
  `strengths` or `gaps`, added to `experienceNotes`, or returned in the job
  payload.
- Derive `experienceNotes` only from requirements classified as `experience`.
  Do not merge adapter-supplied `experienceNotes`, so the `experience` kind is
  the single source for that display field.
- Keep `skill` as the only compared and scored kind. `experience` remains
  display-only and never contributes to weights or the score.
- After a comparison returns, re-check every remaining skill requirement against
  the personality pattern. If a skill-classified text clearly matches attitude or
  personality wording, treat it as `other`: remove the requirement and its
  assessment before scoring, and set `reclassified: true` on the job so the
  removal is observable. Do not include the removed text in the payload.
- If the guard leaves a job with no skill requirements, reject it with the
  existing `no comparable skill requirements` reason instead of scoring an empty
  set.
- Extend the explainer filters unchanged: only technical assessments that remain
  after the guard can supply strengths or gaps.
- Add mocked tests proving that a skill-labelled personality requirement never
  reaches `experienceNotes`, `gaps`, strengths, requirements, assessments, or the
  serialized result, and that an education requirement appears only in
  `experienceNotes`.

## Consequences

- Personality and attitude lines can no longer appear as job conditions, even
  when an adapter or upstream extractor supplied `kind: 'skill'`.
- A job whose only requirements are personality or experience items is skipped
  and counted as rejected, matching the existing no-skill behavior.
- Adapter-provided `experienceNotes` are no longer trusted on their own. Only
  requirements explicitly classified as `experience` populate that field, which
  keeps its meaning consistent with the score.
- Guard reclassification happens after the comparison call, so the removed
  requirement still consumed comparison work for that job. The guard affects the
  result, not call count.
- `reclassified` is a display-safe boolean. It records that something was
  removed without exposing the removed text.

## Notes

Extended by
[0079](0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md),
which classifies combined requirements clause by clause while keeping the
post-comparison personality guard.

Extends [0068](0068-compare-only-classified-skill-requirements.md) (skill-only
comparison and rejection reasons) and relates to
[0071](0071-let-the-comparison-model-decide-the-displayed-score.md) (displayed
score), [0070](0070-screen-candidate-field-relevance-before-comparison.md)
(relevance screening), and
[0073](0073-refine-job-card-order-salary-and-notice.md) (card sections that
render strengths, gaps, and experience notes). Product record 0002 describes the
visible behaviour. No live model call or eval was run while implementing this
record.
