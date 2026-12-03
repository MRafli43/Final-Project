import { bodyLimit } from 'hono/body-limit'
import { Hono } from 'hono'
import { extractText } from 'unpdf'
import {
  raceAbort,
  recommendationTimeoutMs,
  runRecommendJobs,
  type RecommendationInput,
  type RecommendationResult,
  type RecommendationRunner,
} from './recommend.js'

const maxCvBytes = 5 * 1024 * 1024
const minReadableCvChars = 200
const maxCvChunkChars = 2000
const maxCvChunks = 10
const maxTargetRoleChars = 120
const levelValues = ['junior', 'mid', 'senior'] as const
type Level = (typeof levelValues)[number]

function isLevel(value: string): value is Level {
  return (levelValues as readonly string[]).includes(value)
}

const errors = {
  production: 'CV recommendations are unavailable in production',
  missingCv: 'Upload a PDF file in the cv field.',
  notPdf: 'The uploaded file must be a PDF.',
  tooLarge: 'The PDF must be 5 MB or smaller.',
  invalidFields: 'Invalid CV recommendation request.',
  unreadablePdf: 'The PDF could not be read. Upload a text-based PDF instead.',
  noText:
    'The PDF has no readable text. It may be a scanned image; upload a text-based PDF instead.',
  timeout: 'CV recommendation timed out',
  cancelled: 'CV recommendation cancelled',
  failed: 'CV recommendation failed',
  // Matches the app-level handler, so an unexpected stage failure keeps its
  // existing generic 500 body without going through that handler's error log.
  internal: 'Internal server error',
} as const

type CvStage = 'multipart-parse' | 'file-validate' | 'pdf-extract' | 'chunk' | 'recommend-run'

type CvValidation =
  | { cv: File; targetRole: string; level?: Level }
  | { error: string; status: 400 | 413 }

type StageOutcome<T> = { ok: true; value: T } | { ok: false }

/** Read only a name/message; never serialize the error or walk its cause/stack. */
function errorName(error: unknown): string {
  const candidate =
    error instanceof Error
      ? error.name
      : typeof error === 'object' &&
          error !== null &&
          typeof Reflect.get(error, 'name') === 'string'
        ? (Reflect.get(error, 'name') as string)
        : 'Error'
  return candidate.replace(/[^A-Za-z0-9_.-]/gu, '').slice(0, 60) || 'Error'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null) {
    const message = Reflect.get(error, 'message')
    if (typeof message === 'string') return message
  }
  return '(no message)'
}

/**
 * Numeric retrieval diagnostics travel on the error chain. Only these two safe
 * counters are read; causes are never serialized and query text is never logged.
 */
