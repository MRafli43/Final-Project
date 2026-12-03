import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKerjaWoyAgent, type CompletionModel, type JobDataAdapter } from '../src/index.js'

const skills = ['Python', 'FastAPI', 'React', 'PostgreSQL', 'Docker', 'Git']

const profile = {
  targetRole: 'Full Stack Developer',
  experience: [
    {
      description: 'Built a personal full-stack project.',
      responsibilities: [
        'Built REST APIs with Python and FastAPI.',
        'Built interfaces with React and TypeScript.',
        'Used PostgreSQL, Docker, and Git.',
      ],
      achievements: ['Shipped the project to production.'],
    },
  ],
  additionalSkills: skills,
}

/** Every fact the user supplied, in the order the tool must forward them. */
const expectedEvidence = [
  profile.experience[0]!.description,
  ...profile.experience[0]!.responsibilities,
  ...profile.experience[0]!.achievements,
  ...skills,
]

const usage = {
  inputTokens: 1,
  outputTokens: 1,
  totalTokens: 2,
  cachedInputTokens: 0,
  cacheCreationInputTokens: 0,
}

/**
 * Offline model that emits one recommend_jobs tool call carrying the profile,
 * then a plain reply. No network access and no live model request.
 */
function createToolCallingModel(input: unknown) {
  let calls = 0
  const respond = () => {
    calls++
    return calls === 1
      ? {
          choice: [
            {
              type: 'tool-call' as const,
              toolCallId: 'call-1',
              callId: 'call-1',
              toolName: 'recommend_jobs',
              input,
            },
          ],
          usage,
          rawResponse: {},
        }
      : { choice: [{ type: 'text' as const, text: 'Done.' }], usage, rawResponse: {} }
  }
  const model = {
    provider: 'fixture',
    modelId: 'offline',
    capabilities: {
      streaming: true,
      tools: true,
      toolChoice: false,
      imageInput: false,
      documentInput: false,
      outputSchema: false,
      reasoning: false,
    },
    completion: async () => respond(),
    streamCompletion: async function* () {
      yield { type: 'final' as const, response: respond() }
    },
  }
  return { model: model as unknown as CompletionModel, callCount: () => calls }
}

test('agent instructions require forwarding user evidence verbatim', () => {
  const agent = createKerjaWoyAgent({
    context: { userId: 'fixture-user', requestId: 'fixture' },
    model: createToolCallingModel(profile).model,
    jobDataAdapter: { findCandidates: async () => [] } as JobDataAdapter,
  })
  const instructions = agent.instructions ?? ''
  // Every supplied fact kind is named, so the model cannot treat one as optional.
  for (const factKind of [
    'description',
    'responsibility',
    'achievement',
    'target role',
    'skill',
    'tool',
  ]) {
    assert.match(instructions, new RegExp(factKind, 'i'), `instructions must mention ${factKind}`)
  }
  assert.match(instructions, /Preserve every user-provided fact/i)
  assert.match(instructions, /Do not summarize, rename, merge/i)
  assert.match(instructions, /verbatim/i)
  assert.match(instructions, /ask for clarification/i)
  assert.match(instructions, /latest user message/i)
})

test('a Python/FastAPI/React/PostgreSQL/Docker/Git profile reaches recommend_jobs unchanged', async () => {
  const requests: { targetRole?: string; evidence: readonly { id: string; text: string }[] }[] = []
  const jobs: JobDataAdapter = {
    async findCandidates({ targetRole, evidence }) {
      requests.push({ targetRole, evidence: evidence.map((item) => ({ ...item })) })
      // No candidates keeps the comparison step free of model calls.
      return []
    },
  }
  const { model, callCount } = createToolCallingModel(profile)
  const agent = createKerjaWoyAgent({
    context: { userId: 'fixture-user', requestId: 'fixture' },
    model,
    jobDataAdapter: jobs,
  })

  const errors: unknown[] = []
  for await (const event of agent.stream({ prompt: 'Recommend jobs for my profile.' })) {
    if (event.type === 'error') errors.push(event.error)
  }

  assert.deepEqual(errors, [])
  assert.equal(callCount(), 2)
  assert.equal(requests.length, 1)
  const request = requests[0]!

  // Target role and every fact arrive exactly as supplied, in order.
  assert.equal(request.targetRole, profile.targetRole)
  assert.deepEqual(
    request.evidence.map((item) => item.text),
    expectedEvidence,
  )
  // IDs are positional and unique, so no two facts can collapse into one entry.
  assert.deepEqual(
    request.evidence.map((item) => item.id),
    expectedEvidence.map((_, index) => `e${index + 1}`),
  )
  assert.equal(new Set(request.evidence.map((item) => item.id)).size, expectedEvidence.length)

  // Each technology survives as its own unmodified entry rather than being merged
  // into a combined "skills" string or renamed.
  for (const skill of skills) {
    const matches = request.evidence.filter((item) => item.text === skill)
    assert.equal(matches.length, 1, `${skill} must appear exactly once and verbatim`)
  }
  // The responsibility sentences that mention the technologies are also intact.
  assert.ok(request.evidence.some((item) => item.text === 'Used PostgreSQL, Docker, and Git.'))
  assert.ok(
    request.evidence.some((item) => item.text === 'Built REST APIs with Python and FastAPI.'),
  )
})
