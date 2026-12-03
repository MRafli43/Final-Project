# Documentation

## Structure

```text
docs/
  decision/    Technical and architectural decisions
  product/     Product decisions and notes
  README.md    Documentation index and conventions
```

## Naming

Use `XXXX-meaningful-name.md`, with a four-digit sequential number and a short,
lowercase, hyphen-separated name. Number each directory independently, starting
at `0001`. Keep existing numbers and filenames stable when updating a record.

## Decision records

Capture the context, decision, and consequences of technical or architectural
choices in `decision/`.

Every decision must have exactly one of these statuses:

| Status        | Meaning                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `accepted`    | The decision is currently in effect.                                       |
| `superseeded` | A newer decision replaces it. Link to the replacement record.              |
| `deprecated`  | The decision is no longer recommended or in effect, without a replacement. |

When replacing a decision, keep the original record, mark it `superseeded`, and
link both records. When deprecating one, explain why in its notes.

### Template

```markdown
# XXXX: Meaningful decision title

Status: accepted

## Context

What problem or constraint prompted this decision?

## Decision

What was chosen, and why?

## Consequences

What benefits, tradeoffs, and follow-up work result?

## Notes

Related records, replacement links, or deprecation rationale.
```

### Index

- [0001: Use a pnpm workspace](decision/0001-use-pnpm-workspace.md) — `superseeded`
- [0002: Use Oxlint for linting](decision/0002-use-oxlint-for-linting.md) — `accepted`
- [0003: Use Oxfmt for formatting](decision/0003-use-oxfmt-for-formatting.md) — `accepted`
- [0004: Use Husky for pre-commit checks](decision/0004-use-husky-for-pre-commit-checks.md) — `accepted`
- [0005: Use Playwright for root E2E tests](decision/0005-use-playwright-for-root-e2e-tests.md) — `accepted`
- [0006: Remove the Pullfrog workflow](decision/0006-remove-pullfrog-workflow.md) — `accepted`
- [0007: Add a basic agents package](decision/0007-add-basic-agents-package.md) — `superseeded`
- [0008: Establish the Anvia agent foundation](decision/0008-establish-anvia-agent-foundation.md) — `superseeded`
- [0009: Add scoped read-only tools and Node unit tests](decision/0009-add-scoped-read-only-tools.md) — `superseeded`
- [0010: Add a single agent with a fixed workflow](decision/0010-add-single-agent-fixed-workflow.md) — `superseeded`
- [0011: Add mandatory draft verification and opt-in smoke execution](decision/0011-add-mandatory-draft-verification.md) — `superseeded`
- [0012: Consolidate model setup and configure defaults](decision/0012-consolidate-model-setup-and-defaults.md) — `superseeded`
- [0013: Consolidate Agent setup and add a stream entry point](decision/0013-consolidate-agent-stream-entry-point.md) — `superseeded`
- [0014: Simplify to a source-only agent package](decision/0014-simplify-source-only-agent-package.md) — `superseeded`
- [0015: Add self-hosted Lens infrastructure](decision/0015-add-self-hosted-lens-infrastructure.md) — `accepted`
- [0016: Add public web search through Tavily](decision/0016-add-public-web-search-tool.md) — `superseeded`
- [0017: Remove agent tools and the product prompt](decision/0017-remove-agent-tools-and-product-prompt.md) — `superseeded`
- [0018: Add an evidence-based job recommendation pipeline](decision/0018-add-job-recommendation-pipeline.md) — `superseeded`
- [0019: Read existing JobStreet datasets](decision/0019-read-existing-jobstreet-datasets.md) — `accepted`
- [0020: Store jobs with Drizzle SQLite](decision/0020-store-jobs-with-drizzle-sqlite.md) — `accepted`
- [0021: Persist user-scoped Anvia memory](decision/0021-persist-user-scoped-anvia-memory.md) — `accepted`
- [0022: Add a development demo chat route](decision/0022-add-development-demo-chat-route.md) — `accepted`
- [0023: Import JobStreet jobs with transactional upserts](decision/0023-import-jobstreet-jobs-with-transactional-upserts.md) — `accepted`
- [0024: Persist quoted job requirements](decision/0024-persist-quoted-job-requirements.md) — `accepted`
- [0025: Extract quoted job requirements](decision/0025-extract-quoted-job-requirements.md) — `superseeded`
- [0026: Expose agent and pipeline factories](decision/0026-expose-agent-and-pipeline-factories.md) — `accepted`
- [0027: Add a local Anvia Studio launcher](decision/0027-add-local-anvia-studio-launcher.md) — `superseeded`
- [0028: Add a server-only OpenRouter embedding model](decision/0028-add-openrouter-embedding-model.md) — `accepted`
- [0029: Add a Qdrant job vector store](decision/0029-add-qdrant-job-vector-store.md) — `accepted`
- [0030: Ingest job requirements into the vector store](decision/0030-ingest-job-requirements-into-vector-store.md) — `superseeded`
- [0031: Search jobs by semantic similarity](decision/0031-search-jobs-by-semantic-similarity.md) — `accepted`
- [0032: Add a database-backed job data adapter](decision/0032-add-database-job-data-adapter.md) — `accepted`
- [0033: Report recommendation failures by stage](decision/0033-report-recommendation-failures-by-stage.md) — `accepted`
- [0034: Bound requirement comparison output](decision/0034-bound-requirement-comparison-output.md) — `accepted`
- [0035: Point Studio at SQLite + Qdrant jobs](decision/0035-point-studio-at-sqlite-and-qdrant-jobs.md) — `accepted`
- [0036: Preserve user evidence in tool arguments](decision/0036-preserve-user-evidence-in-tool-arguments.md) — `accepted`
- [0037: Batch-extract requirements for pending jobs](decision/0037-batch-extract-requirements-for-pending-jobs.md) — `accepted`
- [0038: Ingest every job that has saved requirements](decision/0038-ingest-every-job-with-saved-requirements.md) — `accepted`
- [0039: Read existing Glints datasets](decision/0039-read-existing-glints-datasets.md) — `accepted`
- [0040: Import Glints jobs into SQLite](decision/0040-import-glints-jobs-into-sqlite.md) — `accepted`
- [0041: Compare the top three candidates in parallel](decision/0041-compare-top-three-candidates-in-parallel.md) — `superseeded`
- [0042: Label job provenance per job](decision/0042-label-job-provenance-per-job.md) — `accepted`
- [0043: Read existing Kalibrr datasets](decision/0043-read-existing-kalibrr-datasets.md) — `accepted`
- [0044: Import Kalibrr jobs into SQLite](decision/0044-import-kalibrr-jobs-into-sqlite.md) — `accepted`
- [0045: Read existing LinkedIn datasets](decision/0045-read-existing-linkedin-datasets.md) — `accepted`
- [0046: Import LinkedIn jobs into SQLite](decision/0046-import-linkedin-jobs-into-sqlite.md) - `accepted`
- [0047: Backfill datasets with a charge-capped Actor runner](decision/0047-backfill-datasets-with-charge-capped-actor-runs.md) - `accepted`
- [0048: Import a batch of datasets with one command](decision/0048-import-a-batch-of-datasets-with-one-command.md) - `accepted`
- [0049: Read memo23 JobStreet datasets](decision/0049-read-memo23-jobstreet-datasets.md) - `accepted`
- [0050: Import memo23 JobStreet datasets without clearing known values](decision/0050-import-memo23-jobstreet-datasets-without-clearing-known-values.md) - `accepted`
- [0051: Sync jobs daily through one deterministic command](decision/0051-sync-jobs-daily-through-one-command.md) - `accepted`
- [0052: Bound sync spend and requirement-extraction retries](decision/0052-bound-sync-spend-and-extraction-retries.md) - `accepted`
- [0053: Trust the dataset read over sync metadata counts](decision/0053-trust-dataset-reads-over-metadata-counts.md) - `accepted`
- [0054: Fall back across models inside one extraction request budget](decision/0054-fallback-model-chain-with-shared-request-budget.md) - `accepted`
- [0055: Import valid partial items from a failed Actor run](decision/0055-import-valid-partial-items-from-a-failed-run.md) - `accepted`
- [0056: Stop sync starts on an Apify account usage limit](decision/0056-stop-sync-on-apify-usage-limit.md) - `accepted`
- [0057: Evaluate retrieval, matching, grounding, and tool use with standalone Anvia evals](decision/0057-standalone-anvia-quality-evals.md) - `accepted`
- [0058: Send agent traces to Lens with a pinned optional SDK](decision/0058-add-lens-tracing-to-agents.md) - `accepted`
- [0059: Expose read-only jobs over MCP from the API](decision/0059-expose-read-only-jobs-over-mcp.md) - `accepted`
- [0060: Expose job recommendations through an API route](decision/0060-expose-job-recommendations-through-an-api-route.md) - `accepted`
- [0061: Accept CV PDFs through a multipart recommendation endpoint](decision/0061-accept-cv-pdfs-through-a-multipart-endpoint.md) - `accepted`
- [0062: Log safe stage diagnostics for CV recommendations](decision/0062-log-safe-stage-diagnostics-for-cv-recommendations.md) - `accepted`
- [0063: Cap the retrieval query while keeping the full comparison profile](decision/0063-cap-the-retrieval-query-while-keeping-the-full-comparison-profile.md) - `accepted`
- [0064: Derive concise recommendation card sections in the platform client](decision/0064-derive-concise-recommendation-card-sections-in-the-platform-client.md) - `superseeded`
- [0065: Add compact assessment labels and a per-job verdict to recommendation comparisons](decision/0065-add-compact-assessment-labels-and-per-job-verdicts.md) - `accepted`
- [0066: Verify evidence quotes before trusting a requirement match](decision/0066-verify-evidence-quotes-before-trusting-a-match.md) - `accepted`
- [0067: Add one skills-only explanation call per recommendation result set](decision/0067-add-one-skills-only-explanation-call-per-result-set.md) — `superseeded`
- [0068: Compare only classified skill requirements](decision/0068-compare-only-classified-skill-requirements.md) - `accepted`
- [0069: Render compact job cards from explainer fields](decision/0069-render-compact-job-cards-from-explainer-fields.md) - `accepted`
- [0070: Screen candidate field relevance before comparison](decision/0070-screen-candidate-field-relevance-before-comparison.md) - `accepted`
- [0071: Let the comparison model decide the displayed job-fit score](decision/0071-let-the-comparison-model-decide-the-displayed-score.md) - `superseeded`
- [0072: Drop jobs below a minimum displayed score](decision/0072-drop-jobs-below-a-minimum-displayed-score.md) - `accepted`
- [0073: Refine job card order, salary, and the single notice](decision/0073-refine-job-card-order-salary-and-notice.md) - `accepted`
- [0074: Drop non-skill requirements and guard against personality leaks](decision/0074-drop-non-skill-requirements-and-guard-personality-leaks.md) - `accepted`
- [0075: Cap the score and generate the verdict from filtered skill lists](decision/0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md) - `superseeded`
- [0076: Show the score cap reason on the job card](decision/0076-show-the-score-cap-reason-on-the-job-card.md) - `superseeded`
- [0077: Add an opt-in per-job recommendation debug trace](decision/0077-add-an-opt-in-per-job-recommendation-debug-trace.md) - `accepted`
- [0078: Filter junior titles and separate recommendation pool limits](decision/0078-filter-junior-titles-and-separate-recommendation-pool-limits.md) - `superseeded`
- [0079: Classify requirements by clause so only concrete skills are scored](decision/0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md) - `accepted`
- [0080: Hide unverifiable converted salaries and never fabricate a location](decision/0080-hide-unverifiable-converted-salaries-and-never-fabricate-a-location.md) - `accepted`
- [0081: Apply experience-band compatibility to every selected level](decision/0081-apply-experience-band-compatibility-to-every-selected-level.md) - `accepted`
- [0082: Make repeated recommendation runs deterministic where possible](decision/0082-make-repeated-recommendation-runs-deterministic-where-possible.md) - `accepted`
- [0083: Assess each job once and derive the score, lists, and verdict](decision/0083-assess-each-job-once-and-derive-score-lists-and-verdict.md) - `superseeded`
- [0084: Return grouped skill assessments from one full job context](decision/0084-return-grouped-skill-assessments-from-one-job-context.md) - `accepted`
- [0085: Return up to five jobs and use one empty-state message](decision/0085-return-up-to-five-jobs-and-use-one-empty-state-message.md) - `accepted`

## Product records

Capture product choices in `product/`. Each record contains a **Product decision**
section describing the choice and a **Notes** section for supporting context,
constraints, and open questions. Product records do not use the technical
decision status field.

### Template

```markdown
# XXXX: Meaningful product title

## Product decision

What should the product do, for whom, and why?

## Notes

Supporting context, constraints, and open questions.
```

### Index

- [0001: Product scope](product/0001-product-scope.md)
- [0002: Home page recommends jobs from an uploaded CV](product/0002-home-job-recommender.md)
