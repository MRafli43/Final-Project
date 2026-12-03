# 0043: Read existing Kalibrr datasets

Status: accepted

## Context

A third Apify dataset shape (Kalibrr) exposes the posting body split across several
fields and names dates and pay differently again. It needs its own normalization
boundary before any import, and Kalibrr has no single description column.

## Decision

- Add `fetchKalibrrDataset(datasetId, limit = 5)` in
  `apps/api/src/services/fetch-kalibrr-dataset.ts`, following the JobStreet and
  Glints readers: lazily created `ApifyClient` from `APIFY_API_TOKEN`, one
  `listItems({ limit })` read, and per-item `safeParse` with rejections collected.
- Map `id` → `sourceId`, `company` → `companyName`, and keep the remaining names as
  given: `url`, `title`, `location`, `tenure`, `publishDateISO`, `closingDate`,
  `salaryMin`, `salaryMax`, `salaryCurrency`, `salaryInterval`. `source` is
  `'kalibrr'`, and unset fields are `null`.
- Compose `descriptionText` from labeled sections instead of taking one field:
  `Description` from `descriptionText` or `description`, then `Qualifications` from
  `qualificationsText`, then `Duties` from `dutiesText`. Sections are trimmed, joined
  with a blank line, and any missing or whitespace-only section contributes no
  heading. `descriptionText` wins over `description`, and a blank `descriptionText`
  falls back rather than shadowing usable text.
- Validate a `sourceId`, an `http(s)` `url`, a non-blank `title`, and a non-empty
  composed `descriptionText`. The last check runs after composition, because a
  record can carry every section key and still produce no text. Rejections are
  `index` plus safe `field: message` reasons that never include field values.
- These keys deliberately differ from the jobs table (`salary_period`, `listed_at`,
  `expires_at`, `work_types` have no counterpart here), so the service does not
  assert `JobUpsertInput` compatibility. A later import needs an explicit rename map
  and a decision about where `tenure` belongs.
- Add `scripts/test-kalibrr-dataset.mts` and the root `test:kalibrr-dataset` command
  (`tsx --env-file=.env`). It reads dataset `nt3CqoH7qTbBX42ZC` at `limit 5` and
  prints `sourceId`, `title`, description character count, `salaryCurrency`, and the
  accepted/rejected counts. Descriptions are never printed, and the catch block
  prints no SDK error text.

## Consequences

Kalibrr jobs reach the rest of the pipeline with one consistent body text, so
requirement extraction sees the qualifications rather than only the marketing copy.
No SQLite import exists yet, so the field-name mismatch is deferred, not resolved.
Nothing records which section a requirement came from. A record with only
qualifications or only duties is accepted with that single section, which is
intentional: those postings still carry usable requirements.

## Notes

Mirrors [0039](0039-read-existing-glints-datasets.md) and
[0019](0019-read-existing-jobstreet-datasets.md); neither reader changes. Covered by
`apps/api/tests/fetch-kalibrr-dataset.test.mts`, which mocks `ApifyClient` and
asserts field mapping, reordering of sections, blank-section dropping, the
`description` fallback, every rejection path, and an empty dataset.
Mutation-checked by removing the fallback and by disabling the empty-description
rejection, each of which fails the suite. No dataset read, Apify call, database
write, or model call was performed; the smoke runner was not executed.
