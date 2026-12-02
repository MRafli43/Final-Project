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

/** One assessment that satisfies the single requirement every fixture job shares. */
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

/** A casual Bahasa Indonesia verdict returned with each comparison. */
const verdict = 'Kamu sudah cocok dengan syarat ini; buktinya jelas dan cukup.'

type ExplainedJobOutput = {
  id: string
  score: number
  computedScore: number
  scoreFallback: boolean
  modelScoreRaw?: number
  cappedBy: number | null
  weightedPoints: number
  totalWeights: number
  explanationFallback: boolean
  strengths: { skill: string }[]
  gaps: { skill: string; action: string }[]
  experienceNotes: string[]
  reclassified?: boolean
  requirements: { id: string; text: string; importance: string; kind?: string }[]
  assessments: { requirementId: string; status: string; kind: string; shortLabel: string }[]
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

test('three candidates are compared in parallel and equal scores keep retrieval order', async () => {
  // Deliberately not alphabetical: an ID tie-break would reorder these.
  const retrieved = ['job-c', 'job-a', 'job-b']
  let requestedLimit: number | undefined
  const { model, stats } = createStubModel(() =>
    JSON.stringify({ assessments: [assessment], verdict }),
  )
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
  // One relevance screen, three parallel comparisons, one skills explainer,
  // and one verdict call.
  assert.equal(stats().calls, 6)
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
  const { model } = createStubModel(() => JSON.stringify({ assessments: [assessment], verdict }))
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

test('a failed comparison returns no partial recommendations', async () => {
  const { model, stats } = createStubModel((call) => {
    if (call === 2) throw new Error('provider exploded with private payload')
    return JSON.stringify({ assessments: [assessment], verdict })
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
    JSON.stringify({
      assessments: [{ ...assessment, requirementId: 'not-a-requirement' }],
      verdict,
    }),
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

test('comparison adds labels and kinds while retaining the weighted computed score', async () => {
  const optionalAssessment = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const modelVerdict = 'Kamu sudah kuat di TypeScript untuk role ini.'
  const { model } = createStubModel((call, prompt) => {
    // The verdict call receives the filtered strengths/gaps, not assessments.
    if (prompt?.includes('"strengths"')) {
      return JSON.stringify({
        jobs: [{ jobId: 'job-with-optional-skill', verdict: modelVerdict }],
      })
    }
    return JSON.stringify({
      assessments: [
        { ...assessment, shortLabel: 'TypeScript APIs', kind: 'skill' as const },
        optionalAssessment,
      ],
      verdict: modelVerdict,
    })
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
        computedScore: number
        scoreFallback: boolean
        weightedPoints: number
        totalWeights: number
        verdict: string
        assessments: { requirementId: string; shortLabel: string; kind: string }[]
      }[]
    }
  }

  const result = output.jobs[0]!
  assert.equal(result.verdict, modelVerdict)
  assert.match(result.verdict, /\bkamu\b/i)
  assert.ok(result.verdict.split(/[.!?]+/u).filter((part) => part.trim().length > 0).length <= 2)
  // Required match = 2 points; optional missing evidence adds 1 weight, 0 points.
  assert.equal(result.weightedPoints, 2)
  assert.equal(result.totalWeights, 3)
  assert.equal(result.computedScore, (2 / 3) * 100)
  // No model score in this fixture, so the display score falls back to computed.
  assert.equal(result.score, result.computedScore)
  assert.equal(result.scoreFallback, true)

  const byId = new Map(result.assessments.map((entry) => [entry.requirementId, entry]))
  assert.equal(byId.get('r1')!.shortLabel, 'TypeScript APIs')
  assert.equal(byId.get('r1')!.kind, 'skill')
  assert.equal(byId.get('r2')!.shortLabel, 'Docker')
  assert.equal(byId.get('r2')!.kind, 'skill')
})

test('an invented evidence quote is downgraded and lowers the computed score', async () => {
  const invented = {
    requirementId: 'r1',
    shortLabel: 'Cloud platforms',
    kind: 'skill' as const,
    status: 'match' as const,
    evidenceIds: ['e1'],
    // The profile only contains 'TypeScript'.
    evidenceQuote: 'Deep production experience with AWS and Google Cloud',
    explanation: 'Claims cloud platform experience.',
    suggestedLearning: '',
  }
  const { model } = createStubModel(() =>
    JSON.stringify({ assessments: [invented], modelScore: 40, verdict }),
  )
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-cloud']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: {
      jobs: {
        score: number
        computedScore: number
        scoreFallback: boolean
        modelScoreRaw?: number
        cappedBy: number | null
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
  const assessment = result.assessments[0]!
  assert.equal(assessment.status, 'missing_evidence')
  assert.deepEqual(assessment.evidenceIds, [])
  assert.equal(assessment.evidenceQuote, '')
  assert.equal(assessment.downgraded, true)
  assert.equal(assessment.downgradeReason, 'quote not found in profile')
  // The single required requirement no longer has valid evidence. More than half
  // of the required skills are missing, so the deterministic cap lowers the raw
  // model score from 40 to 35.
  assert.equal(result.computedScore, 0)
  assert.equal(result.modelScoreRaw, 40)
  assert.equal(result.score, 35)
  assert.equal(result.cappedBy, 35)
  assert.equal(result.scoreFallback, false)
})

test('an omitted job in the skills explainer falls back deterministically', async () => {
  const { model } = createStubModel((call) => {
    if (call <= 3) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-1',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu cocok untuk role ini.',
        },
      ],
    })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1', 'job-2']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const byId = new Map(output.jobs.map((job) => [job.id, job]))
  const omitted = byId.get('job-2')!
  assert.equal(omitted.explanationFallback, true)
  // Fallback only reads validated assessments: the matched requirement becomes a strength.
  assert.deepEqual(omitted.strengths, [{ skill: 'TypeScript APIs' }])
  assert.deepEqual(omitted.gaps, [])
  // The verdict is rebuilt from the same filtered lists, so it names only the
  // displayed strength instead of the comparison's raw verdict.
  assert.equal(omitted.verdict, 'Kamu sudah cocok di TypeScript APIs untuk role ini.')

  const explained = byId.get('job-1')!
  assert.equal(explained.explanationFallback, false)
  assert.deepEqual(explained.strengths, [{ skill: 'TypeScript' }])
})

test('a schema-invalid skills explanation falls back instead of failing the request', async () => {
  const { model } = createStubModel((call) => {
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    // Missing strengths, gaps, and verdict.
    return JSON.stringify({ jobs: [{ jobId: 'job-1' }] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-1']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.explanationFallback, true)
  assert.deepEqual(result.strengths, [{ skill: 'TypeScript APIs' }])
  assert.deepEqual(result.gaps, [])
  // The verdict fallback is built from the deterministic strength list.
  assert.equal(result.verdict, 'Kamu sudah cocok di TypeScript APIs untuk role ini.')
})

test('personality requirements are dropped from comparison and output', async () => {
  const { model } = createStubModel((call) => {
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-personality',
          strengths: [{ skill: 'TypeScript' }, { skill: 'Teamwork' }],
          gaps: [{ skill: 'Communication', action: 'Latih komunikasi.' }],
          verdict: 'Kamu sudah kuat di TypeScript untuk role ini.',
        },
      ],
    })
  })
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
  assert.equal(result.explanationFallback, false)
  assert.deepEqual(result.experienceNotes, [])
  assert.deepEqual(
    result.requirements.map((requirement) => requirement.id),
    ['r1'],
  )
  assert.deepEqual(
    result.assessments.map((assessment) => assessment.requirementId),
    ['r1'],
  )
  assert.deepEqual(result.strengths, [{ skill: 'TypeScript' }])
  assert.deepEqual(result.gaps, [])
  // The dropped requirement is absent from the whole job payload.
  assert.doesNotMatch(JSON.stringify(result), /Teamwork|Communication/i)
})

test('a skill-classified personality requirement is reclassified out of every section', async () => {
  const personalityAssessment = {
    requirementId: 'r2',
    shortLabel: 'Master data',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of this trait was supplied.',
    suggestedLearning: '',
  }
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-reclassified', sameField: true, reason: 'sesuai bidang' }],
      })
    if (call === 2)
      return JSON.stringify({ assessments: [assessment, personalityAssessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-reclassified',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [{ skill: 'Enjoys diving into master data', action: 'Latih kebiasaan ini.' }],
          verdict,
        },
      ],
    })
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
  assert.deepEqual(result.strengths, [{ skill: 'TypeScript' }])
  assert.deepEqual(result.gaps, [])
  // Only the remaining skill requirement contributes to the weighted arithmetic.
  assert.equal(result.totalWeights, 2)
  // Neither the requirement text nor its short label survives anywhere.
  assert.doesNotMatch(JSON.stringify(result), /Enjoys diving into master data|Master data/i)
})

test('the skills explainer never changes the model or computed score', async () => {
  const optionalGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((call) => {
    if (call === 2)
      return JSON.stringify({ assessments: [assessment, optionalGap], modelScore: 81, verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-score',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [{ skill: 'Docker', action: 'Coba satu proyek kecil dengan Docker.' }],
          verdict: 'Kamu sudah cocok di TypeScript, tapi Docker masih perlu dilatih.',
        },
      ],
    })
  })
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
  assert.equal(result.explanationFallback, false)
  // Required match = 2 points; optional missing evidence adds 1 weight, 0 points.
  assert.equal(result.weightedPoints, 2)
  assert.equal(result.totalWeights, 3)
  assert.equal(result.computedScore, (2 / 3) * 100)
  assert.equal(result.score, 81)
  assert.equal(result.scoreFallback, false)
})

