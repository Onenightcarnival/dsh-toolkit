import { fileURLToPath } from 'node:url'
import { buildClient, buildHost, markdownText, writeNotices } from '../../scripts/build-plugin.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
await buildHost({ dir, entry: 'src/index.ts', plugins: [markdownText] })
await buildClient({ dir, entry: 'src/client/index.tsx' })
writeNotices({ dir })
