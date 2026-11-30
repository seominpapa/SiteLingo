import { DurableObject } from 'cloudflare:workers'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { MAX_FILE_BYTES, MeetingError, Meetings, newRoomCode, normalizeRoomCode, ROOM_AGE } from '../server/rooms.mjs'
import { checkFile } from '../server/files.mjs'
import { hostCookie, matchesHostCode, rememberedHost } from '../server/host-auth.mjs'
import { translationProvider } from '../server/translation.mjs'
import { buildTranscript, transcriptHeaders, TRANSCRIPT_KEY, TRANSCRIPT_PAGE_SIZE } from '../server/transcripts.mjs'
import { connectTranslation } from './translation.mjs'
import { staticResponse } from './assets.mjs'

const ROOM_CODE = /^[A-HJ-NP-Z2-9]{8}$/
const MEMBER_SECRET = /^[A-Za-z0-9_-]{43}$/
const JSON_LIMIT = 4096
const TRANSCRIPT_PREFIX = 'transcripts/'
function respond(status, value, cookie) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  if (cookie) headers['Set-Cookie'] = cookie
  return Response.json(value, { status, headers })
}
const error = (status, message) => respond(status, { error: message })
const mode = (env) => env.TRANSLATION_MODE === 'mock' ? 'mock' : env.OPENAI_API_KEY ? 'live' : 'off'

function memberToken(request) {
  const parts = request.headers.get('Authorization')?.match(/^Bearer ([A-Z2-9]{8})\.([A-Za-z0-9_-]{43})$/)
  if (!parts || !ROOM_CODE.test(parts[1])) throw new MeetingError(401, '회의방에 다시 입장하세요.')
  return { code: parts[1], token: parts[2] }
}

async function readBytes(request, limit) {
  const length = Number(request.headers.get('Content-Length'))
  if (length > limit) throw new MeetingError(413, '허용 크기를 초과했습니다.')
  if (!request.body) return Buffer.alloc(0)
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        throw new MeetingError(413, '허용 크기를 초과했습니다.')
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks, size)
}

