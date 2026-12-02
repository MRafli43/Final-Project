import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamingCompletionModel } from '@anvia/core/completion'
import type { getDb } from '../src/db/index.js'
import { createRecommendJobsPipeline } from '../src/index.js'
import { buildSearchQuery, createDatabaseJobDataAdapter } from '../src/rag/job-data-adapter.js'

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  totalTokens: 2,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
}

const assessment = {
  requirementId: 'r1',
  shortLabel: 'TypeScript APIs',
  kind: 'skill' as const,
  status: 'match' as const,
  evidenceIds: ['e1'],
  evidenceQuote: 'TypeScript',
  explanation: 'Explicit evidence for this requirement.',
  suggestedLearning: '',
}

const verdict = 'Kamu sudah cocok dengan syarat ini; buktinya jelas dan cukup.'

/** Offline completion model that records the comparison prompt. */
function createCaptureModel(onPrompt: (prompt: string) => void): StreamingCompletionModel<unknown> {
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
    completion: async (request: { chatHistory?: { content?: unknown }[] }) => {
      const prompt = request.chatHistory?.[0]?.content
      if (typeof prompt === 'string') onPrompt(prompt)
      return {
        choice: [
          {
            type: 'text' as const,
            text: JSON.stringify({ assessments: [assessment], verdict }),
          },
        ],
        usage,
        rawResponse: {},
      }
    },
    streamCompletion: async function* () {},
  }
  return model as unknown as StreamingCompletionModel<unknown>
}

/** A near-2000-character paragraph made only of complete words. */
function paragraph(label: string): string {
  const words = [label]
  let length = label.length
  for (let index = 0; length < 1_900; index += 1) {
    const word = `${label.toLowerCase()}${index}`
    words.push(word)
    length += word.length + 1
  }
  const text = words.join(' ')
  return text.length <= 2_000 ? text : text.slice(0, text.lastIndexOf(' ', 2_000))
}

test('retrieval query stays within budget while comparison receives the full profile', async () => {
  const targetRole = 'Backend Engineer'
  const chunks = Array.from({ length: 10 }, (_, index) => paragraph(`Bagian${index + 1}`))
  const additionalSkills = ['TypeScript', 'PostgreSQL']

  let capturedQuery = ''
  let selectCalls = 0
  const jobRow = {
    id: 'job-1',
    title: 'Backend Engineer',
    company: 'Fixture Co',
    advertiserName: null,
    source: 'fixture',
    url: 'https://example.test/job-1',
    descriptionText: 'Build TypeScript APIs for the backend.',
    location: 'Jakarta',
    expiresAt: null,
  }
  const requirementRows = [{ jobId: 'job-1', id: 'r1', text: 'TypeScript', importance: 'required' }]
  const fakeDb = {
    select: () => {
      const rows = selectCalls++ === 0 ? [jobRow] : requirementRows
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        all: () => rows,
      }
      return chain
    },
  } as unknown as ReturnType<typeof getDb>

  const adapter = createDatabaseJobDataAdapter(fakeDb, async (query) => {
    capturedQuery = query
    return [
      {
        jobId: 'job-1',
        title: 'Backend Engineer',
        url: 'https://example.test/job-1',
        retrievalScore: 0.9,
      },
    ]
  })

  const prompts: string[] = []
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapter,
    model: () => createCaptureModel((prompt) => prompts.push(prompt)),
  })
  const run = (await pipeline.run({
    input: {
      targetRole,
      experience: chunks.map((description) => ({
        description,
        responsibilities: [],
        achievements: [],
      })),
      additionalSkills,
    },
  })) as { output: { jobs: unknown[] } }
  assert.equal(run.output.jobs.length, 1)

  const expectedQuery = buildSearchQuery(
    targetRole,
    [...chunks, ...additionalSkills],
    additionalSkills,
  )
  assert.equal(capturedQuery, expectedQuery.query)
  assert.ok(capturedQuery.length <= 1_200)
  assert.ok(expectedQuery.queryCharsUsed <= 1_200)
  assert.ok(expectedQuery.queryCharsOriginal > 1_200)
  assert.ok(expectedQuery.queryCharsUsed < expectedQuery.queryCharsOriginal)
  assert.ok(capturedQuery.startsWith(targetRole))
  assert.ok(capturedQuery.includes(chunks[0]!.slice(0, 64)))
  // The first description already fills the budget; skills wait behind it.
  assert.equal(capturedQuery.includes('TypeScript'), false)
  assert.equal(capturedQuery.includes(chunks[1]!.slice(0, 32)), false)

  // Every token in the query is a complete source word, never a partial one.
  const sourceWords = new Set(
    [targetRole, ...chunks, ...additionalSkills]
      .flatMap((text) => text.split(/\s+/u))
      .filter((word) => word.length > 0),
  )
  for (const token of capturedQuery.split(/\s+/u)) {
    assert.ok(
      sourceWords.has(token.replace(/[.,;:]+$/u, '')),
      `query ended or cut inside a word: ${token}`,
    )
  }

  assert.equal(prompts.length, 4)
  const filter = JSON.parse(prompts[0]!) as {
    evidencedSkills: string[]
    candidates: { jobId: string; descriptionText: string; location: string }[]
  }
  assert.deepEqual(filter.evidencedSkills, additionalSkills)
  assert.equal(filter.candidates[0]!.jobId, 'job-1')
  assert.equal(filter.candidates[0]!.descriptionText, 'Build TypeScript APIs for the backend.')
  assert.equal(filter.candidates[0]!.location, 'Jakarta')
  assert.equal(prompts[0]!.includes(chunks[0]!.slice(0, 64)), false)

  const comparison = JSON.parse(prompts[1]!) as { evidence: { id: string; text: string }[] }
  assert.deepEqual(
    comparison.evidence.map((entry) => entry.text),
    [...chunks, ...additionalSkills],
  )
})

test('retrieval query prioritises role, first description, then skills', () => {
  const built = buildSearchQuery(
    'Backend Engineer',
    ['First description', 'Later evidence'],
    ['TypeScript'],
  )
  assert.equal(built.query, 'Backend Engineer. First description. TypeScript. Later evidence')
})
