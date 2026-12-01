import { fetchJobstreetDataset } from '../apps/api/src/services/fetch-jobstreet-dataset.js'

// Manual smoke runner: reads an existing dataset using the API package's dependencies.
async function main() {
  const result = await fetchJobstreetDataset('CgUZcFUaLocPyfm4p', 5)
  console.log(JSON.stringify(result, null, 2))
}

main().catch(() => {
  // Avoid printing SDK errors that could contain credentials or request details.
  console.error('JobStreet dataset smoke test failed. Check APIFY_API_TOKEN and dataset access.')
  process.exitCode = 1
})
