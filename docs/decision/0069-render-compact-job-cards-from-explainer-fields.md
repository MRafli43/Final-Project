# 0069: Render compact job cards from explainer fields

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the card
still reads `strengths` and `gaps` from the response and never from raw
assessments, but those fields come from one validated per-job assessment instead
of a separate explainer call. The card also defensively caps strengths at four
and gaps at three, and shows `strengthOverflow`/`gapOverflow` when more skills
exist. The composition rules below still apply.

Revised by [0073](0073-refine-job-card-order-salary-and-notice.md): the
metadata line can append salary, gap actions use a fixed client template, and
the per-job `dataNotice` footnote is removed in favor of one notice above the
results list. The remaining card composition and no-assessment rules still
apply.

## Context

The platform card derived its two summary sections from the full assessment list.
That required the client to know requirement importance, status, kind, and raw
requirement text, and it made the expanded view repeat every assessment. The
recommendation response already carries skills-only `strengths` and `gaps` from
the explanation call, plus display-only `experienceNotes`, so the client no longer
needs the assessment list to build the card.

## Decision

- Render each card in this order: title, one metadata line, the original-listing
  link, the score, the verdict, "Yang sudah sesuai", "Perlu dipelajari", and the
  "Syarat lain di lowongan ini" toggle.
- Read `strengths` and `gaps` directly from the response. Do not derive card
  content from assessments, statuses, evidence, explanations, or raw requirement
  text.
- "Yang sudah sesuai" lists each strength skill label only. When `strengths` is
  empty, show the muted line "Belum ada skill yang cocok terlihat di CV-mu."
- "Perlu dipelajari" lists each gap skill label in bold with one short action
  sentence underneath. Hide the section when `gaps` is empty.
- Show the toggle only when `experienceNotes` is non-empty. It stays collapsed
  until activated and reveals those notes as plain list items.
- Keep the metadata line to company, source, and location values supplied by the
  response. Keep the original-listing link limited to HTTP(S) URLs in a new tab
  with `rel="noopener noreferrer"`.
- Keep the score bar, one-decimal score label, and fixed caption unchanged.
- Keep the response notice above the results list and retain the per-job
  `dataNotice` as a small provenance footnote after the toggle.
- Reuse the existing `styles.css` classes. Add no dependency, emoji, or new
  component library.

## Consequences

- The card no longer exposes per-requirement status, evidence, explanations, or
  raw requirement text. Users see only the explainer's skill labels and actions.
- The card now depends on `strengths` and `gaps` being present on each job. The
  deterministic explainer fallback already supplies both, so the card still
  renders when the explanation call fails.
- Experience qualifications remain visible on demand without appearing in the
  two skill sections or affecting the score.
- The client-side selection, sorting, and truncation helpers for assessments are
  removed, which makes the card simpler and keeps presentation rules out of the
  requirement data.
- `dataNotice` remains a footnote, so fictional or stale-source provenance is not
  lost when the card is compacted.

## Notes

Supersedes [0064](0064-derive-concise-recommendation-card-sections-in-the-platform-client.md).
Related records: product record 0002, 0042 (per-job provenance), 0060
(recommendation API route), 0061 (CV upload endpoint), 0067 (skills explainer),
and 0068 (skill-only requirements and `experienceNotes`). No live model call or
eval was run while implementing this record.
