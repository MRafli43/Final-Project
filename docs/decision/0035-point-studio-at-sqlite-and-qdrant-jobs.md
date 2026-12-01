# 0035: Point Studio at SQLite + Qdrant jobs

Status: accepted

## Context

Studio registered the Agent and Pipeline with the fictional job adapter, so its
playground could only ever show fixture vacancies even though real jobs,
extracted requirements, and their embeddings now exist locally. The fictional
adapter also carries UI labels and a startup warning that no longer describe what
the entries do.

## Decision

- Build one `createDatabaseJobDataAdapter()` instance and pass it to both
  `createKerjaWoyAgent()` and `createRecommendJobsPipeline()`, so the agent and
  the pipeline read the same SQLite jobs and Qdrant collection and cannot drift.
- Keep the existing chat model factory and the fixed local-development user id.
  The embedding model needs no wiring: the adapter's retrieval call creates it
  lazily, so embeddings stay on the OpenRouter client while chat stays on the
  DevScale gateway.
- Relabel the Studio entries for SQLite + Qdrant: the UI title, the quick prompt,
  and the startup message now describe local retrieval instead of fictional
  fixtures. The `fictional` flag on each returned job is `false`, so the agent's
  existing "label fictional jobs" instruction simply never triggers.
- Keep `createFictionalJobDataAdapter()` exported and unchanged for tests and the
  `pnpm test:recommend` runner; Studio no longer imports it.
- Do nothing at startup beyond opening the SQLite handle. No scraping, requirement
  extraction, ingestion, collection creation, or embedding request runs when
  Studio boots; retrieval happens only when a prompt is submitted. Lens remains
  optional and unrequired.

## Consequences

Interactive Studio runs now need the local database to be populated, `QDRANT_*`
to be configured, and `OPENROUTER_API_KEY` to be set, so a misconfigured
environment fails at prompt time rather than at boot. Results depend on which jobs
have been imported, extracted, and ingested, so an empty collection yields no
recommendations instead of fixtures. Each submitted prompt performs one embedding
request, one Qdrant query, and real chat calls, which may incur charges. Studio
remains local-only and unauthenticated.

## Notes

Replaces [0027](0027-add-local-anvia-studio-launcher.md)'s data-source and labeling
choices only; its version pin, `serve` API, and root `pnpm studio` command remain in
effect. Related: [0032](0032-add-database-job-data-adapter.md),
[0029](0029-add-qdrant-job-vector-store.md). No Studio process, model call,
ingestion, or Qdrant request was started while implementing this record.
