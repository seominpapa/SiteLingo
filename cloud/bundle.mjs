import { mkdir } from 'node:fs/promises'
import { rolldown } from 'rolldown'

await mkdir('dist-cloud', { recursive: true })
const bundle = await rolldown({
  input: 'cloud/worker.mjs',
  platform: 'neutral',
  external: [/^node:/, 'cloudflare:workers'],
})
await bundle.write({ file: 'dist-cloud/worker.mjs', format: 'esm' })
await bundle.close()
