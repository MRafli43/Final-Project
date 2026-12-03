import { LensClient, type LensEvalReporter, type LensEvalReporterOptions } from '@anvia/lens'
import type { PipelineObserver } from '@anvia/core/pipeline'
import type { AgentObserver } from '@anvia/core/observability'

export type LensStage =
  | 'env-config'
  | 'lens-client-init'
  | 'model-call'
  | 'observer-attach'
  | 'flush'
  | 'close'

export type LensTracing = {
  lens: LensClient
  observer: AgentObserver
}

const requiredLensEnvNames = [
  'ANVIA_LENS_BASE_URL',
  'ANVIA_LENS_PUBLIC_KEY',
  'ANVIA_LENS_SECRET_KEY',
  'ANVIA_LENS_SERVICE_NAME',
] as const

let activeLens: LensClient | undefined
let activeAgentObserver: AgentObserver | undefined
let activePipelineObserver: PipelineObserver | undefined

/**
 * Stage-tagged failure. The original error is always retained as `cause`, so
 * callers can inspect the provider error without this module re-printing it.
 */
export class LensTracingError extends Error {
  readonly stage: LensStage

  constructor(stage: LensStage, cause: unknown) {
    super(`Lens tracing failed during ${stage}`, { cause })
    this.name = 'LensTracingError'
    this.stage = stage
  }
}

/** Presence only; environment values are never returned or logged. */
export function requiredLensEnvPresent(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return requiredLensEnvNames.every((name) => {
    const value = env[name]
    return typeof value === 'string' && value.trim().length > 0
  })
}

/**
 * Print one safe diagnostic line and return a stage-tagged error that preserves
 * the original cause. The line omits URLs, credentials, headers, and payloads.
 */
export function reportLensFailure(
  stage: LensStage,
  error: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): LensTracingError {
  const details = describeLensError(error)
  const parts = [
    `stage=${stage}`,
    `requiredEnvPresent=${requiredLensEnvPresent(env)}`,
    `error=${details.name}`,
  ]
  if (details.status !== undefined) parts.push(`status=${details.status}`)
  if (details.code !== undefined) parts.push(`code=${details.code}`)
  parts.push(`message=${JSON.stringify(details.message)}`)
  console.error(`[lens] ${parts.join(' ')}`)
  return new LensTracingError(stage, error)
}

/**
 * Shared lazy Lens client. The agent observer, pipeline observer, and flush/close
 * helpers all use this one instance.
 *
 * `optional: true` keeps tracing disabled when no connection value is configured.
 * A partially configured deployment still fails fast, as documented by Lens,
 * instead of silently dropping traces. Errors name the missing option only.
 */
export function getLensClient(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LensClient {
  if ('window' in globalThis)
    throw reportLensFailure('env-config', new Error('Lens tracing is server-only'), env)

  if (activeLens) return activeLens

  const allPresent = requiredLensEnvPresent(env)
  const anyPresent = requiredLensEnvNames.some((name) => {
    const value = env[name]
    return typeof value === 'string' && value.trim().length > 0
  })

  let lens: LensClient
  try {
    lens = new LensClient({
      baseUrl: env.ANVIA_LENS_BASE_URL,
      publicKey: env.ANVIA_LENS_PUBLIC_KEY,
      secretKey: env.ANVIA_LENS_SECRET_KEY,
      serviceName: env.ANVIA_LENS_SERVICE_NAME,
      optional: true,
    })
  } catch (error) {
    // A partial configuration is an environment problem; a complete but
    // malformed configuration fails inside the client itself.
    throw reportLensFailure(
      anyPresent && !allPresent ? 'env-config' : 'lens-client-init',
      error,
      env,
    )
  }

  activeLens = lens
  return lens
}

/**
 * Agent observer from the shared Lens client. No client is constructed at import
 * time, so a missing or incomplete Lens configuration never breaks module loading.
 */
export function createLensTracing(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LensTracing {
  const lens = getLensClient(env)
  let observer = activeAgentObserver
  if (!observer) {
    try {
      observer = lens.observer()
    } catch (error) {
      throw reportLensFailure('observer-attach', error, env)
    }
    activeAgentObserver = observer
  }
  return { lens, observer }
}

/** Pipeline observer from the same shared Lens client as the agent observer. */
export function createLensPipelineObserver(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PipelineObserver {
  const lens = getLensClient(env)
  let observer = activePipelineObserver
  if (!observer) {
    try {
      observer = lens.pipelineObserver()
    } catch (error) {
      throw reportLensFailure('observer-attach', error, env)
    }
    activePipelineObserver = observer
  }
  return observer
}

/**
 * Opt-in eval reporter from the shared Lens client. Returns undefined when Lens
 * is not configured, so eval suites keep reporting locally exactly as before.
 *
 * The reporter correlates metric results with the trace produced by the target
 * run through `traceObserver`, which must match the observer key registered in
 * the agent and pipeline observability maps.
 */
export function createLensEvalReporter<Input = unknown, Output = unknown, Expected = unknown>(
  options?: LensEvalReporterOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
): LensEvalReporter<Input, Output, Expected> | undefined {
  if (!requiredLensEnvPresent(env)) return undefined
  return getLensClient(env).evalReporter<Input, Output, Expected>({
    traceObserver: 'lens',
    ...options,
  })
}

/** Flush buffered spans; false means Lens was never enabled in this process. */
export async function flushLens(): Promise<boolean> {
  if (!activeLens?.enabled) return false
  try {
    await activeLens.flush()
  } catch (error) {
    throw reportLensFailure('flush', error)
  }
  return true
}

/** Flush and close the shared client. A later accessor call starts fresh. */
export async function closeLens(): Promise<void> {
  const lens = activeLens
  activeLens = undefined
  activeAgentObserver = undefined
  activePipelineObserver = undefined
  if (!lens) return
  try {
    await lens.close()
  } catch (error) {
    throw reportLensFailure('close', error)
  }
}

type LensErrorDetails = {
  name: string
  status?: number
  code?: string
  message: string
}

function describeLensError(error: unknown): LensErrorDetails {
  const chain = errorChain(error)
  const primary = chain[0]
  const primaryRecord = asRecord(primary)
  const name =
    primary instanceof Error
      ? primary.name
      : typeof primaryRecord?.name === 'string'
        ? primaryRecord.name
        : 'Error'
  const status = chain.map(readStatus).find((value) => value !== undefined)
  const code = chain.map((value) => readCode(value)).find((value) => value !== undefined)
  const message =
    primary instanceof Error
      ? primary.message
      : typeof primaryRecord?.message === 'string'
        ? primaryRecord.message
        : ''

  return {
    name: sanitizeName(name),
    status,
    code,
    message: sanitizeMessage(message),
  }
}

/** Walk wrapped and aggregate errors without serializing any values. */
function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = []
  let current: unknown = error
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === undefined || current === null) break
    chain.push(current)
    const record = asRecord(current)
    if (!record || !('cause' in record)) break
    const next = record.cause
    if (next === current) break
    current = next
  }
  return chain
}

