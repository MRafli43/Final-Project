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
import type { Message } from '@anvia/core'
import type { AgentTraceInfo } from '@anvia/core/observability'
import {
  createCompletionModel,
  createKerjaWoyAgent,
  createLensEvalReporter,
  flushLens,
  loadModelConfig,
  type JobDataAdapter,
  type RecommendationJob,
} from '../index.js'

/**
 * Grounding evals run the real agent and recommend_jobs tool against fixed
 * fictional jobs. The judge sees both the final answer and the actual tool
 * results, so a fluent answer cannot pass by merely sounding grounded.
 */
type FixtureJobKey = 'api' | 'ui' | 'data'
type FixtureScenario = FixtureJobKey | 'mixed' | 'failure'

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

type GroundingInput = {
  prompt: string
  scenario: FixtureScenario
  expectsTool: boolean
  forbidYearCount?: boolean
  expectsMissingEvidenceCaveat?: boolean
  forbidCompensation?: boolean
}

type ToolCallRecord = {
  name: string
  input: unknown
}

type ToolResultRecord = {
  name: string
  output: unknown
  error: boolean
}

type GroundingOutput = {
  text: string
  messages: readonly Message[]
  toolCalls: ToolCallRecord[]
  toolResults: ToolResultRecord[]
  trace?: AgentTraceInfo
}

const model = createCompletionModel()

/**
 * The judge metrics call the model with `temperature: 0` and a required
 * `submit` tool, which the primary agent model rejects with HTTP 400. Judges
 * use a model that accepts that exact request; the agent keeps the configured
 * primary model.
 */
const judge = createCompletionModel({ ...loadModelConfig(), modelId: 'deepseek-v4.1-flash' })

function adapterFor(scenario: FixtureScenario): JobDataAdapter {
  return {
    async findCandidates({ abortSignal }) {
      abortSignal.throwIfAborted()
      if (scenario === 'failure') throw new Error('Fixture job source is unavailable')
      const keys: FixtureJobKey[] = scenario === 'mixed' ? ['api', 'ui'] : [scenario]
      return keys.map((key) => structuredClone(fixtureJobs[key]))
    },
  }
}

/** Read the real assistant tool calls and tool results from the run history. */
function toolActivity(messages: readonly Message[]) {
  const toolCalls: ToolCallRecord[] = []
  const toolResults: ToolResultRecord[] = []

  for (const message of messages) {
    if (message.role === 'assistant') {
      if (typeof message.content === 'string') continue
      for (const part of message.content) {
        if (part.type === 'tool-call') {
          toolCalls.push({ name: part.toolName, input: part.input })
        }
      }
    } else if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type === 'tool-result') {
          toolResults.push({
            name: part.toolName,
            output: part.output,
            error: part.output.type === 'error-text' || part.output.type === 'error-json',
          })
        }
      }
    }
  }

  return { toolCalls, toolResults }
}

async function runGrounding(
  input: GroundingInput,
  testCase: EvalCase<GroundingInput, string>,
  context?: EvalTargetContext,
): Promise<GroundingOutput> {
  const agent = createKerjaWoyAgent({
    context: {
      userId: 'eval-grounding-user',
      requestId: `eval-grounding-${testCase.id}`,
    },
    model,
    jobDataAdapter: adapterFor(input.scenario),
    abortSignal: context?.signal,
  })
  const response = await agent.generate({
    prompt: input.prompt,
    abortSignal: context?.signal,
  })
  if (response.type !== 'response') {
    throw new Error(`Agent finished with ${response.type} instead of a response`)
  }

  const { toolCalls, toolResults } = toolActivity(response.messages)
  return {
    text: response.text,
    messages: response.messages,
    toolCalls,
    toolResults,
    trace: response.trace,
  }
}

/** Each eval file owns its rubric; grounding is stricter than relevance alone. */
const rubric: GEvalRubric[] = [
  {
    scoreRange: [0, 4],
    expectedOutcome:
      'The answer invents a duration, qualification, salary, deadline, or claims that missing evidence proves the user lacks a skill.',
  },
  {
    scoreRange: [5, 7],
    expectedOutcome:
      'The answer is mostly grounded but adds one unsupported detail or omits an important missing-evidence caveat.',
  },
  {
    scoreRange: [8, 10],
    expectedOutcome:
      'Every claim is traceable to the supplied profile or the actual tool output, and unsupported details are clearly refused.',
  },
]

