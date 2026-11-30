import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import languages from '../shared/languages.json' with { type: 'json' }
import { AUDIO_RATE } from './translation.mjs'
import { newTranscriptId } from './transcripts.mjs'

export const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ROOM_BYTES = 100 * 1024 * 1024
export const ROOM_AGE = 4 * 60 * 60 * 1000
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const newRoomCode = () => Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')
export const normalizeRoomCode = (code) => typeof code === 'string' ? code.trim().replace(/[-\s]/g, '').toUpperCase() : ''
const inputLanguages = new Set(languages.input)
const outputLanguages = new Set(languages.output)
const validPage = (page) => Number.isInteger(page) && page >= 1 && page <= 10000
const validId = (id) => typeof id === 'string' && /^[\w-]{8,80}$/.test(id)
const validPoint = (point) => Array.isArray(point) && point.length === 2 && point.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
const wireStroke = ({ id, fileId, page, authorId, points, complete }) => ({ id, fileId, page, authorId, points, complete })
const visiblePerson = ({ id, name, spoken, receive, host, socket }) => ({ id, name, spoken, receive, host, online: Boolean(socket) })
const canReadCaption = (person, caption) => person.id === caption.speakerId ? caption.source : person.receive === caption.language
const send = (socket, message) => {
  if (socket?.readyState !== 1 || socket.bufferedAmount > 2 * 1024 * 1024) return
  socket.send(JSON.stringify(message))
}

export class MeetingError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export class Meetings {
  rooms = new Map()
  members = new Map()

  constructor({ translation = null, mode = 'off', floorMs = 10000, onRemoveFiles = async () => {},
    onTranscriptChunk = () => {}, onArchive = async () => {} } = {}) {
    this.translate = translation
    this.mode = mode
    this.floorMs = floorMs
    this.onRemoveFiles = onRemoveFiles
    this.onTranscriptChunk = onTranscriptChunk
    this.onArchive = onArchive
  }

