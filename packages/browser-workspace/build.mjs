import { fileURLToPath } from 'node:url'
import { buildClient, buildHost, writeNotices } from '../../scripts/build-plugin.mjs'
import { copyDriver } from './copy-driver.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
await buildClient({ dir, entry: 'src/client.jsx' })
await buildHost({ dir, entry: 'src/index.js' })
writeNotices({ dir, copiedFiles: [copyDriver(dir)] })