async function readJson(request) {
  const data = await readBytes(request, JSON_LIMIT)
  try {
    const parsed = JSON.parse(data.toString())
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new MeetingError(400, '요청 형식을 확인하세요.')
}

function checkedIssue(problem) {
  if (problem instanceof MeetingError) return error(problem.status, problem.message)
  console.error(JSON.stringify({ event: 'site_lingo_request_error', error: problem?.name ?? 'unknown' }))
  return error(500, '서버 요청을 처리하지 못했습니다.')
}

async function authorizeHost(request, env, provided) {
  const client = createHash('sha256').update(request.headers.get('CF-Connecting-IP') ?? 'unknown').digest('hex')
  const access = await env.ROOMS.getByName('transcript-access').authorizeHost(client, provided)
  if (access === 429) throw new MeetingError(429, '입력 시도가 많습니다. 잠시 뒤 다시 시도하세요.')
  if (access !== 200) throw new MeetingError(403, '주최자 코드를 확인하세요.')
}

async function gateway(request, env, ctx) {
  const url = new URL(request.url)
  if (url.pathname === '/meeting') {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return error(426, 'WebSocket 연결이 필요합니다.')
    if (request.headers.get('Origin') !== url.origin) return error(403, '접속 주소를 확인하세요.')
    const code = normalizeRoomCode(url.searchParams.get('room'))
    if (!ROOM_CODE.test(code)) return error(404, '회의방을 찾을 수 없습니다.')
    return env.ROOMS.getByName(code).fetch(request)
  }
  if (!url.pathname.startsWith('/api/')) {
    return staticResponse(url.pathname === '/transcripts' ? new Request(new URL('/', url), request) : request, env, ctx)
  }
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) return error(403, '접속 주소를 확인하세요.')
  if (request.method === 'GET' && url.pathname === '/api/health') {
    return respond(200, { ok: true, mode: mode(env), runtime: 'cloudflare', hostCodeRequired: true,
      hostRemembered: rememberedHost(request.headers.get('Cookie'), env.SITE_LINGO_HOST_CODE) })
  }
  if (request.method === 'DELETE' && url.pathname === '/api/host/remember') {
    return respond(200, { ok: true }, hostCookie())
  }
  const transcriptList = url.pathname === '/api/transcripts'
  const transcriptItem = url.pathname.startsWith('/api/transcripts/')
  if ((request.method === 'POST' && (transcriptList || transcriptItem)) || (request.method === 'DELETE' && transcriptItem)) {
    if (!env.SITE_LINGO_HOST_CODE) return error(503, '서버의 주최자 코드를 설정하세요.')
    const data = await readJson(request)
    await authorizeHost(request, env, data.hostCode)
    if (transcriptList) {
      const listed = await env.ROOM_FILES.list({ prefix: TRANSCRIPT_PREFIX, limit: TRANSCRIPT_PAGE_SIZE,
        include: ['customMetadata'], cursor: typeof data.cursor === 'string' ? data.cursor : undefined })
      const items = listed.objects.map((record) => ({ id: record.key.slice(TRANSCRIPT_PREFIX.length, -4),
        title: record.customMetadata.title, fileName: record.customMetadata.fileName, endedAt: Number(record.customMetadata.endedAt) }))
      return respond(200, { items, cursor: listed.truncated ? listed.cursor : undefined })
    }
    const id = url.pathname.slice('/api/transcripts/'.length)
    if (!TRANSCRIPT_KEY.test(id)) return error(404, '전사록을 찾을 수 없습니다.')
    const key = TRANSCRIPT_PREFIX + id + '.txt'
    if (request.method === 'DELETE') {
      await env.ROOM_FILES.delete(key)
      return respond(200, { ok: true })
    }
    const record = await env.ROOM_FILES.get(key)
    if (!record) return error(404, '전사록을 찾을 수 없습니다.')
    return new Response(record.body, { headers: transcriptHeaders(record.customMetadata.fileName) })
  }
  if (request.method === 'POST' && url.pathname === '/api/room') {
    if (!env.SITE_LINGO_HOST_CODE) return error(503, '서버의 주최자 코드를 설정하세요.')
    const data = await readJson(request)
    const remembered = rememberedHost(request.headers.get('Cookie'), env.SITE_LINGO_HOST_CODE)
    if (!remembered) await authorizeHost(request, env, data.hostCode)
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = newRoomCode()
      const result = await env.ROOMS.getByName(code).create(code, { name: data.name, spoken: data.spoken, receive: data.receive, title: data.title })
      if (result?.error) return error(result.status, result.error)
      if (result) return respond(201, result, remembered || data.rememberHost === true ? hostCookie(env.SITE_LINGO_HOST_CODE) : undefined)
    }
    return error(503, '회의방을 다시 만들어주세요.')
  }
  if (request.method === 'POST' && url.pathname === '/api/join') {
    const data = await readJson(request)
    const code = normalizeRoomCode(data.code)
    if (!ROOM_CODE.test(code)) return error(404, '회의방을 찾을 수 없습니다. 참가 코드를 확인하세요.')
    const result = await env.ROOMS.getByName(code).join({ name: data.name, spoken: data.spoken, receive: data.receive, code })
    return result.error ? error(result.status, result.error) : respond(200, result)
  }
  if ((request.method === 'POST' && url.pathname === '/api/files') || (request.method === 'GET' && /^\/api\/files\/[\w-]+$/.test(url.pathname))) {
    const { code } = memberToken(request)
    return env.ROOMS.getByName(code).fetch(request)
  }
  return error(404, '요청 주소를 찾을 수 없습니다.')
}

export default {
  async fetch(request, env, ctx) {
    try { return await gateway(request, env, ctx) } catch (problem) { return checkedIssue(problem) }
  },
}

