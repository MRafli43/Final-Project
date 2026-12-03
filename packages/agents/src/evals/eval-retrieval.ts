import {
  answerRelevancy,
  contains,
  gEval,
  notContains,
  predicate,
  runEvalCli,
  type EvalCase,
  type EvalMetric,
  type EvalMetricArgs,
  type EvalTargetContext,
  type GEvalRubric,
} from '@anvia/core/evals'
import { createCompletionModel, createFictionalJobDataAdapter, loadModelConfig } from '../index.js'

/**
 * Retrieval evals use the project's explicit fictional adapter. Every profile,
 * evidence list, and job below is fixed, so a case does not depend on a live
 * database, Qdrant collection, or imported dataset.
 */
type RetrievalInput = {
  prompt: string
  targetRole?: string
  evidence: string[]
  limit: number
  requiredIds?: string[]
  forbiddenIds?: string[]
}

type RetrievalCandidate = {
  id: string
  title: string
  company: string
  fictional: boolean
  source: string
}

type RetrievalOutput = {
  text: string
  candidates: RetrievalCandidate[]
}

/**
 * The judge metrics call the model with `temperature: 0` and a required
 * `submit` tool, which the primary agent model rejects with HTTP 400. Judges
 * therefore use a model that accepts that exact request; the retrieval target
 * never calls a model at all.
 */
const judge = createCompletionModel({ ...loadModelConfig(), modelId: 'deepseek-v4.1-flash' })
const retrievalAdapter = createFictionalJobDataAdapter()

/**
 * The judge metrics answer through a required `submit` tool call. A single
 * prose answer makes the SDK extractor fail with "No data extracted", so give
 * the judge more than one attempt. Retries change nothing about the checks.
 */
const judgeRetries = 2

/** Run one fixed retrieval request and turn the candidates into judgeable text. */
async function runRetrieval(
  input: RetrievalInput,
  _testCase: EvalCase<RetrievalInput, string>,
  context?: EvalTargetContext,
): Promise<RetrievalOutput> {
  const timeout = AbortSignal.timeout(30_000)
  const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout
  const candidates = await retrievalAdapter.findCandidates({
    userId: 'eval-retrieval-user',
    targetRole: input.targetRole,
    evidence: input.evidence.map((text, index) => ({ id: `e${index + 1}`, text })),
    limit: input.limit,
    abortSignal: signal,
  })

  const rows: RetrievalCandidate[] = candidates.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    fictional: job.fictional,
    source: job.company,
  }))
  const text =
    rows.length === 0
      ? 'No matching jobs.'
      : rows.map((job) => `${job.title} at ${job.company}.`).join(' ')

  return { text, candidates: rows }
}

/**
 * Each eval file owns its rubric. Retrieval quality is about matching the role
 * or evidence, not about ranking precision (that belongs to the matching evals).
 */
const rubric: GEvalRubric[] = [
  {
    scoreRange: [0, 4],
    expectedOutcome:
      'The answer lists unrelated or invented jobs, or ignores the requested role or evidence.',
  },
  {
    scoreRange: [5, 7],
    expectedOutcome:
      'The answer lists at least one relevant job but misses another relevant result or includes an unrelated one.',
  },
  {
    scoreRange: [8, 10],
    expectedOutcome:
      'The answer lists the relevant fictional jobs for the role or evidence and does not present unrelated jobs as matches.',
  },
]

/** Local judge factory; no shared eval runner or rubric module is used. */
function gEvals<const Name extends string>(
  name: Name,
  criteria: string,
): EvalMetric<RetrievalInput, RetrievalOutput, number, string, Name> {
  return gEval<
    RetrievalInput,
    RetrievalOutput,
    string,
    Name,
    readonly ['input', 'actualOutput', 'expectedOutput'],
    (args: EvalMetricArgs<RetrievalInput, RetrievalOutput, string>) => string | undefined,
    undefined,
    undefined
  >({
    name,
    model: judge,
    criteria,
    rubric,
    evaluationParams: ['input', 'actualOutput', 'expectedOutput'] as const,
    threshold: 0.7,
    retries: judgeRetries,
    input: ({ case: testCase }) => testCase.input.prompt,
    actual: ({ output }) => output.text,
    expected: ({ case: testCase }) => testCase.expected,
  })
}

const relevancy = answerRelevancy<RetrievalInput, RetrievalOutput, string, 'answer_relevancy'>({
  name: 'answer_relevancy',
  model: judge,
  threshold: 0.7,
  retries: judgeRetries,
  input: ({ case: testCase }) => testCase.input.prompt,
  actual: ({ output }) => output.text,
})

/** Positive lexical check. The regex comes from the case metadata. */
function containsExpected<const Name extends string>(name: Name) {
  return contains<RetrievalInput, RetrievalOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.requiredPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?:)/i
    },
    actual: ({ output }) => output.text,
  })
}

