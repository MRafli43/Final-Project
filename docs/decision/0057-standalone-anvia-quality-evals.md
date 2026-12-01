# 0057: Evaluate retrieval, matching, grounding, and tool use with standalone Anvia evals

Status: accepted

## Context

Unit tests cover the recommendation pipeline's mechanics, but they do not measure
whether the agent retrieves relevant jobs, matches requirements to evidence,
stays grounded in supplied facts, or uses the `recommend_jobs` tool honestly.
Manual checks are not repeatable, and a live database or Qdrant collection would
make a quality regression depend on changing imported data.

The project already depends on Anvia's eval package (`@anvia/core/evals`). Its
CLI runner, judge metrics, and recorded agent messages are enough to evaluate the
real agent and tool without adding a test framework or a shared harness.

## Decision

- Add four standalone eval files under `packages/agents/src/evals/`:
  `eval-retrieval.ts`, `eval-matching.ts`, `eval-grounding.ts`, and
  `eval-tools.ts`. Each calls `runEvalCli()` directly with a fixed set of inline
  cases: five per suite, plus a sixth clarification regression in the tool suite.
- Keep every eval file self-contained. Each file defines its own fixed fictional
  profiles, jobs, `gEvals()` rubric wrapper, `answerRelevancy` metric, `contains()`
  regex metric, and deterministic `predicate()` checks. Do not add a generic
  runner, shared fixtures module, or `runt.ts`.
- Retrieval evals call the project's explicit fictional job adapter. Matching
  evals run the real `createRecommendJobsPipeline()` against fixed fixture jobs.
  Grounding and tool evals run the real `createKerjaWoyAgent()` and
  `recommend_jobs` tool against the same fixed fictional data.
- Tool evals inspect the recorded `AgentResponse.messages`: assistant tool-call
  arguments, tool-result payloads, and error results. A fluent final answer alone
  cannot satisfy the tool metrics.
- Each tool case declares `expectsTool`. `recommend_jobs_called` requires at least
  one call when the case supplies a profile, and requires no call for the
  clarification regression; tool-result metrics only apply when a call is
  expected. This keeps the original tool-use assertion and adds an explicit
  no-call check instead of relying on a case whose prompt lacked a profile.
- Answer relevancy is undefined for a correct failure answer, which recommends no
  jobs. The tool eval therefore skips the `answer_relevancy` judge only when the
  case expects a tool call but not a successful result, and reports it as not
  applicable. Every answer with job content is still judged by the same model and
  the same `0.7` threshold.
- Use deterministic predicates for facts that must not vary: score arithmetic,
  required/optional weighting, assessment status, candidate limits, complete
  profile arguments, and tool-result provenance. Use judge metrics for qualities
  that need natural-language judgement.
- Keep the target agent/pipeline on `createCompletionModel()` with the configured
  primary model, and run the judge metrics on `deepseek-v4.1-flash` through the
  same completion-model factory and gateway credentials. The judge model is
  fixed in the eval files, not read from `MODEL_ID`, so the agent's primary
  model can change without changing judge behaviour. The evals therefore require
  the existing `MODEL_API_KEY` and model environment configuration. Run them on
  demand through `pnpm eval:retrieval`, `pnpm eval:matching`,
  `pnpm eval:grounding`, and `pnpm eval:tools`; each command runs one file
  independently.
- Do not run evals from `pnpm typecheck`, unit tests, or CI. They make live model
  calls, cost tokens, and their judge scores are not perfectly deterministic.

## Consequences

Quality changes in retrieval, matching, grounding, and tool use can now be
checked against repeatable fictional fixtures and actual tool-call records. The
evals run without a database, Qdrant, or imported datasets, so they are safe to
use during prompt and tool development.

The tradeoffs are deliberate: judge metrics cost tokens and can vary between
runs, while the duplicated fixtures and helpers increase maintenance. Keeping
each file independent makes a single eval easy to read, run, and delete, which
matters more here than shared code. When the recommendation tool contract or the
fixture jobs change, update all four files together.

## Notes

The eval files were added without running them or making live model calls.
`pnpm typecheck`, package typecheck, Oxlint, and Oxfmt checks passed.

The judge-based metrics retry up to three attempts (`retries: 2`). A judge must
answer through Anvia's required `submit` tool call; when it answers in prose
instead, `@anvia/core` reports the failure as `ExtractionError("No data
extracted")`. Retrying absorbs that non-compliance without changing any
threshold, rubric, or predicate.

The judge model is `deepseek-v4.1-flash` because Anvia's extractor always sends
`temperature: 0` together with `tool_choice: "required"`. One diagnostic request
per shape showed the configured primary model (`gpt-6-luna`) rejects
`temperature: 0` with HTTP 400 `invalid_request_error`, while the same request
without `temperature` succeeds with a `submit` tool call. `deepseek-v4.1-flash`
accepts the exact judge request, including `temperature: 0` and the required
tool choice. The application and agent primary model is unchanged.

The tool-suite fixture repairs added complete fictional profiles to the
provenance and failure cases, so both now exercise a real `recommend_jobs` call;
the clarification regression covers the no-profile path explicitly. Rubrics,
thresholds, judge models, and the expectations of existing cases are unchanged.

Related decisions: [0036](0036-preserve-user-evidence-in-tool-arguments.md)
covers complete evidence forwarding, [0041](0041-compare-the-top-three-candidates-in-parallel.md)
covers the matching pipeline, and [0042](0042-label-job-provenance-per-job.md)
covers the per-job provenance labels checked by the tool evals.
