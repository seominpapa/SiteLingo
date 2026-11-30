const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
}

export async function staticResponse(request, env, ctx) {
  if (env.ASSETS) return env.ASSETS.fetch(request)
  if (!env.STATIC_RELEASE || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', { status: 404 })
  const url = new URL(request.url)
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  const prefix = 'web/' + env.STATIC_RELEASE + '/'
  const releaseKey = new URL(url.origin + path)
  releaseKey.searchParams.set('release', env.STATIC_RELEASE)
  const cacheKey = new Request(releaseKey.toString())
  if (request.method === 'GET') {
    const cached = await caches.default.match(cacheKey)
    if (cached) return cached
  }
  const index = await env.ROOM_FILES.get(prefix + 'index.json')
  if (!index) return new Response('SiteLingo is starting.', { status: 503 })
  const manifest = await index.json()
  if (!Object.hasOwn(manifest.files, path)) return new Response('Not found', { status: 404 })
  const file = manifest.files[path]
  const extension = path.slice(path.lastIndexOf('.'))
  const headers = {
    'Content-Type': contentTypes[extension] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
  }
  if (request.method === 'HEAD') return new Response(null, { headers })
  let offset = file.offset
  let remaining = file.length
  const stream = new ReadableStream({
    async pull(controller) {
      const part = Math.floor(offset / manifest.chunkSize)
      const relative = offset % manifest.chunkSize
      const length = Math.min(remaining, manifest.chunkSize - relative)
      const slice = await env.ROOM_FILES.get(prefix + part, { range: { offset: relative, length } })
      if (!slice) return controller.error(new Error('Static file chunk missing'))
      controller.enqueue(new Uint8Array(await slice.arrayBuffer()))
      offset += length
      remaining -= length
      if (!remaining) controller.close()
    },
  })
  const result = new Response(stream.pipeThrough(new DecompressionStream('gzip')), { headers })
  ctx.waitUntil(caches.default.put(cacheKey, result.clone()).catch(() => {}))
  return result
}
