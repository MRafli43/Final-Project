# 0039: Read existing Glints datasets

Status: accepted

## Context

Jobs currently come from one JobStreet dataset. A second Apify dataset shape
(Glints) is available and uses different field names, so it needs its own
normalization boundary before anything can be imported.

## Decision

- Add `fetchGlintsDataset(datasetId, limit = 5)` in
  `apps/api/src/services/fetch-glints-dataset.ts`, mirroring the JobStreet reader:
  same lazily created `ApifyClient` from `APIFY_API_TOKEN`, same `listItems({ limit })`
  read, same per-item `safeParse` with rejections collected instead of thrown.
- Map a Glints item into the jobs-table shape: `jobId` → `sourceId`, `url`,
  `title`, `company` → `companyName`, `descriptionText`, `location`,
  `employmentType` → `workTypes`, `workArrangement` → `workArrangements`,
  `salaryMin`, `salaryMax`, `salaryCurrency`, `postedAt` → `listedAt`,
  `validThrough` → `expiresAt`, `scrapedAt`. `source` is `'glints'`. Every unset
  field stays `null`, and Glints has no advertiser concept, so `advertiserName` is
  always `null`.
- Name the pay basis `salaryPeriod`, not `salaryType`: the normalized job shape and
  the `salary_period` column already use that name, and `JobUpsertInput` requires
  it. The service asserts its output with `satisfies JobUpsertInput`, so a future
  import into SQLite type-checks without a rename step.
- Accept `employmentType` and `workArrangement` as either one label or a list,
  trim each entry, drop blanks, and use `null` when nothing remains, because the
  table stores `string[]` and rejecting a record over a scalar label would lose
  usable jobs.
- Reject a record unless it has a `jobId`, an `http(s)` `url`, a non-blank `title`,
  and a non-blank `descriptionText`. Rejections are returned as `index` plus safe
  `field: message` reasons from Zod issues, which never include field values.
- Add `scripts/test-glints-dataset.mts` and the root `test:glints-dataset`
  command (`tsx --env-file=.env`). The runner reads dataset `yEhW79tlhlyace8N8`
  with `limit 5` and prints `jobId`, `title`, `descriptionText` character count,
  and the accepted/rejected counts. It never prints a description body, and its
  catch block prints no SDK error text.

## Consequences

Both sources now produce the same normalized job shape, so a later import can
reuse `upsertJobs()` unchanged. Reading a dataset stays read-only: nothing is
imported into SQLite yet. A rejected item is not retried or replaced by an extra
read, so a five-item limit can yield fewer than five jobs. Logging is limited to
counts and character lengths, which is enough to spot a broken mapping without
leaking posting content.

## Notes

Mirrors [0019](0019-read-existing-jobstreet-datasets.md); that record's JobStreet
reader is unchanged. Related: [0023](0023-import-jobstreet-jobs-with-transactional-upserts.md),
[0020](0020-store-jobs-with-drizzle-sqlite.md). No dataset read, Apify call, or
database write was performed while implementing this record; the smoke runner was
not run.
