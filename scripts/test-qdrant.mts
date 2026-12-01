import { setupJobVectorStore } from '../packages/agents/src/rag/vector-store.js'

// Manual smoke runner: ensures the collection and its document-id payload index.
async function main() {
  const result = await setupJobVectorStore()
  const index = result.createdIndex ? 'created' : 'already present'
  console.log(
    `Qdrant job collection is ready: collection ensured, ${result.indexField} index ${index}.`,
  )
}

main().catch(() => {
  // Never print SDK errors: they can contain URLs, keys, or request details.
  console.error('Qdrant setup failed. Check QDRANT_URL, QDRANT_API_KEY, and QDRANT_COLLECTION.')
  process.exitCode = 1
})
