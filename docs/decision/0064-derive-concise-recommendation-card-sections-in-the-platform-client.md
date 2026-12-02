# 0064: Derive concise recommendation card sections in the platform client

Status: superseeded

Superseded by [0069](0069-render-compact-job-cards-from-explainer-fields.md):
the card now renders the explainer's `strengths` and `gaps` instead of deriving
sections from assessments.

## Context

The recommendation route already returns up to three jobs, each with its full
requirement assessment list. The platform card rendered every assessment group at
once, so long lists of optional gaps and lower-priority matches pushed the most
useful evidence and learning actions out of view. The response is sufficient for
a simpler hierarchy, and changing the API, scoring, or response shape is not
needed for a presentation change.

## Decision

- Keep the API request, scoring, and response shape unchanged. Every selection
  and ordering rule below runs in the platform client from the received data.
- Render each card in this order: title, one metadata line, the original-listing
  link, the score, the verdict, "Yang sudah sesuai", "Perlu dipelajari", and one
  toggle.
- Build the metadata line only from fields present in the response. The current
  response has no location field, so no location is shown; an optional
  `location` is read and rendered only if a response supplies it. Missing source
  or location values are omitted rather than replaced with invented text.
- Link "Lihat lowongan asli" only for an HTTP(S) URL, open it in a new tab, and
  set `rel="noopener noreferrer"`.
- Show the score as a horizontal filled bar plus a one-decimal label such as
  `62.0% cocok` and the fixed caption `estimasi berbasis bukti, bukan jaminan`.
  Clamp the visual bar width to 0-100.
- Show the job's `verdict` once, between the score and the two summary sections.
- "Yang sudah sesuai" includes only `kind` values `skill` or `experience` with
  `status === "match"`, sorts required before optional, keeps the original order
  inside each importance group, and shows at most five items.
- "Perlu dipelajari" includes only required `skill` or `experience` assessments
  with status `missing_evidence` or `partial`, sorts missing evidence before
  partial, keeps the original order inside each status, and shows at most three
  items. The line under the requirement is `suggestedLearning` when non-empty,
  otherwise `shortLabel`. Hide the section when no assessment qualifies.
- Keep personality, attitude, and education assessments out of both summary
  sections. They remain available in the expanded list.
- Truncate requirement text at a word boundary to 140 characters, including the
  ellipsis in that budget, and put the full text in a `title` attribute.
- One toggle per card, labelled `Lihat semua syarat (N)` where `N` is the total
  assessment count, reveals the complete list grouped by the existing status
  order. Each item shows its requirement text, `shortLabel`, and suggested
  learning instead of the long explanation.
- Render the top-level response notice once above the results list. Keep the
  existing per-job `dataNotice` as a small provenance footnote after the toggle,
  because it describes that job's own source rather than the whole response. Do
  not render raw JSON.
- Use plain CSS classes in the existing `styles.css`. Add no dependency and keep
  the existing loading, error, empty, 413, 422, 504, and truncated-CV states.

## Consequences

- The default view is short and prioritises confirmed skill/experience matches
  and actionable required gaps; the full assessment list remains available on
  demand.
- Personality, attitude, and education assessments do not appear in the two
  summary sections, so they cannot crowd out skill or experience evidence. They
  are still visible in the expanded list.
- A requirement that appears in a summary section can appear again in the
  expanded grouped list. This is intentional: the toggle promises all
  requirements, not only the ones not already shown.
- The current response cannot display a location, so the metadata line normally
  contains company and source. A future response can add location without an API
  shape change on the client.
- Selection and truncation are UI rules only. They do not alter the score,
  requirement ordering in the response, or any stored data.
- The toggle adds local component state only; no persistence, routing, or shared
  state is introduced.

## Notes

Related records: product record 0002 (home page recommendation behavior), 0042
(per-job provenance), 0060 (recommendation API route), 0061 (CV upload
endpoint), and 0065 (short labels, kinds, and per-job verdicts). Superseded by
0069, which renders the explainer fields directly. The styling remains in
`apps/platform/src/styles.css`; no new dependency or build step is added.
