# 0081: Apply experience-band compatibility to every selected level

Status: accepted

## Context

The level selector only affected Junior searches. Mid and Senior searches applied
no compatibility check, and no level compared the explicit years of experience in
a posting. A Finance Director role requiring 10-15 years could therefore reach a
Mid search, and a clearly entry-level or intern posting could reach Senior.

The earlier guard used a title-only word list that included `staff`, which is not
a reliable level word, and it never consulted requirements. The target level is
optional, so a blank level must keep the existing all-level behavior.

## Decision

- Keep `level` optional. A missing level skips level compatibility entirely.
- Use three non-overlapping bands:
  - Junior: 0-2 years
  - Mid: more than 2 up to 5 years
  - Senior: more than 5 years
- Read explicit years-of-experience wording from requirements as the primary
  signal. Accept English and Indonesian forms, including ranges (`10-15 years`,
  `10 s/d 15 tahun`), lower bounds (`at least 3 years`, `minimum 3 tahun`,
  `5+ years`), upper bounds (`up to 2 years`), and bare experience phrases (`3
  years of experience`, `pengalaman 3 tahun`).
- A range covers every band it spans, so `2-5 years` is compatible with Junior
  and Mid, while `5-10 years` is compatible with Mid and Senior.
- A lower-only bound maps to the band of that bound, so `5+ years` is Mid (5 is
  inside Mid) and `more than 5 years` is Senior. An upper-only bound covers every
  band up to that bound.
- Use a clear title word as a secondary signal only when no explicit years
  requirement is present:
  - Junior: `intern`, `internship`, `entry-level`, `fresh graduate`, `graduate
    trainee`, `trainee`, `junior`, `jr`
  - Mid: `mid-level`, `intermediate`
  - Senior: `senior`, `sr`, `lead`, `manager`, `head`, `director`, `principal`,
    `chief`, `vp`, `vice president`, `c-level`
- Treat ambiguous terms such as `staff`, `supervisor`, `associate`, `officer`,
  and a bare `analyst` as no level signal. If a title contains more than one
  distinct clear level word, treat the title as ambiguous and use no title signal.
- When both signals exist, intersect their compatible levels. If the intersection
  is empty, the evidence conflicts: reject the posting for the selected level
  instead of silently preferring the title or the years. Report
  `level mismatch: conflicting title and experience signals` through
  `rejectedJobs`.
- Run this check in the retrieval step, before the relevance screen and before
  requirement comparison. Do not call a model to classify level.
- Keep the target role optional and keep the existing retrieval, assessment, and
  display limits unchanged. Do not add model calls.

## Consequences

- A Finance Director with a 10-15-year requirement is rejected for Mid and kept
  for Senior. An intern title is rejected for Senior.
- A posting with no years and no clear title stays eligible at every level, so
  vague wording does not hide a job.
- A conflicting title and years pair (for example, `Finance Director` plus `3
  years of experience`) is rejected at every selected level. This is deliberately
  conservative: the pipeline does not guess which signal the employer meant.
- Titles using an unlisted synonym remain ambiguous, and a level stated only in
  the description is not read. The filter is a compatibility guard, not a full
  seniority classifier.
- Rejected postings are counted and reported; display slots are never filled.

## Notes

Supersedes the Junior-only title guard in
[0078](0078-filter-junior-titles-and-separate-recommendation-pool-limits.md). The
independent retrieval, assessment, and display limits from 0078 remain in effect
and are restated here. Related:
[0041](0041-compare-top-three-candidates-in-parallel.md),
[0070](0070-screen-candidate-field-relevance-before-comparison.md),
[0072](0072-drop-jobs-below-a-minimum-displayed-score.md),
[0079](0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md),
and [0082](0082-make-repeated-recommendation-runs-deterministic-where-possible.md).

Covered by `packages/agents/tests/job-level-compatibility.test.mts` (band
boundaries, ranges, English/Indonesian years, title secondary signal, ambiguous
titles, and conflict rejection) and
`packages/agents/tests/recommend-jobs-parallel.test.mts` (Finance Director kept
only for Senior, intern excluded for Senior, Junior/Mid/Senior boundaries,
ambiguous titles retained, conflicts rejected, and level forwarding before
comparison). All tests are offline and use stub models.
