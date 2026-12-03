import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamingCompletionModel } from '@anvia/core/completion'
import {
  createRecommendJobsPipeline,
  createRecommendJobsTool,
  type JobDataAdapter,
  type RecommendationJob,
} from '../src/index.js'

// Keep the suite deterministic when a developer's shell opts into the debug trace.
delete process.env.RECOMMEND_DEBUG

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  totalTokens: 2,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
}

const input = { experience: [], additionalSkills: ['TypeScript'] }

/** One assessment that satisfies a single TypeScript requirement. */
const assessment = {
  requirementId: 'r1',
  shortLabel: 'TypeScript',
  status: 'match' as const,
  evidenceIds: ['e1'],
  evidenceQuote: 'TypeScript',
  explanation: 'Explicit evidence for this requirement.',
  suggestedLearning: '',
}

type ExplainedJobOutput = {
  id: string
  score: number
  strengths: { skill: string }[]
  gaps: { skill: string; action: string }[]
  experienceNotes: string[]
  reclassified?: boolean
  requirements: { id: string; text: string; importance: string; kind?: string }[]
  assessments: {
    requirementId: string
    status: string
    kind: string
    shortLabel: string
    evidenceQuote?: string
    downgraded?: boolean
    downgradeReason?: string
  }[]
  verdict: string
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
function createStubModel(respond: (call: number, prompt?: string) => string) {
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
    completion: async (request: { chatHistory?: { content?: unknown }[] }) => {
      const call = ++calls
      active++
      maxActive = Math.max(maxActive, active)
      const content = request.chatHistory?.[0]?.content
      const prompt = typeof content === 'string' ? content : undefined
      try {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return {
          choice: [{ type: 'text' as const, text: respond(call, prompt) }],
          usage,
          rawResponse: {},
        }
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

/**
 * Offline model for the screen â†’ assess flow. It answers the relevance screen from
 * the candidates in the prompt and returns one matched assessment per supplied
 * skill requirement.
 */
function createCandidateModel(overrides: Partial<typeof assessment> = {}) {
  return createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string; requirements: { id: string; text: string }[] }
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job) {
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          ...assessment,
          ...overrides,
          requirementId: requirement.id,
          shortLabel: requirement.text,
          evidenceQuote: 'TypeScript',
        })),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
}

test('three candidates are assessed in parallel and equal scores keep retrieval order', async () => {
  // Deliberately not alphabetical: an ID tie-break would reorder these.
  const retrieved = ['job-c', 'job-a', 'job-b']
  let requestedLimit: number | undefined
  const { model, stats } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string; requirements: { id: string }[] }
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job) return JSON.stringify({ assessments: [assessment] })
    return JSON.stringify({ jobs: [] })
  })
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

  assert.equal(requestedLimit, 15)
  // One relevance screen and three parallel per-job assessments; no later
  // explainer or verdict call may pick a different fact set.
  assert.equal(stats().calls, 4)
  // Sequential assessments would never overlap; all three were in flight together.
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

test('repeated runs with the same candidates and model keep the same order and scores', async () => {
  const retrieved = ['job-c', 'job-a', 'job-b']
  const { model } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(retrieved),
    model: () => model,
  })

  const summarize = (run: unknown) => {
    const { output } = run as {
      output: { jobs: { id: string; score: number; strengths: unknown; gaps: unknown }[] }
    }
    return output.jobs.map(({ id, score, strengths, gaps }) => ({ id, score, strengths, gaps }))
  }

  const first = summarize(await pipeline.run({ input }))
  const second = summarize(await pipeline.run({ input }))
  assert.deepEqual(second, first)
})

test('relevance output order does not reorder the retrieval pool', async () => {
  const retrieved = ['job-c', 'job-a', 'job-b']
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string }
    }
    if (request.candidates) {
      // Deliberately reversed: candidates are matched by jobId, not position.
      return JSON.stringify({
        candidates: [...request.candidates].reverse().map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job) return JSON.stringify({ assessments: [assessment] })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(retrieved),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as { output: { jobs: { id: string }[] } }
  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    retrieved,
  )
})

test('a junior search excludes explicit senior and leadership titles', async () => {
  const candidates = [
    { ...job('job-senior'), title: 'Senior Backend Engineer' },
    { ...job('job-manager'), title: 'Engineering Manager' },
    { ...job('job-lead'), title: 'Lead Platform Engineer' },
    { ...job('job-plain'), title: 'Backend Engineer' },
  ]
  const { model } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return candidates
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input: { ...input, level: 'junior' } })) as {
    output: { jobs: { id: string }[]; rejectedJobs: { id: string; reason: string }[] }
  }

  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    ['job-plain'],
  )
  assert.deepEqual(
    output.rejectedJobs.map((entry) => entry.id),
    ['job-senior', 'job-manager', 'job-lead'],
  )
})

test('a junior search keeps a title that does not clearly name seniority', async () => {
  const candidates = [
    { ...job('job-open'), title: 'Backend Engineer (Open Level)' },
    // "Staffing" must not match the whole-word "staff" rule.
    { ...job('job-staffing'), title: 'Staffing Coordinator' },
  ]
  const { model } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return candidates
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input: { ...input, level: 'junior' } })) as {
    output: { jobs: { id: string }[] }
  }

  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    ['job-open', 'job-staffing'],
  )
})

/** Offline model that answers every supplied skill requirement. */
function createLevelModel() {
  return createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string; requirements: { id: string }[] }
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job) {
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          ...assessment,
          requirementId: requirement.id,
          shortLabel: 'Relevant skill',
        })),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
}

/** A job with one level-evidence requirement and one assessable skill. */
function levelJob(id: string, title: string, levelEvidence: string): RecommendationJob {
  return {
    id,
    title,
    company: 'Fictional Fixture Co',
    fictional: true,
    requirements: [
      { id: 'r1', text: levelEvidence, importance: 'required' },
      { id: 'r2', text: 'Build APIs with TypeScript', importance: 'required' },
    ],
  }
}

function pipelineForLevels(candidates: RecommendationJob[]) {
  const { model } = createLevelModel()
  return createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return candidates
      },
    },
    model: () => model,
  })
}

type LevelOutput = {
  jobs: { id: string }[]
  rejectedJobs: { id: string; reason: string }[]
}

test('a Finance Director requiring 10-15 years is Mid-ineligible and Senior-eligible', async () => {
  const pipeline = pipelineForLevels([
    levelJob('job-director', 'Finance Director', '10-15 years of experience in corporate finance'),
  ])

  const mid = (await pipeline.run({ input: { ...input, level: 'mid' } })) as {
    output: LevelOutput
  }
  assert.deepEqual(mid.output.jobs, [])
  assert.match(mid.output.rejectedJobs[0]!.reason, /experience requirement/)

  const senior = (await pipeline.run({ input: { ...input, level: 'senior' } })) as {
    output: LevelOutput
  }
  assert.deepEqual(
    senior.output.jobs.map((entry) => entry.id),
    ['job-director'],
  )
})

