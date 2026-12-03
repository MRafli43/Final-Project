# 0076: Show the score cap reason on the job card

Status: superseeded

Superseded by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
score is no longer capped, so `cappedBy` and its card line are removed.

## Context

The recommendation payload already carries `cappedBy` when a deterministic cap
lowers the displayed score. The card rendered the capped number without telling
the user why, so a lower score could look arbitrary next to the strengths and
gaps. The cap and its reason come from the same required-skill evidence, so the
card can explain it with one fixed line without exposing assessments.

## Decision

- Read `cappedBy` from each recommended job and render one muted line directly
  below the score block when it is a finite number.
- Use the fixed text "Skor dibatasi karena ada syarat wajib yang belum terbukti
  di CV-mu."
- Render nothing when `cappedBy` is null or absent.
- Reuse the existing `muted` style. Do not change the card order, add a new
  component, or add a dependency.
- Keep the line outside the "Syarat lain di lowongan ini" expander.

## Consequences

- A capped score is explained in the same place the user sees the number and the
  verdict.
- Uncapped cards gain no extra markup or vertical space.
- The client still does not need the raw assessment list; `cappedBy` is a
  display-safe number.
- The line is identical for every cap value, so the card explains that a required
  condition is unproven without exposing whether the specific rule was a partial,
  a missing skill, or a majority-missing cap.

## Notes

Superseded by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md).

Related records:
[0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md)
(cap values, `cappedBy`, and the filtered verdict) and
[0073](0073-refine-job-card-order-salary-and-notice.md) (card order). Product
record 0002 describes the visible card. No test suite, dev server, or live model
call was used while implementing this record.
