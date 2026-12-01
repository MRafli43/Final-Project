# 0020: Store jobs with Drizzle SQLite

Status: accepted

## Context

Normalized dataset jobs need a local persistence schema before implementing
ingestion or a database-backed recommendation adapter.

## Decision

- Use `drizzle-orm` with `better-sqlite3` in the source-only agents package.
  Use `drizzle-kit` and `@types/better-sqlite3` as development dependencies.
  Allow the native driver's install build through pnpm's `allowBuilds` policy.
- Expose a lazy singleton `getDb()` from `src/db/index.ts`. Importing the module
  does not create a database. On first access, create the data directory, open
  SQLite, enable WAL and foreign keys, and return a schema-aware Drizzle client.
- Resolve root `data/kerja-woy.db` relative to `src/db/path.ts`, never the process
  working directory. Runtime and migration configuration share this path.
  Ignore the database and its WAL/SHM files in Git.
- Store all normalized job fields in `jobs`: caller-supplied text primary key,
  required source/sourceId/URL/title/description, and nullable optional fields.
  Enforce unique `(source, sourceId)`. Store work types and arrangements as JSON
  text mapped to `string[]`; missing arrays remain SQL null, not empty arrays.
  Store salaries as real numbers and source date strings unchanged.
- Add UTC ISO text `createdAt` and `updatedAt` with database insertion defaults.
  Drizzle's update hook refreshes `updatedAt` on ORM updates unless overridden;
  direct SQL writers must explicitly update it. No automatic SQL trigger is added.
- Keep versioned generated migrations in `packages/agents/drizzle/`. Root
  `pnpm db:generate` and `pnpm db:migrate` delegate to agents package commands.
  Apply migrations explicitly, not as a side effect of opening the database.
  Normalize the schema glob to forward slashes for Drizzle Kit on Windows.

## Consequences

Local persistence is available without a separate database server. The native
driver requires compatible Node binaries or a native build toolchain. JSON array
types are enforced by TypeScript/ORM usage, not SQLite element validation. Runtime
source validation remains the caller's responsibility. No Apify ingestion,
session memory, or recommendation adapter is implemented by this decision.

## Notes

Related: [0019](0019-read-existing-jobstreet-datasets.md) defines normalized jobs;
[0018](0018-add-job-recommendation-pipeline.md)'s retrieval pipeline remains
unchanged. This adds storage infrastructure only, not database-backed retrieval.
The initial jobs migration was generated and applied locally.
