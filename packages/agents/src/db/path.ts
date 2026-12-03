import { fileURLToPath } from 'node:url'

// The agents package is source-only, so this is always relative to src/db/.
export const databasePath = fileURLToPath(new URL('../../../../data/kerja-woy.db', import.meta.url))
