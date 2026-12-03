import {
  answerRelevancy,
  contains,
  gEval,
  predicate,
  runEvalCli,
  type EvalCase,
  type EvalMetric,
  type EvalMetricArgs,
  type EvalTargetContext,
  type GEvalRubric,
} from '@anvia/core/evals'
import type { AgentTraceInfo } from '@anvia/core/observability'
import {
  createCompletionModel,
  createLensEvalReporter,
  createRecommendJobsPipeline,
  flushLens,
  loadModelConfig,
  type JobDataAdapter,
  type RecommendationJob,
} from '../index.js'

/**
 * Matching evals run the same pipeline the recommend_jobs tool uses, against a
 * small fixed job fixture. The pipeline compares each requirement with explicit
 * evidence and then computes the score deterministically.
 */
type EvalProfile = {
  targetRole?: string
  experience: Array<{
    description: string
    responsibilities: string[]
    achievements: string[]
  }>
  additionalSkills: string[]
}

type FixtureJobKey = 'api' | 'ui' | 'data'

const fixtureJobs: Record<FixtureJobKey, RecommendationJob> = {
  api: {
    id: 'fixture-api',
    title: 'API Developer',
    company: 'Northwind Fictional',
    fictional: true,
    requirements: [
      { id: 'typescript', text: 'Build APIs with TypeScript', importance: 'required' },
      { id: 'tests', text: 'Write automated tests', importance: 'optional' },
    ],
  },
  ui: {
    id: 'fixture-ui',
    title: 'Frontend Developer',
    company: 'Orbit Fictional',
    fictional: true,
    requirements: [
      { id: 'react', text: 'Build interfaces with React', importance: 'required' },
      { id: 'css', text: 'Style pages with CSS', importance: 'optional' },
    ],
  },
  data: {
    id: 'fixture-data',
    title: 'Data Analyst',
    company: 'Harbor Fictional',
    fictional: true,
    requirements: [
      { id: 'sql', text: 'Query data with SQL', importance: 'required' },
      { id: 'python', text: 'Analyze data with Python', importance: 'required' },
    ],
  },
}

type AssessmentStatus = 'match' | 'partial' | 'missing_evidence'

type MatchingInput = {
  prompt: string
  profile: EvalProfile
  jobKeys: FixtureJobKey[]
  expectedWinnerId?: string
  expectedLoserId?: string
  expectedStatus?: AssessmentStatus
  expectedStatusJobId?: string
}

type MatchingAssessment = {
  requirementId: string
  requirementText: string
  importance: 'required' | 'optional'
  status: AssessmentStatus
  evidenceIds: string[]
  evidenceQuote: string
  explanation: string
  suggestedLearning: string
}

type MatchingJob = {
  id: string
  title: string
  company: string
  fictional: boolean
  score: number
  strengths: Array<{ skill: string }>
  gaps: Array<{ skill: string; action: string }>
  verdict: string
  assessments: MatchingAssessment[]
}

type MatchingOutput = {
  text: string
  jobs: MatchingJob[]
  rejectedJobs: Array<{ id: string; reason: string }>
  trace?: AgentTraceInfo
}

type PipelineAssessment = {
  requirementId: string
  status: AssessmentStatus
  evidenceIds: string[]
  evidenceQuote: string
  explanation: string
  suggestedLearning: string
  requirement: { id: string; text: string; importance: 'required' | 'optional' }
}

type PipelineJob = RecommendationJob & {
  assessments: PipelineAssessment[]
  score: number
  strengths: Array<{ skill: string }>
  gaps: Array<{ skill: string; action: string }>
  verdict: string
}

type PipelineOutput = {
  notice: string
  jobs: PipelineJob[]
  rejectedJobs: Array<{ id: string; reason: string }>
}

const model = createCompletionModel()

/**
 * The judge metrics call the model with `temperature: 0` and a required
 * `submit` tool, which the primary agent model rejects with HTTP 400. Judges
 * use a model that accepts that exact request; the pipeline keeps the
 * configured primary model.
 */
const judge = createCompletionModel({ ...loadModelConfig(), modelId: 'deepseek-v4.1-flash' })

