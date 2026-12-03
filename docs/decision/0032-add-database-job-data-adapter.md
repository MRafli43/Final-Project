# 0032: Add a database-backed job data adapter

Status: accepted

## Context

The recommendation pipeline accepts a `JobDataAdapter`, but the only
implementation is the explicit fictional fixture. Real jobs, their extracted
requirements, and their embeddings now exist, so a semantic-retrieval adapter is
needed without yet switching Studio or the API away from fictional data.

## Decision

- Add `createDatabaseJobDataAdapter()` in
  `packages/agents/src/rag/job-data-adapter.ts` and re-export it from the agents
  package entry point. It implements the existing `JobDataAdapter` interface
  unchanged.
- Build one semantic query from the target role plus every supplied evidence fact.
  Reject a query longer than 2000 characters instead of trimming it, so retrieval
  never silently reflects partial evidence.
- Call `searchJobs(query, limit)` for candidates, then load those jobs and their
  saved requirements from SQLite by internal job id. `searchJobs` already returns
  the SQLite job id, so no mapping table is needed.
- Preserve retrieval order, return at most the requested limit, and skip postings
  that are missing from the database, expired, or have no saved requirements. A
  missing expiry is treated as unknown; an unreadable expiry as expired.
- Return the existing `RecommendationJob` shape with `fictional: false` and the
  company name falling back to the advertiser name, then to a neutral placeholder.
- Keep retrieval similarity out of the returned jobs entirely. The pipeline
  validates candidates with a strict schema and computes job fit from requirement
  evidence, so mixing a similarity value into that object would either break
  validation or tempt blending it into the score. Scores are exposed separately on
  the adapter as `retrievalScores`, keyed by internal job id, for the most recent
  call.
- Leave the comparison and scoring formula untouched, and keep Studio and the API
  on fictional data.
- Add a manual `pnpm test:recommend-rag` runner that calls
  `createRecommendJobsTool()` with this adapter, the existing chat model factory,
  and a fixed local test user, then prints each job title, job-fit score,
  assessments, and suggested learning.

## Consequences

Retrieval now performs one embedding request and one Qdrant query per
recommendation, so the pipeline depends on both providers being configured.
Because unusable candidates are skipped rather than replaced, a call can return
fewer than five jobs even when the collection holds more. `retrievalScores`
describes only the last call and must be read immediately if needed. Switching the
application to this adapter remains a separate, explicit change.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md),
[0030](0030-ingest-job-requirements-into-vector-store.md),
[0031](0031-search-jobs-by-semantic-similarity.md). Verified read-only against the
local database: one job currently has saved requirements, so the adapter returns
one candidate and skips the other four. No embedding or Qdrant request was made
while implementing this record.
