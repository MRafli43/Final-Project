import { ApifyClient } from 'apify-client'
import { z } from 'zod'

const nullableText = z.string().nullable().default(null)
const nullableTexts = z.array(z.string()).nullable().default(null)
const nullableNumber = z.number().finite().nullable().default(null)

// Unknown keys are deliberately stripped: dataset metadata must not escape this boundary.
const datasetItemSchema = z.object({
  id: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String),
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().min(1),
  company_name: nullableText,
  advertiser_name: nullableText,
  description_text: z.string().trim().min(1),
  location: nullableText,
  work_types: nullableTexts,
  work_arrangements: nullableTexts,
  salary_min: nullableNumber,
  salary_max: nullableNumber,
  salary_currency: nullableText,
  salary_period: nullableText,
  listing_date: nullableText,
  expires_at: nullableText,
  scraped_at: nullableText,
})

function mapJobstreetItem(item: z.output<typeof datasetItemSchema>) {
  return {
    source: 'jobstreet' as const,
    sourceId: item.id,
    url: item.url,
    title: item.title,
    companyName: item.company_name,
    advertiserName: item.advertiser_name,
    descriptionText: item.description_text,
    location: item.location,
    workTypes: item.work_types,
    workArrangements: item.work_arrangements,
    salaryMin: item.salary_min,
    salaryMax: item.salary_max,
    salaryCurrency: item.salary_currency,
    salaryPeriod: item.salary_period,
    listedAt: item.listing_date,
    expiresAt: item.expires_at,
    scrapedAt: item.scraped_at,
  }
}

export type JobstreetJob = ReturnType<typeof mapJobstreetItem>

export type JobstreetDatasetResult = {
  jobs: JobstreetJob[]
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
export async function fetchJobstreetDataset(
  datasetId: string,
  limit = 5,
): Promise<JobstreetDatasetResult> {
  const id = z.string().trim().min(1).parse(datasetId)
  z.number().int().positive().parse(limit)

  const response = await getClient().dataset(id).listItems({ limit })
  const items = z.object({ items: z.array(z.unknown()) }).parse(response).items
  const jobs: JobstreetJob[] = []
  const rejectedItems: JobstreetDatasetResult['rejectedItems'] = []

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

    jobs.push(mapJobstreetItem(result.data))
  }

  return { jobs, rejectedItems }
}
