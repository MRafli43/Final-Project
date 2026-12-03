import { Studio } from '@anvia/studio'
import {
  createCompletionModel,
  createDatabaseJobDataAdapter,
  createKerjaWoyAgent,
  createRecommendJobsPipeline,
} from './index.js'

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Studio is for local development only')
  }
  // Fixed local-development identity. Memory and adapter scoping stay bound to
  // this id, never to model-supplied input.
  const userId = 'local-studio-fictional-demo-user'
  const model = createCompletionModel()
  // One adapter instance shared by the agent and the pipeline, so both read the
  // same SQLite jobs and Qdrant collection. Requirements are already stored;
  // nothing is scraped, extracted, or ingested here. The embedding model is
  // created lazily by the adapter's retrieval call, not at startup.
  const jobs = createDatabaseJobDataAdapter()
  const agent = createKerjaWoyAgent({
    context: { userId, requestId: 'local-studio-demo' },
    model,
    jobDataAdapter: jobs,
  })
  const pipeline = createRecommendJobsPipeline({ userId, jobs, model: () => model })
  const studio = new Studio([agent, pipeline], {
    ui: { title: 'Kerja Woy — local jobs from SQLite + Qdrant' },
    quickPrompts: {
      [agent.id]: [
        'Recommend jobs from the local SQLite + Qdrant collection for my TypeScript API experience.',
      ],
    },
  })

  console.info(
    'LOCAL DEV: recommendations are retrieved from the local SQLite jobs database and the Qdrant job collection. Interactive runs use the real chat and embedding models and may incur charges. Lens is not required.',
  )
  await studio.serve({ hostname: '127.0.0.1', port: 4021 })
}

// Only executed by the explicit root studio command; never imported by the API or agent entry point.
main().catch(() => {
  console.error('Studio failed. Check local model configuration and port 4021 availability.')
  process.exitCode = 1
})
