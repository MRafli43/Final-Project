import {
  LensTracingError,
  type LensStage,
  closeLens,
  createLensTracing,
  flushLens,
  reportLensFailure,
  requiredLensEnvPresent,
} from '../packages/agents/src/tracing.js'
import {
  createCompletionModel,
  createFictionalJobDataAdapter,
  createKerjaWoyAgent,
  createRecommendJobsPipeline,
} from '../packages/agents/src/index.js'

// Manual smoke runner: one small fictional agent request and one fictional
// recommend_jobs pipeline call. It prints trace metadata and safe stage
// diagnostics only; prompts, outputs, and credentials are never echoed.
const userId = 'fictional-lens-trace-user'
const sessionId = 'fictional-lens-trace-session'

async function runStage<T>(stage: LensStage, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    // Lens stages already report and wrap their own failures.
    if (error instanceof LensTracingError) throw error
    throw reportLensFailure(stage, error)
  }
}

async function runTraceSmoke() {
  const tracing = createLensTracing()
  if (!tracing.lens.enabled) {
    console.log(
      `Lens tracing is disabled. requiredEnvPresent=${requiredLensEnvPresent()}. Set ANVIA_LENS_BASE_URL, ANVIA_LENS_PUBLIC_KEY, ANVIA_LENS_SECRET_KEY, and ANVIA_LENS_SERVICE_NAME to send a trace.`,
    )
    return
  }

  const model = await runStage('model-call', () => createCompletionModel())
  const agent = await runStage('model-call', () =>
    createKerjaWoyAgent({
      context: { userId, requestId: 'fictional-lens-trace' },
      model,
      jobDataAdapter: createFictionalJobDataAdapter(),
    }),
  )
  const pipeline = await runStage('model-call', () =>
    createRecommendJobsPipeline({
      userId,
      jobs: createFictionalJobDataAdapter(),
      model: () => model,
    }),
  )

  const agentOutcome = await runStage('model-call', () =>
    agent.generate({
      prompt: 'Recommend fictional jobs for a fictional TypeScript API developer.',
      trace: {
        name: 'kerja-woy-lens-agent-smoke',
        userId,
        sessionId,
      },
    }),
  )

  const pipelineOutcome = await runStage('model-call', () =>
    pipeline.run({
      input: {
        targetRole: 'API Developer',
        experience: [
          {
            description: 'Built a fictional API project for a fictional employer.',
            responsibilities: ['Built REST endpoints with TypeScript.'],
            achievements: [],
          },
        ],
        additionalSkills: ['TypeScript'],
      },
      trace: {
        name: 'kerja-woy-lens-pipeline-smoke',
        userId,
        sessionId,
      },
    }),
  )

  console.log(`traceId.agent: ${agentOutcome.trace?.traceId ?? 'none'}`)
  console.log(`traceId.pipeline: ${pipelineOutcome.trace?.traceId ?? 'none'}`)
  console.log(`flush: ${(await flushLens()) ? 'completed' : 'skipped'}`)
}

async function closeAfterFailure(): Promise<void> {
  try {
    await closeLens()
  } catch {
    // closeLens already reported the close stage; keep the primary failure.
  }
}

async function main() {
  try {
    await runTraceSmoke()
  } catch (error) {
    await closeAfterFailure()
    throw error
  }
  await closeLens()
  console.log('Lens client closed.')
}

main().catch((error: unknown) => {
  // Staged failures already printed exactly once. This is a last-resort net for
  // an unexpected error, and it still avoids printing raw details.
  if (!(error instanceof LensTracingError)) reportLensFailure('model-call', error)
  process.exitCode = 1
})
