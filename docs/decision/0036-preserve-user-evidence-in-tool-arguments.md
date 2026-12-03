# 0036: Preserve user evidence when calling recommend_jobs

Status: accepted

## Context

The agent instruction said to "pass only user-provided experience,
responsibilities, achievements, and skills" and "never invent or embellish". That
forbade fabrication but said nothing about loss: a model could still summarize a
responsibility, merge several skills into one string, rename a tool, or drop the
target role and stay within the letter of the rule. Because the recommendation
score is computed from exactly the evidence that reaches the tool, any silent
trimming directly changes the result.

## Decision

- Replace that instruction with explicit preservation rules: every experience
  description, responsibility, achievement, target role, skill, and tool must be
  preserved and copied verbatim into the tool arguments, with no summarizing,
  renaming, merging, reordering away, or discarding.
- Require that the tool arguments contain every relevant fact from the latest user
  message, not a selection or paraphrase of it.
- Require asking for clarification when the input is ambiguous, incomplete, or
  unclear, instead of inventing, guessing, or simplifying facts. This extends the
  existing "ask when evidence is insufficient" rule from missing input to unclear
  input.
- Keep every other instruction, the tool schema, the pipeline, and the scoring
  formula unchanged.

## Consequences

Preservation is now a stated requirement rather than an inference, but it remains
prompt-enforced: nothing in the runtime can detect that a model paraphrased a fact
it did pass. The schema still trims surrounding whitespace and caps each string at
2000 characters, so "verbatim" applies to content, not to incidental padding.
Asking for clarification can add a conversational turn instead of returning
recommendations immediately.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md),
[0034](0034-bound-requirement-comparison-output.md). Validated by
`packages/agents/tests/agent-input-preservation.test.mts`, which drives the agent
with an offline stub model that emits a `recommend_jobs` call and asserts that a
profile containing Python, FastAPI, React, PostgreSQL, Docker, and Git reaches the
adapter as separate verbatim evidence entries in the original order. Both tests
were mutation-checked: weakening the instruction text and merging skills into one
string each made the suite fail. No live model call is made.
