import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const dist = resolve(process.argv[2] ?? 'dist')
const output = resolve(process.argv[3] ?? 'dist-cloud/static')
const chunkSize = 120 * 1024
const files = {}
const segments = []
let size = 0
for (const name of (await readdir(dist, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name)).sort()) {
  const gzip = gzipSync(await readFile(name), { level: 9 })
  const key = name.slice(dist.length).replaceAll('\\', '/')
  files[key] = { offset: size, length: gzip.length }
  segments.push(gzip)
  size += gzip.length
}
if (!files['/index.html']) throw new Error('Build the web app before packing assets.')
const packed = Buffer.concat(segments)
const index = JSON.stringify({ chunkSize, files })
const release = createHash('sha256').update(packed).update(index).digest('hex').slice(0, 20)
const directory = join(output, release)
await mkdir(directory, { recursive: true })
for (let offset = 0; offset < packed.length; offset += chunkSize) {
  await writeFile(join(directory, String(offset / chunkSize)), packed.subarray(offset, offset + chunkSize))
}
await writeFile(join(directory, 'index.json'), index)
console.log(JSON.stringify({ release, directory, chunks: Math.ceil(packed.length / chunkSize), bytes: packed.length }))
