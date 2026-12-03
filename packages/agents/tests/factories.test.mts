import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Agent } from '@anvia/core'
import { Pipeline } from '@anvia/core/pipeline'
import {
  createKerjaWoyAgent,
  createRecommendJobsPipeline,
  createRecommendJobsTool,
  runAgent,
  type CompletionModel,
  type JobDataAdapter,
} from '../src/index.js'

test('pipeline factory and tool share the same scoped empty-result workflow without model calls', async () => {
  const requests: string[] = []
  const jobs: JobDataAdapter = {
    findCandidates: async ({ userId, limit, abortSignal }) => {
      assert.equal(limit, 15)
      assert.ok(abortSignal)
      requests.push(userId)
      return []
    },
  }
  const options = {
    userId: 'trusted-user',
    jobs,
    model: () => {
      throw new Error('Must not call model')
    },
  }
  const input = { experience: [], additionalSkills: ['TypeScript'] }
  const pipeline = createRecommendJobsPipeline(options)
  assert.ok(pipeline instanceof Pipeline)
  const direct = (await pipeline.run({ input })).output
  const wrapped = await createRecommendJobsTool(options).call(input)
  assert.deepEqual(direct, wrapped)
  assert.deepEqual(requests, ['trusted-user', 'trusted-user'])
  assert.throws(() => createRecommendJobsPipeline({ ...options, userId: '' }))
})

test('agent factory returns configured Agent and run wrapper retains cancellation and scope guards', () => {
  const model = { info: { provider: 'fixture', modelId: 'offline' } } as CompletionModel
  const options = {
    context: { userId: 'trusted-user', requestId: 'fixture' },
    model,
    jobDataAdapter: { findCandidates: async () => [] } as JobDataAdapter,
  }
  const agent = createKerjaWoyAgent(options)
  assert.ok(agent instanceof Agent)
  assert.equal(agent.id, 'kerja-woy')
  assert.equal(agent.model, model)
  assert.equal(agent.maxTokens, 4000)
  assert.equal(agent.retries, false)
  assert.match(agent.instructions!, /fictional local test data/)
  assert.throws(
    () =>
      runAgent({
        ...options,
        prompt: 'No execution',
        session: { userId: 'other-user', sessionId: 'fixture' },
      }),
    /scope violation/,
  )
  assert.throws(() =>
    runAgent({ ...options, prompt: 'No execution', abortSignal: AbortSignal.abort() }),
  )
})