export class MeetingRoom extends DurableObject {
  uploads = 0

  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS pages (key TEXT PRIMARY KEY, file_id TEXT NOT NULL, page INTEGER NOT NULL, generation INTEGER NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS strokes (id TEXT NOT NULL, page_key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (page_key,id))')
    this.sql.exec('CREATE INDEX IF NOT EXISTS strokes_page ON strokes(page_key)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS transcript_lines (id TEXT PRIMARY KEY, "order" INTEGER, at INTEGER, name TEXT, text TEXT)')
    this.meetings = new Meetings({
      mode: mode(env),
      translation: translationProvider({ mode: mode(env), apiKey: env.OPENAI_API_KEY, connect: connectTranslation }),
      onRemoveFiles: (room) => this.disposeRoom(room),
      onTranscriptChunk: (_room, turn, delta) => this.sql.exec(
        'INSERT INTO transcript_lines (id,"order",at,name,text) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text = text || excluded.text',
        turn.id, turn.order, turn.grantedAt, turn.name, delta),
      onArchive: (room) => this.archive(room),
    })
    this.room = this.restore()
  }

  restore() {
    const row = this.sql.exec('SELECT data FROM room WHERE id=1').toArray()[0]
    if (!row) return null
    const saved = JSON.parse(row.data)
    const room = {
      code: saved.code, createdAt: saved.createdAt, people: new Map(), files: new Map(saved.files),
      title: saved.title, transcriptId: saved.transcriptId,
      pageMarks: new Map(), presentation: saved.presentation, floor: null, turns: new Map(), captions: new Map(),
      fileBytes: saved.fileBytes,
    }
    for (const item of saved.people) {
      const person = { ...item, room, socket: null }
      room.people.set(person.id, person)
      this.meetings.members.set(person.token, person)
    }
    for (const socket of this.ctx.getWebSockets()) {
      const member = this.meetings.members.get(socket.deserializeAttachment()?.token)
      if (member && socket.readyState === 1) member.socket = socket
    }
    for (const row of this.sql.exec('SELECT * FROM pages')) {
      room.pageMarks.set(row.key, { fileId: row.file_id, page: row.page, generation: row.generation, strokes: new Map() })
    }
    for (const row of this.sql.exec('SELECT * FROM strokes ORDER BY rowid')) {
      const stroke = JSON.parse(row.data)
      if (stroke.complete || room.people.get(stroke.authorId)?.socket) room.pageMarks.get(row.page_key)?.strokes.set(stroke.id, stroke)
      else this.sql.exec('DELETE FROM strokes WHERE id=? AND page_key=?', stroke.id, row.page_key)
    }
    this.meetings.rooms.set(room.code, room)
    return room
  }

  saveRoom() {
    const { code, createdAt, files, fileBytes, presentation, people, title, transcriptId } = this.room
    const saved = {
      code, createdAt, presentation, fileBytes, title, transcriptId, files: Array.from(files),
      people: Array.from(people.values(), ({ room, socket, ...member }) => member),
    }
    this.sql.exec('INSERT INTO room (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', JSON.stringify(saved))
  }

  authorizeHost(client, provided) {
    this.sql.exec('CREATE TABLE IF NOT EXISTS host_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window INTEGER NOT NULL)')
    const window = Math.floor(Date.now() / 900000)
    const key = 'client:' + client
    this.sql.exec('DELETE FROM host_attempts WHERE window < ?', window)
    const failures = (name) => this.sql.exec('SELECT count FROM host_attempts WHERE key = ?', name).toArray()[0]?.count ?? 0
    if (failures(key) >= 8 || failures('global') >= 80) return 429
    if (matchesHostCode(provided, this.env.SITE_LINGO_HOST_CODE)) {
      this.sql.exec('DELETE FROM host_attempts WHERE key = ?', key)
      return 200
    }
    for (const name of [key, 'global']) this.sql.exec(
      'INSERT INTO host_attempts (key,count,window) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count = count + 1', name, window)
    return 403
  }

  async archive(room) {
    const { id, title, endedAt, fileName, text } = buildTranscript(room, this.sql.exec('SELECT "order",at,name,text FROM transcript_lines'))
    await this.env.ROOM_FILES.put(TRANSCRIPT_PREFIX + id + '.txt', text, {
      httpMetadata: { contentType: 'text/plain; charset=utf-8' }, customMetadata: { title, fileName, endedAt: String(endedAt) },
    })
  }