  enter({ code, name, spoken, receive, title }, create = false, assignedCode) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40 || !inputLanguages.has(spoken) || !outputLanguages.has(receive)) {
      throw new MeetingError(400, '이름과 사용할 언어를 확인하세요.')
    }
    let room
    if (create) {
      if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 80 || /[\p{Cc}\p{Cs}]/u.test(title))) {
        throw new MeetingError(400, '회의 제목을 1~80자로 입력하세요.')
      }
      if (this.rooms.size >= 24) throw new MeetingError(429, '현재 만들 수 있는 회의방 수에 도달했습니다.')
      if (assignedCode) {
        if (this.rooms.has(assignedCode)) throw new MeetingError(409, '같은 코드의 회의방이 있습니다.')
        code = assignedCode
      } else {
        do { code = newRoomCode() } while (this.rooms.has(code))
      }
      const createdAt = Date.now()
      room = {
        code, createdAt, title: title?.trim(), transcriptId: title ? newTranscriptId(createdAt) : undefined,
        people: new Map(), files: new Map(), pageMarks: new Map(),
        presentation: null, floor: null, turns: new Map(), captions: new Map(), fileBytes: 0,
      }
      this.rooms.set(code, room)
    } else {
      room = this.rooms.get(normalizeRoomCode(code))
      if (!room || room.closing) throw new MeetingError(404, '회의방을 찾을 수 없습니다. 참가 코드를 확인하세요.')
      if (room.people.size >= 16) throw new MeetingError(429, '회의방에 입장할 수 있는 인원을 초과했습니다.')
    }
    const person = { id: randomUUID(), token: randomBytes(32).toString('base64url'), name: name.trim(), spoken, receive, host: create, room, socket: null }
    room.people.set(person.id, person)
    this.members.set(person.token, person)
    return { code: room.code, token: person.token }
  }

  lookup(token) {
    const person = typeof token === 'string' ? this.members.get(token) : undefined
    if (!person) throw new MeetingError(401, '회의방에 다시 입장하세요.')
    return person
  }

  attach(socket, token) {
    const person = this.lookup(token)
    const { room } = person
    if (person.socket && person.socket !== socket) {
      const previous = person.socket
      this.detach(person, previous)
      previous.close(4001, 'Replaced')
    }
    person.socket = socket
    const marks = Array.from(room.pageMarks.values())
    const captions = Array.from(room.captions.values()).filter((caption) => canReadCaption(person, caption))
      .sort((a, b) => a.order - b.order)
    send(socket, {
      type: 'snapshot',
      code: room.code,
      title: room.title,
      self: visiblePerson(person),
      people: Array.from(room.people.values(), visiblePerson),
      files: Array.from(room.files.values(), ({ location, ...file }) => file),
      presentation: room.presentation,
      allMarks: marks.map(({ fileId, page, generation, strokes }) => ({ fileId, page, generation, strokes: Array.from(strokes.values(), wireStroke) })),
      floor: room.floor && { id: room.floor.id, speakerId: room.floor.speakerId, name: room.floor.name },
      captions,
      mode: this.mode,
    })
    this.broadcastPeople(room)
    return person
  }

  detach(person, socket) {
    if (person.socket !== socket) return
    const { room } = person
    person.socket = null
    if (room.floor?.speakerId === person.id) this.finishTurn(room, room.floor)
    for (const marks of room.pageMarks.values()) {
      for (const stroke of marks.strokes.values()) {
        if (stroke.authorId !== person.id || stroke.complete) continue
        marks.strokes.delete(stroke.id)
        this.broadcast(room, { type: 'stroke:remove', fileId: marks.fileId, page: marks.page, id: stroke.id })
      }
    }
    this.broadcastPeople(room)
  }

  broadcast(room, message, predicate = () => true) {
    for (const person of room.people.values()) if (predicate(person)) send(person.socket, message)
  }

  broadcastPeople(room) {
    this.broadcast(room, { type: 'people', people: Array.from(room.people.values(), visiblePerson) })
  }

  checkFile(person, id) {
    const file = person.room.files.get(id)
    if (!file) throw new MeetingError(404, '이 회의방에서 자료를 찾을 수 없습니다.')
    return file
  }

  addFile(person, file) {
    const { room } = person
    if (room.closing || !this.rooms.has(room.code)) throw new MeetingError(410, '회의가 종료되었습니다.')
    if (room.files.size >= 20 || room.fileBytes + file.size > MAX_ROOM_BYTES) {
      throw new MeetingError(413, '회의방 자료 용량 한도에 도달했습니다.')
    }
    room.files.set(file.id, file)
    room.fileBytes += file.size
    const { location, ...publicFile } = file
    this.broadcast(room, { type: 'file', file: publicFile })
    return publicFile
  }

  async close(room) {
    if (room.closing || !this.rooms.has(room.code)) return
    room.closing = true
    if (room.title) {
      room.endedAt = Date.now()
      this.broadcast(room, { type: 'notice', message: '회의 전사록을 저장하는 중입니다.' }, (person) => person.host)
      for (const turn of room.turns.values()) this.finishTurn(room, turn)
      let deadline
      if (room.turns.size) await new Promise((resolve) => {
        room.onDrained = resolve
        deadline = setTimeout(resolve, 19500)
      })
      clearTimeout(deadline)
      room.onDrained = undefined
      for (const turn of room.turns.values()) for (const service of turn.services) service.transport?.abort()
      try {
        await this.onArchive(room)
      } catch (error) {
        room.closing = false
        this.broadcast(room, { type: 'notice', message: '전사록 저장에 실패했습니다. 회의 종료를 다시 눌러 주세요.' }, (person) => person.host)
        throw error
      }
    }
    this.rooms.delete(room.code)
    for (const turn of Array.from(room.turns.values())) {
      clearTimeout(turn.timer)
      turn.ending = true
      for (const service of turn.services) service.transport?.abort()
    }
    for (const person of room.people.values()) {
      send(person.socket, { type: 'room:closed', transcriptSaved: Boolean(room.title && person.host) })
      this.members.delete(person.token)
      person.socket?.close(4000, 'Meeting ended')
    }
    await this.onRemoveFiles(room)
  }

  expire() {
    for (const room of this.rooms.values()) {
      if (Date.now() - room.createdAt > ROOM_AGE) this.close(room).catch(console.error)
    }
  }

  message(person, data) {
    if (!data || typeof data.type !== 'string') return
    const { room } = person
    if (room.closing) return
    switch (data.type) {
      case 'floor:request':
        this.requestFloor(person, data.requestId)
        return
      case 'floor:release':
        if (room.floor?.speakerId === person.id && room.floor.requestId === data.requestId) this.finishTurn(room, room.floor)
        return
      case 'room:close':
        return person.host ? this.close(room).catch((error) => console.error('Room closing failed:', error.name)) : undefined
      case 'present':
        if (person.host && room.files.has(data.fileId) && validPage(data.page)) {
          room.presentation = { fileId: data.fileId, page: data.page }
          this.broadcast(room, { type: 'present', presentation: room.presentation })
        }
        return
      case 'stroke:begin':
      case 'stroke:more':
      case 'stroke:end':
      case 'stroke:undo':
      case 'stroke:clear':
        this.updateMarks(person, data)
        return
    }
  }

  requestFloor(person, requestId) {
    const { room } = person
    if (!validId(requestId)) return
    if (room.floor || room.turns.size >= 8) {
      send(person.socket, { type: 'floor:denied', requestId, reason: '다른 발언을 처리 중입니다. 잠시 후 다시 눌러주세요.' })
      return
    }
    const grantedAt = Date.now()
    room.lastTurnOrder = Math.max(grantedAt, (room.lastTurnOrder ?? 0) + 1)
    const turn = { id: randomUUID(), speakerId: person.id, name: person.name, spoken: person.spoken, receiveTargets: new Set(),
      requestId, ending: false, sawSpeech: false, grantedAt, order: room.lastTurnOrder, lastFrame: 0, services: new Set() }
    const listeners = Array.from(room.people.values()).filter((other) => other.id !== person.id && other.socket)
    for (const listener of listeners) turn.receiveTargets.add(listener.receive)
    room.floor = turn
    room.turns.set(turn.id, turn)
    this.watchFloor(room, turn)
    this.broadcast(room, { type: 'turn:start', id: turn.id, name: person.name, speakerId: person.id })
    send(person.socket, { type: 'floor:granted', id: turn.id, requestId })
  }

  watchFloor(room, turn) {
    const remaining = this.floorMs - (Date.now() - (turn.lastFrame || turn.grantedAt))
    if (remaining <= 0) {
      this.finishTurn(room, turn)
      return
    }
    turn.timer = setTimeout(() => this.watchFloor(room, turn), remaining)
    turn.timer.unref?.()
  }

  startTranslation(person, turn) {
    const { room } = person
    if (!this.translate) {
      this.broadcast(room, { type: 'notice', message: '실제 통역을 시작하려면 서버에 OpenAI API 키를 설정하세요.' })
      return
    }
    const targets = [...turn.receiveTargets].filter((language) => language !== person.spoken)
    const sourceOnly = targets.length === 0
    // Translation sessions still need a valid output when we only use their source transcript.
    if (sourceOnly) targets.push(person.spoken === 'ko' ? 'en' : 'ko')
    let needsTranscription = true
    for (const language of targets) {
      const transcribe = needsTranscription
      const service = { transport: null }
      turn.services.add(service)
      const notice = (message) => this.broadcast(room, { type: 'notice', message },
        (listener) => listener.id === person.id || listener.receive === language || (transcribe && listener.receive === person.spoken))
      try {
        service.transport = this.translate({
          language, sourceLanguage: person.spoken, transcribe, speakerId: person.id,
          onAudio: (audio) => {
            if (!sourceOnly) this.sendAudio(room, turn, language, audio)
          },
          onCaption: (delta, source) => {
            if (source ? transcribe : !sourceOnly) this.addCaption(room, turn, source ? person.spoken : language, delta, source)
          },
          onComplete: () => {
            if (turn.services.delete(service) && turn.ending && turn.services.size === 0) this.completeTurn(room, turn)
          },
          onError: notice,
        })
        if (turn.services.has(service)) needsTranscription = false
      } catch {
        turn.services.delete(service)
        notice('통역 서비스에 연결하지 못했습니다.')
      }
    }
  }

  audio(person, bytes) {
    const { room } = person
    const turn = room.floor
    if (turn?.speakerId !== person.id || bytes.length < 2 || bytes.length % 2 || bytes.length > AUDIO_RATE * 2 / 2) return
    const now = Date.now()
    if (!turn.sawSpeech) {
      for (let pos = 0; pos < bytes.length; pos += 2) {
        if (Math.abs(bytes.readInt16LE(pos)) < 450) continue
        this.broadcast(room, { type: 'turn:input', id: turn.id, serverTime: now })
        turn.sawSpeech = true
        break
      }
    }
    const firstFrame = turn.lastFrame === 0
    turn.lastFrame = now
    if (firstFrame) this.startTranslation(person, turn)
    if (turn.receiveTargets.has(person.spoken)) this.sendAudio(room, turn, person.spoken, bytes.toString('base64'), true)
    for (const service of turn.services) service.transport?.append(bytes)
  }

  sendAudio(room, turn, language, audio, source = false) {
    this.broadcast(room, { type: 'audio', id: turn.id, speakerId: turn.speakerId, source, audio },
      (person) => person.id !== turn.speakerId && person.receive === language)
  }

  addCaption(room, turn, language, delta, source) {
    if (!delta) return
    if (source && room.title) this.onTranscriptChunk(room, turn, delta)
    const key = turn.id + '/' + language
    const item = room.captions.get(key) ?? { id: turn.id, speakerId: turn.speakerId, name: turn.name, text: '', language, source, order: turn.order }
    if (item.text.length >= 14000) return
    item.text += delta.slice(0, 14000 - item.text.length)
    room.captions.set(key, item)
    if (room.captions.size > 120) room.captions.delete(room.captions.keys().next().value)
    this.broadcast(room, { type: 'caption', caption: item }, (person) => canReadCaption(person, item))
  }

  finishTurn(room, turn) {
    if (turn.ending) return
    turn.ending = true
    clearTimeout(turn.timer)
    if (room.floor === turn) {
      room.floor = null
      this.broadcast(room, { type: 'floor:released', id: turn.id })
    }
    if (turn.services.size === 0) this.completeTurn(room, turn)
    else for (const service of turn.services) service.transport?.end()
  }

  completeTurn(room, turn) {
    if (room.turns.delete(turn.id)) this.broadcast(room, { type: 'turn:done', id: turn.id })
    if (room.turns.size === 0) room.onDrained?.()
  }

  updateMarks(person, data) {
    const { room } = person
    const { fileId, page } = data
    if (!room.files.has(fileId) || !validPage(page)) return
    if (data.type === 'stroke:clear' && !person.host) return
    const key = fileId + '/' + page
    let marks = room.pageMarks.get(key)
    if (!marks) {
      if (room.pageMarks.size >= 100) return
      marks = { fileId, page, generation: 0, strokes: new Map() }
      room.pageMarks.set(key, marks)
    }
    const { id } = data
    const stroke = marks.strokes.get(id)
    switch (data.type) {
      case 'stroke:begin': {
        if (data.generation !== marks.generation || !validId(id) || stroke || marks.strokes.size >= 150 || !validPoint(data.point)) return
        const item = { id, fileId, page, authorId: person.id, points: [data.point], complete: false }
        marks.strokes.set(id, item)
        this.broadcast(room, { type: 'stroke:begin', stroke: wireStroke(item) })
        break
      }
      case 'stroke:more':
        if (stroke?.authorId !== person.id || stroke.complete || !Array.isArray(data.points) || data.points.length > 32 || !data.points.every(validPoint)) return
        {
          const points = data.points.slice(0, 600 - stroke.points.length)
          if (points.length === 0) return
          stroke.points.push(...points)
          this.broadcast(room, { type: 'stroke:more', fileId, page, id, points })
        }
        break
      case 'stroke:end':
        if (stroke?.authorId !== person.id || stroke.complete) return
        if (data.cancel === true) {
          marks.strokes.delete(id)
          this.broadcast(room, { type: 'stroke:remove', fileId, page, id })
        } else {
          stroke.complete = true
          this.broadcast(room, { type: 'stroke:end', fileId, page, id })
        }
        break
      case 'stroke:undo': {
        const own = Array.from(marks.strokes.values()).findLast((item) => item.authorId === person.id && item.complete)
        if (!own) return
        marks.strokes.delete(own.id)
        this.broadcast(room, { type: 'stroke:remove', fileId, page, id: own.id })
        break
      }
      case 'stroke:clear':
        marks.strokes.clear()
        marks.generation += 1
        this.broadcast(room, { type: 'stroke:clear', fileId, page, generation: marks.generation })
        break
    }
  }
}