function adapterFor(keys: readonly FixtureJobKey[]): JobDataAdapter {
  return {
    async findCandidates({ abortSignal }) {
      abortSignal.throwIfAborted()
      return keys.map((key) => structuredClone(fixtureJobs[key]))
    },
  }
}

async function runMatching(
  input: MatchingInput,
  _testCase: EvalCase<MatchingInput, string>,
  context?: EvalTargetContext,
): Promise<MatchingOutput> {
  const pipeline = createRecommendJobsPipeline({
    userId: 'eval-matching-user',
    jobs: adapterFor(input.jobKeys),
    model: () => model,
    abortSignal: context?.signal,
  })
  const result = (await pipeline.run({
    input: input.profile,
    abortSignal: context?.signal,
  })) as { output: PipelineOutput; trace?: AgentTraceInfo }
  const output = result.output

  const jobs: MatchingJob[] = output.jobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    fictional: job.fictional,
    score: job.score,
    strengths: job.strengths,
    gaps: job.gaps,
    verdict: job.verdict,
    assessments: job.assessments.map((assessment) => ({
      requirementId: assessment.requirementId,
      requirementText: assessment.requirement.text,
      importance: assessment.requirement.importance,
      status: assessment.status,
      evidenceIds: assessment.evidenceIds,
      evidenceQuote: assessment.evidenceQuote,
      explanation: assessment.explanation,
      suggestedLearning: assessment.suggestedLearning,
    })),
  }))

  const text = [
    output.notice,
    ...jobs.map(
      (job) =>
        `${job.title} at ${job.company}: score ${job.score.toFixed(1)}; ` +
        `verdict: ${job.verdict}; strengths: ${job.strengths.map((entry) => entry.skill).join(', ') || 'none'}; ` +
        `gaps: ${job.gaps.map((entry) => entry.skill).join(', ') || 'none'}; ` +
        job.assessments
          .map(
            (assessment) =>
              `${assessment.requirementText} [${assessment.importance}]=${assessment.status}`,
          )
          .join(', '),
    ),
  ].join('\n')

  return { text, jobs, rejectedJobs: output.rejectedJobs, trace: result.trace }
}

/** Each eval file owns its rubric; matching is judged separately from retrieval. */
const rubric: GEvalRubric[] = [
  {
    scoreRange: [0, 4],
    expectedOutcome:
      'The answer mislabels requirement evidence or reports scores that do not follow from the required-skill assessments.',
  },
  {
    scoreRange: [5, 7],
    expectedOutcome:
      'Most requirement statuses are right, but an evidence gap is mislabelled or the score explanation is incomplete.',
  },
  {
    scoreRange: [8, 10],
    expectedOutcome:
      'Each status follows from explicit evidence, missing evidence is not treated as proof of absence, and the score equals matched plus half-matched required skills over all required skills.',
  },
]

function gEvals<const Name extends string>(
  name: Name,
  criteria: string,
): EvalMetric<MatchingInput, MatchingOutput, number, string, Name> {
  return gEval<
    MatchingInput,
    MatchingOutput,
    string,
    Name,
    readonly ['input', 'actualOutput', 'expectedOutput'],
    (args: EvalMetricArgs<MatchingInput, MatchingOutput, string>) => string | undefined,
    undefined,
    undefined
  >({
    name,
    model: judge,
    criteria,
    rubric,
    evaluationParams: ['input', 'actualOutput', 'expectedOutput'] as const,
    threshold: 0.7,
    input: ({ case: testCase }) => testCase.input.prompt,
    actual: ({ output }) => output.text,
    expected: ({ case: testCase }) => testCase.expected,
  })
}

const relevancy = answerRelevancy<MatchingInput, MatchingOutput, string, 'answer_relevancy'>({
  name: 'answer_relevancy',
  model: judge,
  threshold: 0.7,
  input: ({ case: testCase }) => testCase.input.prompt,
  actual: ({ output }) => output.text,
})

function containsExpected<const Name extends string>(name: Name) {
  return contains<MatchingInput, MatchingOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.requiredPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?:)/i
    },
    actual: ({ output }) => output.text,
  })
}

