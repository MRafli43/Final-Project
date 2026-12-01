import { ApifyClient } from 'apify-client'
import type { JobUpsertInput } from '@kerja-woy/agents'
import { z } from 'zod'

const nullableText = z.string().nullable().default(null)
const nullableNumber = z.number().finite().nullable().default(null)

/**
 * Glints reports work arrangement and employment type as either a single label
 * or a list. Normalize both to the `string[]` the jobs table stores, dropping
 * blank entries and collapsing an empty result to `null`.
 */
const stringList = z
  .union([z.string(), z.array(z.string())])
  .nullable()
  .default(null)
  .transform((value) => {
    if (value === null) return null
    const entries = (typeof value === 'string' ? [value] : value)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
    return entries.length > 0 ? entries : null
  })

// Unknown keys are deliberately stripped: dataset metadata must not escape this boundary.
const datasetItemSchema = z.object({
  jobId: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String),
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().min(1),
  company: nullableText,
  descriptionText: z.string().trim().min(1),
  location: nullableText,
  employmentType: stringList,
  workArrangement: stringList,
  salaryMin: nullableNumber,
  salaryMax: nullableNumber,
  salaryCurrency: nullableText,
  salaryType: nullableText,
  postedAt: nullableText,
  validThrough: nullableText,
  scrapedAt: nullableText,
})

function mapGlintsItem(item: z.output<typeof datasetItemSchema>) {
  // `satisfies` keeps this shape importable by `upsertJobs`; the jobs table names
  // the pay basis `salaryPeriod`, while Glints calls it `salaryType`.
  return {
    source: 'glints' as const,
    sourceId: item.jobId,
    url: item.url,
    title: item.title,
    companyName: item.company,
    // Glints has no separate advertiser concept.
    advertiserName: null,
    descriptionText: item.descriptionText,
    location: item.location,
    workTypes: item.employmentType,
    workArrangements: item.workArrangement,
    salaryMin: item.salaryMin,
    salaryMax: item.salaryMax,
    salaryCurrency: item.salaryCurrency,
    salaryPeriod: item.salaryType,
    listedAt: item.postedAt,
    expiresAt: item.validThrough,
    scrapedAt: item.scrapedAt,
  } satisfies JobUpsertInput
}

export type GlintsJob = ReturnType<typeof mapGlintsItem>

export type GlintsDatasetResult = {
  jobs: GlintsJob[]
  rejectedItems: { index: number; reasons: string[] }[]
}

let client: ApifyClient | undefined

function getClient(): ApifyClient {
  if (!client) {
    // API entry points load the root .env. Importing this service needs no credentials.
    const token = process.env.APIFY_API_TOKEN?.trim()
    if (!token) throw new Error('APIFY_API_TOKEN is required to read an Apify dataset')
    client = new ApifyClient({ token })
  }
  return client
}

/** Read at most `limit` existing items; rejected items are not replaced by extra reads. */
export async function fetchGlintsDataset(
  datasetId: string,
  limit = 5,
): Promise<GlintsDatasetResult> {
  const id = z.string().trim().min(1).parse(datasetId)
  z.number().int().positive().parse(limit)

  const response = await getClient().dataset(id).listItems({ limit })
  const items = z.object({ items: z.array(z.unknown()) }).parse(response).items
  const jobs: GlintsJob[] = []
  const rejectedItems: GlintsDatasetResult['rejectedItems'] = []

  for (const [index, item] of items.entries()) {
    const result = datasetItemSchema.safeParse(item)
    if (!result.success) {
      rejectedItems.push({
        index,
        reasons: result.error.issues.map(
          (issue) => `${issue.path.join('.') || 'item'}: ${issue.message}`,
        ),
      })
      continue
    }

    jobs.push(mapGlintsItem(result.data))
  }

  return { jobs, rejectedItems }
}
