import { fileURLToPath } from 'node:url'
import { copyHelpers } from '../livechat/native/helpers.mjs'
import { buildClient, buildHost, writeNotices } from '../../scripts/build-plugin.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
await buildHost({ dir, entry: 'src/index.ts' })
copyHelpers(dir)
await buildClient({ dir, entry: 'src/client/index.tsx' })
writeNotices({ dir })
