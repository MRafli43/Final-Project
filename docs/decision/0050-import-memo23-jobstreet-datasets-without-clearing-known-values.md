# 0050: Import memo23 JobStreet datasets without clearing known values

Status: accepted

## Context

The memo23 reader from 0049 describes jobs with fewer fields than the SEEK-API
JobStreet reader: it has no salary at all, and it can leave `company`, `location`,
`workType`, and `workArrangements` empty. Both readers label rows
`source = 'jobstreet'` and both key on the SEEK job id, so the same listing can be
imported twice.

`upsertJobs()` originally wrote every column on update. Importing a memo23 copy
after a SEEK-API copy would therefore write `null` over a salary the other dataset
had supplied — silently turning a known fact into an unknown one, which is exactly
the risk recorded in 0049. The import also has to keep every existing row, so a
delete-and-reinsert path was not acceptable.

## Decision

- Add an opt-in `preserveExistingValues` flag to `upsertJobs()` (third argument,
  default `false`). When set and the row already exists, a field whose incoming
  value is `null` — or an empty array for `work_types`/`work_arrangements` — keeps
  the stored value. Non-empty incoming values still overwrite.
- Default the flag off so every existing importer keeps mirroring its source
  exactly. Only callers that know their source is sparser than the stored data opt
  in.
- Treat `null` and `[]` as "this source cannot supply it", never as "clear it".
  There is no way for a source to express an intentional removal through this flag;
  that would need a separate, explicit path rather than a guess.
- Always overwrite the fields the memo23 reader does supply: `url`, `title`,
  `description_text`, and the `scraped_at`/`listed_at` values it carries. Those are
  present in the record, so keeping a stale copy would ignore the newer data.
- Add `scripts/import-jobstreet-memo23.mts` and the root
  `db:import-jobstreet-memo23` command. It reads dataset `nj2a5PqPp9brATRNa` at
  `limit 50`, deduplicates by `source:sourceId` keeping the first copy, calls
  `upsertJobs()` once in a single transaction with `preserveExistingValues: true`,
  and prints only `inserted`, `updated`, and `rejected` counts.
- Never print descriptions, `apiSearchToken`, `raw`, or any field value. The
  failure path prints one fixed line, because SDK and database errors can carry
  credentials or payloads.
- Do not convert currency. Every salary column comes from the source verbatim or
  is left as stored; nothing is reformatted, rounded, or defaulted.

## Consequences

A memo23 import cannot erase a salary, location, or work-arrangement value that
another JobStreet dataset provided, while still refreshing the description and URL
of a listing that both datasets cover. The trade-off is that this flag makes the
import non-idempotent in a subtle way: a value that was wrong earlier cannot be
corrected to `null` through this path.

Rows inserted by memo23 alone keep `salary_*` as `null` permanently until a richer
source supplies them, so any salary comparison must treat "no salary" as unknown
rather than zero.

The first run against `nj2a5PqPp9brATRNa` inserted 5, updated 0, and rejected 0.
`jobstreet` went from 5 to 10 rows, the other sources were unchanged, duplicate
`(source, source_id)` pairs remained 0, the one pre-existing JobStreet salary was
preserved, and the 253 requirement rows were untouched. Requirement extraction and
Qdrant ingestion were not run.

## Notes

`packages/agents/tests/jobs.test.mts` adds a case that seeds a fully populated row,
re-upserts a sparse copy with the flag, and asserts every unsupplied field keeps its
stored value while `title` still updates; a second assertion in the same test
re-upserts without the flag to prove the default still clears. `pnpm typecheck` and
the package database tests pass, and `oxlint --deny-warnings` / `oxfmt --check`
are clean.
