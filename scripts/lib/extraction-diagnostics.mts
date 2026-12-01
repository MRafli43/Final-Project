export type ExtractionStage = 'load-job' | 'extract' | 'save' | 'read-back'

/** Log selected text only, never error objects, causes, stacks, or request/response data. */
export function safeDiagnosticText(value: string): string {
  let text = value
  for (const [key, secret] of Object.entries(process.env)) {
    if (secret && /key|token|secret|password|credential|authorization|database_url/i.test(key)) {
      text = text.split(secret).join('[redacted]')
    }
  }
  return (
    text
      // SQL errors can embed parameters; provider errors can embed entire payloads.
      .replace(
        /(?:\b(?:headers?|authorization|credentials?|api[_ -]?key|token|password|params?|parameters?|payload|request body|response body|failed query|query)\s*[:=])[\s\S]*/iu,
        '[sensitive details omitted]',
      )
      .replace(/\b(?:https?|postgres(?:ql)?|mysql|sqlite):\/\/\S+/giu, '[URL omitted]')
      .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
      .replace(/\b(?:sk-|apify_api_)[A-Za-z0-9_-]+/gu, '[redacted]')
      .replace(/[[{][\s\S]*/u, '[structured details omitted]')
      .replace(/"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`/gu, '[quoted value omitted]')
      .split(/[\r\n]/u)[0]!
      // Strip terminal control characters intentionally before logging.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/gu, ' ')
      .slice(0, 400)
  )
}

export function extractionFailure(stage: ExtractionStage, error: unknown) {
  const name = error instanceof Error ? safeDiagnosticText(error.name) : 'UnknownError'
  const candidate = error as { issues?: unknown }
  const issues =
    name === 'ZodError' && Array.isArray(candidate?.issues)
      ? candidate.issues.map((issue: { path?: unknown; message?: unknown }) => ({
          path: Array.isArray(issue.path)
            ? issue.path
                .map((part: unknown) =>
                  typeof part === 'number' ? part : safeDiagnosticText(String(part)),
                )
                .join('.')
            : '(unknown)',
          message:
            typeof issue.message === 'string'
              ? safeDiagnosticText(issue.message)
              : 'Validation failed',
        }))
      : undefined
  return {
    stage,
    name,
    // Zod's Error.message serializes issues and may include input; report selected issue fields instead.
    message: issues
      ? 'Validation failed; see issues'
      : error instanceof Error
        ? safeDiagnosticText(error.message)
        : 'A non-Error value was thrown; value omitted',
    ...(issues ? { issues } : {}),
  }
}
