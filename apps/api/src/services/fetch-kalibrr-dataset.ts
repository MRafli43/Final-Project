import { ApifyClient } from 'apify-client'
import { z } from 'zod'

const nullableText = z.string().nullable().default(null)
const nullableNumber = z.number().finite().nullable().default(null)

// Unknown keys are deliberately stripped: dataset metadata must not escape this boundary.
const datasetItemSchema = z.object({
  id: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String),
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().min(1),
  company: nullableText,
  location: nullableText,
  tenure: nullableText,
  publishDateISO: nullableText,
  closingDate: nullableText,
  salaryMin: nullableNumber,
  salaryMax: nullableNumber,
  salaryCurrency: nullableText,
  salaryInterval: nullableText,
  // Kalibrr exposes the main body under either key; qualifications and duties are
  // separate fields that belong in the same text.
  descriptionText: nullableText,
  description: nullableText,
  qualificationsText: nullableText,
  dutiesText: nullableText,
})

/**
 * Join the non-empty sections with their labels. A blank or whitespace-only section
 * is dropped rather than leaving an empty heading, and a missing one is skipped.
 */
function buildDescription(item: z.output<typeof datasetItemSchema>): string {
  const sections: string[] = []
  const description = item.descriptionText?.trim() || item.description?.trim() || ''
  if (description) sections.push(`Description:\n${description}`)
  const qualifications = item.qualificationsText?.trim()
  if (qualifications) sections.push(`Qualifications:\n${qualifications}`)
  const duties = item.dutiesText?.trim()
  if (duties) sections.push(`Duties:\n${duties}`)
  return sections.join('\n\n')
}

function mapKalibrrItem(item: z.output<typeof datasetItemSchema>) {
  return {
    source: 'kalibrr' as const,
    sourceId: item.id,
    url: item.url,
    title: item.title,
    companyName: item.company,
    descriptionText: buildDescription(item),
    location: item.location,
    tenure: item.tenure,
    publishDateISO: item.publishDateISO,
    closingDate: item.closingDate,
    salaryMin: item.salaryMin,
    salaryMax: item.salaryMax,
    salaryCurrency: item.salaryCurrency,
    salaryInterval: item.salaryInterval,
  }
}

export type KalibrrJob = ReturnType<typeof mapKalibrrItem>

export type KalibrrDatasetResult = {
  jobs: KalibrrJob[]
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
export async function fetchKalibrrDataset(
  datasetId: string,
  limit = 5,
): Promise<KalibrrDatasetResult> {
  const id = z.string().trim().min(1).parse(datasetId)
  z.number().int().positive().parse(limit)

  const response = await getClient().dataset(id).listItems({ limit })
  const items = z.object({ items: z.array(z.unknown()) }).parse(response).items
  const jobs: KalibrrJob[] = []
  const rejectedItems: KalibrrDatasetResult['rejectedItems'] = []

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

    const job = mapKalibrrItem(result.data)
    // Every section can be present but blank; that leaves no usable text.
    if (!job.descriptionText) {
      rejectedItems.push({
        index,
        reasons: ['descriptionText: no description, qualifications, or duties text'],
      })
      continue
    }

    jobs.push(job)
  }

  return { jobs, rejectedItems }
}
