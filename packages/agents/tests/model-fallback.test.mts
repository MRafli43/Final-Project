import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamingCompletionModel } from '@anvia/core/completion'
import {
  ModelRequestBudgetExhaustedError,
  attemptWithFallback,
  createModelRequestBudget,
  extractJobRequirements,
  isFallbackEligible,
  type FallbackModel,
} from '../src/index.js'

// The attempt callback receives the model, but these fixtures never call a provider.
const offlineModel = {} as StreamingCompletionModel<unknown>

function chain(modelIds: readonly string[]): FallbackModel[] {
  return modelIds.map((modelId) => ({ modelId, model: offlineModel }))
}

function providerError(status: number): Error {
  return Object.assign(new Error(`provider status ${status}`), { status })
}

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  totalTokens: 2,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
}

/** Offline streaming model; `respond` returns the JSON text or throws. */
function stubModel(respond: () => string) {
  let calls = 0
  const model = {
    provider: 'fixture',
    modelId: 'offline',
    capabilities: {
      streaming: true,
      tools: true,
      toolChoice: false,
      imageInput: false,
      documentInput: false,
      outputSchema: true,
      reasoning: false,
    },
    completion: async () => {
      calls += 1
      return { choice: [{ type: 'text' as const, text: respond() }], usage, rawResponse: {} }
    },
    streamCompletion: async function* () {},
  }
  return {
    model: model as unknown as StreamingCompletionModel<unknown>,
    calls: () => calls,
  }
}

test('the primary model wins without calling a fallback', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(10)

  const result = await attemptWithFallback({
    models: chain(['gpt-6-luna', 'deepseek-v4.1-flash', 'glm-4.7-flash']),
    budget,
    attempt: async (_model, modelId) => {
      calls.push(modelId)
      return `output from ${modelId}`
    },
  })

  assert.deepEqual(result, { value: 'output from gpt-6-luna', modelId: 'gpt-6-luna' })
  assert.deepEqual(calls, ['gpt-6-luna'])
  assert.equal(budget.used, 1)
  assert.equal(budget.remaining, 9)
})

test('a transient provider failure moves to the first fallback', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(10)

  const result = await attemptWithFallback({
    models: chain(['gpt-6-luna', 'deepseek-v4.1-flash', 'glm-4.7-flash']),
    budget,
    attempt: async (_model, modelId) => {
      calls.push(modelId)
      if (modelId === 'gpt-6-luna') throw providerError(503)
      return modelId
    },
  })

  assert.deepEqual(result, { value: 'deepseek-v4.1-flash', modelId: 'deepseek-v4.1-flash' })
  assert.deepEqual(calls, ['gpt-6-luna', 'deepseek-v4.1-flash'])
  assert.equal(budget.used, 2)
})

test('a second transient failure reaches the last fallback', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(10)

  const result = await attemptWithFallback({
    models: chain(['gpt-6-luna', 'deepseek-v4.1-flash', 'glm-4.7-flash']),
    budget,
    attempt: async (_model, modelId) => {
      calls.push(modelId)
      if (modelId === 'gpt-6-luna') throw providerError(404)
      if (modelId === 'deepseek-v4.1-flash') throw providerError(429)
      return modelId
    },
  })

  assert.deepEqual(result, { value: 'glm-4.7-flash', modelId: 'glm-4.7-flash' })
  assert.deepEqual(calls, ['gpt-6-luna', 'deepseek-v4.1-flash', 'glm-4.7-flash'])
  assert.equal(budget.used, 3)
})

test('authentication and permission errors never fall back', async (t) => {
  for (const status of [401, 403]) {
    await t.test(`status ${status} stays final`, async () => {
      const calls: string[] = []
      const budget = createModelRequestBudget(10)

      await assert.rejects(
        attemptWithFallback({
          models: chain(['gpt-6-luna', 'deepseek-v4.1-flash']),
          budget,
          attempt: async (_model, modelId) => {
            calls.push(modelId)
            throw Object.assign(new Error('credentials rejected'), {
              status,
              apiKey: 'sk-live-secret',
            })
          },
        }),
        (error: unknown) => {
          assert.equal((error as { status?: number }).status, status)
          assert.doesNotMatch(String(error), /sk-live-secret/u)
          return true
        },
      )

      assert.deepEqual(calls, ['gpt-6-luna'])
      assert.equal(budget.used, 1)
    })
  }
})

test('invalid structured output is final and never reaches another model', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(10)

  await assert.rejects(
    attemptWithFallback({
      models: chain(['gpt-6-luna', 'deepseek-v4.1-flash']),
      budget,
      attempt: async (_model, modelId) => {
        calls.push(modelId)
        throw Object.assign(new Error('schema validation failed'), {
          name: 'CompletionStructuredOutputError',
          phase: 'schema',
        })
      },
    }),
    /schema validation failed/u,
  )

  assert.deepEqual(calls, ['gpt-6-luna'])
  assert.equal(budget.used, 1)
})

test('the shared budget caps every model request in the chain', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(2)

  await assert.rejects(
    attemptWithFallback({
      models: chain(['gpt-6-luna', 'deepseek-v4.1-flash', 'glm-4.7-flash']),
      budget,
      attempt: async (_model, modelId) => {
        calls.push(modelId)
        throw providerError(500)
      },
    }),
    (error: unknown) => error instanceof ModelRequestBudgetExhaustedError,
  )

  assert.deepEqual(calls, ['gpt-6-luna', 'deepseek-v4.1-flash'])
  assert.equal(budget.used, 2)
  assert.equal(budget.remaining, 0)
})