test('Junior, Mid, and Senior boundaries keep only the matching job', async () => {
  const pipeline = pipelineForLevels([
    levelJob('job-2', 'Accountant', '2 years of experience'),
    levelJob('job-5', 'Accountant', '5 years of experience'),
    levelJob('job-6', 'Accountant', '6 years of experience'),
  ])

  const junior = (await pipeline.run({ input: { ...input, level: 'junior' } })) as {
    output: LevelOutput
  }
  const mid = (await pipeline.run({ input: { ...input, level: 'mid' } })) as {
    output: LevelOutput
  }
  const senior = (await pipeline.run({ input: { ...input, level: 'senior' } })) as {
    output: LevelOutput
  }

  assert.deepEqual(
    junior.output.jobs.map((entry) => entry.id),
    ['job-2'],
  )
  assert.deepEqual(
    mid.output.jobs.map((entry) => entry.id),
    ['job-5'],
  )
  assert.deepEqual(
    senior.output.jobs.map((entry) => entry.id),
    ['job-6'],
  )
})

test('an entry-level intern role is excluded for Senior', async () => {
  const pipeline = pipelineForLevels([{ ...job('job-intern'), title: 'Finance Intern' }])
  const { output } = (await pipeline.run({ input: { ...input, level: 'senior' } })) as {
    output: LevelOutput
  }

  assert.deepEqual(output.jobs, [])
  assert.match(output.rejectedJobs[0]!.reason, /title/)
})

test('an ambiguous title stays eligible at every selected level', async () => {
  const pipeline = pipelineForLevels([{ ...job('job-staff'), title: 'Staff Accountant' }])

  for (const level of ['junior', 'mid', 'senior'] as const) {
    const { output } = (await pipeline.run({ input: { ...input, level } })) as {
      output: LevelOutput
    }
    assert.deepEqual(
      output.jobs.map((entry) => entry.id),
      ['job-staff'],
      level,
    )
  }
})

test('conflicting title and experience are rejected at every level', async () => {
  const pipeline = pipelineForLevels([
    levelJob('job-conflict', 'Finance Director', '3 years of experience'),
  ])

  for (const level of ['junior', 'mid', 'senior'] as const) {
    const { output } = (await pipeline.run({ input: { ...input, level } })) as {
      output: LevelOutput
    }
    assert.deepEqual(output.jobs, [], level)
    assert.match(output.rejectedJobs[0]!.reason, /conflicting title and experience/, level)
  }
})

test('the selected level reaches retrieval and filtering before model assessment', async () => {
  let seenLevel: string | undefined
  let comparisonCalls = 0
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string }
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job) {
      comparisonCalls++
      return JSON.stringify({ assessments: [assessment] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates({ level }) {
        seenLevel = level
        return [
          { ...job('job-senior'), title: 'Senior Backend Engineer' },
          { ...job('job-plain'), title: 'Backend Engineer' },
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input: { ...input, level: 'junior' } })) as {
    output: { jobs: { id: string }[] }
  }

  assert.equal(seenLevel, 'junior')
  // The excluded title never reaches the comparison model.
  assert.equal(comparisonCalls, 1)
  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    ['job-plain'],
  )
})

test('retrieval, assessment, and display limits are independent', async () => {
  const retrieved = Array.from({ length: 12 }, (_, index) => `job-${index + 1}`)
  let requestedLimit: number | undefined
  const { model, stats } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(retrieved, (limit) => {
      requestedLimit = limit
    }),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: { id: string }[] }
  }

  assert.equal(requestedLimit, 15)
  // One relevance screen and five per-job assessments.
  assert.equal(stats().calls, 6)
  assert.equal(output.jobs.length, 3)
  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    ['job-1', 'job-2', 'job-3'],
  )
})

test('a small candidate pool returns fewer than three jobs without filling slots', async () => {
  const retrieved = ['job-a', 'job-b']
  const { model } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(retrieved),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: { id: string }[] }
  }

  assert.deepEqual(
    output.jobs.map((entry) => entry.id),
    retrieved,
  )
  assert.equal(output.jobs.length, 2)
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
  assert.match(output.notice, /bukti di CV-mu/i)
  assert.match(output.notice, /sumber yang tersimpan/i)
  assert.match(output.notice, /tidak aktif atau berubah/i)
  assert.doesNotMatch(output.notice, /verified qualifications/i)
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

test('one failed assessment skips only that job and keeps valid recommendations', async () => {
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { id: string }
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    }
    if (request.job?.id === 'job-2') throw new Error('provider exploded with private payload')
    return JSON.stringify({ assessments: [assessment] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1', 'job-2', 'job-3']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: { id: string }[]; rejectedJobs: { id: string; reason: string }[] }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-1', 'job-3'],
  )
  assert.deepEqual(output.rejectedJobs, [{ id: 'job-2', reason: 'assessment unavailable' }])
  assert.doesNotMatch(JSON.stringify(output), /private payload/)
})

test('when every eligible assessment is malformed the tool returns a controlled error', async () => {
  // An assessment for an unknown requirement fails coverage validation on both
  // bounded attempts, so no job survives to produce a card.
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

test('assessment labels are grounded and optional gaps do not lower the score', async () => {
  const optionalAssessment = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, optionalAssessment] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-with-optional-skill',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: {
        score: number
        verdict: string
        strengths: { skill: string }[]
        gaps: { skill: string; action: string }[]
        assessments: { requirementId: string; shortLabel: string; kind: string }[]
      }[]
    }
  }

  const result = output.jobs[0]!
  // Score is required coverage: one required match, optional missing is ignored.
  assert.equal(result.score, 100)
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  // The verdict is rebuilt from exactly the displayed lists.
  assert.equal(result.verdict, 'Kamu sudah cocok di TypeScript untuk role ini.')

  const byId = new Map(result.assessments.map((entry) => [entry.requirementId, entry]))
  assert.equal(byId.get('r1')!.shortLabel, 'TypeScript')
  assert.equal(byId.get('r1')!.kind, 'skill')
  assert.equal(byId.get('r2')!.shortLabel, 'Docker')
  assert.equal(byId.get('r2')!.kind, 'skill')
})