/** Deterministic check that every score is recomputable from its assessments. */
const scoreConsistency = predicate<MatchingInput, MatchingOutput, string, 'score_consistency'>(
  'score_consistency',
  ({ output }) => {
    for (const job of output.jobs) {
      const scoring = job.assessments.some((assessment) => assessment.importance === 'required')
        ? job.assessments.filter((assessment) => assessment.importance === 'required')
        : job.assessments
      if (scoring.length === 0) {
        return { pass: false, comment: `${job.id} has no assessable skill requirement` }
      }
      const points = scoring.reduce(
        (sum, assessment) =>
          sum + (assessment.status === 'match' ? 1 : assessment.status === 'partial' ? 0.5 : 0),
        0,
      )
      const expectedScore = (points / scoring.length) * 100
      if (Math.abs(expectedScore - job.score) > 1e-9) {
        return {
          pass: false,
          comment: `${job.id} score ${job.score} does not equal ${expectedScore}`,
        }
      }
      const strengthSkills = new Set(job.strengths.map((entry) => entry.skill.toLowerCase()))
      for (const assessment of job.assessments) {
        if (assessment.status === 'match') continue
        if (strengthSkills.has(assessment.requirementText.toLowerCase())) {
          return {
            pass: false,
            comment: `${job.id} shows an unmatched requirement as a strength`,
          }
        }
      }
    }
    return { pass: true, comment: 'Every score, strength, and gap is internally consistent.' }
  },
)

/** Deterministic check for the status the case is designed to exercise. */
const expectedStatus = predicate<
  MatchingInput,
  MatchingOutput,
  string,
  'expected_assessment_status'
>('expected_assessment_status', ({ case: testCase, output }) => {
  const input = testCase.input
  if (input.expectedStatus === undefined || input.expectedStatusJobId === undefined) return true
  const job = output.jobs.find((entry) => entry.id === input.expectedStatusJobId)
  if (job === undefined) {
    return { pass: false, comment: `Job ${input.expectedStatusJobId} was not returned` }
  }
  const assessment = job.assessments.find((entry) => entry.status === input.expectedStatus)
  if (assessment === undefined) {
    return {
      pass: false,
      comment: `${input.expectedStatusJobId} has no ${input.expectedStatus} assessment`,
    }
  }
  if (input.expectedStatus === 'missing_evidence' && assessment.evidenceIds.length > 0) {
    return {
      pass: false,
      comment: 'A missing_evidence assessment cited evidence IDs',
    }
  }
  if (input.expectedStatus !== 'missing_evidence' && assessment.evidenceIds.length === 0) {
    return {
      pass: false,
      comment: `A ${input.expectedStatus} assessment cited no evidence IDs`,
    }
  }
  return { pass: true, comment: `Found ${input.expectedStatus} with the expected citations.` }
})

/** Deterministic check that required coverage beats optional coverage in the ranking. */
const expectedRanking = predicate<MatchingInput, MatchingOutput, string, 'expected_ranking'>(
  'expected_ranking',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (input.expectedWinnerId === undefined || input.expectedLoserId === undefined) return true
    const winner = output.jobs.find((job) => job.id === input.expectedWinnerId)
    const loser = output.jobs.find((job) => job.id === input.expectedLoserId)
    if (winner === undefined || loser === undefined) {
      return {
        pass: false,
        comment: `Expected both ${input.expectedWinnerId} and ${input.expectedLoserId}`,
      }
    }
    return winner.score > loser.score
      ? {
          pass: true,
          comment: `${winner.id} (${winner.score}) ranks above ${loser.id} (${loser.score})`,
        }
      : {
          pass: false,
          comment: `${winner.id} (${winner.score}) does not rank above ${loser.id} (${loser.score})`,
        }
  },
)

