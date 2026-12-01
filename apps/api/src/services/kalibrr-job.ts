import type { JobUpsertInput } from '@kerja-woy/agents'
import type { KalibrrJob } from './fetch-kalibrr-dataset.js'

/**
 * Kalibrr names pay and dates differently from the jobs table, so the mapping lives
 * at the import boundary: `salaryInterval`, `publishDateISO`, and `closingDate` are
 * renamed, and `tenure` becomes the employment-type list. Fields the source has no
 * concept of are stored as null.
 */
export function toJobUpsertInput(job: KalibrrJob): JobUpsertInput {
  return {
    source: job.source,
    sourceId: job.sourceId,
    url: job.url,
    title: job.title,
    companyName: job.companyName,
    advertiserName: null,
    descriptionText: job.descriptionText,
    location: job.location,
    workTypes: job.tenure ? [job.tenure] : null,
    workArrangements: null,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    // Passed through exactly as provided: currencies are never converted or guessed.
    salaryCurrency: job.salaryCurrency,
    salaryPeriod: job.salaryInterval,
    listedAt: job.publishDateISO,
    expiresAt: job.closingDate,
    scrapedAt: null,
  }
}