test('an invented evidence quote is downgraded and lowers the score', async () => {
  const invented = {
    requirementId: 'r2',
    shortLabel: 'Cloud platforms',
    status: 'match' as const,
    evidenceIds: ['e1'],
    // The profile only contains 'TypeScript'.
    evidenceQuote: 'Deep production experience with AWS and Google Cloud',
    explanation: 'Claims cloud platform experience.',
    suggestedLearning: '',
  }
  const { model } = createStubModel(() => JSON.stringify({ assessments: [assessment, invented] }))
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-cloud',
            title: 'Fictional Cloud Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Deploy services on AWS', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: {
        score: number
        gaps: { skill: string; action: string }[]
        assessments: {
          requirementId: string
          status: string
          evidenceIds: string[]
          evidenceQuote: string
          downgraded: boolean
          downgradeReason: string
        }[]
      }[]
    }
  }

  const result = output.jobs[0]!
  const unsupported = result.assessments.find((entry) => entry.requirementId === 'r2')!
  assert.equal(unsupported.status, 'missing_evidence')
  assert.deepEqual(unsupported.evidenceIds, [])
  assert.equal(unsupported.evidenceQuote, '')
  assert.equal(unsupported.downgraded, true)
  assert.equal(unsupported.downgradeReason, 'quote not found in cited evidence')
  // One of two required skills is matched: the unsupported claim cannot raise it,
  // and the card names the resulting required gap.
  assert.equal(result.score, 50)
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['AWS'],
  )
})

test('one bounded repair follows a malformed assessment answer', async () => {
  const { model, stats } = createStubModel((call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    // 1 = relevance screen, 2 = malformed first attempt, 3 = repaired answer.
    if (call === 2 && request.job) {
      return JSON.stringify({ assessments: [{ ...assessment, requirementId: 'unknown' }] })
    }
    return JSON.stringify({ assessments: [assessment] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  assert.equal(stats().calls, 3)
  assert.deepEqual(
    output.jobs[0]!.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.equal(output.jobs[0]!.score, 100)
})

test('personality requirements are dropped from assessment and output', async () => {
  const { model } = createStubModel(() => JSON.stringify({ assessments: [assessment] }))
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-personality',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Teamwork and eager to learn', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(result.experienceNotes, [])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(
    result.assessments.map((assessment) => assessment.requirementId),
    ['r1'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  // The dropped requirement is absent from the whole job payload.
  assert.doesNotMatch(JSON.stringify(result), /Teamwork|Communication/i)
})

test('a skill-classified personality requirement is reclassified out of every section', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-reclassified', sameField: true, reason: 'sesuai bidang' }],
      })
    // Only the remaining skill requirement is sent, so any assessment for the
    // dropped personality requirement would fail coverage validation.
    return JSON.stringify({ assessments: [assessment] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-reclassified',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                // An adapter can still supply `skill` for personality wording.
                text: 'Enjoys diving into master data',
                importance: 'required',
                kind: 'skill',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.reclassified, true)
  assert.deepEqual(result.experienceNotes, [])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(
    result.assessments.map((entry) => entry.requirementId),
    ['r1'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  // Only the remaining skill requirement contributes to the score.
  assert.equal(result.score, 100)
  // Neither the requirement text nor its short label survives anywhere.
  assert.doesNotMatch(JSON.stringify(result), /Enjoys diving into master data|Master data/i)
})

test('the score counts required coverage, not optional gaps', async () => {
  const optionalGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [assessment, optionalGap] }),
  )
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-score',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.score, 100)
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal('cappedBy' in result, false)
})

test('experience requirements are display-only and excluded from assessment', async () => {
  const optionalSkill = {
    requirementId: 'r3',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [assessment, optionalSkill] }),
  )
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-experience',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                text: '5+ years of backend experience',
                importance: 'required',
              },
              { id: 'r3', text: 'Use Docker for local development', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(result.experienceNotes, ['5+ years of backend experience'])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1', 'r3'],
  )
  assert.deepEqual(
    result.assessments.map((assessment) => assessment.requirementId),
    ['r1', 'r3'],
  )
  assert.equal(result.score, 100)
})

test('an education requirement reaches experienceNotes only', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-education', sameField: true, reason: 'sesuai bidang' }],
      })
    return JSON.stringify({ assessments: [assessment] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-education',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                text: "Bachelor's degree in Computer Science",
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(result.experienceNotes, ["Bachelor's degree in Computer Science"])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(
    result.assessments.map((entry) => entry.requirementId),
    ['r1'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal(result.reclassified, undefined)
  assert.equal(result.score, 100)
})

test('education, tenure, and personality requirements stay out of the skill score', async () => {
  const comparisonPrompts: string[] = []
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-non-skill', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      comparisonPrompts.push(prompt ?? '')
      return JSON.stringify({ assessments: [assessment] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-non-skill',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                text: 'Minimal S1 Teknik Informatika atau setara',
                importance: 'required',
              },
              {
                id: 'r3',
                text: 'Computer Science or equivalent education',
                importance: 'optional',
              },
              {
                id: 'r4',
                text: 'At least 2 years of relevant experience',
                importance: 'required',
              },
              { id: 'r5', text: 'Strong analytical abilities', importance: 'required' },
              { id: 'r6', text: 'Fast learner', importance: 'optional' },
              { id: 'r7', text: 'Team player', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(comparisonPrompts.length, 1)
  const comparisonRequest = JSON.parse(comparisonPrompts[0]!) as {
    job: { requirements: { id: string; text: string }[] }
  }
  assert.deepEqual(
    comparisonRequest.job.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.match(comparisonRequest.job.requirements[0]!.text, /TypeScript/)
  assert.doesNotMatch(
    JSON.stringify(comparisonRequest.job.requirements),
    /Minimal S1|Computer Science|2 years|analytical|Fast learner|Team player/i,
  )
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(
    result.assessments.map((entry) => entry.requirementId),
    ['r1'],
  )
  assert.deepEqual(result.experienceNotes, [
    'Minimal S1 Teknik Informatika atau setara',
    'Computer Science or equivalent education',
    'At least 2 years of relevant experience',
  ])
  // Only the required TypeScript skill contributes to the score.
  assert.equal(result.score, 100)
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  assert.doesNotMatch(JSON.stringify(result), /analytical|Fast learner|Team player/i)
})

test('Indonesian generic traits are not compared or scored while concrete skills survive', async () => {
  let comparisonPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-traits', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      comparisonPrompt = prompt ?? ''
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => {
          const erp = /ERP/i.test(requirement.text)
          return {
            requirementId: requirement.id,
            shortLabel: requirement.text,
            status: 'match',
            evidenceIds: [erp ? 'e2' : 'e3'],
            evidenceQuote: erp ? 'ERP' : 'e-Faktur',
            explanation: 'Explicit evidence for this requirement.',
            suggestedLearning: '',
          }
        }),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-traits',
            title: 'Fictional Accounting Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Menguasai ERP dan PPh', importance: 'required' },
              { id: 'r2', text: 'Tegas', importance: 'required' },
              { id: 'r3', text: 'Jujur', importance: 'required' },
              { id: 'r4', text: 'Berintegritas tinggi', importance: 'required' },
              { id: 'r5', text: 'Komunikatif', importance: 'required' },
              {
                id: 'r6',
                text: 'Menguasai e-Faktur dan komunikatif',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['TypeScript', 'ERP', 'e-Faktur'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1#1', 'r1#2', 'r6'],
  )
  assert.deepEqual(
    result.assessments.map((assessment) => assessment.requirementId),
    ['r1#1', 'r1#2', 'r6'],
  )
  assert.deepEqual(result.experienceNotes, [])
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['ERP', 'PPh', 'e-Faktur'],
  )
  assert.deepEqual(result.gaps, [])
  assert.doesNotMatch(comparisonPrompt, /Tegas|Jujur|Berintegritas|Komunikatif/i)
  assert.doesNotMatch(JSON.stringify(result), /Tegas|Jujur|Berintegritas|Komunikatif/i)
})

test('availability, travel, self-learning, and work-priority wording never become scored gaps', async () => {
  let comparisonPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-availability', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      comparisonPrompt = prompt ?? ''
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          requirementId: requirement.id,
          shortLabel: 'TypeScript',
          status: 'match',
          evidenceIds: ['e1'],
          evidenceQuote: 'TypeScript',
          explanation: 'Explicit evidence for this requirement.',
          suggestedLearning: '',
        })),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-availability',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                text: 'Willing to travel for client visits',
                importance: 'required',
              },
              { id: 'r3', text: 'Work onsite in Jakarta', importance: 'required' },
              {
                id: 'r4',
                text: 'Able to set work priorities independently',
                importance: 'required',
              },
              {
                id: 'r5',
                text: 'Self-learning and eager to learn new tools',
                importance: 'optional',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(result.experienceNotes, [])
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal(result.score, 100)
  assert.doesNotMatch(
    comparisonPrompt,
    /travel|onsite|work priorities|self-learning|eager to learn/i,
  )
  assert.doesNotMatch(
    JSON.stringify(result),
    /travel|onsite|work priorities|self-learning|eager to learn/i,
  )
})