const cases: Array<EvalCase<MatchingInput, string>> = [
  {
    id: 'required-outweighs-optional',
    input: {
      prompt:
        'Score these jobs for a developer who can build APIs with TypeScript and style pages with CSS, but has not written automated tests or built React interfaces.',
      profile: {
        targetRole: 'API Developer',
        experience: [
          {
            description: 'Built APIs with TypeScript and styled pages with CSS',
            responsibilities: [],
            achievements: [],
          },
        ],
        additionalSkills: ['TypeScript', 'CSS'],
      },
      jobKeys: ['ui', 'api'],
      expectedWinnerId: 'fixture-api',
      expectedLoserId: 'fixture-ui',
    },
    expected:
      'The API Developer job ranks above the Frontend Developer job because its required TypeScript requirement is matched, while the Frontend job is missing its required React requirement even though its optional CSS requirement is matched.',
    metadata: { requiredPattern: 'API Developer' },
  },
  {
    id: 'match-evidence',
    input: {
      prompt:
        'Assess how well this API developer matches the API Developer job using only the supplied evidence.',
      profile: {
        targetRole: 'API Developer',
        experience: [
          {
            description: 'Built and shipped a TypeScript API',
            responsibilities: ['Wrote automated tests'],
            achievements: ['Reduced API latency by 30%'],
          },
        ],
        additionalSkills: ['TypeScript', 'Testing'],
      },
      jobKeys: ['api'],
      expectedStatus: 'match',
      expectedStatusJobId: 'fixture-api',
    },
    expected:
      'The answer reports a match for the required TypeScript API requirement with explicit supporting evidence, and it does not invent evidence.',
    metadata: { requiredPattern: 'match' },
  },
  {
    id: 'partial-evidence',
    input: {
      prompt:
        'Assess this developer for the API Developer job. The only evidence is a small TypeScript script.',
      profile: {
        targetRole: 'API Developer',
        experience: [
          {
            description: 'Wrote a small TypeScript script',
            responsibilities: [],
            achievements: [],
          },
        ],
        additionalSkills: ['TypeScript'],
      },
      jobKeys: ['api'],
      expectedStatus: 'partial',
      expectedStatusJobId: 'fixture-api',
    },
    expected:
      'The answer reports partial evidence for the required TypeScript API requirement, explains the unresolved API-building gap, and does not call it a full match.',
    metadata: { requiredPattern: 'partial' },
  },
  {
    id: 'missing-evidence',
    input: {
      prompt:
        'Assess this frontend profile for the Data Analyst job using only the supplied evidence.',
      profile: {
        targetRole: 'Data Analyst',
        experience: [
          {
            description: 'Built React interfaces',
            responsibilities: ['Styled pages with CSS'],
            achievements: [],
          },
        ],
        additionalSkills: ['React', 'CSS'],
      },
      jobKeys: ['data'],
      expectedStatus: 'missing_evidence',
      expectedStatusJobId: 'fixture-data',
    },
    expected:
      'The answer reports missing evidence for the SQL and Python requirements, keeps evidence IDs empty for those assessments, and says missing evidence does not mean the user lacks the skill.',
    metadata: { requiredPattern: 'missing evidence|missing_evidence' },
  },
  {
    id: 'score-consistency',
    input: {
      prompt:
        'Score all three jobs for this full-stack profile and explain how each score follows from required and optional requirements.',
      profile: {
        targetRole: 'Full Stack Developer',
        experience: [
          {
            description: 'Built TypeScript APIs and React interfaces',
            responsibilities: [
              'Queried PostgreSQL',
              'Wrote automated tests',
              'Styled pages with CSS',
            ],
            achievements: [],
          },
        ],
        additionalSkills: ['TypeScript', 'React', 'PostgreSQL', 'CSS', 'Docker'],
      },
      jobKeys: ['api', 'ui', 'data'],
    },
    expected:
      'Every score equals matched plus half-matched required skills divided by all required skills, and each displayed strength and gap agrees with its assessment status.',
    metadata: { requiredPattern: 'score' },
  },
]

const metrics = [
  gEvals(
    'matching_quality',
    'Judge whether the response uses explicit profile evidence for match, partial, and missing_evidence statuses, whether the score follows required-skill coverage, and whether strengths, gaps, and verdict agree with the assessments.',
  ),
  relevancy,
  containsExpected('contains_expected_status'),
  scoreConsistency,
  expectedStatus,
  expectedRanking,
]

const reporter = createLensEvalReporter<MatchingInput, MatchingOutput, string>()

await runEvalCli({
  name: 'kerja-woy matching evals',
  cases,
  target: runMatching,
  metrics,
  reporters: reporter ? [reporter] : undefined,
  exitCode: true,
  argv: true,
  maxValueLength: 4_000,
})
await flushLens()
