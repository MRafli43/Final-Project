import {
  getJob,
  getJobRequirements,
  searchJobsByKeyword,
  type JobKeywordSearchResult,
  type JobRecord,
} from '@kerja-woy/agents'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { Context } from 'hono'
import { z } from 'zod'

// Bounds for the HTTP envelope and for the two tool inputs. The tools are
// read-only, so a small body limit is enough for any JSON-RPC call.
const maxRequestBodyBytes = 16 * 1024
const maxSearchQueryLength = 200
const maxJobIdLength = 100
const maxSearchLimit = 25
const defaultSearchLimit = 10

/** One saved requirement row as returned by the agents package. */
export type StoredJobRequirement = ReturnType<typeof getJobRequirements>[number]

/**
 * Dependency seam for the two read tools, mirroring the chat route's runner
 * injection: tests and the smoke script supply fictional data, while production
 * keeps the database-backed defaults below.
 */
export type McpToolDependencies = {
  searchJobs: (query: string, limit: number) => JobKeywordSearchResult[]
  getJob: (id: string) => JobRecord | null
  getRequirements: (jobId: string) => StoredJobRequirement[]
}

export type McpRequestHandler = (c: Context) => Promise<Response>

const defaultDependencies: McpToolDependencies = {
  searchJobs: searchJobsByKeyword,
  getJob,
  getRequirements: getJobRequirements,
}

function toolResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  }
}

/** Fixed text only: tool failures must not echo errors, rows, or upstream payloads. */
function toolFailure(message: string): CallToolResult {
  return toolResult({ error: message }, true)
}

/**
 * Public listing fields only. The free-text job description and internal
 * timestamps stay server-side: they are unbounded, untrusted text that an MCP
 * caller does not need to identify a job or read its saved requirements.
 */
function summarizeJob(job: JobRecord) {
  return {
    id: job.id,
    source: job.source,
    sourceId: job.sourceId,
    url: job.url,
    title: job.title,
    companyName: job.companyName,
    advertiserName: job.advertiserName,
    location: job.location,
    workTypes: job.workTypes,
    workArrangements: job.workArrangements,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    salaryPeriod: job.salaryPeriod,
    listedAt: job.listedAt,
    expiresAt: job.expiresAt,
  }
}

function createServer(dependencies: McpToolDependencies): McpServer {
  const server = new McpServer({ name: 'kerja-woy', version: '0.0.0' })

  server.registerTool(
    'search_jobs',
    {
      title: 'Search stored jobs',
      description:
        'Case-insensitive keyword search over stored job titles and company names. Returns at most 25 listing summaries and an explicit empty result when nothing matches.',
      inputSchema: {
        query: z.string().trim().min(1).max(maxSearchQueryLength),
        limit: z.number().int().min(1).max(maxSearchLimit).optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ query, limit }) => {
      try {
        const results = dependencies.searchJobs(query, limit ?? defaultSearchLimit)
        return toolResult({
          query,
          count: results.length,
          results,
          // An empty result is stated explicitly so a client never has to infer
          // a match, and no placeholder job is ever returned.
          ...(results.length === 0 ? { message: 'No stored jobs matched this keyword.' } : {}),
        })
      } catch {
        return toolFailure('The job search failed.')
      }
    },
  )

  server.registerTool(
    'get_job_requirements',
    {
      title: 'Read saved job requirements',
      description:
        'Read one stored job and its saved requirements. Distinguishes a missing job from a job that exists with no saved requirements.',
      inputSchema: { jobId: z.string().trim().min(1).max(maxJobIdLength) },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ jobId }) => {
      try {
        const job = dependencies.getJob(jobId)
        if (job === null) {
          // A missing row is its own status, never an empty requirement list,
          // so an empty array cannot be mistaken for "job not found".
          return toolResult({ status: 'job_not_found', jobId, job: null, requirements: [] })
        }
        const requirements = dependencies.getRequirements(job.id)
        return toolResult({
          status: requirements.length === 0 ? 'no_saved_requirements' : 'ok',
          job: summarizeJob(job),
          count: requirements.length,
          requirements: requirements.map((requirement) => ({
            text: requirement.text,
            importance: requirement.importance,
            sourceQuote: requirement.sourceQuote,
          })),
        })
      } catch {
        return toolFailure('The job lookup failed.')
      }
    },
  )

  return server
}

type ErrorStatus = 400 | 403 | 405 | 413 | 415 | 500

function errorResponse(c: Context, status: ErrorStatus, message: string): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error: message }, status)
}

/**
 * Stateless Streamable HTTP handler: one server and transport per request, no
 * session id, JSON responses only, POST only. Mounted once with `app.all`.
 */
export function createMcpHandler(overrides: Partial<McpToolDependencies> = {}): McpRequestHandler {
  const dependencies = { ...defaultDependencies, ...overrides }

  return async (c) => {
    // Same demo guard as the chat route, with an explicit opt-in for a real
    // deployment. The endpoint is unauthenticated, so production stays closed
    // unless an operator deliberately enables it.
    if (process.env.NODE_ENV === 'production' && process.env.MCP_ALLOW_PRODUCTION !== 'true') {
      return errorResponse(c, 403, 'MCP is unavailable in production')
    }

    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return errorResponse(c, 405, 'Method not allowed')
    }

    if (!(c.req.header('content-type') ?? '').toLowerCase().includes('application/json')) {
      return errorResponse(c, 415, 'Expected application/json')
    }

    const declaredLength = Number(c.req.header('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxRequestBodyBytes) {
      return errorResponse(c, 413, 'Request body too large')
    }

    const raw = await c.req.text()
    if (raw.length > maxRequestBodyBytes) {
      return errorResponse(c, 413, 'Request body too large')
    }

    let parsedBody: unknown
    try {
      parsedBody = JSON.parse(raw)
    } catch {
      return errorResponse(c, 400, 'Invalid JSON body')
    }
    if (parsedBody === null || typeof parsedBody !== 'object') {
      return errorResponse(c, 400, 'Invalid JSON-RPC payload')
    }

    const server = createServer(dependencies)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxRequestBodyBytes,
    })

    try {
      await server.connect(transport)
      const response = await transport.handleRequest(c.req.raw, { parsedBody })
      response.headers.set('cache-control', 'no-store')
      return response
    } catch {
      // Never surface transport or SDK details to the caller.
      return errorResponse(c, 500, 'MCP request failed')
    } finally {
      await transport.close().catch(() => {})
      await server.close().catch(() => {})
    }
  }
}

export const mcp = createMcpHandler()