test('experience requirements are display-only and excluded from comparison', async () => {
  const optionalSkill = {
    requirementId: 'r3',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((call) => {
    if (call === 2)
      return JSON.stringify({ assessments: [assessment, optionalSkill], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-experience',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu sudah kuat di TypeScript untuk role ini.',
        },
      ],
    })
  })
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
  assert.equal(result.totalWeights, 3)
})

test('an education requirement reaches experienceNotes only', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-education', sameField: true, reason: 'sesuai bidang' }],
      })
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-education',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict,
        },
      ],
    })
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
  assert.deepEqual(result.strengths, [{ skill: 'TypeScript' }])
  assert.deepEqual(result.gaps, [])
  assert.equal(result.reclassified, undefined)
  assert.equal(result.totalWeights, 2)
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

test('score is computed only from skill requirements', async () => {
  const optionalSkill = {
    requirementId: 'r3',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const { model } = createStubModel((call) => {
    if (call === 2)
      return JSON.stringify({ assessments: [assessment, optionalSkill], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-skill-score',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu sudah kuat di TypeScript untuk role ini.',
        },
      ],
    })
  })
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
  // Only the required skill match (2) and optional skill gap (1) count.
  assert.equal(result.weightedPoints, 2)
  assert.equal(result.totalWeights, 3)
  assert.equal(result.computedScore, (2 / 3) * 100)
})

