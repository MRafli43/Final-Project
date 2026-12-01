# 0022: Add a development demo chat route

Status: accepted

## Context

The API needs an initial JSON chat endpoint using persistent agent memory before
authentication, streaming HTTP responses, or real job retrieval are implemented.

## Decision

- Add the agents workspace dependency to the API and register `POST /api/chat`.
  Validate JSON with Zod and `zValidator`: a trimmed nonblank message and an
  optional UUID session ID. Generate missing session IDs and per-request IDs.
  Reject unknown fields, including client-supplied user identity.
- Use a fixed `development-chat-demo-user` identity from server code, with one
  module-level persistent memory store and fictional job adapter. This is demo
  data only; the agent's existing instructions and fixture labels identify jobs
  as fictional. Do not wire Apify or database job retrieval.
- Reject requests when `NODE_ENV=production` before validation or agent execution.
  This temporary endpoint is for trusted local development only: everyone shares
  the demo identity and a session UUID is not authorization. Replace this scheme
  with authenticated identity and session authorization before any public use.
- Pass message as prompt, trusted context, the store through `memory.store`,
  matching user/session scope, and the raw request's abort signal to `runAgent`.
  Await installed SDK `stream.text` (which auto-drains events) and return only
  `{ sessionId, answer }`. Keep existing agent timeouts and cancellation behavior.
- Disable response caching. Use fixed validation, cancellation and execution
  error responses; never expose underlying SDK errors, credentials or stack
  traces. Allow runner injection into the route factory for offline tests, not
  through request data. Do not perform live model calls during validation.

## Consequences

The endpoint is non-streaming and may wait until the agent finishes. SQLite
memory migrations and model environment configuration must exist before live use.
Conversations use the existing local persistent memory implementation. Request
disconnect cancellation depends on the HTTP adapter's request signal support.
Non-production environments are not automatically safe for public deployment;
this route must remain local until authentication and authorization are added.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md),
[0021](0021-persist-user-scoped-anvia-memory.md).
Offline route tests use a mocked runner without model calls or memory writes.