  async create(code, data) {
    if (this.room || this.sql.exec('SELECT 1 FROM room WHERE id=1').toArray().length) return null
    // Close/expiry and the room record precede any awaits, so creation remains atomic.
    let token
    try { ({ token } = this.meetings.enter(data, true, code)) } catch (problem) {
      if (problem instanceof MeetingError) return { error: problem.message, status: problem.status }
      throw problem
    }
    this.room = this.meetings.rooms.get(code)
    this.saveRoom()
    await this.ctx.storage.setAlarm(this.room.createdAt + ROOM_AGE)
    return { code, token: code + '.' + token }
  }

  async join(data) {
    try {
      if (!this.room || this.room.createdAt + ROOM_AGE <= Date.now()) return { status: 404, error: '회의방을 찾을 수 없습니다. 참가 코드를 확인하세요.' }
      const { code, token } = this.meetings.enter(data)
      this.saveRoom()
      return { code, token: code + '.' + token }
    } catch (problem) {
      if (problem instanceof MeetingError) return { status: problem.status, error: problem.message }
      throw problem
    }
  }

  async fetch(request) {
    try {
      const url = new URL(request.url)
      if (!this.room || this.room.createdAt + ROOM_AGE <= Date.now()) return error(404, '회의방을 찾을 수 없습니다.')
      if (url.pathname === '/meeting') {
        if (this.ctx.getWebSockets().length >= 24) return error(429, '회의 접속 수가 많습니다. 잠시 후 다시 시도하세요.')
        const [client, server] = Object.values(new WebSocketPair())
        this.ctx.acceptWebSocket(server)
        server.serializeAttachment({ token: null, count: 0, windowStart: 0 })
        setTimeout(() => {
          if (!server.deserializeAttachment()?.token && server.readyState === 1) server.close(4003, 'Join required')
        }, 5000)
        return new Response(null, { status: 101, webSocket: client })
      }
      const { code, token } = memberToken(request)
      const person = this.meetings.lookup(token)
      if (code !== this.room.code) throw new MeetingError(401, '회의방에 다시 입장하세요.')
      if (request.method === 'POST') return await this.upload(person, request)
      const file = this.meetings.checkFile(person, url.pathname.slice('/api/files/'.length))
      const object = await this.env.ROOM_FILES.get(file.location)
      if (!object) return error(404, '이 회의방에서 자료를 찾을 수 없습니다.')
      return new Response(object.body, { headers: {
        'Content-Type': file.type, 'Content-Length': String(file.size),
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      } })
    } catch (problem) { return checkedIssue(problem) }
  }

