import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamingCompletionModel } from '@anvia/core/completion'
import {
  createRecommendJobsPipeline,
  createRecommendJobsTool,
  type JobDataAdapter,
  type RecommendationJob,
} from '../src/index.js'

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  totalTokens: 2,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
}

const input = { experience: [], additionalSkills: ['TypeScript'] }

/** One assessment that satisfies the single requirement every fixture job shares. */
const assessment = {
  requirementId: 'r1',
  status: 'match' as const,
  evidenceIds: ['e1'],
  explanation: 'Explicit evidence for this requirement.',
  suggestedLearning: '',
}

/** Identical requirement sets make every job score the same, isolating tie ordering. */
function job(id: string, fictional = true): RecommendationJob {
  return {
    id,
    title: `Fictional ${id}`,
    company: 'Fictional Fixture Co',
    fictional,
    requirements: [{ id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' }],
  }
}

function adapterReturning(
  ids: readonly string[],
  onLimit?: (limit: number) => void,
): JobDataAdapter {
  return {
    async findCandidates({ limit }) {
      onLimit?.(limit)
      return ids.map((id) => job(id))
    },
  }
}

/**
 * Offline completion model. Each call waits briefly so overlapping calls are
 * observable, and `respond` may throw to simulate a provider failure.
 */
function createStubModel(respond: (call: number) => string) {
  let active = 0
  let maxActive = 0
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
      const call = ++calls
      active++
      maxActive = Math.max(maxActive, active)
      try {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return { choice: [{ type: 'text' as const, text: respond(call) }], usage, rawResponse: {} }
      } finally {
        active--
      }
    },
    // Never streamed; present because the option type is a streaming model.
    streamCompletion: async function* () {},
  }
  return {
    model: model as unknown as StreamingCompletionModel<unknown>,
    stats: () => ({ calls, maxActive }),
  }
}

test('three candidates are compared in parallel and equal scores keep retrieval order', async () => {
  // Deliberately not alphabetical: an ID tie-break would reorder these.
  const retrieved = ['job-c', 'job-a', 'job-b']
  let requestedLimit: number | undefined
  const { model, stats } = createStubModel(() => JSON.stringify({ assessments: [assessment] }))
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(retrieved, (limit) => {
      requestedLimit = limit
    }),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: { id: string; score: number }[] }
  }

  assert.equal(requestedLimit, 3)
  assert.equal(stats().calls, 3)
  // Sequential comparisons would never overlap; all three were in flight together.
  assert.equal(stats().maxActive, 3)
  assert.deepEqual(
    output.jobs.map((entry) => entry.score),
    [100, 100, 100],
  )
  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    retrieved,
  )
})

test('each job is labelled by its own fictional flag and stored results are marked stale-prone', async () => {
  const { model } = createStubModel(() => JSON.stringify({ assessments: [assessment] }))
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [job('stored-job', false), job('fixture-job', true)]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      notice: string
      jobs: { id: string; fictional: boolean; dataNotice: string }[]
    }
  }

  // The notice describes provenance for the whole run, not a blanket fiction claim.
  assert.match(output.notice, /stored source data/i)
  assert.match(output.notice, /may be stale/i)
  assert.doesNotMatch(output.notice, /currently active and verified/i)
  assert.doesNotMatch(output.notice, /jobs marked fictional are local test data/i)

  const stored = output.jobs.find((entry) => entry.id === 'stored-job')!
  const fixture = output.jobs.find((entry) => entry.id === 'fixture-job')!
  // The adapter flag survives untouched; only the per-job sentence varies.
  assert.equal(stored.fictional, false)
  assert.equal(fixture.fictional, true)
  assert.doesNotMatch(stored.dataNotice, /fictional/i)
  assert.match(stored.dataNotice, /stale|no longer active/i)
  assert.match(fixture.dataNotice, /fictional/i)
})

test('a failed comparison returns no partial recommendations', async () => {
  const { model, stats } = createStubModel((call) => {
    if (call === 2) throw new Error('provider exploded with private payload')
    return JSON.stringify({ assessments: [assessment] })
  })
  const tool = createRecommendJobsTool({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1', 'job-2', 'job-3']),
    model: () => model,
  })

  await assert.rejects(
    () => tool.call(input),
    (error: Error) => {
      assert.equal(
        error.message,
        'Job recommendation comparison failed; no recommendations returned',
      )
      // The cause is attached for diagnostics but never rendered into the message.
      assert.doesNotMatch(error.message, /private payload/)
      return true
    },
  )
  assert.ok(stats().calls >= 2)
})

test('malformed comparison output is reported as invalid model output, not a request failure', async () => {
  // An assessment for an unknown requirement fails coverage validation.
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [{ ...assessment, requirementId: 'not-a-requirement' }] }),
  )
  const tool = createRecommendJobsTool({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1', 'job-2']),
    model: () => model,
  })

  await assert.rejects(
    () => tool.call(input),
    /Job recommendation invalid model output: .*no recommendations returned$/,
  )
})