test('Indonesian education and tenure notes do not leak a study field into scored skills', async () => {
  let comparisonPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-education-id', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      comparisonPrompt = prompt ?? ''
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => {
          const erp = /ERP/i.test(requirement.text)
          return {
            requirementId: requirement.id,
            shortLabel: requirement.text,
            status: 'match',
            evidenceIds: [erp ? 'e2' : 'e3'],
            evidenceQuote: erp ? 'ERP' : 'e-Faktur',
            explanation: 'Explicit evidence for this requirement.',
            suggestedLearning: '',
          }
        }),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-education-id',
            title: 'Fictional Accounting Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Menguasai ERP dan PPh', importance: 'required' },
              {
                id: 'r2',
                text: 'Pendidikan minimal S1 Akuntansi/Perpajakan',
                importance: 'required',
              },
              {
                id: 'r3',
                text: 'Pengalaman minimal 4-5 tahun di bidang perpajakan',
                importance: 'required',
              },
              { id: 'r4', text: 'Menguasai e-Faktur', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['TypeScript', 'ERP', 'e-Faktur'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  assert.deepEqual(result.experienceNotes, [
    'Pendidikan minimal S1 Akuntansi/Perpajakan',
    'Pengalaman minimal 4-5 tahun di bidang perpajakan',
  ])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1#1', 'r1#2', 'r4'],
  )
  assert.deepEqual(
    result.assessments.map((assessment) => assessment.requirementId),
    ['r1#1', 'r1#2', 'r4'],
  )
  assert.ok(result.requirements.every((requirement) => !/Perpajakan/i.test(requirement.text)))
  assert.ok(result.strengths.every((strength) => !/Perpajakan/i.test(strength.skill)))
  const comparisonRequest = JSON.parse(comparisonPrompt) as {
    job: { requirements: { id: string; text: string }[] }
  }
  assert.deepEqual(
    comparisonRequest.job.requirements.map((requirement) => requirement.id),
    ['r1#1', 'r1#2', 'r4'],
  )
  assert.ok(
    comparisonRequest.job.requirements.every(
      (requirement) => !/Perpajakan/i.test(requirement.text),
    ),
  )
})

test('duplicate requirements collapse to one canonical skill label', async () => {
  const labels: Record<string, string> = {
    r1: 'ERP',
    r2: 'Perpajakan',
    r3: 'Excel',
    r4: 'Excel',
  }
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-erp', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          requirementId: requirement.id,
          shortLabel: labels[requirement.id],
          status: 'match',
          evidenceIds: ['e1'],
          evidenceQuote: 'ERP',
          explanation: 'Explicit evidence for this requirement.',
          suggestedLearning: '',
        })),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-erp',
            title: 'Fictional Accounting Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Menguasai ERP', importance: 'required' },
              { id: 'r2', text: 'Memahami perpajakan PPh 21', importance: 'required' },
              { id: 'r3', text: 'Menguasai Excel', importance: 'required' },
              { id: 'r4', text: 'Menguasai Excel', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['ERP'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  // r3 and r4 are the same canonical skill, so only one concept is assessed.
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1', 'r2', 'r3'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['ERP', 'PPh 21', 'Excel'],
  )
  assert.equal(result.strengths.filter((strength) => strength.skill === 'Excel').length, 1)
  assert.deepEqual(result.gaps, [])
})

test('required gaps stay visible and ordered ahead of optional gaps', async () => {
  const assessmentFor = (requirementId: string) => {
    if (requirementId === 'r1')
      return {
        requirementId,
        shortLabel: 'ERP',
        status: 'match',
        evidenceIds: ['e1'],
        evidenceQuote: 'ERP',
        explanation: 'ERP is explicitly listed in the profile.',
        suggestedLearning: '',
      }
    if (requirementId === 'r2')
      return {
        requirementId,
        shortLabel: 'PPh 21',
        status: 'missing_evidence',
        evidenceIds: [],
        evidenceQuote: '',
        explanation: 'No explicit evidence of PPh 21 was supplied.',
        suggestedLearning: 'Pelajari PPh 21.',
      }
    if (requirementId === 'r3')
      return {
        requirementId,
        shortLabel: 'Excel',
        status: 'partial',
        evidenceIds: ['e2'],
        evidenceQuote: 'Excel',
        explanation: 'Excel evidence is only partial.',
        suggestedLearning: 'Latih Excel.',
      }
    if (requirementId === 'r4')
      return {
        requirementId,
        shortLabel: 'SQL',
        status: 'partial',
        evidenceIds: ['e3'],
        evidenceQuote: 'SQL',
        explanation: 'SQL evidence is only partial.',
        suggestedLearning: 'Latih SQL.',
      }
    return {
      requirementId,
      shortLabel: 'Docker',
      status: 'missing_evidence',
      evidenceIds: [],
      evidenceQuote: '',
      explanation: 'No explicit evidence of Docker was supplied.',
      suggestedLearning: 'Coba Docker.',
    }
  }
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-gaps', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => assessmentFor(requirement.id)),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-gaps',
            title: 'Fictional Accounting Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Menguasai ERP', importance: 'required' },
              { id: 'r2', text: 'Memahami PPh 21', importance: 'required' },
              { id: 'r3', text: 'Menguasai Excel', importance: 'required' },
              { id: 'r4', text: 'Menguasai SQL', importance: 'optional' },
              { id: 'r5', text: 'Menguasai Docker', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['ERP', 'Excel', 'SQL'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  assert.equal(result.score, 50)
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['PPh 21', 'Excel', 'SQL'],
  )
  assert.ok(result.gaps.some((gap) => gap.skill === 'PPh 21'))
  assert.ok(result.gaps.every((gap) => gap.skill !== 'Docker'))
})