function readQueryChars(error: unknown): { used: number; original: number } | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined
    try {
      const used = Reflect.get(current, 'queryCharsUsed')
      const original = Reflect.get(current, 'queryCharsOriginal')
      if (
        Number.isSafeInteger(used) &&
        Number.isSafeInteger(original) &&
        (used as number) >= 0 &&
        (original as number) >= 0
      ) {
        return { used: used as number, original: original as number }
      }
      current = Reflect.get(current, 'cause')
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Keep one diagnostic line useful without exposing CV text, filenames, request
 * bodies, credentials, URLs, or structured provider payloads.
 */
function safeStageMessage(value: string, sensitiveValues: readonly string[]): string {
  let text = value
  for (const sensitive of sensitiveValues) {
    if (sensitive.length >= 4) text = text.split(sensitive).join('[redacted]')
  }
  for (const [key, secret] of Object.entries(process.env)) {
    if (
      secret !== undefined &&
      secret.length >= 4 &&
      /key|token|secret|password|credential|authorization|database_url/i.test(key)
    ) {
      text = text.split(secret).join('[redacted]')
    }
  }

  const cleaned = text
    .replace(
      /(?:\b(?:headers?|authorization|credentials?|api[_ -]?key|token|password|params?|parameters?|payload|request body|response body|failed query|query|filenames?|file names?|cv|resume|extracted(?: text)?|text|content)\s*[:=])[\s\S]*/iu,
      '[sensitive details omitted]',
    )
    .replace(/\b(?:https?|postgres(?:ql)?|mysql|sqlite):\/\/\S+/giu, '[URL omitted]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/\b(?:sk-|apify_api_)[A-Za-z0-9_-]+/gu, '[redacted]')
    .replace(/\b[^\s"'`]*\.pdf\b/giu, '[file omitted]')
    .replace(/[[{][\s\S]*/u, '[structured details omitted]')
    .replace(/"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`/gu, '[quoted value omitted]')
    .split(/[\r\n]/u)[0]!
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()

  return (cleaned || '(no message)').slice(0, 200)
}

/** Log exactly one line per failed stage, then let the route map its response. */
function logStageFailure(stage: CvStage, error: unknown, sensitiveValues: readonly string[]): void {
  const message = safeStageMessage(errorMessage(error), sensitiveValues)
  const queryChars = stage === 'recommend-run' ? readQueryChars(error) : undefined
  const parts = ['[cv-recommend]', `stage=${stage}`]
  if (queryChars !== undefined) {
    parts.push(`queryCharsUsed=${queryChars.used}`, `queryCharsOriginal=${queryChars.original}`)
  }
  parts.push(`error=${errorName(error)}`, `message=${JSON.stringify(message)}`)
  console.error(parts.join(' '))
}

async function runStage<T>(
  stage: CvStage,
  run: () => Promise<T> | T,
  sensitiveValues: readonly string[],
): Promise<StageOutcome<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    logStageFailure(stage, error, sensitiveValues)
    return { ok: false }
  }
}

/** Extracts the text of every page as one string. Injected in tests. */
export type CvTextExtractor = (file: File) => Promise<string>

async function extractPdfText(file: File): Promise<string> {
  const result = await extractText(new Uint8Array(await file.arrayBuffer()), { mergePages: true })
  return result.text
}

/** Long paragraphs are cut at a line or word boundary when one is available. */
function splitOversizedParagraph(paragraph: string): string[] {
  const pieces: string[] = []
  let remaining = paragraph
  while (remaining.length > maxCvChunkChars) {
    let cut = remaining.lastIndexOf('\n', maxCvChunkChars)
    if (cut < maxCvChunkChars / 2) cut = remaining.lastIndexOf(' ', maxCvChunkChars)
    if (cut < maxCvChunkChars / 2) cut = maxCvChunkChars
    const piece = remaining.slice(0, cut).trim()
    if (piece.length > 0) pieces.push(piece)
    remaining = remaining.slice(cut).trim()
  }
  if (remaining.length > 0) pieces.push(remaining)
  return pieces
}

/**
 * Blank-line paragraphs become typed experience descriptions. A paragraph that
 * exceeds 2000 characters is split further, and the 10-chunk cap is a hard
 * truncation: anything after it is dropped and reported.
 */
export function splitCvText(text: string): { chunks: string[]; truncated: boolean } {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
  const chunks: string[] = []

  for (const paragraph of paragraphs) {
    for (const piece of splitOversizedParagraph(paragraph)) {
      if (chunks.length >= maxCvChunks) return { chunks, truncated: true }
      chunks.push(piece)
    }
  }
  return { chunks, truncated: false }
}

/**
 * POST /api/cv-recommend. The PDF is reduced to profile evidence and handed to
 * the existing recommendation runner, so parsing and scoring stay in one place.
 */
export function createCvRecommendRoute(
  extractor: CvTextExtractor = extractPdfText,
  runner: RecommendationRunner = runRecommendJobs,
  options: { timeoutMs?: number } = {},
) {
  const timeoutMs = options.timeoutMs ?? recommendationTimeoutMs
  const route = new Hono()

  route.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.RECOMMEND_ALLOW_PRODUCTION !== 'true'
    ) {
      return c.json({ error: errors.production }, 403)
    }
    await next()
  })

  route.post(
    '/',
    bodyLimit({
      maxSize: maxCvBytes,
      onError: (c) => c.json({ error: errors.tooLarge }, 413),
    }),
    async (c) => {
      // Every stage logs at most one safe line and returns a fixed client error.
      const parsed = await runStage('multipart-parse', () => c.req.parseBody(), [])
      if (!parsed.ok) return c.json({ error: errors.invalidFields }, 400)
      const body = parsed.value

      const validationSensitive = [
        typeof body['targetRole'] === 'string' ? body['targetRole'] : '',
        body['cv'] instanceof File ? body['cv'].name : '',
      ]
      const validation = await runStage<CvValidation>(
        'file-validate',
        (): CvValidation => {
          const cv = body['cv']
          const rawTargetRole = body['targetRole']
          const rawLevel = body['level']

          if (!(cv instanceof File)) return { error: errors.missingCv, status: 400 }
          if (cv.type.toLowerCase() !== 'application/pdf') {
            return { error: errors.notPdf, status: 400 }
          }
          if (cv.size > maxCvBytes) return { error: errors.tooLarge, status: 413 }
          if (rawTargetRole !== undefined && typeof rawTargetRole !== 'string') {
            return { error: errors.invalidFields, status: 400 }
          }
          if (rawLevel !== undefined && typeof rawLevel !== 'string') {
            return { error: errors.invalidFields, status: 400 }
          }

          const targetRole = rawTargetRole?.trim() ?? ''
          if (targetRole.length > maxTargetRoleChars) {
            return { error: errors.invalidFields, status: 400 }
          }
          if (rawLevel !== undefined) {
            const level = rawLevel.trim()
            if (!isLevel(level)) return { error: errors.invalidFields, status: 400 }
            return { cv, targetRole, level }
          }

          return { cv, targetRole }
        },
        validationSensitive,
      )
      if (!validation.ok) return c.json({ error: errors.internal }, 500)
      if ('error' in validation.value) {
        return c.json({ error: validation.value.error }, validation.value.status)
      }
      const { cv, targetRole, level } = validation.value

      const extracted = await runStage('pdf-extract', async () => (await extractor(cv)).trim(), [
        cv.name,
      ])
      if (!extracted.ok) return c.json({ error: errors.unreadablePdf }, 422)
      const text = extracted.value
      if (text.length < minReadableCvChars) {
        return c.json({ error: errors.noText }, 422)
      }

      const chunked = await runStage('chunk', () => splitCvText(text), [cv.name, text, targetRole])
      if (!chunked.ok) return c.json({ error: errors.internal }, 500)
      const { chunks, truncated } = chunked.value

      const input: RecommendationInput = {
        ...(targetRole.length > 0 ? { targetRole } : {}),
        ...(level !== undefined ? { level } : {}),
        experience: chunks.map((description) => ({
          description,
          responsibilities: [],
          achievements: [],
        })),
        additionalSkills: [],
      }

      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = AbortSignal.any([timeout, c.req.raw.signal])
      const recommendation = await runStage(
        'recommend-run',
        async () => {
          signal.throwIfAborted()
          return raceAbort(runner(input, signal), signal)
        },
        [cv.name, text, targetRole, ...chunks],
      )
      if (!recommendation.ok) {
        if (timeout.aborted) return c.json({ error: errors.timeout }, 504)
        if (c.req.raw.signal.aborted) return c.json({ error: errors.cancelled }, 408)
        return c.json({ error: errors.failed }, 500)
      }

      return c.json({
        ...recommendation.value,
        truncated,
        cvChars: text.length,
      } satisfies CvRecommendationResponse)
    },
  )

  return route
}

export type CvRecommendationResponse = RecommendationResult & {
  truncated: boolean
  cvChars: number
}

export const cvRecommend = createCvRecommendRoute()
