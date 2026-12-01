import { fetchGlintsDataset } from '../apps/api/src/services/fetch-glints-dataset.js'
import { fetchJobstreetDataset } from '../apps/api/src/services/fetch-jobstreet-dataset.js'
import { fetchKalibrrDataset } from '../apps/api/src/services/fetch-kalibrr-dataset.js'
import { fetchLinkedInDataset } from '../apps/api/src/services/fetch-linkedin-dataset.js'
import { toJobUpsertInput } from '../apps/api/src/services/kalibrr-job.js'
import { upsertJobs, type JobUpsertInput } from '../packages/agents/src/index.js'

// Manual import: real dataset access and local database writes. Never starts an Actor.
// Each dataset is one transaction, so a failure in one source leaves the others intact.
// Re-running is safe: rows match on (source, sourceId) and are updated, not duplicated.
const LIMIT = 50

const DATASETS = [
  { source: 'jobstreet', datasetId: '5LQlGR93FSbiNJMa8' },
  { source: 'glints', datasetId: 'ye0VLKKpW91HTC8qd' },
  { source: 'kalibrr', datasetId: 'aDOUj9Dt8bE1FY3Th' },
  { source: 'linkedin', datasetId: 'duVZcxjtid31C7zmG' },
] as const

type DatasetSource = (typeof DATASETS)[number]['source']

type Rejection = { index: number; reasons: string[] }
type ReadResult = { jobs: JobUpsertInput[]; rejectedItems: Rejection[] }

async function readDataset(source: DatasetSource, datasetId: string): Promise<ReadResult> {
  switch (source) {
    case 'jobstreet':
      return fetchJobstreetDataset(datasetId, LIMIT)
    case 'glints':
      return fetchGlintsDataset(datasetId, LIMIT)
    case 'linkedin':
      return fetchLinkedInDataset(datasetId, LIMIT)
    case 'kalibrr': {
      // Only Kalibrr renames fields on the way in; its mapping is shared with db:import-kalibrr.
      const { jobs, rejectedItems } = await fetchKalibrrDataset(datasetId, LIMIT)
      return { jobs: jobs.map((job) => toJobUpsertInput(job)), rejectedItems }
    }
  }
}

async function main() {
  let inserted = 0
  let updated = 0
  let rejected = 0
  let failures = 0

  for (const { source, datasetId } of DATASETS) {
    try {
      const result = await readDataset(source, datasetId)
      const counts = upsertJobs(result.jobs)
      inserted += counts.inserted
      updated += counts.updated
      rejected += result.rejectedItems.length
      console.log(
        `${source}: inserted=${counts.inserted} updated=${counts.updated} ` +
          `rejected=${result.rejectedItems.length} read=${result.jobs.length + result.rejectedItems.length}`,
      )
    } catch {
      // Dataset and database errors can carry credentials or job payloads; print neither.
      failures += 1
      console.error(`${source}: import failed; check dataset access and database migrations`)
    }
  }

  console.log(`total: inserted=${inserted} updated=${updated} rejected=${rejected}`)
  if (failures > 0) process.exitCode = 1
}

main().catch(() => {
  console.error('Dataset import failed. Check APIFY_API_TOKEN and database migrations.')
  process.exitCode = 1
})