test('a concrete tool inside a combined personality requirement remains assessable', async () => {
  let comparisonPrompt = ''
  const teamsAssessment = {
    requirementId: 'r1',
    shortLabel: 'Teams',
    status: 'match' as const,
    evidenceIds: ['e2'],
    evidenceQuote: 'Teams',
    explanation: 'Teams is explicitly listed in the profile.',
    suggestedLearning: '',
  }
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-combined', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      comparisonPrompt = prompt ?? ''
      return JSON.stringify({ assessments: [teamsAssessment] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-combined',
            title: 'Fictional Collaboration Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              {
                id: 'r1',
                text: 'Can work independently and is comfortable using Teams',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['TypeScript', 'Teams', 'Collaboration'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  // The personality clause is removed before assessment; the tool survives.
  assert.doesNotMatch(comparisonPrompt, /work independently/i)
  assert.match(comparisonPrompt, /Teams/)
  assert.equal(result.requirements[0]!.text, 'is comfortable using Teams')
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['Teams'],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal(result.score, 100)
})

test('a tight-deadline requirement is rejected instead of becoming a skill gap', async () => {
  const { model } = createCandidateModel()
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-deadline',
            title: 'Fictional Deadline Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              {
                id: 'r1',
                text: 'Able to work under tight deadlines',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['TypeScript'] },
  })) as {
    output: { jobs: ExplainedJobOutput[]; rejectedJobs: { id: string; reason: string }[] }
  }

  // No comparable skill remains, so the job never reaches comparison or gaps.
  assert.deepEqual(output.jobs, [])
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-deadline', reason: 'no comparable skill requirements' },
  ])
})

test('a concrete skill beside a tight-deadline clause stays assessable', async () => {
  let comparisonPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-mixed', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { id: string; requirements: { id: string }[] }
    }
    if (request.job) {
      comparisonPrompt = prompt ?? ''
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          requirementId: requirement.id,
          shortLabel: 'Excel',
          status: 'partial' as const,
          evidenceIds: ['e1'],
          evidenceQuote: 'TypeScript',
          explanation: 'Excel evidence is only partial.',
          suggestedLearning: 'Latihan Excel.',
        })),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-mixed',
            title: 'Fictional TypeScript and Excel Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              {
                id: 'r1',
                text: 'Able to work under tight deadlines and proficient in Excel',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['TypeScript', 'Excel'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  // Only the skill-bearing clause reaches assessment and display.
  assert.doesNotMatch(comparisonPrompt, /tight deadlines/i)
  assert.equal(result.requirements[0]!.text, 'proficient in Excel')
  assert.deepEqual(result.strengths, [])
  assert.deepEqual(
    result.gaps.map((gap) => [gap.skill, gap.action]),
    [['Excel', 'Latihan Excel.']],
  )
  assert.equal(result.score, 50)
  assert.doesNotMatch(JSON.stringify(result), /tight deadlines/i)
})

test('matched SQL, Excel, and data visualization still appear in strengths', async () => {
  const skillAssessments = [
    {
      requirementId: 'r1',
      shortLabel: 'SQL',

      status: 'match' as const,
      evidenceIds: ['e1'],
      evidenceQuote: 'SQL',
      explanation: 'SQL is explicitly listed in the profile.',
      suggestedLearning: '',
    },
    {
      requirementId: 'r2',
      shortLabel: 'Excel',

      status: 'match' as const,
      evidenceIds: ['e2'],
      evidenceQuote: 'Excel',
      explanation: 'Excel is explicitly listed in the profile.',
      suggestedLearning: '',
    },
    {
      requirementId: 'r3',
      shortLabel: 'Data Visualization',

      status: 'match' as const,
      evidenceIds: ['e3'],
      evidenceQuote: 'data visualization',
      explanation: 'Data visualization is explicitly listed in the profile.',
      suggestedLearning: '',
    },
  ]
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-concrete', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job)
      return JSON.stringify({
        assessments: skillAssessments,
      })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-concrete',
            title: 'Fictional Data Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Write SQL queries', importance: 'required' },
              { id: 'r2', text: 'Analyze data in Excel', importance: 'required' },
              {
                id: 'r3',
                text: 'Build data visualization dashboards',
                importance: 'optional',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['SQL', 'Excel', 'data visualization'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1', 'r2', 'r3'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['SQL', 'Excel', 'data visualization'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.sourceRequirementIds),
    [['r1'], ['r2'], ['r3']],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal(result.score, 100)
})

test('a job with only experience requirements is rejected', async () => {
  const { model, stats } = createStubModel(() => {
    throw new Error('the model must not be called without skill requirements')
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-experience-only',
            title: 'Fictional Senior Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              {
                id: 'r1',
                text: "Bachelor's degree in Computer Science",
                importance: 'required',
              },
              {
                id: 'r2',
                text: '3+ years of experience in backend development',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: ExplainedJobOutput[]
      rejectedJobs: { id: string; reason: string }[]
    }
  }

  assert.deepEqual(output.jobs, [])
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-experience-only', reason: 'no comparable skill requirements' },
  ])
  assert.equal(stats().calls, 0)
})

test('score is computed only from assessable skill requirements', async () => {
  const optionalSkill = {
    requirementId: 'r3',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [assessment, optionalSkill] }),
  )
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-skill-score',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: '5+ years of backend experience', importance: 'required' },
              { id: 'r3', text: 'Use Docker for local development', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  // Only the required skill match counts; the tenure note and optional gap do not.
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1', 'r3'],
  )
  assert.equal(result.score, 100)
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(result.gaps, [])
})

test('a partial required skill earns half credit and appears as a gap', async () => {
  const partialDocker = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'partial' as const,
    evidenceIds: ['e1'],
    evidenceQuote: 'TypeScript',
    explanation: 'Docker evidence is only partial.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [assessment, partialDocker] }),
  )
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-partial',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.score, 75)
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['Docker'],
  )
  assert.match(result.verdict, /Docker/)
})

