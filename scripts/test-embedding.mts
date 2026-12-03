import { createEmbeddingModel, embedText } from '../packages/agents/src/rag/embedding.js'

// Manual smoke runner: one real embedding request with fictional text.
async function main() {
  const { embedding } = await embedText({
    model: createEmbeddingModel(),
    text: 'Backend developer experienced with TypeScript and REST APIs.',
  })
  console.log(
    JSON.stringify(
      {
        dimensions: embedding.vector.length,
        allFinite: embedding.vector.every(Number.isFinite),
      },
      null,
      2,
    ),
  )
}

const secretEnvNames = ['OPENROUTER_API_KEY', 'MODEL_API_KEY', 'TAVILY_API_KEY', 'APIFY_API_TOKEN']

/** Remove known secrets and common credential shapes; never echo env values. */
function redact(value: string): string {
  let redacted = value
  for (const name of secretEnvNames) {
    const secret = process.env[name]?.trim()
    if (secret && secret.length >= 8) redacted = redacted.split(secret).join('[redacted]')
  }
  return redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/api[_-]?key["']?\s*[:=]\s*["']?[^"'\s,}]+/gi, 'api_key=[redacted]')
}

/** Keep one bounded, control-character-free line so raw payloads never leak. */
function safeText(value: unknown, limit = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = redact(value)
    .replace(/[^\P{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return undefined
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

type SafeErrorDetails = {
  name: string
  status?: number
  code?: string
  message?: string
}

/**
 * Read only name, HTTP status, provider code, and provider message. Headers,
 * request bodies, request IDs, and the raw error object are never returned.
 */
function getErrorDetails(thrown: unknown): SafeErrorDetails {
  if (typeof thrown === 'string') return { name: 'Error', message: safeText(thrown) }
  if (!isRecord(thrown)) return { name: 'Error' }

  const status =
    typeof thrown.status === 'number' &&
    Number.isInteger(thrown.status) &&
    thrown.status >= 100 &&
    thrown.status <= 599
      ? thrown.status
      : undefined

  // OpenAI-style errors expose the parsed body on `error`; OpenRouter nests the
  // provider payload one level deeper as `{ error: { code, message } }`.
  const body = isRecord(thrown.error) ? thrown.error : undefined
  const provider = body && isRecord(body.error) ? body.error : body
  const rawCode = provider?.code ?? thrown.code
  const code =
    typeof rawCode === 'string' || typeof rawCode === 'number'
      ? safeText(String(rawCode), 100)
      : undefined
  const message = safeText(provider?.message ?? thrown.message)

  return {
    name: safeText(thrown.name, 100) ?? 'Error',
    ...(status === undefined ? {} : { status }),
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
  }
}

main().catch((error: unknown) => {
  const details = getErrorDetails(error)
  console.error('Embedding smoke test failed.')
  console.error(`  name: ${details.name}`)
  if (details.status !== undefined) console.error(`  status: ${details.status}`)
  if (details.code !== undefined) console.error(`  code: ${details.code}`)
  if (details.message !== undefined) console.error(`  message: ${details.message}`)
  console.error('Check OPENROUTER_API_KEY and model availability.')
  process.exitCode = 1
})
