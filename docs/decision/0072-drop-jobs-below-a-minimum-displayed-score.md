# 0072: Drop jobs below a minimum displayed score

Status: accepted

## Context

Since 0071 the comparison model decides the displayed job-fit score on a 0-100
scale. That allows a scored job to land far below any credible fit, for example
when the evidence supports only a small part of the required skill set. Showing
those jobs as weak recommendations adds noise and can make an empty result look
like a rendering problem. Retrieval and relevance screening already reject
candidates for other reasons; this is a final quality cutoff after scoring.

## Decision

- Define a fixed minimum displayed score of `25`.
- Apply the cutoff in `score-and-rank`, after `score` is final and before the
  existing top-N slice. A job is kept only when `score >= 25`, so a job at
  exactly 25 is kept.
- Append every dropped job to the existing `rejectedJobs` list with the fixed
  reason `score below threshold`. Do not expose its assessments, evidence, or
  explanation in the result.
- Keep the existing top-N selection and ordering for the surviving jobs: sort by
  displayed score descending, break ties by retrieval order, then slice to the
  candidate limit.
- Return `noConfidentMatch: true` when at least one job reached scoring but every
  scored job was dropped. Return it as `false` when at least one job survives, or
  when no job reached scoring at all. The flag accompanies an empty `jobs` array.
- Apply the cutoff to the displayed `score`, whether that is a valid model score
  or the `computedScore` fallback. The weighted arithmetic and every existing
  rejection reason remain unchanged.
- Add mocked tests for a below-threshold drop, an all-dropped result that sets the
  flag, and a job at exactly 25 that is kept.

## Consequences

- Weak matches below 25 no longer appear as cards. They are only counted in the
  rejected-jobs summary, so the result set contains fewer low-value items.
- The top-N behavior is unchanged for jobs at or above the threshold.
- The home page can distinguish "no confident match" from "no candidates" using
  `noConfidentMatch`, but the flag does not carry per-job detail. The client must
  still use the rejected-jobs count for the overall explanation.
- A model score below 25 is rejected even if the weighted `computedScore` is
  higher, and the fallback computed score is subject to the same cutoff. The
  threshold is a display policy, not a second scoring rule.
- Jobs dropped by this step join the same `rejectedJobs` array as retrieval,
  relevance, and no-skill rejections. Their reason is distinguishable by the
  fixed string, but the array order follows the pipeline stage that rejected them.

## Notes

Related records: [0071](0071-let-the-comparison-model-decide-the-displayed-score.md)
(model-decided display score and `computedScore` fallback),
[0070](0070-screen-candidate-field-relevance-before-comparison.md) (relevance
screening), and [0068](0068-compare-only-classified-skill-requirements.md)
(skill-only comparison and existing rejection reasons). Product record 0002
describes the home-page result list. No live model call or eval was run while
implementing this record.