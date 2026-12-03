# 0042: Label job provenance per job

Status: accepted

## Context

The recommendation notice said "Jobs marked fictional are local test data, not real
vacancies". It described a single case and left the normal case unstated, so a result
set drawn from stored SQLite + Qdrant jobs could be presented as though every listing
were fictional test data — or, worse, as a live vacancy. Nothing said where the data
came from or that it might be out of date.

## Decision

- Rewrite the run notice to describe provenance instead of a fiction rule: results
  come from the stored source data and may be stale, and no listing is confirmed to
  be currently active or verified. Keep the existing evidence-fit disclaimer.
- Add a per-job `dataNotice` chosen from that job's own `fictional` flag: fictional
  jobs are labelled as local test data that is not a real vacancy, and every other
  job is labelled as stored source data that may be stale or no longer active.
- Leave the adapter-supplied `fictional` boolean in the output unchanged, so the
  underlying flag stays inspectable rather than being replaced by prose.
- Never claim a listing is active, verified, or current, and never label a whole
  result set from one job's flag.

## Consequences

A mixed result set now reads correctly, with each entry labelled on its own. The
wording is a fixed string, so adding a provenance value later (a scrape timestamp,
for instance) requires extending the label rather than relying on the notice.
Staleness is disclosed but not measurable from this output: the notice does not say
how old the data is.

## Notes

Refines [0041](0041-compare-top-three-candidates-in-parallel.md) and
[0035](0035-point-studio-at-sqlite-and-qdrant-jobs.md); the scoring, retrieval,
comparison, and adapter behavior is unchanged. Covered by a test in
`packages/agents/tests/recommend-jobs-parallel.test.mts` that returns one fictional
and one stored job and asserts each label, the stale-prone notice, and the absence of
a blanket fiction claim. Mutation-checked by labelling every job as fictional, which
fails the test. No live model call was made.
