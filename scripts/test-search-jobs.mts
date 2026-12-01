import { searchJobs } from '../packages/agents/src/rag/search-jobs.js'

// Manual smoke runner: one real embedding request plus one Qdrant search.
const query =
  'Backend software engineer with Go or Python, distributed systems, and Jakarta location'

async function main() {
  const results = await searchJobs(query)
  console.log(`Query: ${query}`)
  console.log(`Results: ${results.length}`)
  for (const result of results) {
    // Score is cosine semantic similarity, not a job-fit percentage.
    console.log(`- retrievalScore (semantic similarity): ${result.retrievalScore.toFixed(4)}`)
    console.log(`  jobId: ${result.jobId}`)
    console.log(`  title: ${result.title}`)
    console.log(`  url: ${result.url}`)
  }
}

main().catch(() => {
  // Never print SDK errors: they can contain URLs, keys, or request details.
  console.error(
    'Job search failed. Check OPENROUTER_API_KEY, EMBEDDING_MODEL_ID, and QDRANT_* configuration.',
  )
  process.exitCode = 1
})