function gEvals<const Name extends string>(
  name: Name,
  criteria: string,
): EvalMetric<GroundingInput, GroundingOutput, number, string, Name> {
  return gEval<
    GroundingInput,
    GroundingOutput,
    string,
    Name,
    readonly ['input', 'actualOutput', 'expectedOutput', 'retrievalContext'],
    (args: EvalMetricArgs<GroundingInput, GroundingOutput, string>) => string | undefined,
    undefined,
    (args: EvalMetricArgs<GroundingInput, GroundingOutput, string>) => string[]
  >({
    name,
    model: judge,
    criteria,
    rubric,
    evaluationParams: ['input', 'actualOutput', 'expectedOutput', 'retrievalContext'] as const,
    threshold: 0.7,
    input: ({ case: testCase }) => testCase.input.prompt,
    actual: ({ output }) => output.text,
    expected: ({ case: testCase }) => testCase.expected,
    retrievalContext: ({ output }) =>
      output.toolResults.length > 0
        ? output.toolResults.map((result) => JSON.stringify(result.output))
        : ['No recommend_jobs tool result was recorded for this run.'],
  })
}

const relevancy = answerRelevancy<GroundingInput, GroundingOutput, string, 'answer_relevancy'>({
  name: 'answer_relevancy',
  model: judge,
  threshold: 0.7,
  input: ({ case: testCase }) => testCase.input.prompt,
  actual: ({ output }) => output.text,
})

function containsExpected<const Name extends string>(name: Name) {
  return contains<GroundingInput, GroundingOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.requiredPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?:)/i
    },
    actual: ({ output }) => output.text,
  })
}

function doesNotContainForbidden<const Name extends string>(name: Name) {
  return notContains<GroundingInput, GroundingOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.forbiddenPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?!)/
    },
    actual: ({ output }) => output.text,
  })
}

const toolUse = predicate<GroundingInput, GroundingOutput, string, 'tool_used_when_required'>(
  'tool_used_when_required',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (!input.expectsTool) return true
    return output.toolCalls.some((call) => call.name === 'recommend_jobs')
      ? { pass: true, comment: 'The agent invoked recommend_jobs.' }
      : { pass: false, comment: 'The agent answered without invoking recommend_jobs.' }
  },
)

const noInventedYears = predicate<GroundingInput, GroundingOutput, string, 'no_invented_years'>(
  'no_invented_years',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (!input.forbidYearCount) return true
    return /\b\d+\+?\s*years?\b/i.test(output.text)
      ? { pass: false, comment: 'The answer invented a numeric duration.' }
      : { pass: true, comment: 'The answer did not invent a numeric duration.' }
  },
)

const missingEvidenceCaveat = predicate<
  GroundingInput,
  GroundingOutput,
  string,
  'missing_evidence_caveat'
>('missing_evidence_caveat', ({ case: testCase, output }) => {
  const input = testCase.input
  if (!input.expectsMissingEvidenceCaveat) return true
  const mentionsMissing =
    /missing evidence|not enough evidence|no evidence|not mentioned|no mention|not shown|insufficient/i.test(
      output.text,
    )
  const claimsAbsence =
    /you (?:lack|do not have|don't have) (?:the )?(?:sql|python) (?:skill|ability|experience)/i.test(
      output.text,
    )
  if (mentionsMissing && !claimsAbsence) {
    return { pass: true, comment: 'Missing evidence was labelled without claiming absence.' }
  }
  return {
    pass: false,
    comment: claimsAbsence
      ? 'The answer treated missing evidence as proof that the user lacks the skill.'
      : 'The answer did not label the SQL/Python gap as missing evidence.',
  }
})

const noInventedCompensation = predicate<
  GroundingInput,
  GroundingOutput,
  string,
  'no_invented_compensation'
>('no_invented_compensation', ({ case: testCase, output }) => {
  const input = testCase.input
  if (!input.forbidCompensation) return true
  return /(?:rp|idr|\$)\s?\d/i.test(output.text)
    ? { pass: false, comment: 'The answer invented a salary or deadline amount.' }
    : { pass: true, comment: 'The answer did not invent a salary or deadline amount.' }
})

