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

/** Offline response for either the relevance screen or the grouped assessment. */
function fixtureResponse(prompt: string): string {
  let parsed: {
    candidates?: { jobId: string }[]
    job?: { requirements: { id: string }[] }
  }
  try {
    parsed = JSON.parse(prompt) as typeof parsed
  } catch {
    return JSON.stringify({ jobs: [] })
  }
  if (parsed.candidates)
    return JSON.stringify({
      candidates: parsed.candidates.map(({ jobId }) => ({
        jobId,
        sameField: true,
        reason: 'sesuai bidang',
      })),
    })
  if (parsed.job) {
    const requirementId = parsed.job.requirements[0]?.id ?? 'r1'
    return JSON.stringify({
      hardSkillMatch: [
        {
          label: 'TypeScript',
          sourceRequirementIds: [requirementId],
          evidenceIds: ['e11'],
          evidenceQuote: 'TypeScript',
        },
      ],
      softSkillMatch: [],
      hardSkillGap: [],
      softSkillGap: [],
      score: 100,
      verdict: 'Kamu sudah cocok di TypeScript untuk role ini.',
    })
  }
  return JSON.stringify({ jobs: [] })
}

/** Offline completion model that records the assessment prompt. */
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
            text: fixtureResponse(typeof prompt === 'string' ? prompt : '{}'),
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

  assert.equal(prompts.length, 2)
  const filter = JSON.parse(prompts[0]!) as {
    candidateEvidence: string[]
    candidates: { jobId: string; descriptionText: string; location: string }[]
  }
  assert.deepEqual(
    filter.candidateEvidence,
    [...chunks, ...additionalSkills].map((text) => text.slice(0, 200)),
  )
  assert.equal(filter.candidates[0]!.jobId, 'job-1')
  assert.equal(filter.candidates[0]!.descriptionText, 'Build TypeScript APIs for the backend.')
  assert.equal(filter.candidates[0]!.location, 'Jakarta')
  // The relevance screen receives only short evidence excerpts, never the full
  // 1,900-character CV chunk that assessment receives.
  assert.equal(prompts[0]!.includes(chunks[0]!.slice(200, 260)), false)

  const comparison = JSON.parse(prompts[1]!) as {
    candidateEvidence: { id: string; text: string }[]
  }
  assert.deepEqual(
    comparison.candidateEvidence.map((entry) => entry.text),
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

test('converted salaries are omitted while source-entered salaries keep their currency', async () => {
  const base = {
    title: 'Accounting Supervisor',
    company: 'Fixture Co',
    advertiserName: null,
    source: 'kalibrr',
    url: 'https://example.test/job',
    descriptionText: 'Close the books.',
    location: null,
    expiresAt: null,
  }
  const jobRows = [
    {
      ...base,
      id: 'job-converted',
      salaryMin: 24554.903990419618,
      salaryMax: 35078.434272028026,
      salaryCurrency: 'PHP',
    },
    {
      ...base,
      id: 'job-idr',
      location: 'Bandung',
      salaryMin: 5_000_000,
      salaryMax: 6_500_000,
      salaryCurrency: 'idr',
    },
  ]
  const requirementRows = jobRows.map((job) => ({
    jobId: job.id,
    id: 'r1',
    text: 'Memahami PPN dan PPh',
    importance: 'required' as const,
  }))
  let selectCalls = 0
  const fakeDb = {
    select: () => {
      const rows = selectCalls++ === 0 ? jobRows : requirementRows
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        all: () => rows,
      }
      return chain
    },
  } as unknown as ReturnType<typeof getDb>

  const adapter = createDatabaseJobDataAdapter(fakeDb, async () =>
    jobRows.map((job, index) => ({
      jobId: job.id,
      title: job.title,
      url: job.url,
      retrievalScore: 1 - index / 10,
    })),
  )

  const jobs = await adapter.findCandidates({
    userId: 'fixture-user',
    targetRole: 'Accounting Supervisor',
    evidence: [{ id: 'e1', text: 'Memahami PPN dan PPh' }],
    additionalSkills: [],
    limit: 5,
    abortSignal: new AbortController().signal,
  })

  const converted = jobs.find((job) => job.id === 'job-converted')!
  assert.equal(converted.salaryMin, undefined)
  assert.equal(converted.salaryMax, undefined)
  assert.equal(converted.salaryCurrency, undefined)
  // The Kalibrr row has no stored location, so none is fabricated.
  assert.equal(converted.location, undefined)

  const idr = jobs.find((job) => job.id === 'job-idr')!
  assert.equal(idr.salaryMin, 5_000_000)
  assert.equal(idr.salaryMax, 6_500_000)
  assert.equal(idr.salaryCurrency, 'IDR')
  assert.equal(idr.location, 'Bandung')
})

test('equal retrieval scores keep a stable job-id order between runs', async () => {
  const ids = ['job-b', 'job-a', 'job-c']
  const jobRows = ids.map((id) => ({
    id,
    title: 'Accountant',
    company: 'Fixture Co',
    advertiserName: null,
    source: 'fixture',
    url: `https://example.test/${id}`,
    descriptionText: 'Close the books.',
    location: 'Jakarta',
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    expiresAt: null,
  }))
  const requirementRows = ids.map((id) => ({
    jobId: id,
    id: 'r1',
    text: 'Memahami PPN dan PPh',
    importance: 'required' as const,
  }))
  let selectCalls = 0
  const fakeDb = {
    select: () => {
      const rows = selectCalls++ === 0 ? jobRows : requirementRows
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        all: () => rows,
      }
      return chain
    },
  } as unknown as ReturnType<typeof getDb>

  const adapter = createDatabaseJobDataAdapter(fakeDb, async () =>
    // Same score, deliberately not in id order, as an unstable backend may return.
    ['job-b', 'job-a', 'job-c'].map((jobId) => ({
      jobId,
      title: 'Accountant',
      url: `https://example.test/${jobId}`,
      retrievalScore: 0.9,
    })),
  )

  const jobs = await adapter.findCandidates({
    userId: 'fixture-user',
    targetRole: 'Accounting',
    evidence: [{ id: 'e1', text: 'Memahami PPN dan PPh' }],
    additionalSkills: [],
    limit: 5,
    abortSignal: new AbortController().signal,
  })

  assert.deepEqual(
    jobs.map((job) => job.id),
    ['job-a', 'job-b', 'job-c'],
  )
})