test('the model score is used as the displayed score when present', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-model-score', sameField: true, reason: 'sesuai bidang' }],
      })
    if (call === 2)
      return JSON.stringify({ assessments: [assessment], modelScore: 88, verdict })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-model-score']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.score, 88)
  assert.equal(result.scoreFallback, false)
  // The weighted arithmetic is still computed and kept for debugging and evals.
  assert.equal(result.computedScore, 100)
  assert.notEqual(result.score, result.computedScore)
})

test('a missing model score falls back to the computed score', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-no-model-score', sameField: true, reason: 'sesuai bidang' }],
      })
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-no-model-score']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.computedScore, 100)
  assert.equal(result.score, result.computedScore)
  assert.equal(result.scoreFallback, true)
})

test('an out-of-range model score falls back to the computed score', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-bad-model-score', sameField: true, reason: 'sesuai bidang' }],
      })
    if (call === 2)
      return JSON.stringify({ assessments: [assessment], modelScore: 150, verdict })
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-bad-model-score']),
    model: () => model,
  })

  const { output } = (await pipeline.run({ input })) as {
    output: { jobs: ExplainedJobOutput[] }
  }

  const result = output.jobs[0]!
  assert.equal(result.computedScore, 100)
  assert.equal(result.score, result.computedScore)
  assert.equal(result.scoreFallback, true)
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
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-software',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu cocok untuk role ini.',
        },
      ],
    })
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
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-housekeeping', reason: 'bidang berbeda' },
  ])
  assert.equal(output.relevanceFilterFallback, false)
  // One filter call, one comparison, one skills explainer, one verdict call.
  assert.equal(stats().calls, 4)
})