function readStatus(value: unknown): number | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  for (const key of ['status', 'statusCode', 'httpStatusCode'] as const) {
    const status = toStatus(record[key])
    if (status !== undefined) return status
  }
  for (const key of ['response', '$metadata'] as const) {
    const nested = asRecord(record[key])
    if (!nested) continue
    const status = toStatus(nested.status) ?? toStatus(nested.httpStatusCode)
    if (status !== undefined) return status
  }
  return undefined
}

function toStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599)
    return value
  if (typeof value === 'string' && /^[1-5]\d{2}$/.test(value)) return Number(value)
  return undefined
}

/** Read only a code/type identifier; never return payload objects. */
function readCode(value: unknown, depth = 0): string | undefined {
  if (depth > 3) return undefined
  const record = asRecord(value)
  if (!record) return undefined
  for (const key of ['code', 'type'] as const) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.trim().length > 0) return sanitizeCode(candidate)
    if (typeof candidate === 'number' && Number.isFinite(candidate))
      return sanitizeCode(String(candidate))
  }
  for (const key of ['error', 'data', 'response', 'body', 'cause'] as const) {
    const found = readCode(record[key], depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function sanitizeName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60)
  return cleaned || 'Error'
}

function sanitizeCode(code: string): string {
  const cleaned = code.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80)
  return cleaned || 'unknown'
}

/**
 * Keep diagnostics useful while removing data that must never be logged:
 * URLs, bearer/API credentials, headers, and prompt/request/response payloads.
 */
function sanitizeMessage(message: string): string {
  if (!message) return '(no message)'
  let text = message
    .replace(/https?:\/\/[^\s"'`]+/gi, '[redacted-url]')
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:pk|sk|rk)-[A-Za-z0-9._-]{4,}\b/g, '[redacted-key]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted-token]')
    .replace(/([?&](?:key|token|api[-_]?key|secret|password)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/"[^"\n]{20,}"/g, '"[redacted]"')
    .replace(/'[^'\n]{20,}'/g, "'[redacted]'")
    .replace(/`[^`\n]{20,}`/g, '`[redacted]`')
    .replace(
      /\b(authorization|api[-_]?key|secret|token|password)\b\s*[:=]\s*[^\s"',;]+/gi,
      '$1=[redacted]',
    )
    .replace(
      /\b(prompt|prompts|messages?|input|output|content|body|payload|request|response|headers?)\b\s*[:=][\s\S]*$/gi,
      '$1=[redacted]',
    )
    .replace(/\{[\s\S]*\}/g, '[redacted-payload]')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length > 240) text = `${text.slice(0, 240)}...`
  return text || '(no message)'
}
