import { fetchGlintsDataset } from '../apps/api/src/services/fetch-glints-dataset.js'
import { upsertJobs } from '../packages/agents/src/index.js'

// Manual import: real dataset access and local database writes. Never starts an Actor.
// Re-running is safe: rows are matched on (source, sourceId), so an existing job is
// updated instead of inserted twice. Requirement extraction is a separate command.
const datasetId = 'yEhW79tlhlyace8N8'

async function main() {
  const { jobs, rejectedItems } = await fetchGlintsDataset(datasetId, 5)
  const counts = upsertJobs(jobs)
  console.log(`Inserted: ${counts.inserted}`)
  console.log(`Updated: ${counts.updated}`)
  console.log(`Rejected: ${rejectedItems.length}`)
}

main().catch(() => {
  // SDK/database errors can contain credentials or job payloads; do not print them.
  console.error(
    'Glints import failed. Check APIFY_API_TOKEN, dataset access, and database migrations.',
  )
  process.exitCode = 1
})
