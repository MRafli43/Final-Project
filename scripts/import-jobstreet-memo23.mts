import { fetchJobstreetMemo23Dataset } from '../apps/api/src/services/fetch-jobstreet-memo23-dataset.js'
import { upsertJobs, type JobUpsertInput } from '../packages/agents/src/index.js'

// Manual import: real dataset access and local database writes. Never starts an Actor.
// This dataset carries no pay fields, so a job that already exists keeps the salary and
// detail values another JobStreet dataset supplied instead of having them nulled.
// Requirement extraction and vector ingestion are separate, later commands.
const datasetId = 'nj2a5PqPp9brATRNa'
const LIMIT = 50

/** The dataset can repeat a listing; keep the first copy so the counts stay meaningful. */
function dedupeBySourceId(jobs: readonly JobUpsertInput[]): JobUpsertInput[] {
  const unique = new Map<string, JobUpsertInput>()
  for (const job of jobs) {
    const key = `${job.source}:${job.sourceId}`
    if (!unique.has(key)) unique.set(key, job)
  }
  return [...unique.values()]
}

async function main() {
  const { jobs, rejectedItems } = await fetchJobstreetMemo23Dataset(datasetId, LIMIT)
  const counts = upsertJobs(dedupeBySourceId(jobs), undefined, { preserveExistingValues: true })
  console.log(`inserted: ${counts.inserted}`)
  console.log(`updated: ${counts.updated}`)
  console.log(`rejected: ${rejectedItems.length}`)
}

main().catch(() => {
  // SDK/database errors can contain credentials or job payloads; do not print them.
  console.error(
    'memo23 JobStreet import failed. Check APIFY_API_TOKEN, dataset access, and database migrations.',
  )
  process.exitCode = 1
})