test('the relevance pre-filter keeps a candidate when the field is uncertain', async () => {
  const { model } = createStubModel((call) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-uncertain', sameField: true, reason: 'masih terkait' }],
      })
    if (call === 2) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-uncertain',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu masih punya peluang untuk role ini.',
        },
      ],
    })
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
    if (call <= 3) return JSON.stringify({ assessments: [assessment], verdict })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-1',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu cocok untuk role ini.',
        },
        {
          jobId: 'job-2',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [],
          verdict: 'Kamu cocok untuk role ini.',
        },
      ],
    })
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
  // One failed filter, two comparisons, one skills explainer, one verdict call.
  assert.equal(stats().calls, 5)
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
      return JSON.stringify({
        assessments: [assessment],
        // 24 is below the 25 threshold; 80 stays above it.
        modelScore: request.job.id === 'job-low' ? 24 : 80,
        verdict,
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
  assert.equal(output.jobs[0]!.score, 80)
  assert.deepEqual(output.rejectedJobs, [
    { id: 'job-low', reason: 'score below threshold' },
  ])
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
      return JSON.stringify({ assessments: [assessment], modelScore: 10, verdict })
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
    const request = JSON.parse(prompt ?? '{}') as { job?: { id: string } }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment], modelScore: 25, verdict })
    }
    return JSON.stringify({ jobs: [] })
  })
  const pipeline = createRecommendJobsPipeline({
    userId: 'fixture-user',
    jobs: adapterReturning(['job-edge']),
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

test('a required missing skill caps the displayed score at 50', async () => {
  const dockerGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    kind: 'skill' as const,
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
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { id: string }
      jobs?: { jobId: string; strengths?: unknown }[]
    }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, dockerGap], modelScore: 90, verdict })
    }
    if (request.jobs?.[0]?.strengths) {
      return JSON.stringify({
        jobs: [
          {
            jobId: 'job-capped',
            verdict: 'Kamu cocok di TypeScript, tapi Docker masih perlu dipelajari.',
          },
        ],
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
  assert.equal(result.modelScoreRaw, 90)
  assert.equal(result.score, 50)
  assert.equal(result.cappedBy, 50)
  assert.ok(result.gaps.some((gap) => gap.skill === 'Docker'))
})

test('a job with no gaps keeps the model score uncapped', async () => {
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-uncapped', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { id: string }
      jobs?: { jobId: string; strengths?: unknown }[]
    }
    if (request.job) return JSON.stringify({ assessments: [assessment], modelScore: 80, verdict })
    if (request.jobs?.[0]?.strengths) {
      return JSON.stringify({
        jobs: [{ jobId: 'job-uncapped', verdict: 'Kamu sudah cocok untuk role ini.' }],
      })
    }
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
  assert.equal(result.modelScoreRaw, 80)
  assert.equal(result.score, 80)
  assert.equal(result.cappedBy, null)
  assert.deepEqual(result.gaps, [])
})

test('the verdict prompt receives only the displayed strengths and gaps', async () => {
  const dockerGap = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  let verdictPrompt = ''
  const { model } = createStubModel((call, prompt) => {
    if (call === 1)
      return JSON.stringify({
        candidates: [{ jobId: 'job-verdict-input', sameField: true, reason: 'sesuai bidang' }],
      })
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { id: string }
      jobs?: { jobId: string; strengths?: unknown }[]
    }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment, dockerGap], modelScore: 80, verdict })
    }
    if (request.jobs?.[0]?.strengths) {
      verdictPrompt = prompt ?? ''
      return JSON.stringify({
        jobs: [
          {
            jobId: 'job-verdict-input',
            verdict: 'Kamu sudah cocok di TypeScript untuk role ini.',
          },
        ],
      })
    }
    // The skills explainer deliberately omits the required Docker gap.
    return JSON.stringify({
      jobs: [
        { jobId: 'job-verdict-input', strengths: [{ skill: 'TypeScript' }], gaps: [] },
      ],
    })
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
  const verdictInput = JSON.parse(verdictPrompt) as {
    jobs: {
      jobId: string
      strengths: { skill: string }[]
      gaps: { skill: string; action: string }[]
      experienceNotes: string[]
    }[]
  }
  const entry = verdictInput.jobs[0]!
  assert.deepEqual(entry.strengths, result.strengths)
  assert.deepEqual(entry.gaps, result.gaps)
  assert.deepEqual(entry.experienceNotes, result.experienceNotes)
  // The omitted required skill never reaches the verdict prompt.
  assert.equal(verdictPrompt.includes('Docker'), false)
  assert.equal(verdictPrompt.includes('assessments'), false)
  assert.equal(result.verdict, 'Kamu sudah cocok di TypeScript untuk role ini.')
})

