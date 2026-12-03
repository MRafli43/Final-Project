# 0085: Return up to five jobs and use one empty-state message

Status: accepted

## Context

The recommendation pipeline already separates three pool sizes:
`retrievalPoolLimit = 15`, `assessmentLimit = 5`, and `displayLimit = 3`. That
split let the pipeline assess five eligible jobs but then cut two of them from
the response even when they passed every filter. The product wants all eligible
assessed jobs to be available to the card list.

The empty state also branched on `noConfidentMatch`. An all-below-threshold
result said "Belum ada lowongan yang cukup cocok dengan CV-mu. Coba lengkapi
skill atau ubah posisi yang dicari.", while an empty candidate set said "Belum
ada rekomendasi yang bisa ditampilkan. Coba unggah CV lain atau lengkapi posisi
yang dicari." Both messages imply the visitor should change the CV or provide a
target role, which the product no longer wants.

## Decision

- Raise `displayLimit` from 3 to 5 in `packages/agents/src/tools/recommend-jobs.ts`.
  Keep `assessmentLimit = 5`, so every eligible assessed job can reach the
  response.
- Keep `retrievalPoolLimit = 15`, the relevance screen, deterministic CV and
  level filters, the minimum score of 25, score-descending order with
  retrieval-order ties, per-job failure isolation, and the per-card limits of
  four strengths and three gaps unchanged.
- Never backfill display slots. If fewer than five jobs pass the filters, return
  fewer. An irrelevant job is not promoted to fill the list.
- Replace both empty-state branches in `apps/platform/src/routes/index.tsx` with
  one exact message:
  "Belum ada lowongan yang cukup relevan dengan profil dan level pilihanmu di
  database saat ini."
  Show it whenever the successful response has an empty `jobs` array. It must not
  ask for another CV or a target role. Keep `noConfidentMatch` in the API payload
  for compatibility, but it no longer selects different copy.
- Keep the message in `apps/platform/src/lib/recommend-messages.ts` so the UI and
  its tests share one literal.

## Consequences

- A run can show five recommendations instead of three without increasing the
  number of model assessment calls. The extra cards come from jobs the pipeline
  already assessed and validated.
- A result with four or fewer eligible jobs still shows only those jobs. The
  score threshold and relevance screen remain the reason a list can be shorter
  than five.
- Every empty result now has one predictable explanation that does not blame the
  visitor's CV or demand a target role.
- The API shape is unchanged apart from returning up to five jobs; clients that
  render `jobs` keep working.

## Notes

Revises the `displayLimit = 3` clause of
[0081](0081-apply-experience-band-compatibility-to-every-selected-level.md), which
restated the limits from
[0078](0078-filter-junior-titles-and-separate-recommendation-pool-limits.md), and
the two-branch empty state in
[0073](0073-refine-job-card-order-salary-and-notice.md). Retrieval, assessment,
score-threshold, level, and relevance decisions from those records remain in
effect. Product record [0002](../product/0002-home-job-recommender.md) describes
the visible card list and empty state.

Covered by `packages/agents/tests/recommend-jobs-parallel.test.mts` (five eligible
assessed jobs are all returned, and a two-job pool returns only two without
filling slots) and `apps/platform/tests/recommend-messages.test.mts` (the exact
empty-state copy and the absence of another-CV or target-role wording). All tests
are offline and use stub models; no dev server, live model call, scrape, sync, or
database mutation was used.
