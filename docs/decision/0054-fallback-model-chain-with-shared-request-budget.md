# 0054: Fall back across models inside one extraction request budget

Status: accepted

## Context

Requirement extraction used a single configured model. A transient provider
failure, rate limit, timeout, or missing model therefore failed the job, recorded
an attempt, and forced a seven-day cooldown even though another gateway model
would have worked. The sync's ten-call extraction limit also assumed exactly one
request per job, so adding retries without a shared counter could silently exceed
the intended spend.

## Decision

- Try models in a fixed order: the configured primary first (default
  `gpt-6-luna`), then `deepseek-v4.1-flash`, then `glm-4.7-flash`, with duplicates
  removed. `MODEL_ID` still overrides the primary. `createFallbackModels()` builds
  this chain with the existing `OpenAIClient` and base URL; the single-model
  `createCompletionModel()` remains available for the chat agent.
- Move to the next model only for: model unavailable (404 or `model_not_found`),
  timeout (408/425), rate limit (429), network failures and connection timeouts,
  or provider 5xx. Authentication and permission failures (401/403), other 4xx
  responses, invalid structured output, schema violations, unsupported quotes, and
  conflicting duplicates are final: they neither retry nor fall back.
- Share one `ModelRequestBudget` across every job and every fallback in a sync run.
  It is sized from `plan.extraction.maxCalls`, reserves a request before each
  attempt, and throws `ModelRequestBudgetExhaustedError` instead of exceeding the
  limit. `planExtractionBatch()` still selects at most `maxCalls` jobs, but that
  selection is now an upper bound and the budget is the hard ceiling.
- When the budget is already spent before a job's first request, that job and the
  remaining planned candidates stay eligible and are counted as `deferred`. If a
  request was already sent, the job is a normal failure and consumes its retry
  slot.
- Return `{ requirements, modelId }` from `extractJobRequirements()` and report the
  winning model per job. The sync report adds the run's request count and one
  `requirements model <source>:<sourceId> <modelId> outcome=... saved=N` line per
  job; the manual runner adds `modelId` to its per-job JSON line. No prompt,
  description, credential, or response payload is logged.
- Change the `loadModelConfig()` default primary from `deepseek-v4.1-flash` to
  `gpt-6-luna`, so the documented primary does not depend on `.env` being present.

## Consequences

A primary success still costs one request. Each fallback adds one, so one run may
attempt fewer jobs than the call limit and leave the rest pending for a later run
instead of dropping them. Non-retryable errors remain single-request failures and
keep the existing attempt/cooldown policy, so a bad credential or invalid output is
never hidden by a fallback. The chain introduces no new dependency or endpoint.

## Notes

Refines the call-limit bullet of
[0052](0052-bound-sync-spend-and-extraction-retries.md), the per-job JSON fields of
[0037](0037-batch-extract-requirements-for-pending-jobs.md), and the default-model
clause of [0012](0012-consolidate-model-setup-and-defaults.md).

`packages/agents/tests/model-fallback.test.mts` covers primary success, each
fallback, auth/permission errors, invalid structured output, budget exhaustion,
and last-error reporting. `apps/api/tests/job-sync.test.mts` covers the shared
request limit, fallback deferral, and per-job model reporting. All provider, Actor,
database, and Qdrant dependencies are mocked; no live model call, extraction,
Actor start, or write was performed while implementing this record.