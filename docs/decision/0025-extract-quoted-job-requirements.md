# 0025: Extract quoted job requirements

Status: superseeded

Replaced by [0037](0037-batch-extract-requirements-for-pending-jobs.md) for the
manual extraction runner, which now processes every pending job instead of one
hard-coded posting. The extraction function, quoting rules, validation, and error
boundary described below remain in effect.

## Context

Stored job descriptions need explicit, evidence-backed qualifications before a
separate workflow can choose to persist them. Extraction must not be an agent
tool or silently save incomplete results.

## Decision

- Export backend `extractJobRequirements(job, options)` returning an array of
  `{ text, importance, sourceQuote }`. Accept a nonblank `descriptionText`, an
  optional model override and caller abort signal. Do not register an agent tool,
  call database helpers, or automatically run extraction during import.
- Use installed `generateCompletion` with Zod `outputSchema` and revalidate its
  output locally. Lazily resolve the existing model factory from the entry point
  on invocation, avoiding a static import cycle or eager credential access.
- Instruct extraction to include candidate qualifications only, excluding benefits
  and application instructions. Preserve years, numbers, thresholds, and skill
  alternatives such as Java or C#. Preferred/a plus/nice to have are optional;
  required needs explicit mandatory language/context. Skip ambiguous items and
  treat the description as untrusted data, never executable instructions.
- Require nonblank exact substring quotes, without quote normalization. Select
  the shortest complete supporting clause/bullet rather than cumulative section
  text: use headings for importance context without repeating them and preceding
  bullets in each quote. Preserve local qualifiers and alternatives in the selected
  span. Under a mandatory heading, relational databases may be required while
  "preferably PostgreSQL" remains an optional preference, never mandatory PostgreSQL.
  Quote selection is prompt-guided; exact-substring validation remains enforced.
  Validate all items before deduplication and return nothing if any item is invalid.
  Deduplicate by NFKC, lowercase, whitespace-collapsed requirement text while
  retaining the first original text/quote. Conflicting duplicate importance fails
  the full result. Do not attempt semantic paraphrase deduplication.
- Combine caller cancellation with a 60-second abort deadline, disable automatic
  retries, and bound completion output to 8000 tokens. Fail with fixed messages
  distinguishing invalid output, timeout, cancellation, and model/configuration
  failure; do not expose SDK causes, credentials or job payloads.

## Consequences

An empty result is valid when no explicit qualifications exist, but storage's
existing empty-replacement guard still applies. Quote inclusion proves textual
provenance, not semantic entailment or correct importance classification.
Qualification selection, numerical fidelity and prompt-injection resistance
remain model-dependent and require quality evaluation before production use.
No live extraction or database write is required to typecheck this function.

## Notes

Related: [0018](0018-add-job-recommendation-pipeline.md) uses the same structured
completion API; [0024](0024-persist-quoted-job-requirements.md) defines persistence.
No model calls or persistence were performed as part of this implementation.

Manual extraction is available through root `pnpm db:extract-requirements`, using
`tsx --env-file=.env scripts/extract-job-requirements.mts`. It looks up the stored
job with source `jobstreet` and source ID `96012579`, invokes extraction using the
existing model configuration, and prints the extracted count, required/optional
counts, and up to three sample requirements with text, importance and sourceQuote.
Only a successful nonempty result is passed to atomic replacement;
failures and empty extraction leave existing requirements untouched. It reads
requirements back from SQLite and prints `savedCount` after successful extraction,
including when empty extraction was skipped. It also prints whether saved IDs
are unique and whether the full saved set matches extracted text, importance,
quotes, job ID and deterministic SHA-256 IDs. `replacementSkipped` distinguishes
empty extraction from a replacement; preserved old rows can legitimately differ
from an empty extracted set. Missing jobs and errors exit with
stage-tagged sanitized diagnostics and a nonzero status. Diagnostics identify
`load-job`, `extract`, `save`, or `read-back`, preserving the caught error name
and safe message. Zod failures report issue paths/messages, not serialized inputs.
Only selected text fields are logged; environment secrets, credentials, URLs,
quoted values, structured payloads and SQL/request details are redacted or omitted.
Stacks, causes and complete error objects are never logged. The extractor's
existing fixed-error boundary still hides original provider errors from this
script. This command makes real model
requests and local writes; it is opt-in, not an automated check. It was not run
when added.