test('an exhausted budget rejects before any request is sent', async () => {
  const calls: string[] = []
  const budget = createModelRequestBudget(1)
  budget.consume()

  await assert.rejects(
    attemptWithFallback({
      models: chain(['gpt-6-luna', 'deepseek-v4.1-flash']),
      budget,
      attempt: async (_model, modelId) => {
        calls.push(modelId)
        return modelId
      },
    }),
    (error: unknown) => error instanceof ModelRequestBudgetExhaustedError,
  )

  assert.deepEqual(calls, [])
  assert.equal(budget.used, 1)
})

test('the last model failure is reported unchanged', async () => {
  const failure = providerError(503)

  await assert.rejects(
    attemptWithFallback({
      models: chain(['gpt-6-luna', 'deepseek-v4.1-flash']),
      budget: createModelRequestBudget(10),
      attempt: async () => {
        throw failure
      },
    }),
    (error: unknown) => error === failure,
  )
})

test('fallback eligibility covers only transient provider failures', () => {
  const network = Object.assign(new Error('socket closed'), { code: 'ECONNRESET' })
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  const unknownModel = Object.assign(new Error('model not found'), {
    status: 400,
    code: 'model_not_found',
  })

  for (const error of [
    providerError(404),
    providerError(408),
    providerError(429),
    providerError(500),
    providerError(503),
    network,
    timeout,
    unknownModel,
  ]) {
    assert.equal(isFallbackEligible(error), true, String(error))
  }

  for (const error of [
    providerError(400),
    providerError(401),
    providerError(403),
    providerError(422),
    new Error('invalid output'),
    Object.assign(new Error('invalid output'), { name: 'CompletionProviderOutputError' }),
  ]) {
    assert.equal(isFallbackEligible(error), false, String(error))
  }
})

const descriptionText = 'Two years of experience with TypeScript.'
const validOutput = JSON.stringify({
  requirements: [
    {
      text: 'Two years of experience with TypeScript',
      importance: 'required',
      sourceQuote: 'Two years of experience with TypeScript',
    },
  ],
})

test('extraction uses the first model that returns valid requirements', async () => {
  const budget = createModelRequestBudget(5)
  const primary = stubModel(() => validOutput)
  const fallback = stubModel(() => validOutput)

  const result = await extractJobRequirements(
    { descriptionText },
    {
      models: [
        { modelId: 'gpt-6-luna', model: primary.model },
        { modelId: 'deepseek-v4.1-flash', model: fallback.model },
      ],
      requestBudget: budget,
    },
  )

  assert.equal(result.modelId, 'gpt-6-luna')
  assert.equal(result.requirements.length, 1)
  assert.equal(primary.calls(), 1)
  assert.equal(fallback.calls(), 0)
  assert.equal(budget.used, 1)
})

test('extraction falls back on a transient failure and reports the winner', async () => {
  const budget = createModelRequestBudget(5)
  const primary = stubModel(() => {
    throw providerError(503)
  })
  const fallback = stubModel(() => validOutput)

  const result = await extractJobRequirements(
    { descriptionText },
    {
      models: [
        { modelId: 'gpt-6-luna', model: primary.model },
        { modelId: 'deepseek-v4.1-flash', model: fallback.model },
      ],
      requestBudget: budget,
    },
  )

  assert.equal(result.modelId, 'deepseek-v4.1-flash')
  assert.equal(primary.calls(), 1)
  assert.equal(fallback.calls(), 1)
  assert.equal(budget.used, 2)
})

test('extraction never falls back on an unsupported quote', async () => {
  const budget = createModelRequestBudget(5)
  const primary = stubModel(() =>
    JSON.stringify({
      requirements: [
        { text: 'Invented', importance: 'required', sourceQuote: 'not in the description' },
      ],
    }),
  )
  const fallback = stubModel(() => validOutput)

  await assert.rejects(
    extractJobRequirements(
      { descriptionText },
      {
        models: [
          { modelId: 'gpt-6-luna', model: primary.model },
          { modelId: 'deepseek-v4.1-flash', model: fallback.model },
        ],
        requestBudget: budget,
      },
    ),
    /invalid model output/u,
  )

  assert.equal(primary.calls(), 1)
  assert.equal(fallback.calls(), 0)
  assert.equal(budget.used, 1)
})

test('extraction defers nothing when the budget is already exhausted', async () => {
  const budget = createModelRequestBudget(1)
  budget.consume()
  const primary = stubModel(() => validOutput)

  await assert.rejects(
    extractJobRequirements(
      { descriptionText },
      {
        models: [{ modelId: 'gpt-6-luna', model: primary.model }],
        requestBudget: budget,
      },
    ),
    (error: unknown) => error instanceof ModelRequestBudgetExhaustedError,
  )

  assert.equal(primary.calls(), 0)
  assert.equal(budget.used, 1)
})

test('extraction reports a spent budget mid-chain as a request failure', async () => {
  const budget = createModelRequestBudget(1)
  const primary = stubModel(() => {
    throw providerError(503)
  })
  const fallback = stubModel(() => validOutput)

  await assert.rejects(
    extractJobRequirements(
      { descriptionText },
      {
        models: [
          { modelId: 'gpt-6-luna', model: primary.model },
          { modelId: 'deepseek-v4.1-flash', model: fallback.model },
        ],
        requestBudget: budget,
      },
    ),
    /model request failed/u,
  )

  assert.equal(primary.calls(), 1)
  assert.equal(fallback.calls(), 0)
  assert.equal(budget.used, 1)
})