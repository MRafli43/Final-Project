# 0060: Expose job recommendations through an API route

Status: accepted

## Context

The recommendation pipeline is only reachable through the agent, Studio, or the
recommendation tool's own callers. A client that already has structured profile
evidence needs a direct HTTP endpoint and does not need an agent turn around it.
The endpoint must still use stored jobs, which means the SQLite + Qdrant adapter
rather than the fictional demo adapter, and it must not invent a second scoring
path: the existing tool owns retrieval, comparison, scoring, and the response
shape. Recommendation runs call a model, so an unbounded request can hold a
connection open and spend tokens.

## Decision

- Add `apps/api/src/routes/recommend.ts` following the chat route's factory
  shape: `createRecommendRoute(runner?, { timeoutMs? })` returns a Hono router and
  exports a default `recommend` instance. Mount it with
  `app.route('/api/recommend', recommend)` in `apps/api/src/app.ts`.
- Validate a strict JSON body: optional `targetRole` up to 120 characters, up to
  10 `experience` entries whose `description`, `responsibilities`, and
  `achievements` match the tool's own 1..2000 bounds (arrays up to 30), and up to
  30 `additionalSkills` strings. At least one experience or skill is required,
  matching the pipeline's evidence requirement. Unknown keys at any level,
  oversized fields, and missing evidence return `400` with fixed text. A declared
  `content-length` above 2 MiB is rejected before parsing.
- The default runner builds the existing `createRecommendJobsTool` per request
  with `createDatabaseJobDataAdapter()` and `createCompletionModel()`. It passes a
  request-scoped abort signal and never uses `createFictionalJobDataAdapter`.
- Return the tool output unchanged as `{ jobs, rejectedJobs, notice }`. The route
  does not reshape jobs, recompute scores, or reinterpret assessments. Each job
  may also carry optional `source` and `url` listing fields passed through from
  the database adapter, so a client can show provenance and link to the stored
  posting. They stay optional because fictional fixtures have no listing.
- Bound every run at 75 seconds with `AbortSignal.timeout`, combined with the
  request signal. A `raceAbort` wrapper rejects when the signal fires even if a
  runner ignores it, so the timeout is a real bound rather than a suggestion.
  Timeout returns `504`; client cancellation returns `408`; any other failure
  returns `500`.
- Return only fixed error text: `Invalid recommendation request`,
  `Job recommendations are unavailable in production`, `Job recommendation
  timed out`, `Job recommendation cancelled`, and `Job recommendation failed`.
  No SDK errors, prompts, credentials, job descriptions, or stack traces are
  logged or returned. Successful responses carry `Cache-Control: no-store`.
- Keep the demo production guard: `NODE_ENV=production` returns `403` unless
  `RECOMMEND_ALLOW_PRODUCTION=true` is set explicitly, read per request. Like the
  chat route, the endpoint is unauthenticated and this flag is not authentication.
- Keep the route read-only. The tool and the database adapter query SQLite and
  Qdrant; nothing in the route writes to either store.
- Test with an injected fake runner so no model, SQLite, or Qdrant access is
  needed. Cases cover validation, trimmed input, result forwarding, fixed
  failures, timeout, the production opt-in, and cancellation.

## Consequences

- The API owns request validation, timeout, and HTTP status mapping; the tool
  remains the only owner of retrieval, scoring, and the result shape. Changing
  the tool's response shape changes this endpoint automatically.
- A run is capped at 75 seconds, slightly under the pipeline's own 80-second
  deadline, so callers receive a timeout status before the tool's internal
  deadline reports a generic failure.
- Every request can call the model up to four times: once per candidate and one
  skills-only explanation for the whole result set, so the endpoint is expensive
  and still unauthenticated. Deployments that set
  `RECOMMEND_ALLOW_PRODUCTION=true` must add authentication, rate limiting, and
  origin controls in front of it.
- Responses include requirement text, model explanations, and optional listing
  source/url, but not full job descriptions. The adapter already excludes
  missing, expired, and requirement-less postings.
- The route and the tool must keep their per-field bounds aligned. A future
  tightening in the tool needs the same change here, or route-valid bodies can
  fail inside the pipeline.
- Optional `source` and `url` travel with the job object, including into the
  comparison prompt, because the pipeline validates and forwards a single job
  shape. They are short provenance fields, and the prompt already treats all job
  payload as untrusted data rather than instructions.

## Notes

Related records: 0022 (demo chat route and its production guard), 0026 (agent and
pipeline factories), 0031 (semantic job search), 0032 (database job adapter),
0033 (stage-tagged recommendation failures), 0034 (bounded comparison output),
0041 (parallel top-three comparison) and 0059 (the MCP consumer of stored jobs).
Record 0065 adds per-assessment `shortLabel`/`kind` and a per-job `verdict` to the
forwarded tool output. The factory's runner injection mirrors 0022's offline
route tests.
