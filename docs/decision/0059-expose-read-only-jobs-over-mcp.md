# 0059: Expose read-only jobs over MCP from the API

Status: accepted

## Context

MCP clients need to read stored jobs and their saved requirements without
running the agent or a model. The API is already a Hono app with one demo chat
route, and it has no MCP support: the Model Context Protocol SDK is not
installed, and the Anvia packages only carry client-side MCP descriptor types.
Serving jobs also means exposing database reads to an unauthenticated network
surface, so transport choice, input bounds, and error text all need explicit
limits.

## Decision

- Add `@modelcontextprotocol/sdk` pinned to `1.32.2` as an `apps/api`
  dependency. Do not add `@hono/mcp`; the route uses the SDK's
  `WebStandardStreamableHTTPServerTransport` directly so the wiring stays on one
  package.
- Add `apps/api/src/routes/mcp.ts` with the same factory shape as the chat
  route: `createMcpHandler(overrides)` returns an HTTP handler and exports a
  default `mcp` instance. The factory accepts a dependency object so tests and
  the smoke script can supply fictional data instead of the database.
- Mount the handler with `app.all('/mcp', mcp)` in `apps/api/src/app.ts`, next to
  the chat mount.
- Use stateless Streamable HTTP with JSON responses: one `McpServer` and one
  transport per request, `sessionIdGenerator: undefined`,
  `enableJsonResponse: true`, POST only (other methods get `405 Allow: POST`).
  No sessions, resumability, event store, or SSE.
- Register exactly two model-free, read-only tools:
  - `search_jobs`: case-insensitive keyword search through
    `searchJobsByKeyword`, with `query` bounded to 200 characters and `limit` to
    `1..25`. The response always includes a `count` and a `results` array, and an
    empty result states that nothing matched. No job is ever synthesized.
  - `get_job_requirements`: `getJob` plus `getJobRequirements`. The response uses
    an explicit `status` of `ok`, `no_saved_requirements`, or `job_not_found`, so
    an empty requirement array never implies a missing job.
- Return only public listing fields plus `text`, `importance`, and `sourceQuote`
  per requirement. The free-text job description and internal timestamps are
  omitted because they are unbounded, untrusted text that no MCP caller needs to
  identify a job.
- Keep the demo production guard: `NODE_ENV=production` gets `403` unless
  `MCP_ALLOW_PRODUCTION=true` is set explicitly.
- Bound and sanitize the HTTP envelope: require `application/json`, cap the body
  at 16 KiB by declared and observed length (and pass the same cap to the
  transport), and reject non-object JSON. Every failure returns fixed text such
  as `The job search failed.` or `MCP request failed`; no error objects, stack
  traces, queries, rows, or payloads are logged or returned. Responses carry
  `Cache-Control: no-store`.
- Add a root `test:mcp` command that runs `apps/api/scripts/test-mcp.mts`
  through `pnpm --filter @kerja-woy/api test:mcp`. The script starts the handler
  on an ephemeral port with fictional in-memory jobs, connects an MCP client,
  calls both tools once, and prints only tool names, result counts, and safe
  error text. `apps/api/tsconfig.scripts.json` adds the script to the package
  typecheck so it is compiled with the rest of the API.

## Consequences

- The endpoint is intentionally unauthenticated, like the demo chat route. Any
  deployment that sets `MCP_ALLOW_PRODUCTION=true` must put authentication and
  origin controls in front of it; the API adds none.
- Stateless JSON responses keep the route simple and cache-free, but there are
  no sessions, progress notifications, server-initiated messages, or
  resumability. GET and DELETE are rejected.
- The job description is not exposed. If a trusted caller needs it, add it
  deliberately with its own size bound rather than relaying it by default.
- Both tools read SQLite synchronously through the agents package; they make no
  model calls and perform no writes. The smoke script writes nothing and is not
  run automatically.

## Notes

Related records: 0020 (Drizzle SQLite), 0022 (demo chat route and its production
guard), 0031 (semantic job search, deliberately not used here because it needs
an embedding model), and 0057 (standalone evals). The smoke script mirrors the
manual-script style of 0058's `test:lens-trace`.
