import {
  createCompletionModel,
  createDatabaseJobDataAdapter,
  createRecommendJobsTool,
} from '../packages/agents/src/index.js'
import {
  recommendationFailureChain,
  recommendationFailureStage,
} from './lib/recommendation-diagnostics.mjs'

/**
 * Output shape produced by the recommendation pipeline: requirement assessments
 * plus the display score and its weighted computed score. `score` is the
 * model-decided percentage; `computedScore` is the weighted job-fit percentage
 * retained for debugging and evals. Neither is semantic retrieval similarity.
 */
type Assessment = {
  status: 'match' | 'partial' | 'missing_evidence'
  explanation: string
  suggestedLearning: string
  requirement: { text: string; importance: 'required' | 'optional' }
  evidence: { text: string }[]
}

type RecommendationOutput = {
  notice: string
  jobs: {
    title: string
    company: string
    score: number
    computedScore: number
    scoreFallback: boolean
    assessments: Assessment[]
  }[]
  rejectedJobs: { id: string; reason: string }[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Narrow the untyped tool output so printing cannot hit `undefined`. */
function readOutput(value: unknown): RecommendationOutput {
  if (!isRecord(value)) throw new Error('Unexpected recommendation output')
  const { notice, jobs, rejectedJobs } = value
  if (typeof notice !== 'string' || !Array.isArray(jobs) || !Array.isArray(rejectedJobs)) {
    throw new Error('Unexpected recommendation output')
  }
  return value as RecommendationOutput
}

const profile = {
  targetRole: 'Full Stack Developer',
  experience: [
    {
      description: 'Built a personal full-stack project.',
      responsibilities: [
        'Built REST APIs with Python and FastAPI.',
        'Built interfaces with React and TypeScript.',
        'Used PostgreSQL, Docker, and Git.',
      ],
      achievements: [],
    },
  ],
  additionalSkills: ['Python', 'FastAPI', 'React', 'TypeScript', 'PostgreSQL', 'Docker', 'Git'],
}

// Manual runner: semantic retrieval over SQLite/Qdrant plus real model requests.
async function main() {
  const tool = createRecommendJobsTool({
    userId: 'local-test-user',
    jobs: createDatabaseJobDataAdapter(),
    model: () => createCompletionModel(),
  })
  const result = readOutput(await tool.call(profile))

  console.log(result.notice)
  console.log(`Jobs evaluated: ${result.jobs.length}`)
  for (const job of result.jobs) {
    console.log('')
    console.log(`Job: ${job.title} (${job.company})`)
    // Job-fit score from the existing weighted requirement formula, not similarity.
    console.log(`Job-fit score: ${job.score.toFixed(2)}%`)
    for (const assessment of job.assessments) {
      const importance = assessment.requirement.importance
      console.log(`  - [${assessment.status}] (${importance}) ${assessment.requirement.text}`)
      console.log(`    ${assessment.explanation}`)
      if (assessment.evidence.length > 0) {
        console.log(`    Evidence: ${assessment.evidence.map((item) => item.text).join(' | ')}`)
      }
      if (assessment.suggestedLearning.length > 0) {
        console.log(`    Suggested learning: ${assessment.suggestedLearning}`)
      }
    }
  }
  if (result.rejectedJobs.length > 0) {
    console.log('')
    console.log(`Skipped jobs: ${result.rejectedJobs.length}`)
    for (const rejected of result.rejectedJobs) {
      console.log(`  - ${rejected.id}: ${rejected.reason}`)
    }
  }
}

/**
 * Print only the failing stage and allow-listed error details: name, message,
 * HTTP status, and Zod issue paths/messages. Credentials, headers, vectors, and
 * full request/response payloads are never read.
 */
function printFailure(error: unknown): void {
  const chain = recommendationFailureChain(error)
  console.error('RAG recommendation test failed.')
  console.error(`Failing stage: ${recommendationFailureStage(chain)}`)
  chain.forEach((failure, index) => {
    console.error(index === 0 ? `Error: ${failure.name}` : `Cause ${index}: ${failure.name}`)
    if (failure.stage !== 'unknown') console.error(`  stage: ${failure.stage}`)
    if (failure.message !== undefined) console.error(`  message: ${failure.message}`)
    if (failure.status !== undefined) console.error(`  status: ${failure.status}`)
    for (const issue of failure.issues ?? []) {
      console.error(`  issue ${issue.path}: ${issue.message}`)
    }
  })
  console.error('Check the database, OPENROUTER_API_KEY, QDRANT_*, and model configuration.')
}

main().catch((error: unknown) => {
  printFailure(error)
  process.exitCode = 1
})
