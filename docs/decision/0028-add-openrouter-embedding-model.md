# 0028: Add a server-only OpenRouter embedding model

Status: accepted

## Context

Retrieval features need an embedding model, but the existing chat configuration
targets a DeepSeek gateway that does not provide embeddings. Embedding
credentials and model identifiers must stay server-only, and no embedding request
should be made just to wire the model up.

## Decision

- Add `createEmbeddingModel()` in `packages/agents/src/rag/embedding.ts` and
  re-export it from the agents package entry point.
- Build the model with `OpenAIClient` from `@anvia/openai`, using
  `OPENROUTER_API_KEY` and `baseUrl: https://openrouter.ai/api/v1`. Read the model
  ID from `EMBEDDING_MODEL_ID`, defaulting to
  `nvidia/nemotron-3.5-embed-1b:free`; the value is passed through the SDK's open
  `ModelId` string type without a cast.
- Initialize lazily and cache a single model instance. Read the API key only when
  called, reject browser-like environments, and throw fixed messages that omit
  credentials.
- Leave the DeepSeek chat configuration untouched; embeddings and chat keep
  separate credentials, base URLs, and model IDs.
- Add `OPENROUTER_API_KEY` and `EMBEDDING_MODEL_ID` placeholders to the root
  `.env.example`, and expose a manual smoke runner through root
  `pnpm test:embedding`. The runner embeds one fictional sentence and prints only
  vector dimensions and whether every value is finite.

## Consequences

Embedding use requires a second provider key, and OpenRouter availability and
model naming now affect retrieval features independently of chat. The cached
instance means key or model ID changes require a process restart. The smoke runner
makes a real, potentially billable request and is never executed by typecheck or
tests.

## Notes

Related: [0012](0012-consolidate-model-setup-and-defaults.md),
[0014](0014-simplify-source-only-agent-package.md). The runner imports `embedText`
through the agents package because the workspace root does not install
`@anvia/core` directly. No embedding request was made while implementing this
record.