test('the relevance pre-filter drops a candidate in a clearly different field', async () => {
  const { model, stats } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [
          { jobId: 'job-software', sameField: true, reason: 'sesuai bidang' },
          { jobId: 'job-housekeeping', sameField: false, reason: 'bidang berbeda' },
        ],
      })
    if (call === 2) return JSON.stringify({ assessments: [assessment] })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-software',
            title: 'Backend Engineer',
            company: 'Fictional Fixture Co',
            fictional: true,
            location: 'Jakarta',
            descriptionText: 'Build and maintain TypeScript APIs.',
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
            ],
          },
          {
            id: 'job-housekeeping',
            title: 'Housekeeper',
            company: 'Fictional Hotel',
            fictional: true,
            location: 'Bandung',
            descriptionText: 'Clean guest rooms and manage laundry.',
            requirements: [{ id: 'r1', text: 'Clean guest rooms', importance: 'required' }],
          },
        ] satisfies RecommendationJob[]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { ...input, targetRole: 'Backend Engineer' },
  })) as {
    output: {
      jobs: { id: string }[]
      rejectedJobs: { id: string; reason: string }[]
      relevanceFilterFallback: boolean
    }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-software'],
  )
  assert.deepEqual(output.rejectedJobs, [{ id: 'job-housekeeping', reason: 'bidang berbeda' }])
  assert.equal(output.relevanceFilterFallback, false)
  // One filter call and one per-job assessment.
  assert.equal(stats().calls, 2)
})

test('the relevance pre-filter keeps a candidate when the field is uncertain', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-uncertain', sameField: true, reason: 'masih terkait' }],
      })
    if (call === 2) return JSON.stringify({ assessments: [assessment] })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-uncertain',
            title: 'Product Analyst',
            company: 'Fictional Fixture Co',
            fictional: true,
            descriptionText: 'Analyze product metrics with SQL and build dashboards.',
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { ...input, targetRole: 'Backend Engineer' },
  })) as {
    output: {
      jobs: { id: string }[]
      rejectedJobs: { id: string; reason: string }[]
      relevanceFilterFallback: boolean
    }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-uncertain'],
  )
  assert.deepEqual(output.rejectedJobs, [])
  assert.equal(output.relevanceFilterFallback, false)
})

test('a failed relevance filter keeps all candidates and marks the fallback', async () => {
  const { model, stats } = createStubModel((call) => {
    if (call === 1) throw new Error('filter provider failed')
    return JSON.stringify({ assessments: [assessment] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1', 'job-2']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: { id: string }[]
      rejectedJobs: { id: string; reason: string }[]
      relevanceFilterFallback: boolean
    }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-1', 'job-2'],
  )
  assert.deepEqual(output.rejectedJobs, [])
  assert.equal(output.relevanceFilterFallback, true)
  // One failed filter and two per-job assessments.
  assert.equal(stats().calls, 3)
})

test('a job scoring below the minimum threshold is dropped and reported', async () => {
  const ids = ['job-low', 'job-high']
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: ids.map((id) => ({ jobId: id, sameField: true, reason: 'sesuai bidang' })),
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      const missing = request.job.id === 'job-low'
      return JSON.stringify({
        assessments: missing
          ? [
              {
                ...assessment,
                status: 'missing_evidence',
                evidenceIds: [],
                evidenceQuote: '',
              },
            ]
          : [assessment],
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(ids),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: { id: string; score: number }[]
      rejectedJobs: { id: string; reason: string }[]
      noConfidentMatch: boolean
    }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-high'],
  )
  assert.equal(output.jobs[0]!.score, 100)
  assert.deepEqual(output.rejectedJobs, [{ id: 'job-low', reason: 'score below threshold' }])
  assert.equal(output.noConfidentMatch, false)
})

test('when every job is below the threshold the result flags no confident match', async () => {
  const ids = ['job-a', 'job-b']
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: ids.map((id) => ({ jobId: id, sameField: true, reason: 'sesuai bidang' })),
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      return JSON.stringify({
        assessments: [
          { ...assessment, status: 'missing_evidence', evidenceIds: [], evidenceQuote: '' },
        ],
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(ids),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: { id: string }[]
      rejectedJobs: { id: string; reason: string }[]
      noConfidentMatch: boolean
    }
  }

  assert.deepEqual(output.jobs, [])
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-a', reason: 'score below threshold' },
    { id: 'job-b', reason: 'score below threshold' },
  ])
  assert.equal(output.noConfidentMatch, true)
})

test('a job scoring exactly at the threshold is kept', async () => {
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-edge', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string }[] }
    }
    if (request.job) {
      // One of four required skills matched: exactly 25%.
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement, index) =>
          index === 0
            ? { ...assessment, requirementId: requirement.id }
            : {
                ...assessment,
                requirementId: requirement.id,
                status: 'missing_evidence',
                evidenceIds: [],
                evidenceQuote: '',
              },
        ),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-edge',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Deploy services on AWS', importance: 'required' },
              { id: 'r3', text: 'Store data in PostgreSQL', importance: 'required' },
              { id: 'r4', text: 'Run tests with Jest', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: { id: string; score: number }[]
      rejectedJobs: { id: string; reason: string }[]
      noConfidentMatch: boolean
    }
  }

  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-edge'],
  )
  assert.equal(output.jobs[0]!.score, 25)
  assert.deepEqual(output.rejectedJobs, [])
  assert.equal(output.noConfidentMatch, false)
})

test('a required missing skill lowers the score and appears as a gap', async () => {
  const dockerGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-capped', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, dockerGap] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-capped',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.score, 50)
  assert.ok(result.gaps.some((gap) => gap.skill === 'Docker'))
  assert.match(result.verdict, /Docker/)
})

test('a job with all required matches scores 100 and has no gaps', async () => {
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-uncapped', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) return JSON.stringify({ assessments: [assessment] })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-uncapped']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.score, 100)
  assert.deepEqual(result.gaps, [])
})

test('the verdict is derived from the displayed strengths and gaps', async () => {
  const dockerGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model, stats } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-verdict-input', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) return JSON.stringify({ assessments: [assessment, dockerGap] })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-verdict-input',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['Docker'],
  )
  // No separate verdict model call: the sentence names exactly the displayed lists.
  assert.equal(stats().calls, 2)
  assert.equal(
    result.verdict,
    'Kamu sudah cocok di TypeScript, tapi Docker masih perlu dipelajari.',
  )
})

