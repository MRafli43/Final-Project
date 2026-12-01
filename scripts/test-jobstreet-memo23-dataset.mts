import { fetchJobstreetMemo23Dataset } from '../apps/api/src/services/fetch-jobstreet-memo23-dataset.js'

// Manual smoke runner: reads an existing dataset using the API package's dependencies.
// Descriptions are never printed, only their length; company and location fields are
// never printed at all.
const datasetId = 'nj2a5PqPp9brATRNa'

async function main() {
  const { jobs, rejectedItems } = await fetchJobstreetMemo23Dataset(datasetId, 5)

  console.log('sourceId | title | descriptionChars')
  for (const job of jobs) {
    console.log(`${job.sourceId} | ${job.title} | ${job.descriptionText.length}`)
  }

  console.log('')
  console.log(`accepted: ${jobs.length}`)
  console.log(`rejected: ${rejectedItems.length}`)
  for (const item of rejectedItems) {
    console.log(`  item ${item.index}: ${item.reasons.join('; ')}`)
  }
}

main().catch(() => {
  // Avoid printing SDK errors that could contain credentials or request details.
  console.error(
    'memo23 JobStreet dataset smoke test failed. Check APIFY_API_TOKEN and dataset access.',
  )
  process.exitCode = 1
})
