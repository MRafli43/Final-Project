import { fetchKalibrrDataset } from '../apps/api/src/services/fetch-kalibrr-dataset.js'
import { toJobUpsertInput } from '../apps/api/src/services/kalibrr-job.js'
import { upsertJobs } from '../packages/agents/src/index.js'

// Manual import: real dataset access and local database writes. Never starts an Actor.
// Re-running is safe: rows are matched on (source, sourceId), so an existing job is
// updated instead of inserted twice. Requirement extraction is a separate command.
const datasetId = 'nt3CqoH7qTbBX42ZC'

async function main() {
  const { jobs, rejectedItems } = await fetchKalibrrDataset(datasetId, 5)
  const counts = upsertJobs(jobs.map((job) => toJobUpsertInput(job)))
  console.log(`Inserted: ${counts.inserted}`)
  console.log(`Updated: ${counts.updated}`)
  console.log(`Rejected: ${rejectedItems.length}`)
}

main().catch(() => {
  // SDK/database errors can contain credentials or job payloads; do not print them.
  console.error(
    'Kalibrr import failed. Check APIFY_API_TOKEN, dataset access, and database migrations.',
  )
  process.exitCode = 1
})