test('an optional partial skill appears in gaps', async () => {
  const optionalPartial = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    status: 'partial' as const,
    evidenceIds: ['e1'],
    evidenceQuote: 'TypeScript',
    explanation: 'Docker evidence is only partial.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-optional-partial', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, optionalPartial] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-optional-partial',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              { id: 'r2', text: 'Use Docker for local development', importance: 'optional' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['Docker'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['TypeScript'],
  )
  // Optional partials do not lower the required-coverage score.
  assert.equal(result.score, 100)
})

/** Run a pipeline with a controlled RECOMMEND_DEBUG value, then restore it. */
async function withDebugFlag<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env.RECOMMEND_DEBUG
  if (value === undefined) delete process.env.RECOMMEND_DEBUG
  else process.env.RECOMMEND_DEBUG = value
  try {
    return await run()
  } finally {
    if (previous === undefined) delete process.env.RECOMMEND_DEBUG
    else process.env.RECOMMEND_DEBUG = previous
  }
}

test('RECOMMEND_DEBUG adds one trace entry per extracted requirement', async () => {
  const longRequirement =
    'Deploy and operate production-grade containerized services on Kubernetes clusters across multiple regions'
  const optionalMissing = {
    requirementId: 'r4',
    shortLabel: 'Docker',
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const inventedQuote = {
    requirementId: 'r5',
    shortLabel: 'Kubernetes',
    status: 'match' as const,
    evidenceIds: ['e1'],
    evidenceQuote: 'deep production Kubernetes experience across many regions',
    explanation: 'Claims Kubernetes experience.',
    suggestedLearning: '',
  }
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: unknown
      job?: unknown
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: [{ jobId: 'job-debug', sameField: true, reason: 'sesuai bidang' }],
      })
    }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, optionalMissing, inventedQuote] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-debug',
            title: 'Fictional Backend Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Build APIs with TypeScript', importance: 'required' },
              {
                id: 'r2',
                text: 'Enjoys diving into master data',
                importance: 'required',
                kind: 'skill',
              },
              {
                id: 'r3',
                text: '5+ years of backend experience',
                importance: 'required',
              },
              { id: 'r4', text: 'Use Docker for local development', importance: 'optional' },
              { id: 'r5', text: longRequirement, importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = await withDebugFlag('true', async () => {
    const result = (await pipeline.run({ input })) as {
      output: {
        jobs: (ExplainedJobOutput & {
          debugTrace?: {
            text: string
            kind: string
            importance: string
            status: string
            reclassified: boolean
            reclassifyReason?: string
            downgraded: boolean
            shownIn: string
          }[]
        })[]
      }
    }
    return result
  })

  const result = output.jobs[0]!
  // One required match and one required downgraded gap: 50% required coverage.
  assert.equal(result.score, 50)

  const trace = result.debugTrace!
  assert.equal(trace.length, 5)

  const matched = trace.find((entry) => entry.text === 'Build APIs with TypeScript')!
  assert.deepEqual(matched, {
    text: 'Build APIs with TypeScript',
    kind: 'skill',
    importance: 'required',
    status: 'match',
    reclassified: false,
    downgraded: false,
    sourceRequirementIds: ['r1'],
    conceptIds: ['r1'],
    shownIn: 'strengths',
  })

  const reclassified = trace.find((entry) => entry.text === 'Enjoys diving into master data')!
  assert.equal(reclassified.kind, 'other')
  assert.equal(reclassified.status, 'not_compared')
  assert.equal(reclassified.reclassified, true)
  assert.equal(reclassified.reclassifyReason, 'work condition, trait, or preference wording')
  assert.equal(reclassified.downgraded, false)
  assert.equal(reclassified.shownIn, 'dropped')

  const experience = trace.find((entry) => entry.text === '5+ years of backend experience')!
  assert.deepEqual(experience, {
    text: '5+ years of backend experience',
    kind: 'experience',
    importance: 'required',
    status: 'not_compared',
    reclassified: false,
    downgraded: false,
    sourceRequirementIds: ['r3'],
    conceptIds: [],
    excludedReason: 'tenure or experience wording',
    shownIn: 'experienceNotes',
  })

  const optional = trace.find((entry) => entry.text === 'Use Docker for local development')!
  assert.equal(optional.kind, 'skill')
  assert.equal(optional.importance, 'optional')
  assert.equal(optional.status, 'missing_evidence')
  assert.equal(optional.shownIn, 'dropped')

  const downgraded = trace.find((entry) => entry.text.startsWith('Deploy and operate'))!
  assert.equal(downgraded.text.length, 80)
  assert.ok(longRequirement.startsWith(downgraded.text))
  assert.equal(downgraded.status, 'missing_evidence')
  assert.equal(downgraded.downgraded, true)
  assert.equal(downgraded.shownIn, 'gaps')
})

test('a disabled RECOMMEND_DEBUG flag leaves the job payload unchanged', async () => {
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: unknown
      job?: unknown
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: [{ jobId: 'job-no-debug', sameField: true, reason: 'sesuai bidang' }],
      })
    }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment] })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-no-debug']),
    model: () => model,
  })

  const { output } = await withDebugFlag(undefined, async () => {
    const result = (await pipeline.run({ input })) as {
      output: { jobs: ExplainedJobOutput[] }
    }
    return result
  })

  const result = output.jobs[0]!
  assert.equal('debugTrace' in result, false)
  assert.doesNotMatch(JSON.stringify(result), /debugTrace/)
  assert.equal(result.score, 100)
})

test('accounting and tax skills survive while generic number and priority wording is excluded', async () => {
  let assessmentPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-accounting', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.job) {
      assessmentPrompt = prompt ?? ''
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => {
          const isErp = /ERP/i.test(requirement.text)
          const isTax = /PPh/i.test(requirement.text)
          return {
            requirementId: requirement.id,
            status: 'match' as const,
            evidenceIds: [isErp ? 'e1' : isTax ? 'e2' : 'e3'],
            evidenceQuote: isErp ? 'ERP' : isTax ? 'PPh 21' : 'e-Faktur',
            explanation: 'Explicit evidence for this requirement.',
            suggestedLearning: '',
          }
        }),
      })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-accounting',
            title: 'Fictional Accounting Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'Menguasai ERP dan PPh 21', importance: 'required' },
              { id: 'r2', text: 'Terbiasa bekerja dengan angka', importance: 'required' },
              { id: 'r3', text: 'Mampu menetapkan skala prioritas', importance: 'required' },
              { id: 'r4', text: 'Menguasai e-Faktur', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: ['ERP', 'PPh 21', 'e-Faktur'] },
  })) as { output: { jobs: ExplainedJobOutput[] } }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1#1', 'r1#2', 'r4'],
  )
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['ERP', 'PPh 21', 'e-Faktur'],
  )
  assert.deepEqual(result.gaps, [])
  assert.equal(result.score, 100)
  // Generic nouns such as "angka" and "skala prioritas" never reach assessment,
  // the card, or the score.
  assert.doesNotMatch(assessmentPrompt, /angka|skala prioritas/i)
  assert.doesNotMatch(JSON.stringify(result), /angka|skala prioritas/i)
})

