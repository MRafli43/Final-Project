# 0027: Add a local Anvia Studio launcher

Status: superseeded

Replaced by [0035](0035-point-studio-at-sqlite-and-qdrant-jobs.md) for the Studio
data source and labels. The version pin, `serve` API, and root command otherwise
remain in effect.

## Context

The exported Agent and Pipeline factories need a local Studio launcher without
requiring Lens or changing the existing model configuration.

## Decision

- Pin `@anvia/studio` 1.5.2 as an agents development dependency. Its peer range
  supports installed `@anvia/core` 1.23.0; Studio 1.5.3 requires core 1.24.0.
- Register the existing Agent and Pipeline factories with `new Studio([agent,
  pipeline], options)`, sharing the existing model factory and explicitly selected
  fictional job adapter. Bind trusted user scope to a fixed local demo identity.
- Use the installed SDK's `serve({ hostname: '127.0.0.1', port: 4021 })` API.
  Set a fictional-data UI title, quick prompt, and startup warning. Do not require
  Lens, wire real job retrieval, or add production authentication.
- Start only through root `pnpm studio`, using tsx and root `.env`. The entry
  point is not imported by the API or normal agents package entry point. Reject
  production mode and sanitize startup failures.

## Consequences

Interactive runs use the real configured model and may incur charges. All jobs
are fictional fixtures. Studio is local-only and not an authenticated application.
The registered pipeline retains the existing factory's construction-time
60-second deadline; restart Studio for a fresh standalone pipeline after expiry.
Normal agent tool calls construct fresh pipelines per invocation. Persistent
application memory is not automatically injected into Studio's playground.

## Notes

Related: [0026](0026-expose-agent-and-pipeline-factories.md). No Studio process or
live model call is started during implementation or typecheck.
