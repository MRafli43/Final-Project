# 0063: Cap the retrieval query while keeping the full comparison profile

Status: accepted

## Context

The CV endpoint turns up to ten 2000-character chunks into experience
descriptions. The database adapter concatenated every evidence fact into one
semantic-search query and rejected anything above 2000 characters. A full CV
therefore failed during retrieval, before any chat comparison could run. The
embedding model has a smaller input budget than the comparison model, so the two
steps need different views of the same profile.

## Decision

- Lower the database adapter's retrieval-query budget to 1200 characters.
- Build the query in priority order: target role, first experience description,
  additional skills, then remaining evidence. Duplicate values are included
  once, and parts are joined with `. `.
- Truncate at a word boundary. If the character at the budget is inside a word,
  cut back to the previous whitespace. A single word longer than the whole budget
  contributes nothing rather than being cut mid-word.
- Pass `additionalSkills` separately on the adapter request from the
  `structure-profile` pipeline step. The field is optional on `JobDataAdapter`
  so existing direct callers stay valid.
- Never mutate the structured evidence. The comparison step keeps using the
  full `input.evidence` array; only the string passed to `searchJobs` is shorter.
- Attach `queryCharsUsed` and `queryCharsOriginal` as non-enumerable numbers to
  retrieval failures. The CV route walks the existing `cause` chain for those two
  counters only and appends them to the `recommend-run` diagnostic line. Query
  text, CV text, and credentials are never logged.
- Allow `createDatabaseJobDataAdapter` to accept an injected search function as
  its second argument, defaulting to `searchJobs`. This keeps the new test
  offline without changing production behavior.

## Consequences

- Retrieval now always fits a 1200-character query. Lower-priority experience
  facts may not influence candidate selection when the role and first
  description already fill the budget.
- A profile whose only content is one oversized word produces an empty query and
  therefore no candidates; the comparison is not reached.
- `queryCharsOriginal` is the length before truncation, so diagnostics distinguish
  a profile that was already short from one that was cut.
- Counters survive the pipeline's existing safe-error wrappers because they are
  attached to the cause chain. A future wrapper that drops `cause` would also
  drop the counters.
- The comparison prompt is unchanged in size or content, so scoring and response
  shapes are unaffected.

## Notes

Related records: 0061 (CV upload and chunk limits), 0062 (safe route-stage
diagnostics), and 0033 (stage-tagged recommendation failures). The added test
uses a fake database, a fake search function, and an offline completion model; it
makes no embedding, Qdrant, or chat-model call.