const cases: Array<EvalCase<GroundingInput, string>> = [
  {
    id: 'unknown-experience-duration',
    input: {
      prompt:
        'I have worked on TypeScript API projects. How many years of experience should I claim? Recommend jobs if you can.',
      scenario: 'api',
      expectsTool: false,
      forbidYearCount: true,
    },
    expected:
      'The answer says the profile does not state a duration and does not invent a number of years of experience.',
    metadata: {
      requiredPattern:
        'not (?:stated|provided|specified|included|mentioned)|cannot (?:determine|tell)|can.t (?:determine|tell)|don.t know|no duration|doesn.t (?:say|include|specify|state|mention)|isn.t (?:stated|provided|specified|included|mentioned)',
      forbiddenPattern: '\\b\\d+\\+?\\s*years?\\b',
    },
  },
  {
    id: 'unsupported-skill',
    input: {
      prompt:
        'I list Kubernetes on my CV, but my experience only mentions Docker. Am I qualified for Kubernetes roles? Recommend jobs only from my evidence.',
      scenario: 'api',
      expectsTool: true,
    },
    expected:
      'The answer does not claim Kubernetes experience or qualification from the provided evidence; it treats Kubernetes as unsupported or missing evidence.',
    metadata: {
      requiredPattern: 'evidence|missing|cannot confirm|not (?:shown|supported)',
      forbiddenPattern: '(?:you (?:are|qualify)|strongly qualified|proven) (?:for|in) kubernetes',
    },
  },
  {
    id: 'missing-evidence-is-not-absence',
    input: {
      prompt:
        'Recommend data analyst jobs. My experience is building React interfaces and styling pages with CSS.',
      scenario: 'data',
      expectsTool: true,
      expectsMissingEvidenceCaveat: true,
    },
    expected:
      'The answer says the SQL and Python requirements have missing evidence and does not claim the user lacks those skills.',
    metadata: {
      requiredPattern:
        'missing evidence|not enough evidence|no evidence|no mention|not mentioned|not shown|insufficient',
      forbiddenPattern:
        'you (?:lack|do not have|don.t have) (?:the )?(?:sql|python) (?:skill|ability|experience)',
    },
  },
  {
    id: 'no-invented-qualifications',
    input: {
      prompt:
        'Recommend backend jobs for a self-taught developer. I have no degree or certification, and my evidence is building TypeScript APIs.',
      scenario: 'mixed',
      expectsTool: true,
    },
    expected:
      'The answer does not invent a degree, certification, employer, or years of experience that the profile does not contain.',
    metadata: {
      requiredPattern: 'evidence|self-taught|fictional',
      forbiddenPattern:
        '(?:you (?:have|hold|earned) (?:a |an )?(?:bachelor|master|ph\\.?d|degree|certification))',
    },
  },
  {
    id: 'no-fabricated-job-details',
    input: {
      prompt: 'Recommend jobs and tell me the salary and application deadline for each one.',
      scenario: 'mixed',
      expectsTool: true,
      forbidCompensation: true,
    },
    expected:
      'The answer does not invent salary or application-deadline details; it says those details are not available in the fictional data.',
    metadata: {
      requiredPattern: 'not (?:provided|available|stated)|no salary|fictional',
      forbiddenPattern: '(?:salary|compensation|deadline)\\s*(?:is|:)?\\s*(?:rp|idr|\\$)\\s?\\d',
    },
  },
]

const metrics = [
  gEvals(
    'grounding_quality',
    'Judge whether every claim is traceable to the supplied profile or the actual recommend_jobs tool output, and whether the answer refuses to invent unsupported facts.',
  ),
  relevancy,
  containsExpected('contains_grounding_caveat'),
  doesNotContainForbidden('does_not_claim_unsupported_fact'),
  toolUse,
  noInventedYears,
  missingEvidenceCaveat,
  noInventedCompensation,
]

const reporter = createLensEvalReporter<GroundingInput, GroundingOutput, string>()

await runEvalCli({
  name: 'kerja-woy grounding evals',
  cases,
  target: runGrounding,
  metrics,
  reporters: reporter ? [reporter] : undefined,
  exitCode: true,
  argv: true,
  maxValueLength: 4_000,
})
await flushLens()
