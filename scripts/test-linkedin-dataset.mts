import { fetchLinkedInDataset } from '../apps/api/src/services/fetch-linkedin-dataset.js'

// Manual smoke runner: reads an existing dataset using the API package's dependencies.
// Descriptions are never printed, only their length; company and recruiter fields
// are never printed at all.
const datasetId = 'FmGfmVKuPnDEt0CTB'

async function main() {
  const { jobs, rejectedItems } = await fetchLinkedInDataset(datasetId, 5)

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
  console.error('LinkedIn dataset smoke test failed. Check APIFY_API_TOKEN and dataset access.')
  process.exitCode = 1
})
