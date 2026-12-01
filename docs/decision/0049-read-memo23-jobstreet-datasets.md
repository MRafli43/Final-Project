# 0049: Read memo23 JobStreet datasets

Status: accepted

## Context

A second JobStreet Actor (`memo23/jobstreet-scraper`) produces a different record
shape from the SEEK-API reader in `fetch-jobstreet-dataset.ts`: `jobId` instead of
`id`, `company` instead of `company_name`, `description_text` as the only
description field, a single `workType` label, `postedAt_iso` instead of
`listing_date`, and no salary fields at all. It also carries `apiSearchToken` and
`raw`, neither of which may be persisted.

## Decision

- Add `fetchJobstreetMemo23Dataset(datasetId, limit = 5)` in
  `apps/api/src/services/fetch-jobstreet-memo23-dataset.ts`, keeping the existing
  boundary: lazily created `ApifyClient`, one `listItems({ limit })`, per-item
  `safeParse`, rejections collected with `index` and `field: message` reasons.
  The existing JobStreet reader is untouched.
- Map `id` or `jobId` → `sourceId` (preferring `id` when both exist), `company` →
  `companyName`, `description_text` → `descriptionText`, `workType` → `workTypes`,
  `workArrangements` → `workArrangements`, `postedAt_iso` → `listedAt`, and keep
  `url`, `title`, `location`, `scrapedAt`. `advertiserName` and `expiresAt` are
  `null` because the source has no such fields.
- Resolve the identifier from `id` first and `jobId` second, but never fall back to
  `jobId` when `id` is present and malformed: a blank, fractional, or otherwise
  invalid `id` rejects the item, so a wrong `id` can never be silently replaced.
  An item with neither field is rejected.
- Accept a string or a list for both `workType` and `workArrangements`, trim
  entries, drop blanks, and normalize to `string[]` with `[]` when absent. The
  column always holds a list, so an absent value is an empty list rather than
  `null`.
- Store all four salary fields as `null` unconditionally. Any salary-like field in
  the dataset is ignored: deriving a range or currency from an advertisement string
  would fabricate a fact.
- Keep `apiSearchToken` and `raw` out of the schema entirely, so Zod strips them
  and they can never reach the database, a log line, or a return value.
- Reject items with a malformed or absent identifier, a missing `http(s)` URL, a
  blank `title`, or a blank `description_text`. Reasons never include field values,
  and a caller-supplied `sourceId` in the payload is stripped rather than trusted.
- Assert `satisfies JobUpsertInput`, so a later import needs no rename map.
- Add `scripts/test-jobstreet-memo23-dataset.mts` and the root
  `test:jobstreet-memo23` command. It reads dataset `nj2a5PqPp9brATRNa` at
  `limit 5` and prints `sourceId`, `title`, description character count, and the
  accepted/rejected counts. Descriptions, company, and location are never printed.

## Consequences

Two readers now write `source = 'jobstreet'`. That is safe for the unique
`(source, sourceId)` key because both Actors use the SEEK job id, so a listing seen
by both updates rather than duplicates — but the two datasets mixing means a row's
salary may become `null` if the memo23 copy of the same job is imported last and the
upsert writes all columns. Salaries from this source are always unknown, so any
comparison must skip them instead of treating them as zero.

The salary-nulling risk described above is handled by the opt-in
`preserveExistingValues` flag added to `upsertJobs()` and used by the memo23
importer; see [0050](0050-import-memo23-jobstreet-datasets-without-clearing-known-values.md).
Nothing is exported or logged beyond the mapped fields.

## Notes

Covered by `apps/api/tests/fetch-jobstreet-memo23-dataset.test.mts` (14 subtests,
`ApifyClient` mocked): field mapping, null/`[]` fill-in, string-or-list
normalization, that `apiSearchToken` and `raw` never appear in the output, that
salary-like fields are ignored, `id`/`jobId` resolution with `id` winning and no
fallback from a malformed `id`, every rejection path, an empty dataset, and a
malformed envelope. Mutation checked by dropping the description `min(1)` (2
failures), by defaulting `salaryMin` to 0 (3 failures), by preferring `jobId` (3
failures), and by falling back to `jobId` when `id` is malformed (2 failures).
`pnpm typecheck`, standalone strict `tsc` on the script, `oxlint --deny-warnings`,
and `oxfmt --check` pass. No dataset was read, no Actor started, and no database or
model call was made; the smoke runner was not executed.
