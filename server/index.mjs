import { readFile, mkdir, writeFile, rm, mkdtemp, stat, rename, readdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join, resolve, extname, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { MeetingError, Meetings, MAX_FILE_BYTES } from './rooms.mjs'
import { checkFile } from './files.mjs'
import { hostCookie, matchesHostCode, rememberedHost } from './host-auth.mjs'
import { translationProvider } from './node-translation.mjs'
import { buildTranscript, transcriptHeaders, TRANSCRIPT_KEY, TRANSCRIPT_PAGE_SIZE } from './transcripts.mjs'

const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream', '.bcmap': 'application/octet-stream',
}
const bodyLimit = 4096
const loopback = (address) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
const getToken = (request) => request.headers.authorization?.match(/^Bearer ([\w-]{32,64})$/)?.[1]

function respond(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

async function readBody(request, limit) {
  const length = Number(request.headers['content-length'])
  if (length > limit) {
    request.resume()
    throw new MeetingError(413, '허용 크기를 초과했습니다.')
  }
  const chunks = []
  let total = 0
  let tooLarge = false
  for await (const chunk of request) {
    total += chunk.length
    tooLarge ||= total > limit
    if (!tooLarge) chunks.push(chunk)
  }
  if (tooLarge) throw new MeetingError(413, '허용 크기를 초과했습니다.')
  return Buffer.concat(chunks, total)
}

async function readJson(request) {
  const body = await readBody(request, bodyLimit)
  try {
    const result = JSON.parse(body)
    if (result && typeof result === 'object' && !Array.isArray(result)) return result
  } catch {}
  throw new MeetingError(400, '요청 형식을 확인하세요.')
}


export async function createMeetingServer({ apiKey = process.env.OPENAI_API_KEY, requestedMode = process.env.TRANSLATION_MODE,
  publicUrl = process.env.PUBLIC_URL, hostCode = process.env.SITE_LINGO_HOST_CODE, floorMs,
  transcriptDirectory = resolve('.sitelingo-data', 'transcripts') } = {}) {
  const mode = requestedMode === 'mock' ? 'mock' : apiKey ? 'live' : 'off'
  const temp = await mkdtemp(join(tmpdir(), 'sitelingo-'))
  const publicOrigin = publicUrl ? new URL(publicUrl).origin : null
  const allowedOrigin = (origin) => {
    try {
      const url = new URL(origin)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return true
      if (publicOrigin) return origin === publicOrigin
      return url.protocol === 'https:' && url.hostname.endsWith('.trycloudflare.com')
    } catch { return false }
  }
  const meetings = new Meetings({
    mode, floorMs, translation: translationProvider({ mode, apiKey }),
    onRemoveFiles: (room) => rm(join(temp, room.code), { recursive: true, force: true }),
    onTranscriptChunk(room, turn, delta) {
      room.originals ??= new Map()
      const line = room.originals.get(turn.id) ?? { order: turn.order, at: turn.grantedAt, name: turn.name, text: '' }
      line.text += delta
      room.originals.set(turn.id, line)
    },
    async onArchive(room) {
      const record = buildTranscript(room, room.originals?.values() ?? [])
      await mkdir(transcriptDirectory, { recursive: true, mode: 0o700 })
      const temporary = join(transcriptDirectory, randomUUID() + '.tmp')
      try {
        await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
        await rename(temporary, join(transcriptDirectory, record.id + '.json'))
      } finally { await rm(temporary, { force: true }) }
    },
  })
  const attempts = new Map()
  let uploads = 0

  function limit(request) {
    const forwarded = request.headers['cf-connecting-ip']
    const key = loopback(request.socket.remoteAddress) && typeof forwarded === 'string' ? forwarded.split(',')[0] : request.socket.remoteAddress
    const now = Date.now()
    const thisMinute = attempts.get(key) ?? { count: 0, until: now + 60000 }
    if (now > thisMinute.until) {
      thisMinute.count = 0
      thisMinute.until = now + 60000
    }
    thisMinute.count += 1
    attempts.set(key, thisMinute)
    if (thisMinute.count > 36) throw new MeetingError(429, '입장 시도가 많습니다. 1분 뒤에 다시 시도하세요.')
  }

  async function readTranscript(id) {
    if (!TRANSCRIPT_KEY.test(id)) throw new MeetingError(404, '전사록을 찾을 수 없습니다.')
    try { return JSON.parse(await readFile(join(transcriptDirectory, id + '.json'), 'utf8')) } catch (error) {
      if (error.code === 'ENOENT') throw new MeetingError(404, '전사록을 찾을 수 없습니다.')
      throw error
    }
  }

  async function handler(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Frame-Options', 'DENY')
    try {
      const { pathname } = new URL(request.url, 'http://localhost')
      if (pathname.startsWith('/api/')) {
        if (request.headers.origin && !allowedOrigin(request.headers.origin)) throw new MeetingError(403, '접속 주소를 확인하세요.')
        if (request.method === 'GET' && pathname === '/api/health') {
          respond(response, 200, { ok: true, mode, hostCodeRequired: Boolean(hostCode), hostRemembered: rememberedHost(request.headers.cookie, hostCode) })
          return
        }
        if (request.method === 'DELETE' && pathname === '/api/host/remember') {
          response.setHeader('Set-Cookie', hostCookie())
          respond(response, 200, { ok: true })
          return
        }
        const transcriptList = pathname === '/api/transcripts'
        const transcriptItem = pathname.startsWith('/api/transcripts/')
        if ((request.method === 'POST' && (transcriptList || transcriptItem)) || (request.method === 'DELETE' && transcriptItem)) {
          if (!hostCode) throw new MeetingError(503, '서버의 주최자 코드를 설정하세요.')
          limit(request)
          const data = await readJson(request)
          if (!matchesHostCode(data.hostCode, hostCode)) throw new MeetingError(403, '주최자 코드를 확인하세요.')
          if (transcriptList) {
            const names = await readdir(transcriptDirectory).catch((error) => {
              if (error.code === 'ENOENT') return []
              throw error
            })
            const cursor = typeof data.cursor === 'string' ? data.cursor : ''
            const ids = names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5))
              .filter((id) => TRANSCRIPT_KEY.test(id) && id > cursor).sort()
            const page = ids.slice(0, TRANSCRIPT_PAGE_SIZE)
            const records = await Promise.all(page.map(async (id) => {
              try {
                const { title, fileName, endedAt } = await readTranscript(id)
                return { id, title, fileName, endedAt }
              } catch (error) {
                if (error instanceof MeetingError && error.status === 404) return null
                throw error
              }
            }))
            respond(response, 200, { items: records.filter(Boolean), cursor: ids.length > page.length ? page.at(-1) : undefined })
          } else if (request.method === 'DELETE') {
            const id = pathname.slice('/api/transcripts/'.length)
            if (!TRANSCRIPT_KEY.test(id)) throw new MeetingError(404, '전사록을 찾을 수 없습니다.')
            await rm(join(transcriptDirectory, id + '.json'), { force: true })
            respond(response, 200, { ok: true })
          } else {
            const record = await readTranscript(pathname.slice('/api/transcripts/'.length))
            response.writeHead(200, transcriptHeaders(record.fileName))
            response.end(record.text)
          }
          return
        }
        if (request.method === 'POST' && (pathname === '/api/room' || pathname === '/api/join')) {
          limit(request)
          const data = await readJson(request)
          const create = pathname === '/api/room'
          const host = (request.headers.host ?? '').replace(/:\d+$/, '')
          const publicRequest = Boolean(host) && !['localhost', '127.0.0.1', '[::1]'].includes(host)
          if (create && publicRequest && !hostCode) throw new MeetingError(403, '외부 주소에서 방을 만들려면 맥북에 주최자 코드를 설정하세요.')
          const remembered = create && rememberedHost(request.headers.cookie, hostCode)
          if (create && hostCode && !remembered && !matchesHostCode(data.hostCode, hostCode)) {
            throw new MeetingError(403, '주최자 코드를 확인하세요.')
          }
          const entered = meetings.enter(data, create)
          if (create && hostCode && (remembered || data.rememberHost === true)) response.setHeader('Set-Cookie', hostCookie(hostCode))
          respond(response, create ? 201 : 200, entered)
          return
        }
        if (request.method === 'POST' && pathname === '/api/files') {
          const person = meetings.lookup(getToken(request))
          if (uploads >= 4) throw new MeetingError(429, '동시에 올라오는 자료가 많습니다. 다시 시도하세요.')
          uploads += 1
          try {
            let name
            try { name = decodeURIComponent(request.headers['x-file-name'] ?? '').trim() } catch {}
            if (!name || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new MeetingError(400, '파일 이름을 확인하세요.')
            const bytes = await readBody(request, MAX_FILE_BYTES)
            const type = checkFile(name, bytes)
            const id = randomUUID()
            const folder = join(temp, person.room.code)
            const location = join(folder, id)
            await mkdir(folder, { recursive: true })
            try {
              await writeFile(location, bytes, { flag: 'wx' })
              const file = meetings.addFile(person, { id, name, type, size: bytes.length, uploader: person.name, location })
              respond(response, 201, file)
            } catch (error) {
              await rm(location, { force: true })
              if (!meetings.rooms.has(person.room.code)) await rm(folder, { recursive: true, force: true })
              throw error
            }
          } finally {
            uploads -= 1
          }
          return
        }
        if (request.method === 'GET' && pathname.startsWith('/api/files/')) {
          const file = meetings.checkFile(meetings.lookup(getToken(request)), pathname.slice('/api/files/'.length))
          await stat(file.location)
          response.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.size, 'Cache-Control': 'private, no-store' })
          const stream = createReadStream(file.location)
          stream.on('error', () => response.destroy())
          response.on('close', () => stream.destroy())
          stream.pipe(response)
          return
        }
        respond(response, 404, { error: '요청 주소를 찾을 수 없습니다.' })
        return
      }
      if (!['GET', 'HEAD'].includes(request.method)) throw new MeetingError(405, '지원하지 않는 요청입니다.')
      const root = resolve(DIST)
      const decoded = decodeURIComponent(pathname)
      const location = resolve(root, '.' + decoded)
      if (location !== root && !location.startsWith(root + sep)) throw new MeetingError(404, '요청 주소를 찾을 수 없습니다.')
      const appPage = decoded === '/' || decoded === '/transcripts'
      const file = appPage ? join(root, 'index.html') : location
      let data
      try {
        data = await readFile(file)
      } catch (error) {
        if (appPage && error.code === 'ENOENT') throw new MeetingError(503, 'npm run build로 웹 화면을 먼저 빌드하세요.')
        if (['ENOENT', 'EISDIR'].includes(error.code)) throw new MeetingError(404, '요청 주소를 찾을 수 없습니다.')
        throw error
      }
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': data.length })
      response.end(request.method === 'HEAD' ? undefined : data)
    } catch (error) {
      if (response.headersSent) return response.destroy()
      const status = error instanceof MeetingError ? error.status : 500
      if (status === 500) console.info('Meeting server error:', error.code ?? error.name)
      respond(response, status, { error: status === 500 ? '서버 요청을 처리하지 못했습니다.' : error.message })
    }
  }

  const http = createServer({ requestTimeout: 60000 }, handler)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 })
  http.on('upgrade', (request, socket, head) => {
    if (new URL(request.url, 'http://localhost').pathname !== '/meeting' || !allowedOrigin(request.headers.origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (connection) => sockets.emit('connection', connection))
  })
  sockets.on('connection', (socket) => {
    let person
    let windowStart = Date.now()
    let count = 0
    socket.alive = true
    const login = setTimeout(() => socket.close(4003, 'Join required'), 5000)
    socket.on('pong', () => { socket.alive = true })
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      clearTimeout(login)
      if (person) meetings.detach(person, socket)
    })
    socket.on('message', (data, binary) => {
      const now = Date.now()
      if (now - windowStart > 1000) {
        count = 0
        windowStart = now
      }
      if (++count > 200) {
        socket.close(1008, 'Too many messages')
        return
      }
      if (binary) {
        if (person?.socket === socket) meetings.audio(person, data)
        return
      }
      let message
      try { message = JSON.parse(data.toString()) } catch { return }
      if (!person) {
        try {
          if (message?.type !== 'connect') throw new Error('Connect required')
          person = meetings.attach(socket, message.token)
          clearTimeout(login)
        } catch {
          socket.close(4003, 'Expired meeting')
        }
        return
      }
      if (person.socket === socket) meetings.message(person, message)
    })
  })
  const housekeeping = setInterval(() => {
    meetings.expire()
    for (const [key, entry] of attempts) if (entry.until < Date.now()) attempts.delete(key)
    for (const socket of sockets.clients) {
      if (!socket.alive) socket.terminate()
      else {
        socket.alive = false
        socket.ping()
      }
    }
  }, 2000)
  housekeeping.unref()

  return {
    http, meetings, mode, handler,
    async close() {
      clearInterval(housekeeping)
      await Promise.all(Array.from(meetings.rooms.values(), (room) => meetings.close(room)))
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      if (http.listening) await new Promise((done) => http.close(done))
      await rm(temp, { recursive: true, force: true })
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = await createMeetingServer()
  const port = Number(process.env.PORT ?? 8787)
  app.http.once('error', async (error) => {
    console.error('Cannot listen on port', port, error.code)
    await app.close()
    process.exitCode = 1
  })
  app.http.listen(port, '127.0.0.1', () => {
    console.log('SiteLingo: http://127.0.0.1:' + port + ' · ' + app.mode)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close().catch(console.error))
}
