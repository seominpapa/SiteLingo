import { readFile, readdir } from 'node:fs/promises'
import { resolve, basename } from 'node:path'

const {
  CLOUDFLARE_ACCOUNT_ID: accountId,
  CLOUDFLARE_API_TOKEN: token,
  CLOUDFLARE_WORKER_NAME: workerName = 'sitelingo-staging',
  CLOUDFLARE_R2_BUCKET: requestedBucket,
  SITE_LINGO_HOST_CODE: hostCode,
} = process.env
if (!/^[a-f0-9]{32}$/i.test(accountId ?? '') || !token) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the deployment environment.')
}
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(workerName)) throw new Error('Invalid Cloudflare Worker name.')
const existingOnly = process.argv.includes('--existing-only')
const directory = resolve(process.argv[2] ?? '')
const release = basename(directory)
if (!/^[a-f0-9]{20}$/.test(release)) throw new Error('Pass the directory printed by cloud/pack-assets.mjs.')
const root = '/accounts/' + accountId
const script = root + '/workers/scripts/' + workerName

async function api(method, route, body, type) {
  const headers = { Authorization: 'Bearer ' + token }
  if (type) headers['Content-Type'] = type
  const response = await fetch('https://api.cloudflare.com/client/v4' + route, { method, headers, body })
  const envelope = await response.json().catch(() => null)
  if (!response.ok || envelope?.success === false) {
    const err = new Error(method + ' ' + route + ' → ' + response.status + ': ' + (envelope?.errors?.map(({ message }) => message).join(', ') ?? 'request failed'))
    err.status = response.status
    throw err
  }
  return envelope?.result
}

let current
try { current = await api('GET', script + '/settings') } catch (error) {
  if (error.status !== 404 || existingOnly) throw error
}
const boundBucket = current?.bindings.find(({ name, type }) => name === 'ROOM_FILES' && type === 'r2_bucket')?.bucket_name
if (current && (!boundBucket || (requestedBucket && boundBucket !== requestedBucket))) {
  throw new Error('The existing Worker must have the expected ROOM_FILES R2 binding.')
}
const bucket = boundBucket ?? requestedBucket ?? workerName
if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('Invalid Cloudflare R2 bucket name.')
if (!current) {
  if (!hostCode) throw new Error('Set SITE_LINGO_HOST_CODE when creating a new Worker.')
  const buckets = await api('GET', root + '/r2/buckets')
  if (!buckets.buckets.some(({ name }) => name === bucket)) {
    await api('POST', root + '/r2/buckets', JSON.stringify({ name: bucket, storageClass: 'Standard' }), 'application/json')
  }
}

const worker = await readFile('dist-cloud/worker.mjs')
const index = await readFile(resolve(directory, 'index.json'))
const upload = async (name) => api('PUT', root + '/r2/buckets/' + bucket + '/objects/'
  + encodeURIComponent('web/' + release + '/' + name), name === 'index.json' ? index : await readFile(resolve(directory, name)), 'application/octet-stream')
const parts = (await readdir(directory)).filter((name) => /^\d+$/.test(name)).sort((left, right) => Number(left) - Number(right))
if (!parts.length) throw new Error('The static release has no bundle parts.')
for (let offset = 0; offset < parts.length; offset += 4) await Promise.all(parts.slice(offset, offset + 4).map(upload))
await upload('index.json')

const releaseBinding = { name: 'STATIC_RELEASE', type: 'plain_text', text: release }
const metadata = {
  main_module: 'worker.mjs',
  compatibility_date: current?.compatibility_date ?? '2026-11-29',
  compatibility_flags: current?.compatibility_flags ?? ['nodejs_compat'],
  observability: current?.observability ?? { enabled: true, head_sampling_rate: 0.1 },
}
if (current) {
  metadata.keep_bindings = ['secret_text', 'secret_key']
  metadata.bindings = current.bindings.filter(({ type, name }) => !metadata.keep_bindings.includes(type) && name !== 'STATIC_RELEASE')
  metadata.bindings.push(releaseBinding)
} else {
  metadata.migrations = { new_tag: 'v1', steps: [{ new_sqlite_classes: ['MeetingRoom'] }] }
  metadata.bindings = [
    { name: 'ROOMS', type: 'durable_object_namespace', class_name: 'MeetingRoom' },
    { name: 'ROOM_FILES', type: 'r2_bucket', bucket_name: bucket },
    { name: 'SITE_LINGO_HOST_CODE', type: 'secret_text', text: hostCode },
    releaseBinding,
  ]
  if (process.env.TRANSLATION_MODE === 'mock') {
    metadata.bindings.push({ name: 'TRANSLATION_MODE', type: 'plain_text', text: 'mock' })
  }
}
const form = new FormData()
form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json')
form.append('worker.mjs', new Blob([worker], { type: 'application/javascript+module' }), 'worker.mjs')
await api('PUT', script, form)
if (!current) {
  await api('POST', script + '/subdomain', JSON.stringify({ enabled: true, previews_enabled: false }), 'application/json')
  const { subdomain } = await api('GET', root + '/workers/subdomain')
  console.log('https://' + workerName + '.' + subdomain + '.workers.dev/')
}
console.log('Deployed ' + workerName + ' (' + release + ').')
