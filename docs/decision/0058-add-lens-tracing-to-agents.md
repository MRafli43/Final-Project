# 0058: Send agent traces to Lens with a pinned optional SDK

Status: accepted

## Context

The project already self-hosts Lens infrastructure
([0015](0015-add-self-hosted-lens-infrastructure.md)), but the agent package only
had generic Anvia observer hooks. `@anvia/core` exports observer interfaces and
the agent accepts `observability`, yet no installed package sends spans to Lens.
Production traces therefore stayed local to Studio or were unavailable.

Lens publishes the transport as a separate package, `@anvia/lens`. Its `1.3.2`
release peers with `@anvia/core ^1.22.0`, which accepts the project's installed
`@anvia/core` 1.23.0. The docs' SDK baseline is also 1.3.2. The package requires
**Node.js 24 or newer**, while the repository's root `engines.node` still
declares `>=22.12.0`; the local runtime is Node 24.20.0.

## Decision

- Pin `@anvia/lens` to exactly `1.3.2` in `@kerja-woy/agents`.
- Add `packages/agents/src/tracing.ts` with `createLensTracing()`, `flushLens()`,
  and `closeLens()`. The client is created lazily on first use, never at import
  time, and is server-only.
- Read `ANVIA_LENS_BASE_URL`, `ANVIA_LENS_PUBLIC_KEY`,
  `ANVIA_LENS_SECRET_KEY`, and `ANVIA_LENS_SERVICE_NAME` from the environment.
  Never hardcode credentials or print them. Pass `optional: true` so absent Lens
  configuration disables tracing instead of failing; a partially configured
  deployment still fails fast, naming only the missing option.
- Expose `getLensClient()` as the one lazily memoized client accessor.
  `createLensTracing()` and `createLensPipelineObserver()` derive their observers
  from that same client, so agent and pipeline spans share one transport.
  `flushLens()` reports whether a flush ran, and `closeLens()` clears the client
  and observer cache after closing so a later call can create a fresh one.
- Wire the agent observer into `createKerjaWoyAgent` as
  `observability: { observers: { lens }, primaryTrace: 'lens' }`, and only when
  `lens.enabled` is true. The agent keeps working unchanged when Lens is absent.
- Let `createRecommendJobsPipeline` accept an optional `observability` option and
  pass it to `Pipeline`; the package's exported factory attaches the shared Lens
  pipeline observer when Lens is configured. Scoring, prompts, fixtures, and the
  tool contract are unchanged.
- Allow per-run `trace` metadata (`name`, `userId`, `sessionId`) on `runAgent`;
  the values are caller-supplied and never model-supplied.
- Add `createLensEvalReporter()` to `tracing.ts`, built on the same shared client.
  It defaults `traceObserver` to the `lens` observer key so eval reports attach to
  the target run's trace. It returns `undefined` when Lens is not configured, so
  evals report locally exactly as before. The matching, grounding, and tool eval
  targets return the run's trace, pass the reporter through `runEvalCli`, and
  flush once after the suite. Retrieval stays local-only because its target makes
  no model call and therefore produces no trace.
- Add `scripts/test-lens-trace.mts` and the root `test:lens-trace` command for a
  manual, fictional smoke run of one agent request and one `recommend_jobs`
  pipeline call. The script prints both trace IDs, one flush status, close
  confirmation, and one sanitized stage diagnostic per failure; it never prints
  prompts or keys.
- Tag tracing failures with one of `env-config`, `lens-client-init`, `model-call`,
  `observer-attach`, `flush`, or `close`. Diagnostics print only the stage, whether
  the required `ANVIA_LENS_*` variables are present, the error name, HTTP status,
  provider/gateway code, and a sanitized message. URLs, credentials, headers,
  prompts, and request/response payloads are redacted, and the original error is
  retained as `cause`.

## Consequences

Agent and pipeline runs can now emit traces to the self-hosted Lens deployment
without changing call sites or model configuration. Tracing stays opt-in: an
environment without Lens variables behaves exactly as before, and no network
client is initialized at module load.

Eval suites that run a real agent or pipeline can now publish per-metric results
to Lens, linked to the trace produced by the same observer. The retrieval suite
remains local-only because it never calls a model. Reporter creation is also
opt-in, so a Lens-less environment runs and reports evals unchanged.

Adding the package effectively raises the supported runtime for the agent
package to **Node.js 24 or newer**. The root `engines.node` value is unchanged in
this task, so environments that honor only the root declaration, including CI
runners and containers on Node 22, must be updated before Lens tracing is used
there. The traced service must also reach the Lens ingestion endpoint, and its
public/secret key pair must be created on the same Lens instance.

The self-hosted Lens server is 0.20.1, which matches the docs' deployment and
tracing baseline. Lens evaluation guidance was rechecked against 0.22.1, which
stores per-trial evaluation results; do not expect per-trial data on 0.20.1.

## Notes

Verified against the npm registry before installing: `@anvia/lens@1.3.2`
declares `peerDependencies.@anvia/core = "^1.22.0"` and `engines.node = ">=24"`.
Every published Lens version requires Node 24 or newer, and versions before
`1.1.3` either pin an exact core version or target the pre-1.0 core line.

The smoke script was not executed and no model calls were made; verification was
limited to typechecking. Related records:
[0015](0015-add-self-hosted-lens-infrastructure.md) covers the Lens deployment,
[0026](0026-expose-agent-and-pipeline-factories.md) covers the agent factory
used here, and [0057](0057-standalone-anvia-quality-evals.md) covers the eval
baseline that Lens evaluation reporting would extend.
