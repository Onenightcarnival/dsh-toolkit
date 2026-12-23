import { fileURLToPath } from 'node:url'
import { copyHelpers } from '../livechat/native/helpers.mjs'
import { buildClient, buildHost, markdownText, writeNotices } from '../../scripts/build-plugin.mjs'
import { keepAliveShimPlugin } from '../otel/scripts/keepalive-shim.mjs'
import { copyDriver } from '../browser-workspace/copy-driver.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
await buildHost({ dir, entry: 'src/index.ts', inlined: [], plugins: [keepAliveShimPlugin, markdownText] })
await buildHost({ dir, entry: 'src/typert.ts', outfile: 'lib/typert.js' })
copyHelpers(dir)
await buildClient({ dir, entry: 'src/client.ts' })
// The bundle carries the source of the subscription backend, the browser bridge and the HTML preview.
writeNotices({
  dir,
  copiedFiles: [copyDriver(dir)],
  sources: [
    fileURLToPath(new URL('../subscriptions', import.meta.url)),
    fileURLToPath(new URL('../browser-bridge', import.meta.url)),
    fileURLToPath(new URL('../html', import.meta.url)),
  ],
})