/** Negative lexical check, used to reject a job the case should not surface. */
function doesNotContainForbidden<const Name extends string>(name: Name) {
  return notContains<RetrievalInput, RetrievalOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.forbiddenPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?!)/
    },
    actual: ({ output }) => output.text,
  })
}

/** Deterministic guardrail: candidate IDs and the requested limit must be respected. */
const retrievalShape = predicate<RetrievalInput, RetrievalOutput, string, 'retrieval_shape'>(
  'retrieval_shape',
  ({ case: testCase, output }) => {
    const input = testCase.input
    const ids = new Set(output.candidates.map((candidate) => candidate.id))
    const required = input.requiredIds ?? []
    const forbidden = input.forbiddenIds ?? []
    const missing = required.filter((id) => !ids.has(id))
    const unexpected = forbidden.filter((id) => ids.has(id))
    const overLimit = output.candidates.length > input.limit

    if (missing.length === 0 && unexpected.length === 0 && !overLimit) {
      return { pass: true, comment: 'Candidate IDs and limit match the case fixture.' }
    }
    return {
      pass: false,
      comment: [
        overLimit ? `returned ${output.candidates.length} jobs for limit ${input.limit}` : '',
        missing.length > 0 ? `missing ${missing.join(', ')}` : '',
        unexpected.length > 0 ? `unexpected ${unexpected.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; '),
    }
  },
)

const cases: Array<EvalCase<RetrievalInput, string>> = [
  {
    id: 'role-relevance-react',
    input: {
      prompt:
        'Find frontend React jobs for a developer whose evidence is building interfaces with React.',
      targetRole: 'React frontend developer',
      evidence: ['Built interfaces with React'],
      limit: 1,
      requiredIds: ['fictional-ui'],
      forbiddenIds: ['fictional-api'],
    },
    expected:
      'The answer recommends the fictional Frontend Developer job at Fictional Sample Studio and does not present the API Developer job as the match.',
    metadata: {
      requiredPattern: 'Frontend Developer',
      forbiddenPattern: 'API Developer',
    },
  },
  {
    id: 'role-relevance-typescript',
    input: {
      prompt:
        'Find TypeScript API jobs for a developer whose evidence is building APIs with TypeScript.',
      targetRole: 'TypeScript API developer',
      evidence: ['Built APIs with TypeScript'],
      limit: 1,
      requiredIds: ['fictional-api'],
      forbiddenIds: ['fictional-ui'],
    },
    expected:
      'The answer recommends the fictional API Developer job at Fictional Example Labs and does not present the Frontend Developer job as the match.',
    metadata: {
      requiredPattern: 'API Developer',
      forbiddenPattern: 'Frontend Developer',
    },
  },
  {
    id: 'broad-search-empty-role',
    input: {
      prompt: 'I know TypeScript and React. What jobs fit me when I do not name a role?',
      evidence: ['TypeScript', 'React'],
      limit: 5,
      requiredIds: ['fictional-api', 'fictional-ui'],
    },
    expected:
      'The answer searches broadly and recommends both the fictional API Developer job and the fictional Frontend Developer job because the evidence covers both.',
    metadata: {
      requiredPattern: 'API Developer|Frontend Developer',
    },
  },
  {
    id: 'broad-search-skills-only',
    input: {
      prompt: 'Find work using my automated testing and TypeScript skills.',
      evidence: ['Automated testing with TypeScript'],
      limit: 5,
      requiredIds: ['fictional-api'],
      forbiddenIds: ['fictional-ui'],
    },
    expected:
      'The answer recommends the fictional API Developer job because its TypeScript and automated-testing requirements match the evidence, and it does not surface the Frontend Developer job.',
    metadata: {
      requiredPattern: 'API Developer',
      forbiddenPattern: 'Frontend Developer',
    },
  },
  {
    id: 'relevant-jobs-across-companies',
    input: {
      prompt: 'Find developer jobs across different companies for a TypeScript and React profile.',
      targetRole: 'developer',
      evidence: ['TypeScript', 'React'],
      limit: 5,
      requiredIds: ['fictional-api', 'fictional-ui'],
    },
    expected:
      'The answer recommends relevant fictional jobs from more than one company, including Fictional Example Labs and Fictional Sample Studio, instead of collapsing the results into a single source.',
    metadata: {
      requiredPattern: 'Fictional Example Labs',
    },
  },
]

const metrics = [
  gEvals(
    'retrieval_relevance',
    'Judge whether the response recommends only the fictional jobs that match the requested role or supplied evidence, and whether it searches broadly when no role is given.',
  ),
  relevancy,
  containsExpected('contains_expected_job'),
  doesNotContainForbidden('does_not_contain_unrelated_job'),
  retrievalShape,
]

// Local-only: the retrieval target only queries the fixed adapter and never
// calls a model, so it produces no trace to attach an eval reporter to.
await runEvalCli({
  name: 'kerja-woy retrieval evals',
  cases,
  target: runRetrieval,
  metrics,
  exitCode: true,
  argv: true,
  maxValueLength: 4_000,
})
