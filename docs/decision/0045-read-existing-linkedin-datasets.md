# 0045: Read existing LinkedIn datasets

Status: accepted

## Context

A fourth Apify dataset shape (LinkedIn) needs the same read-only boundary as the
other sources. Its field names already line up with the jobs table for the fields it
provides, but it also carries recruiter and salary-adjacent data that must not be
turned into columns it does not actually have.

## Decision

- Add `fetchLinkedInDataset(datasetId, limit = 5)` in
  `apps/api/src/services/fetch-linkedin-dataset.ts`, following the existing readers:
  lazily created `ApifyClient` from `APIFY_API_TOKEN`, one `listItems({ limit })`
  read, per-item `safeParse`, and rejections collected rather than thrown.
- Map `id` → `sourceId`, `description` → `descriptionText`, `contractType` →
  `workTypes`, `postedDate` → `listedAt`, keep `url`, `title`, `companyName`, and
  `location`, and set `source` to `'linkedin'`.
- Normalize `contractType` to a `string[]`: a single label or a list is accepted,
  entries are trimmed, blanks dropped, and an unavailable value becomes `[]`. Lists
  use empty arrays rather than `null`, because the column always holds a list.
- Store everything LinkedIn does not provide as `null` or `[]`: `advertiserName`,
  `workArrangements`, `expiresAt`, `scrapedAt`, and all four salary fields. Never
  derive salary from a salary-like text field and never derive work arrangement from
  a workplace-type or remote flag; presenting a guess as a job attribute would be a
  fabricated fact.
- Validate a stable `id`, an `http(s)` `url`, a non-blank `title`, and a non-blank
  `description`. Rejections carry `index` plus safe `field: message` reasons that
  never include field values.
- Assert `satisfies JobUpsertInput`, because this mapping already matches the table,
  so a later import needs no rename map and the assertion keeps it that way.
- Add `scripts/test-linkedin-dataset.mts` and the root `test:linkedin-dataset`
  command (`tsx --env-file=.env`). It reads dataset `FmGfmVKuPnDEt0CTB` at `limit 5`
  and prints `sourceId`, `title`, description character count, and the
  accepted/rejected counts. Descriptions are never printed, and company and
  recruiter fields are not printed at all.

## Consequences

LinkedIn jobs reach the rest of the pipeline with real salary fields unset rather
than guessed, so a later comparison must treat "no salary" as unknown instead of
zero. `workTypes` is `[]` while the other readers emit `null` for an absent list, so
downstream code must treat both as "none". Nothing records which recruiter or
poster the listing came from, since that data is intentionally dropped. No SQLite
import exists yet.

## Notes

Mirrors [0039](0039-read-existing-glints-datasets.md) and
[0043](0043-read-existing-kalibrr-datasets.md); no existing reader changes. Covered
by `apps/api/tests/fetch-linkedin-dataset.test.mts`, which mocks `ApifyClient` and
asserts field mapping, contract-type normalization, null/`[]` fill-in, that
salary-like and remote-like fields are ignored, every rejection path, and an empty
dataset. Mutation-checked by returning `null` instead of `[]` and by defaulting
`salaryMin` to `0`, each of which fails the suite. No dataset read, Apify call,
database write, or model call was performed; the smoke runner was not executed.
