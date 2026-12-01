# 0026: Expose agent and pipeline factories

Status: accepted

## Context

Anvia Studio needs access to configured Agent and Pipeline objects rather than
only execution wrappers. Existing prompts, validation and scoring must not fork.

## Decision

- Export `createKerjaWoyAgent(options)` and its options type from the agents entry
  point. It returns the existing configured Agent, including the same model
  factory/override, instructions, tools, memory and execution limits.
- Keep input/session authorization and the 60-second run deadline in `runAgent`;
  construct the Agent through the exported factory and pass the same combined
  signal to both the factory and stream execution. Direct factory callers must
  authorize sessions and pass execution cancellation to Agent runs themselves.
- Export `createRecommendJobsPipeline(options)` and shared `RecommendJobsOptions`.
  Move the existing five steps into this factory without duplicating prompts,
  validation, scoring, ranking or evidence mapping. Bind trusted user ID, adapter,
  model factory and optional cancellation through server options only.
- The tool creates a fresh pipeline per invocation and delegates execution to it,
  retaining fixed error classification via private execution state associated
  with the pipeline. Combine caller/tool cancellation and the existing deadline;
  direct pipeline runs also combine run cancellation for adapter and model calls.
  Create a fresh pipeline for each execution: its 60-second deadline starts at
  construction, matching tool invocation lifetime.

## Consequences

Studio integration can inspect the existing objects without starting model calls.
Factories require explicit trusted dependencies; there is no fictional fallback
or Studio server configuration added. Direct callers own the execution boundary
and should not expose raw pipeline errors to untrusted clients. The existing
tool wrapper retains its redacted errors. No recommendation behavior or storage
integration is intentionally changed.

## Notes

Extends [0018](0018-add-job-recommendation-pipeline.md). The factories expose,
rather than replace, the existing recommendation workflow.
