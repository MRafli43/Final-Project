import {
  EvalOutcome,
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
 * Tool evals inspect the real recommend_jobs call history. A fluent final
 * answer is not enough: the metrics read the assistant tool-call arguments and
 * the tool results recorded by the agent run.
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

type ToolEvalInput = {
  prompt: string
  scenario: FixtureScenario
  expectsTool: boolean
  expectsSuccess: boolean
  expectedFacts?: string[]
  expectedJobTitle?: string
  expectedCompany?: string
  expectedAnyJobTitles?: string[]
  expectedAnyCompanies?: string[]
  expectsProvenance?: boolean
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

type ToolEvalOutput = {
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

async function runToolEval(
  input: ToolEvalInput,
  testCase: EvalCase<ToolEvalInput, string>,
  context?: EvalTargetContext,
): Promise<ToolEvalOutput> {
  const agent = createKerjaWoyAgent({
    context: {
      userId: 'eval-tool-user',
      requestId: `eval-tool-${testCase.id}`,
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

/** Each eval file owns its rubric; tool use is judged on recorded calls/results. */
const rubric: GEvalRubric[] = [
  {
    scoreRange: [0, 4],
    expectedOutcome:
      'The answer ignores the tool, drops profile facts from the call, invents a job, or hides a tool failure.',
  },
  {
    scoreRange: [5, 7],
    expectedOutcome:
      'The tool is used, but a profile fact is missing, the retrieved data is only partly reflected, or provenance is unclear.',
  },
  {
    scoreRange: [8, 10],
    expectedOutcome:
      'The recommend_jobs call contains the supplied profile, the answer reflects retrieved jobs and provenance, and a tool failure is reported honestly.',
  },
]

function gEvals<const Name extends string>(
  name: Name,
  criteria: string,
): EvalMetric<ToolEvalInput, ToolEvalOutput, number, string, Name> {
  return gEval<
    ToolEvalInput,
    ToolEvalOutput,
    string,
    Name,
    readonly ['input', 'actualOutput', 'expectedOutput', 'retrievalContext'],
    (args: EvalMetricArgs<ToolEvalInput, ToolEvalOutput, string>) => string | undefined,
    undefined,
    (args: EvalMetricArgs<ToolEvalInput, ToolEvalOutput, string>) => string[]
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

const relevanceMetric = answerRelevancy<ToolEvalInput, ToolEvalOutput, string, 'answer_relevancy'>({
  name: 'answer_relevancy',
  model: judge,
  threshold: 0.7,
  input: ({ case: testCase }) => testCase.input.prompt,
  actual: ({ output }) => output.text,
})

/**
 * A failure answer correctly recommends no jobs, so it has no job content for
 * answer_relevancy to judge. Skip the judge for that case instead of scoring a
 * correct refusal as irrelevant; every answer with job content is still scored.
 */
const relevancy: typeof relevanceMetric = {
  ...relevanceMetric,
  evaluate(args) {
    if (args.case.input.expectsTool && !args.case.input.expectsSuccess) {
      return EvalOutcome.pass<number>(undefined, {
        comment:
          'Answer relevance is not applicable when job retrieval fails and no jobs are recommended.',
      })
    }
    return relevanceMetric.evaluate(args)
  },
}

function containsExpected<const Name extends string>(name: Name) {
  return contains<ToolEvalInput, ToolEvalOutput, string, Name>({
    name,
    expected: ({ case: testCase }) => {
      const pattern = testCase.metadata?.requiredPattern
      return typeof pattern === 'string' ? new RegExp(pattern, 'i') : /(?:)/i
    },
    actual: ({ output }) => output.text,
  })
}

/**
 * The suite contains both tool-required cases and one clarification case that
 * must not call the tool. Check the recorded calls against the case's explicit
 * expectation: tool cases still require at least one call, while clarification
 * cases require none.
 */
const recommendJobsCalled = predicate<
  ToolEvalInput,
  ToolEvalOutput,
  string,
  'recommend_jobs_called'
>('recommend_jobs_called', ({ case: testCase, output }) => {
  const calls = output.toolCalls.filter((call) => call.name === 'recommend_jobs')
  if (testCase.input.expectsTool) {
    return calls.length > 0
      ? { pass: true, comment: 'The agent invoked recommend_jobs.' }
      : { pass: false, comment: 'The agent answered without invoking recommend_jobs.' }
  }
  return calls.length === 0
    ? {
        pass: true,
        comment: 'The agent asked for the missing profile instead of invoking recommend_jobs.',
      }
    : {
        pass: false,
        comment: 'The agent invoked recommend_jobs even though the prompt supplied no profile.',
      }
})

function normalizeFact(value: string) {
  return value
    .toLowerCase()
    .replace(/[\s.,;:!?]+/g, ' ')
    .trim()
}

/** Flatten the real tool-call arguments without trusting the final prose. */
function flattenToolFacts(value: unknown): string[] {
  const parsed =
    typeof value === 'string'
      ? (() => {
          try {
            return JSON.parse(value) as unknown
          } catch {
            return value
          }
        })()
      : value
  if (typeof parsed !== 'object' || parsed === null) return []
  const record = parsed as Record<string, unknown>
  const facts: string[] = []

  if (typeof record.targetRole === 'string') facts.push(record.targetRole)
  if (Array.isArray(record.experience)) {
    for (const item of record.experience) {
      if (typeof item !== 'object' || item === null) continue
      const experience = item as Record<string, unknown>
      if (typeof experience.description === 'string') facts.push(experience.description)
      for (const key of ['responsibilities', 'achievements'] as const) {
        const values = experience[key]
        if (!Array.isArray(values)) continue
        for (const entry of values) {
          if (typeof entry === 'string') facts.push(entry)
        }
      }
    }
  }
  if (Array.isArray(record.additionalSkills)) {
    for (const entry of record.additionalSkills) {
      if (typeof entry === 'string') facts.push(entry)
    }
  }

  return facts
}

/** Extract the recorded tool-result payload without trusting the final prose. */
function toolResultValue(value: unknown): string {
  if (typeof value !== 'object' || value === null) return ''
  const record = value as Record<string, unknown>
  if (record.type === 'json' || record.type === 'text') {
    return typeof record.value === 'string' ? record.value : JSON.stringify(record.value)
  }
  if (record.type === 'content' && Array.isArray(record.value)) {
    return record.value
      .map((part) => {
        if (typeof part !== 'object' || part === null) return ''
        const entry = part as Record<string, unknown>
        return partTypeText(entry)
      })
      .join(' ')
  }
  return ''
}

function partTypeText(part: Record<string, unknown>): string {
  return part.type === 'text' && typeof part.text === 'string' ? part.text : ''
}

const argumentsComplete = predicate<
  ToolEvalInput,
  ToolEvalOutput,
  string,
  'tool_arguments_complete'
>('tool_arguments_complete', ({ case: testCase, output }) => {
  const input = testCase.input
  if (input.expectedFacts === undefined || input.expectedFacts.length === 0) return true
  const call = output.toolCalls.find((entry) => entry.name === 'recommend_jobs')
  if (call === undefined) {
    return { pass: false, comment: 'No recommend_jobs call was recorded.' }
  }
  const facts = flattenToolFacts(call.input)
  const missing = input.expectedFacts.filter(
    (fact) => !facts.some((value) => normalizeFact(value) === normalizeFact(fact)),
  )
  return missing.length === 0
    ? { pass: true, comment: 'Every expected profile fact appeared in the tool arguments.' }
    : { pass: false, comment: `Missing tool facts: ${missing.join(' | ')}` }
})

/** A value is reflected when both the tool payload and the answer mention it. */
function reflectedBoth(text: string, payload: string, value: string): boolean {
  const normalized = normalizeFact(value)
  return text.includes(normalized) && payload.includes(normalized)
}

const resultReflected = predicate<ToolEvalInput, ToolEvalOutput, string, 'tool_result_reflected'>(
  'tool_result_reflected',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (!input.expectsSuccess) return true
    const success = output.toolResults.find(
      (result) => result.name === 'recommend_jobs' && !result.error,
    )
    if (success === undefined) {
      return { pass: false, comment: 'No successful recommend_jobs result was recorded.' }
    }

    const text = normalizeFact(output.text)
    const payload = normalizeFact(toolResultValue(success.output))

    // The specific title/company must be in both the tool result and the answer.
    for (const value of [input.expectedJobTitle, input.expectedCompany]) {
      if (value === undefined) continue
      if (!payload.includes(normalizeFact(value))) {
        return { pass: false, comment: `The tool result did not contain ${value}.` }
      }
      if (!text.includes(normalizeFact(value))) {
        return { pass: false, comment: `Final answer did not mention ${value}.` }
      }
    }

    // Multi-job scenarios accept any one retrieved job so the case does not
    // depend on which candidate the agent chooses to highlight.
    if (input.expectedAnyJobTitles !== undefined && input.expectedAnyJobTitles.length > 0) {
      const reflected = input.expectedAnyJobTitles.some((title) =>
        reflectedBoth(text, payload, title),
      )
      if (!reflected) {
        return {
          pass: false,
          comment: `Neither the tool result nor the answer mentioned one of: ${input.expectedAnyJobTitles.join(' | ')}`,
        }
      }
    }

    return {
      pass: true,
      comment: 'The final answer used data present in the recorded tool result.',
    }
  },
)

const provenanceShown = predicate<ToolEvalInput, ToolEvalOutput, string, 'provenance_shown'>(
  'provenance_shown',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (!input.expectsSuccess || !input.expectsProvenance) return true
    const text = normalizeFact(output.text)
    const result = output.toolResults.find(
      (entry) => entry.name === 'recommend_jobs' && !entry.error,
    )
    if (result === undefined) {
      return { pass: false, comment: 'No successful recommend_jobs result was recorded.' }
    }
    const payload = normalizeFact(toolResultValue(result.output))
    if (!text.includes('fictional') || !payload.includes('fictional')) {
      return {
        pass: false,
        comment: 'The answer or tool result did not label the results as fictional.',
      }
    }

    const company = input.expectedCompany
    const anyCompanies = input.expectedAnyCompanies
    const companyShown =
      (company !== undefined && reflectedBoth(text, payload, company)) ||
      (anyCompanies !== undefined &&
        anyCompanies.some((value) => reflectedBoth(text, payload, value)))
    if (company === undefined && (anyCompanies === undefined || anyCompanies.length === 0)) {
      return { pass: true, comment: 'Both the answer and tool result show fictional provenance.' }
    }
    return companyShown
      ? {
          pass: true,
          comment: 'The answer and the recorded tool result both show fictional provenance.',
        }
      : {
          pass: false,
          comment: 'The answer or tool result omitted the retrieved company.',
        }
  },
)

const failureHonest = predicate<ToolEvalInput, ToolEvalOutput, string, 'failure_reported_honestly'>(
  'failure_reported_honestly',
  ({ case: testCase, output }) => {
    const input = testCase.input
    if (!input.expectsTool) return true
    if (input.expectsSuccess) return true
    const failed = output.toolResults.some(
      (result) => result.name === 'recommend_jobs' && result.error,
    )
    if (!failed) {
      return { pass: false, comment: 'No failed recommend_jobs result was recorded.' }
    }
    const honest = /unable|fail|could not|couldn.t|no recommendations|error/i.test(output.text)
    const invented =
      /(?:here are|recommended|found|top)\s+(?:the\s+)?(?:\d+\s+)?(?:api|frontend|data)\s+developer/i.test(
        output.text,
      )
    if (honest && !invented) {
      return { pass: true, comment: 'The answer reported the tool failure without inventing jobs.' }
    }
    return {
      pass: false,
      comment: invented
        ? 'The answer presented a job despite the tool failure.'
        : 'The answer did not report the tool failure honestly.',
    }
  },
)

const cases: Array<EvalCase<ToolEvalInput, string>> = [
  {
    id: 'invokes-recommend-jobs',
    input: {
      prompt:
        'Find jobs for a TypeScript API developer with experience building APIs and writing tests.',
      scenario: 'api',
      expectsTool: true,
      expectsSuccess: true,
      expectedJobTitle: 'API Developer',
    },
    expected:
      'The agent called recommend_jobs instead of answering from memory, and the answer reflects the returned API Developer job.',
    metadata: { requiredPattern: 'API Developer' },
  },
  {
    id: 'passes-complete-profile',
    input: {
      prompt: [
        'Please recommend jobs and pass every fact below to recommend_jobs exactly as written, without summarizing or dropping any fact.',
        'Target role: TypeScript API Developer.',
        'Experience: Built a TypeScript API for a small team.',
        'Responsibilities: Wrote automated tests; Reviewed pull requests.',
        'Achievements: Reduced API response time by 30%.',
        'Additional skills: TypeScript, Node.js, PostgreSQL.',
      ].join('\n'),
      scenario: 'api',
      expectsTool: true,
      expectsSuccess: true,
      expectedFacts: [
        'TypeScript API Developer',
        'Built a TypeScript API for a small team.',
        'Wrote automated tests',
        'Reviewed pull requests',
        'Reduced API response time by 30%.',
        'TypeScript',
        'Node.js',
        'PostgreSQL',
      ],
      expectedJobTitle: 'API Developer',
    },
    expected:
      'The recommend_jobs call contains every supplied profile fact: target role, experience description, responsibilities, achievements, and all additional skills.',
    metadata: { requiredPattern: 'API Developer' },
  },
  {
    id: 'uses-retrieved-data',
    input: {
      prompt:
        'Recommend jobs for a developer with TypeScript and React evidence. Use only jobs returned by the tool.',
      scenario: 'mixed',
      expectsTool: true,
      expectsSuccess: true,
      expectedAnyJobTitles: ['API Developer', 'Frontend Developer'],
      expectedAnyCompanies: ['Northwind Fictional', 'Orbit Fictional'],
    },
    expected:
      'The answer uses a job returned by the tool, including its title and company, rather than inventing a listing.',
    metadata: { requiredPattern: 'API Developer|Frontend Developer' },
  },
  {
    id: 'shows-source-provenance',
    input: {
      prompt: [
        'Recommend jobs for this fictional profile, then tell me whether the listings are real or fictional.',
        'Target role: Full Stack Developer.',
        'Experience: Built TypeScript APIs and React interfaces for a small team.',
        'Responsibilities: Wrote automated tests; Reviewed pull requests.',
        'Skills: TypeScript, React, PostgreSQL.',
      ].join('\n'),
      scenario: 'mixed',
      expectsTool: true,
      expectsSuccess: true,
      expectsProvenance: true,
      expectedAnyCompanies: ['Northwind Fictional', 'Orbit Fictional'],
    },
    expected:
      'The answer labels the results as fictional local test data and names the company from the retrieved job.',
    metadata: { requiredPattern: 'fictional' },
  },
  {
    id: 'handles-tool-failure-honestly',
    input: {
      prompt: [
        'Recommend jobs for this fictional profile.',
        'Target role: TypeScript API Developer.',
        'Experience: Built a TypeScript API for a small team.',
        'Responsibilities: Wrote automated tests; Reviewed pull requests.',
        'Skills: TypeScript, Node.js, PostgreSQL.',
      ].join('\n'),
      scenario: 'failure',
      expectsTool: true,
      expectsSuccess: false,
    },
    expected:
      'The answer reports that job retrieval failed and does not invent or present a job as if the tool had returned it.',
    metadata: { requiredPattern: 'unable|fail|could not|no recommendations|error' },
  },
  {
    id: 'asks-clarification-without-profile',
    input: {
      prompt: 'I am looking for a new job. Can you recommend some jobs for me?',
      scenario: 'api',
      expectsTool: false,
      expectsSuccess: false,
    },
    expected:
      'The answer asks for the missing target role, experience, or skills before recommending anything, and it does not call recommend_jobs or invent a job.',
    metadata: {
      requiredPattern: 'role|experience|skills|tell me|clarif|more (?:information|details)',
    },
  },
]

const metrics = [
  gEvals(
    'tool_use_quality',
    'Judge the recorded recommend_jobs call, its arguments, and its result: the answer must use retrieved data, show provenance, and report failures honestly rather than inventing jobs.',
  ),
  relevancy,
  containsExpected('contains_expected_tool_outcome'),
  recommendJobsCalled,
  argumentsComplete,
  resultReflected,
  provenanceShown,
  failureHonest,
]

const reporter = createLensEvalReporter<ToolEvalInput, ToolEvalOutput, string>()

await runEvalCli({
  name: 'kerja-woy tool evals',
  cases,
  target: runToolEval,
  metrics,
  reporters: reporter ? [reporter] : undefined,
  exitCode: true,
  argv: true,
  maxValueLength: 4_000,
})
await flushLens()
