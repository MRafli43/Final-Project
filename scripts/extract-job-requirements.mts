import {
  extractJobRequirements,
  listJobsWithoutRequirements,
  replaceJobRequirements,
  type ExtractedJobRequirement,
  type JobWithoutRequirements,
} from '../packages/agents/src/index.js'
import { getDb } from '../packages/agents/src/db/index.js'
import { extractionFailure, type ExtractionStage } from './lib/extraction-diagnostics.mjs'

type JobOutcome = {
  sourceId: string
  title: string
  modelId?: string
  extractedCount: number
  savedCount: number
  reason?: string
}

/** Batch-level stage, used only when the job list itself cannot be read. */
const batchStage: ExtractionStage = 'load-job'

/**
 * Every quote must be an exact substring of the description the model was given.
 * Reports only the count: quote text would leak job-description content.
 */
function assertQuotesAreExact(
  job: JobWithoutRequirements,
  requirements: readonly ExtractedJobRequirement[],
) {
  const unsupported = requirements.filter(
    (requirement) => !job.descriptionText.includes(requirement.sourceQuote),
  )
  if (unsupported.length > 0) {
    throw new Error(`${unsupported.length} sourceQuote value(s) are not exact quotes`)
  }
}

/** Compact, redacted one-line reason. Never includes quotes, descriptions, or payloads. */
function safeReason(stage: ExtractionStage, error: unknown): string {
  const failure = extractionFailure(stage, error)
  const parts = [`${failure.name} during ${failure.stage}`, failure.message]
  if (failure.issues) {
    parts.push(failure.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '))
  }
  return parts.join(': ')
}

/**
 * Manual batch runner: real model requests and local writes only when explicitly
 * invoked. Jobs that already have requirements are skipped, so reruns are
 * incremental, and no job description is scraped, imported, or edited here.
 */
async function main() {
  const db = getDb()
  // Only jobs with a non-blank description and no saved requirements; a load
  // failure surfaces through the outer handler as `load-job`.
  const pending = listJobsWithoutRequirements(db)

  const outcomes: JobOutcome[] = []
  for (const job of pending) {
    let stage: ExtractionStage = 'extract'
    let modelId: string | undefined
    let extractedCount = 0
    let savedCount = 0
    let reason: string | undefined

    try {
      const result = await extractJobRequirements({ descriptionText: job.descriptionText })
      modelId = result.modelId
      const requirements = result.requirements
      extractedCount = requirements.length

      stage = 'save'
      assertQuotesAreExact(job, requirements)
      if (requirements.length === 0) {
        // Nothing to persist; replacing with an empty set would be a no-op write.
        reason = 'No requirements extracted; nothing saved'
      } else {
        savedCount = replaceJobRequirements(job.id, requirements, { db }).length
      }
    } catch (error) {
      // A single failing job must not stop the batch.
      reason = safeReason(stage, error)
    }

    outcomes.push({
      sourceId: job.sourceId,
      title: job.title,
      ...(modelId === undefined ? {} : { modelId }),
      extractedCount,
      savedCount,
      ...(reason === undefined ? {} : { reason }),
    })
  }

  for (const outcome of outcomes) console.log(JSON.stringify(outcome))

  const skipped = outcomes.filter((outcome) => outcome.reason !== undefined).length
  console.log(
    `Processed ${outcomes.length} job(s): ${outcomes.length - skipped} saved, ${skipped} skipped or failed.`,
  )
}

main().catch((error: unknown) => {
  // Never print the error object: it can embed SQL parameters or provider payloads.
  console.error(JSON.stringify(extractionFailure(batchStage, error), null, 2))
  process.exitCode = 1
})
