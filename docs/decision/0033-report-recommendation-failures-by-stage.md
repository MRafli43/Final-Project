# 0033: Report recommendation failures by stage

Status: accepted

## Context

The RAG recommendation runner reported only a fixed sentence, so a failed run
could not distinguish a Qdrant/embedding failure from a SQLite query failure, a
model comparison failure, or a scoring defect. The tool deliberately replaces
errors with safe messages because adapter and provider errors can embed private
payloads, which also discarded the original cause.

## Decision

- Define `RecommendationStage` with four phases: `retrieval`,
  `load-database-jobs`, `compare-requirements`, and `score-results`.
- Add `RecommendationStageError` (with `stage` and the original error as `cause`)
  and `tagRecommendationStage(stage, message, run)`. Tagging never overwrites an
  existing tag, so the innermost phase wins, and abort/timeout errors are
  re-thrown untagged because they are reported separately.
- Tag at the boundaries that own the work: the database adapter tags request
  validation and `searchJobs` as `retrieval` and the SQLite load as
  `load-database-jobs`; the pipeline tags `retrieve-candidates` as `retrieval`,
  `compare-evidence` as `compare-requirements`, and `score-and-rank` as
  `score-results`.
- Keep the tool's fixed user-facing messages, but attach the original error as
  `cause`. `Error.cause` is non-enumerable, so the message stays payload-free
  while diagnostics can still walk the chain.
- Add `scripts/lib/recommendation-diagnostics.mts`, which copies out only an
  allow-list: stage, error name, message, HTTP status (`status`/`statusCode`,
  100–599), and Zod issue paths/messages. Zod's own message is replaced with
  "Validation failed; see issues" because it serializes the rejected input.
  Text passes through the existing `safeDiagnosticText` redaction, which strips
  credentials, URLs, quoted values, and structured payloads.
- Walk `cause` (falling back to the first `AggregateError` entry) with a five-entry
  cap and cycle detection, and report the first tagged stage found, so a wrapper's
  message does not hide the failing phase.
- The `test:recommend-rag` runner prints the failing stage and the safe chain, and
  never reads headers, vectors, or request/response bodies.

## Consequences

Failures now name the phase and keep their cause, but only through the
allow-listed fields: a failure whose useful text lives in a provider response body
will still show only its status and message. Tags describe where the run stopped,
not why, so the message and cause remain the primary explanation. Adding a new
phase requires extending the union and the diagnostics allow-list together,
otherwise it degrades to `unknown`.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md),
[0032](0032-add-database-job-data-adapter.md). Verified offline with a temporary
probe (since deleted): plain failures are tagged, an inner stage survives an outer
wrapper, aborts stay untagged, Zod issues report paths without input, HTTP 400
surfaces its status while headers and bodies are dropped, and secret/URL text is
redacted. No embedding, Qdrant, or chat-model request was made.
