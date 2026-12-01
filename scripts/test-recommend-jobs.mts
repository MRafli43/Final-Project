import {
  createRecommendJobsTool,
  createFictionalJobDataAdapter,
  createCompletionModel,
} from '../packages/agents/src/index.js'

// Manual smoke runner: fictional data, but real model requests that may incur charges.
async function main() {
  const tool = createRecommendJobsTool({
    userId: 'local-test-user',
    jobs: createFictionalJobDataAdapter(),
    model: () => createCompletionModel(),
  })
  const result = await tool.call({
    targetRole: 'API Developer',
    experience: [
      {
        description: 'Built a personal backend project.',
        responsibilities: ['Built REST APIs with TypeScript.'],
        achievements: [],
      },
    ],
    additionalSkills: ['TypeScript'],
  })
  console.log(JSON.stringify(result, null, 2))
}

main().catch(() => {
  // Avoid printing SDK/configuration errors that could contain sensitive data.
  console.error(
    'Recommendation smoke test failed. Check model configuration and provider availability.',
  )
  process.exitCode = 1
})