test('a blank target role rejects senior hotel and security roles for a chemical CV', async () => {
  let relevanceCandidates: string[] = []
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { requirements: { id: string }[] }
    }
    if (request.candidates) {
      relevanceCandidates = request.candidates.map((candidate) => candidate.jobId)
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'model tidak yakin',
        })),
      })
    }
    if (request.job)
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => ({
          requirementId: requirement.id,
          status: 'match' as const,
          evidenceIds: ['e1'],
          evidenceQuote: 'Process optimization',
          explanation: 'Explicit process engineering evidence.',
          suggestedLearning: '',
        })),
      })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-process',
            title: 'Senior Process Engineer',
            company: 'Fictional Chemical Co',
            fictional: true,
            descriptionText: 'Process engineering in a chemical manufacturing plant.',
            requirements: [
              {
                id: 'r1',
                text: 'Process optimization in chemical manufacturing',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
          {
            id: 'job-hotel',
            title: 'Director of Operations',
            company: 'Fictional Hotel Co',
            fictional: true,
            descriptionText: 'Luxury hotel and hospitality management.',
            requirements: [
              { id: 'r1', text: 'Hotel operations management', importance: 'required' },
            ],
          } satisfies RecommendationJob,
          {
            id: 'job-security',
            title: 'Information Security Manager',
            company: 'Fictional Security Co',
            fictional: true,
            descriptionText: 'Information security and network defense.',
            requirements: [
              {
                id: 'r1',
                text: 'Network security and firewall management',
                importance: 'required',
              },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: {
      level: 'senior',
      experience: [
        {
          description:
            'Senior Chemical Engineer with 8 years in chemical manufacturing. Managed production lines, process safety, and quality control in a chemical plant. Led process optimization and P&ID review.',
          responsibilities: [],
          achievements: [],
        },
      ],
      additionalSkills: [],
    },
  })) as {
    output: {
      jobs: ExplainedJobOutput[]
      rejectedJobs: { id: string; reason: string }[]
    }
  }

  // Seniority compatibility alone is not relevance: only the chemical process
  // role passes the deterministic CV anchor gate, so only it reaches screening.
  assert.deepEqual(
    output.jobs.map((job) => job.id),
    ['job-process'],
  )
  assert.deepEqual(relevanceCandidates, ['job-process'])
  const rejectedIds = output.rejectedJobs.map((job) => job.id)
  assert.ok(rejectedIds.includes('job-hotel'))
  assert.ok(rejectedIds.includes('job-security'))
  assert.ok(
    output.rejectedJobs
      .filter((job) => job.id === 'job-hotel' || job.id === 'job-security')
      .every((job) => job.reason === 'no CV evidence for this role or field'),
  )
})

test('the final payload caps strengths at four and gaps at three and reports overflow', async () => {
  const matched = ['SQL', 'Excel', 'Python', 'Docker', 'AWS', 'Git']
  const missing = ['Kubernetes', 'Terraform', 'Golang', 'Java', 'C#']
  const { model } = createStubModel((_call, prompt) => {
    const request = JSON.parse(prompt ?? '{}') as {
      candidates?: { jobId: string }[]
      job?: { requirements: { id: string; text: string }[] }
    }
    if (request.candidates)
      return JSON.stringify({
        candidates: request.candidates.map(({ jobId }) => ({
          jobId,
          sameField: true,
          reason: 'sesuai bidang',
        })),
      })
    if (request.job)
      return JSON.stringify({
        assessments: request.job.requirements.map((requirement) => {
          const skill = matched.find((candidate) =>
            requirement.text.toLowerCase().includes(candidate.toLowerCase()),
          )
          return skill
            ? {
                requirementId: requirement.id,
                status: 'match' as const,
                evidenceIds: [`e${matched.indexOf(skill) + 1}`],
                evidenceQuote: skill,
                explanation: 'Explicit evidence for this requirement.',
                suggestedLearning: '',
              }
            : {
                requirementId: requirement.id,
                status: 'missing_evidence' as const,
                evidenceIds: [],
                evidenceQuote: '',
                explanation: 'No evidence for this requirement.',
                suggestedLearning: 'Pelajari skill ini.',
              }
        }),
      })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-wide',
            title: 'Fictional Data Platform Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [...matched, ...missing].map((skill, index) => ({
              id: `r${index + 1}`,
              text: skill,
              importance: 'required' as const,
            })),
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({
    input: { experience: [], additionalSkills: matched },
  })) as {
    output: {
      jobs: (ExplainedJobOutput & { strengthOverflow: number; gapOverflow: number })[]
    }
  }

  const result = output.jobs[0]!
  assert.deepEqual(
    result.strengths.map((strength) => strength.skill),
    ['SQL', 'Excel', 'Python', 'Docker'],
  )
  assert.deepEqual(
    result.gaps.map((gap) => gap.skill),
    ['Kubernetes', 'Terraform', 'Golang'],
  )
  assert.equal(result.strengthOverflow, 2)
  assert.equal(result.gapOverflow, 2)
  assert.equal(
    result.verdict,
    'Kamu sudah cocok di SQL, Excel, Python, dan Docker, tapi Kubernetes, Terraform, dan Golang masih perlu dipelajari.',
  )
  assert.ok(
    Math.abs(result.score - (matched.length / (matched.length + missing.length)) * 100) < 1e-9,
  )
  // The verdict only names the same capped skills shown on the card.
  assert.doesNotMatch(result.verdict, /AWS|Java|C#/)
})

test('fragmented source requirements are rejected instead of becoming invented skills', async () => {
  const { model, stats } = createStubModel(() => JSON.stringify({ jobs: [] }))
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: {
      async findCandidates() {
        return [
          {
            id: 'job-fragments',
            title: 'Fictional Fragment Role',
            company: 'Fictional Fixture Co',
            fictional: true,
            requirements: [
              { id: 'r1', text: 'dan', importance: 'required' },
              { id: 'r2', text: '...', importance: 'required' },
              { id: 'r3', text: 'dll', importance: 'required' },
              { id: 'r4', text: 'Menguasai', importance: 'required' },
              { id: 'r5', text: 'Terbiasa bekerja dengan angka', importance: 'required' },
            ],
          } satisfies RecommendationJob,
        ]
      },
    },
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: unknown[]; rejectedJobs: { id: string; reason: string }[] }
  }

  assert.deepEqual(output.jobs, [])
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-fragments', reason: 'no comparable skill requirements' },
  ])
  // No assessment or relevance call is made for a job with no usable concept.
  assert.equal(stats().calls, 0)
})