  async upload(person, request) {
    if (this.uploads >= 3) return error(429, '동시에 올라오는 자료가 많습니다. 다시 시도하세요.')
    this.uploads++
    let location
    try {
      let name
      try { name = decodeURIComponent(request.headers.get('X-File-Name') ?? '').trim() } catch {}
      if (!name || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new MeetingError(400, '파일 이름을 확인하세요.')
      const bytes = await readBytes(request, MAX_FILE_BYTES)
      const type = checkFile(name, bytes)
      const id = randomUUID()
      location = 'rooms/' + person.room.code + '/' + id
      await this.env.ROOM_FILES.put(location, bytes, { httpMetadata: { contentType: type } })
      const file = this.meetings.addFile(person, { id, name, type, size: bytes.length, uploader: person.name, location })
      this.saveRoom()
      return respond(201, file)
    } catch (problem) {
      if (location) await this.env.ROOM_FILES.delete(location).catch(() => {})
      throw problem
    } finally { this.uploads-- }
  }

  webSocketMessage(socket, message) {
    if (!this.room || socket.readyState !== 1) return
    const session = socket.deserializeAttachment()
    const now = Date.now()
    if (now - session.windowStart > 1000) {
      session.count = 0
      session.windowStart = now
    }
    if (++session.count > 200) return socket.close(1008, 'Too many messages')
    socket.serializeAttachment(session)
    if (typeof message !== 'string') {
      const person = this.meetings.members.get(session.token)
      if (person?.socket === socket && message.byteLength <= 32 * 1024) this.meetings.audio(person, Buffer.from(message))
      return
    }
    if (message.length > 32 * 1024) return socket.close(1009, 'Message too large')
    let data
    try { data = JSON.parse(message) } catch { return }
    if (!session.token) {
      const prefix = this.room.code + '.'
      const token = typeof data?.token === 'string' && data.token.startsWith(prefix) ? data.token.slice(prefix.length) : ''
      try {
        if (data?.type !== 'connect' || !MEMBER_SECRET.test(token)) throw new Error('Connect required')
        this.meetings.attach(socket, token)
        socket.serializeAttachment({ ...session, token })
      } catch {
        socket.close(4003, 'Expired meeting')
      }
      return
    }
    const person = this.meetings.members.get(session.token)
    if (person?.socket !== socket) return
    const key = data?.fileId + '/' + data?.page
    if (data?.type === 'room:close') return this.meetings.message(person, data)
    if (data?.type?.startsWith?.('stroke:')) {
      const before = this.room.pageMarks.get(key)
      const undone = data.type === 'stroke:undo'
        ? Array.from(before?.strokes.values() ?? []).findLast((item) => item.authorId === person.id && item.complete) : null
      this.meetings.message(person, data)
      this.saveStrokeChange(key, data, undone)
    } else {
      const presentation = this.room.presentation
      this.meetings.message(person, data)
      if (this.room && this.room.presentation !== presentation) this.saveRoom()
    }
  }

  saveStrokeChange(key, data, undone) {
    const mark = this.room.pageMarks.get(key)
    if (!mark) return
    this.sql.exec('INSERT INTO pages (key,file_id,page,generation) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET generation=excluded.generation', key, mark.fileId, mark.page, mark.generation)
    if (data.type === 'stroke:clear') {
      if (mark.strokes.size === 0) this.sql.exec('DELETE FROM strokes WHERE page_key=?', key)
      return
    }
    if (data.type === 'stroke:undo') {
      if (undone && !mark.strokes.has(undone.id)) this.sql.exec('DELETE FROM strokes WHERE id=? AND page_key=?', undone.id, key)
      return
    }
    const stroke = mark.strokes.get(data.id)
    if (stroke) this.sql.exec('INSERT INTO strokes (id,page_key,data) VALUES (?, ?, ?) ON CONFLICT(page_key,id) DO UPDATE SET data=excluded.data', stroke.id, key, JSON.stringify(stroke))
    else if (data.type === 'stroke:end' && typeof data.id === 'string') this.sql.exec('DELETE FROM strokes WHERE id=? AND page_key=?', data.id, key)
  }

  webSocketClose(socket) {
    const person = this.meetings.members.get(socket.deserializeAttachment()?.token)
    if (person?.socket !== socket) return
    this.meetings.detach(person, socket)
    for (const row of this.sql.exec('SELECT id, page_key, data FROM strokes')) {
      const stroke = JSON.parse(row.data)
      if (!stroke.complete && stroke.authorId === person.id) this.sql.exec('DELETE FROM strokes WHERE id=? AND page_key=?', row.id, row.page_key)
    }
  }

  webSocketError(socket) { this.webSocketClose(socket) }

  async alarm() {
    if (this.room) await this.meetings.close(this.room)
    else await this.finishCleanup()
  }

  async disposeRoom(room) {
    this.room = null
    const files = Array.from(room.files.values(), (file) => file.location)
    this.sql.exec('CREATE TABLE IF NOT EXISTS cleanup (key TEXT PRIMARY KEY)')
    this.ctx.storage.transactionSync(() => {
      for (const location of files) this.sql.exec('INSERT OR IGNORE INTO cleanup (key) VALUES (?)', location)
      this.sql.exec('DELETE FROM room')
      this.sql.exec('DELETE FROM strokes')
      this.sql.exec('DELETE FROM pages')
      this.sql.exec('DELETE FROM transcript_lines')
    })
    await this.finishCleanup()
  }

  async finishCleanup() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS cleanup (key TEXT PRIMARY KEY)')
    const files = Array.from(this.sql.exec('SELECT key FROM cleanup'), ({ key }) => key)
    try {
      if (files.length) {
        await this.env.ROOM_FILES.delete(files)
        this.sql.exec('DELETE FROM cleanup')
      }
      if (!this.room) await this.ctx.storage.deleteAlarm()
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + 60000)
    }
  }
}
