# 0019: Read existing JobStreet datasets

Status: accepted

## Context

The API needs a small, validated JobStreet job sample from an existing Apify
dataset without launching scrapers or exposing dataset metadata.

## Decision

- Add `apify-client` to `apps/api` and expose `fetchJobstreetDataset(datasetId,
  limit = 5)` from `src/services/fetch-jobstreet-dataset.ts`.
- Lazily initialize a shared client using server-only `APIFY_API_TOKEN`. Existing
  API entry points load the root `.env`; importing the service does not require
  credentials or perform network requests.
- Only call `dataset(id).listItems({ limit })`; never start an Actor. The limit is
  a positive integer and bounds items read, not the number of accepted jobs.
- Validate the response envelope and each item's snake_case source fields with
  Zod before mapping to camelCase output. Map `id` to `sourceId`, `listing_date`
  to `listedAt`, and the remaining snake_case names to their camelCase equivalents.
  Accept nonblank string or nonnegative integer IDs, HTTP(S) URLs, and nonblank
  titles and `description_text`. Missing, null, or blank descriptions are rejected,
  never replaced with empty strings. Numeric IDs become strings.
- Return `{ jobs, rejectedItems }`. Rejections include the zero-based item index
  and field-validation reasons, not raw items. Malformed optional fields also
  reject the item; missing or null optional fields stay null. Preserve empty
  arrays and zero salaries. Do not infer salaries, dates, descriptions, or names.
- Allowlist normalized job fields and strip everything else. Dataset access and
  invalid response-envelope failures throw rather than pretending no jobs exist.

## Consequences

Consumers can distinguish invalid records from an empty dataset and receive no
raw metadata. Datasets with nested or differently named fields need an explicit
mapping before they can use this reader. Date strings are preserved as supplied;
this boundary does not infer date formats or time zones. No route, ingestion,
recommendation integration, or Actor execution is introduced. Live dataset access
is available only through an explicitly invoked manual smoke runner.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md). This reader is not yet
connected to the recommendation pipeline. Offline tests mock the SDK boundary.

Manual smoke execution is available through root `pnpm test:jobstreet`, using
`tsx --env-file=.env scripts/test-jobstreet-dataset.mts`. It imports the API service
directly, reusing the API package's existing dependencies, reads up to five items
from dataset `CgUZcFUaLocPyfm4p`, and prints formatted JSON. It requires
`APIFY_API_TOKEN` in the root environment and makes real Apify dataset requests;
it never starts an Actor and is not part of automated checks. Only run explicitly.
