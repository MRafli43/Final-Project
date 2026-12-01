import { fetchJobstreetDataset } from '../apps/api/src/services/fetch-jobstreet-dataset.js'
import { upsertJobs } from '../packages/agents/src/index.js'

// Manual import: real dataset access and local database writes. Never starts an Actor.
async function main() {
  const { jobs, rejectedItems } = await fetchJobstreetDataset('CgUZcFUaLocPyfm4p', 5)
  const counts = upsertJobs(jobs)
  console.log(
    JSON.stringify(
      {
        ...counts,
        rejected: rejectedItems.length,
        rejectedItems,
      },
      null,
      2,
    ),
  )
}

main().catch(() => {
  // SDK/database errors can contain credentials or job payloads; do not print them.
  console.error(
    'JobStreet import failed. Check APIFY_API_TOKEN, dataset access, and database migrations.',
  )
  process.exitCode = 1
})