test('an optional partial skill appears in gaps', async () => {
  const optionalPartial = {
    requirementId: 'r2',
    shortLabel: 'Docker',
    kind: 'skill' as const,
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
    const request = JSON.parse(prompt ?? '{}') as {
      job?: { id: string }
      jobs?: { jobId: string; strengths?: unknown }[]
    }
    if (request.job) {
      return JSON.stringify({
        assessments: [assessment, optionalPartial],
        modelScore: 90,
        verdict,
      })
    }
    if (request.jobs?.[0]?.strengths) {
      return JSON.stringify({
        jobs: [{ jobId: 'job-optional-partial', verdict: 'Kamu sudah cocok untuk role ini.' }],
      })
    }
    // The explainer omits the optional partial gap; the pipeline must restore it.
    return JSON.stringify({
      jobs: [
        { jobId: 'job-optional-partial', strengths: [{ skill: 'TypeScript' }], gaps: [] },
      ],
    })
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
  assert.deepEqual(result.strengths, [{ skill: 'TypeScript' }])
  // Optional partials do not cap the score; only required gaps do.
  assert.equal(result.score, 90)
  assert.equal(result.cappedBy, null)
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
  const personalityAssessment = {
    requirementId: 'r2',
    shortLabel: 'Master data',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of this trait was supplied.',
    suggestedLearning: '',
  }
  const optionalMissing = {
    requirementId: 'r4',
    shortLabel: 'Docker',
    kind: 'skill' as const,
    status: 'missing_evidence' as const,
    evidenceIds: [],
    evidenceQuote: '',
    explanation: 'No explicit evidence of Docker was supplied.',
    suggestedLearning: 'Coba satu proyek kecil dengan Docker.',
  }
  const inventedQuote = {
    requirementId: 'r5',
    shortLabel: 'Kubernetes',
    kind: 'skill' as const,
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
      jobs?: { assessments?: unknown; strengths?: unknown }[]
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: [{ jobId: 'job-debug', sameField: true, reason: 'sesuai bidang' }],
      })
    }
    if (request.job) {
      return JSON.stringify({
        assessments: [assessment, personalityAssessment, optionalMissing, inventedQuote],
        modelScore: 90,
        verdict,
      })
    }
    if (request.jobs?.[0]?.strengths) return JSON.stringify({ jobs: [] })
    return JSON.stringify({
      jobs: [
        {
          jobId: 'job-debug',
          strengths: [{ skill: 'TypeScript' }],
          gaps: [{ skill: 'Kubernetes', action: 'Latih Kubernetes.' }],
        },
      ],
    })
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
  assert.equal(result.modelScoreRaw, 90)
  assert.equal(result.cappedBy, 50)
  assert.equal(result.computedScore, 40)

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
    shownIn: 'strengths',
  })

  const reclassified = trace.find((entry) => entry.text === 'Enjoys diving into master data')!
  assert.equal(reclassified.kind, 'skill')
  assert.equal(reclassified.status, 'missing_evidence')
  assert.equal(reclassified.reclassified, true)
  assert.equal(reclassified.reclassifyReason, 'personality pattern')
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
      jobs?: { strengths?: unknown }[]
    }
    if (request.candidates) {
      return JSON.stringify({
        candidates: [{ jobId: 'job-no-debug', sameField: true, reason: 'sesuai bidang' }],
      })
    }
    if (request.job) {
      return JSON.stringify({ assessments: [assessment], modelScore: 80, verdict })
    }
    if (request.jobs?.[0]?.strengths) return JSON.stringify({ jobs: [] })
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
  // The score diagnostics that predate this flag are still present.
  assert.equal(result.modelScoreRaw, 80)
  assert.equal(result.cappedBy, null)
  assert.equal(result.computedScore, 100)
})
