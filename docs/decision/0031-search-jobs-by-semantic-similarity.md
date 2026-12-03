# 0031: Search jobs by semantic similarity

Status: accepted

## Context

Jobs and their requirements are embedded into Qdrant, but nothing reads them back.
Retrieval must return a small ranked list for a free-text query without implying a
hiring judgement or hiding results behind an invented cutoff.

## Decision

- Add `searchJobs(query, topK = 5)` in `packages/agents/src/rag/search-jobs.ts` and
  re-export it from the agents package entry point.
- Use `retrieveDocuments` from `@anvia/core/vector-store` with the existing
  embedding model and job vector store, so the query is embedded by the same model
  that produced the documents.
- Validate the query as non-blank and require `topK` to be a finite integer, then
  clamp it to the 1–20 range instead of failing on out-of-range values.
- Return only `jobId`, `title`, `url`, and `retrievalScore`, read from the stored
  payload metadata and the search result score. Metadata is re-validated with a
  schema so a malformed vector fails loudly rather than yielding `undefined`.
- Treat `retrievalScore` as cosine semantic similarity. It is documented in the
  type, the function, and the runner output as similarity rather than a job-fit
  percentage, and no `minScore` is passed so no arbitrary threshold filters
  results.
- Add a manual `pnpm test:search-jobs` runner that searches one fictional query
  and prints the ranked results without vectors.

## Consequences

Search performs one real embedding request and one Qdrant query per call, so it is
a manual step rather than part of typecheck or tests. Ranking quality depends
entirely on the embedding model and the ingested document text; scores are not
comparable across different models, and switching `EMBEDDING_MODEL_ID` requires
reingestion. Because no threshold is applied, callers receive low-similarity
results too and must decide how to present them.

## Notes

Related: [0028](0028-add-openrouter-embedding-model.md),
[0029](0029-add-qdrant-job-vector-store.md),
[0030](0030-ingest-job-requirements-into-vector-store.md). No embedding or Qdrant
request was made while implementing this record.
