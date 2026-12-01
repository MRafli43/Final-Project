import { ApifyClient } from 'apify-client'
import type { JobUpsertInput } from '@kerja-woy/agents'
import { z } from 'zod'

const nullableText = z.string().nullable().default(null)

/**
 * `workType` is a single label while `workArrangements` is a list. Accept either
 * shape on both and normalize to the `string[]` the jobs table stores; an
 * unavailable value becomes an empty array rather than a guess.
 */
const stringList = z
  .union([z.string(), z.array(z.string())])
  .nullable()
  .default(null)
  .transform((value) => {
    if (value === null) return []
    return (typeof value === 'string' ? [value] : value)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  })

/**
 * The dataset ID arrives as `id` or `jobId` depending on the export. `id` wins when
 * both exist; an id that is present but malformed still rejects the item, so a bad
 * `id` is never silently replaced by `jobId`.
 */
const itemId = z.union([z.string().trim().min(1), z.number().int().nonnegative()]).transform(String)

// Unknown keys are deliberately stripped. In particular `apiSearchToken` and `raw`
// must never leave this boundary, so they are not part of the schema at all.
const datasetItemSchema = z
  .object({
    id: z.unknown().optional(),
    jobId: z.unknown().optional(),
    url: z.url({ protocol: /^https?$/ }),
    title: z.string().trim().min(1),
    company: nullableText,
    description_text: z.string().trim().min(1),
    location: nullableText,
    workType: stringList,
    workArrangements: stringList,
    postedAt_iso: nullableText,
    scrapedAt: nullableText,
  })
  .transform((item, ctx) => {
    const parsedId = itemId.safeParse(item.id ?? item.jobId)
    if (!parsedId.success) {
      ctx.addIssue({
        code: 'custom',
        path: [item.id === undefined ? 'jobId' : 'id'],
        message: 'Expected a non-empty id or jobId',
      })
      return z.NEVER
    }

    return { ...item, sourceId: parsedId.data }
  })

function mapMemo23Item(item: z.output<typeof datasetItemSchema>) {
  return {
    source: 'jobstreet' as const,
    sourceId: item.sourceId,
    url: item.url,
    title: item.title,
    companyName: item.company,
    // The source has no separate advertiser; company is the only poster field.
    advertiserName: null,
    descriptionText: item.description_text,
    location: item.location,
    workTypes: item.workType,
    workArrangements: item.workArrangements,
    // This dataset exposes no salary fields; never derived from another field.
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    listedAt: item.postedAt_iso,
    expiresAt: null,
    scrapedAt: item.scrapedAt,
  } satisfies JobUpsertInput
}

export type JobstreetMemo23Job = ReturnType<typeof mapMemo23Item>

export type JobstreetMemo23DatasetResult = {
  jobs: JobstreetMemo23Job[]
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
export async function fetchJobstreetMemo23Dataset(
  datasetId: string,
  limit = 5,
): Promise<JobstreetMemo23DatasetResult> {
  const id = z.string().trim().min(1).parse(datasetId)
  z.number().int().positive().parse(limit)

  const response = await getClient().dataset(id).listItems({ limit })
  const items = z.object({ items: z.array(z.unknown()) }).parse(response).items
  const jobs: JobstreetMemo23Job[] = []
  const rejectedItems: JobstreetMemo23DatasetResult['rejectedItems'] = []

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

    jobs.push(mapMemo23Item(result.data))
  }

  return { jobs, rejectedItems }
}
