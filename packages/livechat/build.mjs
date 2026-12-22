import { fileURLToPath } from 'node:url'
import { buildCapture } from '../livechat/native/build.mjs'
import { buildClient, buildHost, writeNotices } from '../../scripts/build-plugin.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
await buildHost({ dir, entry: 'src/index.ts' })
buildCapture(dir)
await buildClient({ dir, entry: 'src/client/index.tsx' })
writeNotices({ dir })
