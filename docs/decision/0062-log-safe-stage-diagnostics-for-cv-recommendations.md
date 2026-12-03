# 0062: Log safe stage diagnostics for CV recommendations

Status: accepted

## Context

A failed `POST /api/cv-recommend` returned a generic `500` without naming where
the handler stopped. The app-level error handler logged the error object, which
could include a stack, while the client still saw only "Internal server error".
Uploads make diagnostics especially sensitive: errors can quote the PDF filename,
extracted CV text, request fields, provider payloads, or credentials. The route
therefore needs stage names without turning logs into a data leak.

## Decision

- Wrap the handler in five explicit stages: `multipart-parse`, `file-validate`,
  `pdf-extract`, `chunk`, and `recommend-run`. Each stage is a small helper that
  returns either a value or a failed outcome; it never rethrows.
- Expected validation results (missing file, wrong MIME type, oversize, invalid
  optional fields) remain ordinary client responses and are not logged as stage
  failures. Exceptions inside a stage are logged once and mapped to that stage's
  existing fixed response.
- Log one line through `console.error` with a fixed prefix and selected fields:
  `[cv-recommend] stage=<stage> error=<name> message=<JSON string>`.
- Read only `name` and `message` from the error. Never log the error object,
  `cause`, stack, headers, request body, response body, or extracted text.
- Sanitize the message before truncating it to 200 characters:
  - remove exact sensitive values supplied by the stage: the uploaded filename,
    target role, extracted text, and chunks;
  - remove values of credential-like environment variables;
  - redact URLs, bearer tokens, API-key shapes, and `*.pdf` tokens;
  - cut everything after header, credential, query, payload, body, filename, CV,
    text, or content labels;
  - cut structured values from the first `{` or `[`, and replace quoted values;
  - keep only the first line, strip control characters, and collapse whitespace.
- Keep every client-facing response fixed and generic. Unexpected
  `file-validate` or `chunk` failures return the same `Internal server error`
  body and `500` status the app-level handler previously produced, but without
  its error-object log.
- Do not change chunking, upload limits, production gating, file checks, or the
  recommend runner call.

## Consequences

- A production failure now names the route stage, the error class, and a bounded
  message, which is enough to tell a parse failure from an extraction failure or
  a runner failure.
- The message is deliberately lossy. Provider details hidden in `cause`, request
  IDs, and response bodies are not logged, so deeper root-cause work still
  requires a controlled reproduction.
- Timeouts and client cancellations also log one `recommend-run` line before
  returning `504` or `408`; they remain expected responses, not server faults.
- Filename and CV-text redaction depends on the stage passing those values in.
  New stages must pass their sensitive values and extend the stage union, or
  their diagnostics may be under-redacted.

## Notes

Related records: 0061 (the CV upload endpoint, limits, and fixed responses), 0033
(recommendation failures tagged by pipeline stage), and 0058 (safe Lens
diagnostics). Record 0063 adds optional `queryCharsUsed` and
`queryCharsOriginal` counters to `recommend-run` retrieval failures. The route
still performs no writes and the diagnostics add no dependency.
