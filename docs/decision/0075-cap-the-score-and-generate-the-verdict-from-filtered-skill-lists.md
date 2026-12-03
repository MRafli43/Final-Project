# 0075: Cap the score and generate the verdict from filtered skill lists

Status: superseeded

Superseded by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the cap
and the separate verdict call are removed. The score is required-skill coverage
and the verdict is derived from the same displayed lists.

## Context

The comparison model supplies a holistic `modelScore`, but the displayed gaps are
produced later by the explainer and filtered again by the client rules. A job can
therefore show a high score while a required skill is missing, or a verdict can
mention a skill that was removed from the displayed strengths and gaps. Optional
partial skills could also disappear from both sections because gaps only accepted
required assessments.

## Decision

- Apply a deterministic cap to the displayed score after the comparison model
  returns `modelScore`. The cap never raises a score:
  - no required partial and no required missing evidence: no cap;
  - any required partial: cap at 70;
  - any required missing evidence: cap at 50;
  - more than half of required skills missing evidence: cap at 35.
    When several rules apply, the lowest cap wins. Store the raw model value as
    `modelScoreRaw` and the binding cap as `cappedBy`; `cappedBy` is null when no cap
    lowered the score. The same cap applies when the displayed score falls back to
    `computedScore`.
- Build strengths and gaps first. An optional skill with status `partial` is a
  gap just like a required partial, so it cannot vanish from both sections. If the
  explainer omits an optional partial, append it deterministically from the
  validated assessment before the three-gap limit.
- Generate each verdict after those lists are final. The verdict call receives
  only `strengths`, `gaps`, and `experienceNotes` for each job, never the raw
  assessment array. A model verdict that mentions a compared skill absent from
  the displayed lists is rejected and replaced by the deterministic fallback.
- Build the fallback verdict from the same displayed lists, so it can only name
  displayed skills.
- Keep the comparison verdict field for compatibility, but never display it. The
  skills and verdict calls remain best-effort: a failure uses the deterministic
  fallback and does not fail the request.

## Consequences

- The displayed score now reflects required-skill gaps even when the model is
  optimistic. A high model score cannot survive a large required-skill hole.
- `cappedBy` makes the cap observable without exposing the full assessment list,
  and `modelScoreRaw` keeps the model value for debugging and evals.
- Optional partial skills stay visible as learning gaps, while optional missing
  evidence remains out of both sections.
- The explainer now uses two calls per result set: one for strengths and gaps and
  one for the verdict. This increases model usage by one completion but keeps the
  verdict constrained to filtered lists.
- A model verdict that names a hidden skill is discarded. The fallback verdict is
  shorter but always consistent with the rendered sections.
- The optional-partial supplement can add a gap the explainer omitted. It uses the
  validated assessment label and action text, so it cannot invent a skill.

## Notes

Superseded by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md).

Extends [0071](0071-let-the-comparison-model-decide-the-displayed-score.md)
(displayed score), [0067](0067-add-one-skills-only-explanation-call-per-result-set.md)
(skills-only explainer), and
[0068](0068-compare-only-classified-skill-requirements.md) (skill-only
classification). Product record 0002 describes the card. No live model call or
eval was run while implementing this record.
