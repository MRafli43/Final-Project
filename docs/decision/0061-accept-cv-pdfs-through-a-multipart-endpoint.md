# 0061: Accept CV PDFs through a multipart recommendation endpoint

Status: accepted

## Context

The home page accepts structured experience, but a visitor with a CV must retype
it. PDF is the common CV format, and a server-side upload endpoint needs a PDF
text extractor that runs in Node without native binaries. The endpoint also has
to reuse the existing recommendation pipeline rather than duplicate retrieval,
comparison, scoring, or response handling. Uploads are untrusted, so the body
size, file type, extracted text, and error text all need explicit bounds.

## Decision

- Add `unpdf` pinned to `2.2.3`, the current release, as an `apps/api`
  dependency. It ships a serverless PDF.js build with no native binaries and does
  not install its optional `pdfjs-dist` or `@napi-rs/canvas` peers. Before using
  it, verify the installed package exports `extractText`; the route calls
  `extractText(bytes, { mergePages: true })` and reads the returned `text`
  string.
- Add `apps/api/src/routes/cv-recommend.ts` with a factory,
  `createCvRecommendRoute(extractor?, runner?, options?)`. The default extractor
  uses unpdf and the default runner is the existing exported
  `runRecommendJobs`; tests inject both. Mount it at
  `app.route('/api/cv-recommend', cvRecommend)`.
- Accept `multipart/form-data` only through `c.req.parseBody()`. Mount Hono's
  `bodyLimit` middleware at 5 MiB with a fixed `413` response. A malformed
  multipart body returns the same fixed `400` as invalid fields, because parser
  errors can quote part content. Also validate that
  `cv` is a `File`, its MIME type is exactly `application/pdf`, and its size is at
  most 5 MiB, with fixed messages. Optional `targetRole` is a string of at most
  120 characters. Optional `level` must be `junior`, `mid`, or `senior`; it is
  validated but not forwarded because the existing recommendation input has no
  level field.
- Trim the extracted text. Empty or under-200-character text returns `422`
  stating that the PDF has no readable text, that it may be a scanned image, and
  that the caller should upload a text-based PDF. Extraction failures return
  `422` with a separate fixed message.
- Split on blank lines into paragraphs, trim each, and turn them into experience
  descriptions. A paragraph longer than 2000 characters is split at a line or
  word boundary so every chunk stays within the cap. At most 10 chunks are kept;
  anything beyond that is dropped and reported as `truncated: true`.
- Build the existing `RecommendationInput` internally: one experience entry per
  chunk with `responsibilities: []` and `achievements: []`,
  `additionalSkills: []`, and the trimmed target role when present. Call the
  shared runner with the same request-scoped abort timeout and `raceAbort`
  helper used by `/api/recommend`. Timeout, cancellation, and failure map to
  `504`, `408`, and `500` with fixed text.
- Return the tool result under its existing `jobs`, `rejectedJobs`, and `notice`
  keys, adding only `truncated` and `cvChars`. `cvChars` is the trimmed extracted
  character count before the 10-chunk cap. The result is not reshaped.
- Reuse the `/api/recommend` production guard: `NODE_ENV=production` returns
  `403` unless `RECOMMEND_ALLOW_PRODUCTION=true`. The endpoint is still
  unauthenticated and the flag is not authentication.
- Never log or return the CV text, extracted content, filename, parser errors, or
  file bytes. Errors are fixed strings. The route performs no writes to SQLite
  or Qdrant; only the runner's read-only retrieval is used.

## Consequences

- Scanned image-only PDFs are rejected with guidance instead of running OCR.
  OCR would need a separate extractor, runtime, and resource limits.
- `bodyLimit` buffers the upload in memory and unpdf parses the whole document.
  A 5 MiB cap bounds memory, but a document with many pages or a very long text
  layer can still consume CPU before the 10-chunk truncation applies.
- At most 20,000 characters of CV text reach the recommendation pipeline. Short
  paragraphs count individually against the 10-chunk cap because splitting is
  defined on blank lines rather than by packing paragraphs together.
- `cv-recommend.ts` imports the runner exports from `recommend.ts`. Moving the
  runner to a separate module later would remove that route-to-route coupling
  without changing the HTTP behavior.
- The optional `level` field is accepted and validated for forward
  compatibility, but it currently has no effect on recommendations.

## Notes

Related records: 0060 (the JSON recommendation route, runner, timeout, and
production guard), 0032 (database job adapter), 0033 (stage-tagged failures), and
0034 (bounded comparison output). The platform home page consumes this endpoint
and documents the upload experience in product record 0002. Route failures log
safe stage diagnostics under record 0062. The upload tests inject a fake
extractor and a fake runner, so they need no PDF, model, SQLite, or Qdrant access.
