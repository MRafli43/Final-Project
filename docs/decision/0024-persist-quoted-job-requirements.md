# 0024: Persist quoted job requirements

Status: accepted

## Context

Jobs need durable requirements with stable identities and supporting evidence
before extraction or database-backed recommendations are connected.

## Decision

- Add `job_requirements` with a text primary key, required job foreign key with
  cascade deletion, requirement text, required/optional importance, exact source
  quote, and UTC ISO creation/update timestamps. Enforce unique `(jobId, text)`
  and a database CHECK on importance in addition to its TypeScript enum.
- Export `getJobRequirements(jobId)` and
  `replaceJobRequirements(jobId, requirements, { allowEmpty?, db? })` from agents.
  The optional existing connection supports isolated tests, as in other helpers.
  Return complete stored rows sorted by ID for deterministic reads.
- Validate nonblank IDs, text and quotes, required/optional importance, and
  duplicate text before writing. In one immediate transaction, require the job
  to exist and each quote to be an exact substring of its current description.
  Do not trim or rewrite quotes. This establishes textual support, not semantic
  entailment of the extracted requirement.
- Replace the complete set atomically. Reject empty input unless
  `allowEmpty: true` is explicitly supplied. A failed write rolls back deletion
  and all inserts. Other jobs' requirements are never touched.
- Derive IDs with SHA-256 over `JSON.stringify([jobId, text])`, preserving exact
  text and unambiguous boundaries. Changing importance or quote retains identity;
  changing requirement text changes identity. Preserve `createdAt` for retained
  identities and refresh `updatedAt` on replacement.
- Apply an additive generated migration, without resetting existing data.

## Consequences

Empty extraction results cannot silently erase known requirements. Exact-text
identity does not deduplicate paraphrases or whitespace variants. Direct SQL
writers must enforce quote support themselves; job description updates can make
previous quotes stale and require explicit re-extraction. No extraction/model
calls, Apify requests, routes, or retrieval integration are added here.

## Notes

Extends [0020](0020-store-jobs-with-drizzle-sqlite.md) and complements
[0023](0023-import-jobstreet-jobs-with-transactional-upserts.md).
Offline tests cover stable IDs, quote rejection, empty guards, rollback, unique
and importance constraints, job isolation, and cascade deletion.
