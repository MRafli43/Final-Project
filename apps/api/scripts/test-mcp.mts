import { serve } from '@hono/node-server'
import type { JobRecord } from '@kerja-woy/agents'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import {
  createMcpHandler,
  type McpToolDependencies,
  type StoredJobRequirement,
} from '../src/routes/mcp.js'

// Manual smoke runner: starts the API's MCP route on an ephemeral port with
// fictional in-memory jobs, calls each tool once, and prints only tool names,
// result counts, and safe error text. It never touches SQLite, Qdrant, or a model.

const fictionalJobs: JobRecord[] = [
  {
    id: 'fictional-mcp-api',
    source: 'fictional',
    sourceId: 'fictional-mcp-api',
    url: 'https://example.invalid/fictional-mcp-api',
    title: 'Fictional API Developer',
    companyName: 'Fictional Example Labs',
    advertiserName: null,
    descriptionText: 'Fictional role used only by the MCP smoke script.',
    location: 'Fictional City',
    workTypes: ['full-time'],
    workArrangements: ['remote'],
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    listedAt: '2026-01-02T00:00:00.000Z',
    expiresAt: null,
    scrapedAt: null,
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  },
  {
    id: 'fictional-mcp-ui',
    source: 'fictional',
    sourceId: 'fictional-mcp-ui',
    url: 'https://example.invalid/fictional-mcp-ui',
    title: 'Fictional Frontend Developer',
    companyName: 'Fictional Sample Studio',
    advertiserName: null,
    descriptionText: 'Fictional role used only by the MCP smoke script.',
    location: 'Fictional City',
    workTypes: ['full-time'],
    workArrangements: ['hybrid'],
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    listedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: null,
    scrapedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
]

const fictionalRequirements: StoredJobRequirement[] = [
  {
    id: 'fictional-mcp-requirement-1',
    jobId: 'fictional-mcp-api',
    text: 'Build APIs with TypeScript',
    importance: 'required',
    sourceQuote: 'Build APIs with TypeScript',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  },
]

const fictionalDependencies: McpToolDependencies = {
  searchJobs: (query, limit) => {
    const keyword = query.toLowerCase()
    return fictionalJobs
      .filter((job) => job.descriptionText.trim().length > 0)
      .filter(
        (job) =>
          job.title.toLowerCase().includes(keyword) ||
          (job.companyName ?? '').toLowerCase().includes(keyword),
      )
      .sort((left, right) => (right.listedAt ?? '').localeCompare(left.listedAt ?? ''))
      .slice(0, limit)
      .map((job) => ({
        id: job.id,
        title: job.title,
        company: job.companyName,
        source: job.source,
        url: job.url,
        location: job.location,
      }))
  },
  getJob: (id) => fictionalJobs.find((job) => job.id === id) ?? null,
  getRequirements: (jobId) =>
    fictionalRequirements.filter((requirement) => requirement.jobId === jobId),
}

type ToolResult = {
  content?: Array<{ type: string; text?: string }>
  isError?: boolean
}

/** Only the payload counts and fixed error text are ever printed. */
function textOf(result: ToolResult): string {
  return result.content?.find((block) => block.type === 'text')?.text ?? ''
}

function resultCount(text: string): number {
  try {
    const payload = JSON.parse(text) as { count?: unknown }
    return typeof payload.count === 'number' ? payload.count : 0
  } catch {
    return 0
  }
}

function errorText(text: string): string {
  try {
    const payload = JSON.parse(text) as { error?: unknown }
    return typeof payload.error === 'string' ? payload.error : 'Tool reported an error.'
  } catch {
    return 'Tool reported an error.'
  }
}

async function report(toolName: string, call: () => Promise<unknown>): Promise<boolean> {
  try {
    // The client's result type is a protocol union; this script only reads the
    // text block and the isError flag.
    const result = (await call()) as ToolResult
    const text = textOf(result)
    console.info(`${toolName}: ${resultCount(text)} result(s)`)
    if (result.isError === true) {
      console.info(`${toolName} error: ${errorText(text)}`)
      return false
    }
    return true
  } catch (error) {
    console.info(`${toolName} error: ${error instanceof Error ? error.message : 'Request failed.'}`)
    return false
  }
}

async function main(): Promise<void> {
  const app = new Hono()
  app.all('/mcp', createMcpHandler(fictionalDependencies))

  const client = new Client({ name: 'kerja-woy-mcp-smoke', version: '0.0.0' })
  let httpServer: ReturnType<typeof serve> | undefined

  try {
    const port = await new Promise<number>((resolve) => {
      httpServer = serve({ fetch: app.fetch, port: 0 }, (info) => resolve(info.port))
    })

    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)))

    const searchOk = await report('search_jobs', () =>
      client.callTool({ name: 'search_jobs', arguments: { query: 'fictional', limit: 5 } }),
    )
    const requirementsOk = await report('get_job_requirements', () =>
      client.callTool({
        name: 'get_job_requirements',
        arguments: { jobId: 'fictional-mcp-api' },
      }),
    )

    if (!searchOk || !requirementsOk) process.exitCode = 1
  } finally {
    await client.close().catch(() => {})
    httpServer?.close()
  }
}

try {
  await main()
} catch (error) {
  // Startup failures are reported as one safe line, never a stack trace.
  console.info(`test:mcp error: ${error instanceof Error ? error.message : 'Startup failed.'}`)
  process.exitCode = 1
}
