import { ApifyClient } from 'apify-client'
import type { JobUpsertInput } from '@kerja-woy/agents'
import { z } from 'zod'

const nullableText = z.string().nullable().default(null)

/**
 * LinkedIn reports the contract type as one label or a list. Normalize to the
 * `string[]` the jobs table stores; an unavailable value becomes an empty array
 * rather than a null, because the column always holds a list.
 */
const contractTypes = z
  .union([z.string(), z.array(z.string())])
  .nullable()
  .default(null)
  .transform((value) => {
    if (value === null) return []
    return (typeof value === 'string' ? [value] : value)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  })

// Unknown keys are deliberately stripped: dataset metadata must not escape this boundary.
const datasetItemSchema = z.object({
  id: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String),
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().min(1),
  companyName: nullableText,
  description: z.string().trim().min(1),
  location: nullableText,
  contractType: contractTypes,
  postedDate: nullableText,
})

function mapLinkedInItem(item: z.output<typeof datasetItemSchema>) {
  return {
    source: 'linkedin' as const,
    sourceId: item.id,
    url: item.url,
    title: item.title,
    companyName: item.companyName,
    // LinkedIn runs no separate advertiser; the poster is the company.
    advertiserName: null,
    descriptionText: item.description,
    location: item.location,
    workTypes: item.contractType,
    // Never inferred from another field; LinkedIn carries neither here.
    workArrangements: [],
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    listedAt: item.postedDate,
    expiresAt: null,
    scrapedAt: null,
  } satisfies JobUpsertInput
}

export type LinkedInJob = ReturnType<typeof mapLinkedInItem>

export type LinkedInDatasetResult = {
  jobs: LinkedInJob[]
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
export async function fetchLinkedInDataset(
  datasetId: string,
  limit = 5,
): Promise<LinkedInDatasetResult> {
  const id = z.string().trim().min(1).parse(datasetId)
  z.number().int().positive().parse(limit)

  const response = await getClient().dataset(id).listItems({ limit })
  const items = z.object({ items: z.array(z.unknown()) }).parse(response).items
  const jobs: LinkedInJob[] = []
  const rejectedItems: LinkedInDatasetResult['rejectedItems'] = []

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

    jobs.push(mapLinkedInItem(result.data))
  }

  return { jobs, rejectedItems }
}
