import { fetchKalibrrDataset } from '../apps/api/src/services/fetch-kalibrr-dataset.js'

// Manual smoke runner: reads an existing dataset using the API package's dependencies.
// Job descriptions are never printed, only their length.
const datasetId = 'nt3CqoH7qTbBX42ZC'

async function main() {
  const { jobs, rejectedItems } = await fetchKalibrrDataset(datasetId, 5)

  console.log('sourceId | title | descriptionChars | currency')
  for (const job of jobs) {
    console.log(
      `${job.sourceId} | ${job.title} | ${job.descriptionText.length} | ${job.salaryCurrency ?? '-'}`,
    )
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
  console.error('Kalibrr dataset smoke test failed. Check APIFY_API_TOKEN and dataset access.')
  process.exitCode = 1
})
