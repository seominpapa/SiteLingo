import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import languages from '../shared/languages.json' with { type: 'json' }
import { createMeetingServer } from '../server/index.mjs'
import { Meetings } from '../server/rooms.mjs'
import { translationProvider } from '../server/translation.mjs'
import { samplePdf } from './sample-pdf.mjs'

class Peer {
  readyState = 1
  messages = []
  send(message) { this.messages.push(JSON.parse(message)) }
  close() { this.readyState = 3 }
  get(type) { return this.messages.filter((event) => event.type === type) }
}

const ko = { name: 'Mac', spoken: 'ko', receive: 'ko' }
const en = { name: 'iPhone', spoken: 'en', receive: 'en' }
const en2 = { ...en, name: 'Galaxy' }
const pcm = Buffer.from([0, 16, 0, 16])
const newSpeaker = (meeting, person, requestId) => meeting.message(person, { type: 'floor:request', requestId })
const endSpeaker = (meeting, person, requestId) => meeting.message(person, { type: 'floor:release', requestId })

function person(meeting, form, code) {
  const session = meeting.enter({ ...form, code }, !code)
  const peer = new Peer()
  const member = meeting.attach(peer, session.token)
  return { ...session, peer, member }
}

test('three independent room sessions arbitrate the floor and share translations by receive language', async () => {
  let opened = 0
  const mock = translationProvider({ mode: 'mock' })
  const meeting = new Meetings({ translation(options) { opened += 1; return mock(options) }, mode: 'mock' })
  const mac = person(meeting, ko)
  const iphone = person(meeting, en, mac.code)
  const galaxy = person(meeting, en2, mac.code)
  assert.equal(mac.peer.get('people').at(-1).people.filter((it) => it.online).length, 3)
  newSpeaker(meeting, mac.member, 'requestMac')
  newSpeaker(meeting, iphone.member, 'requestPhone')
  assert.equal(iphone.peer.get('floor:denied').length, 1)
  const first = mac.peer.get('floor:granted').at(-1).id
  meeting.audio(iphone.member, pcm)
  assert.equal(opened, 0)
  meeting.audio(mac.member, pcm)
  assert.equal(opened, 1)
  assert.equal(mac.peer.get('audio').length, 0)
  assert.equal(mac.peer.get('caption').at(-1).caption.source, true)
  assert.equal(mac.peer.get('caption').at(-1).caption.language, 'ko')
  assert.match(mac.peer.get('caption').at(-1).caption.text, /모의 원문/)
  assert.equal(iphone.peer.get('caption').at(-1).caption.source, false)
  assert.equal(iphone.peer.get('audio')[0].audio, galaxy.peer.get('audio')[0].audio)
  assert.match(galaxy.peer.get('caption').at(-1).caption.text, /D25 rebar/)
  assert.equal(galaxy.peer.get('turn:input').length, 1)
  endSpeaker(meeting, mac.member, 'requestMac')
  newSpeaker(meeting, iphone.member, 'requestNext')
  assert.equal(iphone.peer.get('floor:granted').length, 1)
  meeting.audio(iphone.member, pcm)
  assert.equal(opened, 2)
  assert.match(mac.peer.get('caption').at(-1).caption.text, /철근 D25/)
  assert.equal(galaxy.peer.get('audio').at(-1).source, true)
  assert.equal(galaxy.peer.get('audio').at(-1).audio, pcm.toString('base64'))
  assert.equal(galaxy.peer.get('caption').at(-1).caption.source, true)
  await wait(65)
  const tail = galaxy.peer.get('caption').find((it) => it.caption.id === first && it.caption.text.endsWith('done'))
  assert.equal(tail.caption.name, 'Mac')
  assert.equal(meeting.lookup(mac.token).room.floor.speakerId, iphone.member.id)
  await meeting.close(mac.member.room)
})

test('a speaker receives their own source captions in speech order even if an earlier turn transcribes late', async () => {
  const transcripts = []
  const meeting = new Meetings({ translation({ transcribe, onCaption, onComplete }) {
    assert.equal(transcribe, true)
    transcripts.push(onCaption)
    return { append() {}, end() {}, abort: onComplete }
  } })
  const host = person(meeting, { ...ko, receive: 'en' })
  newSpeaker(meeting, host.member, 'firstTurn')
  meeting.audio(host.member, pcm)
  endSpeaker(meeting, host.member, 'firstTurn')
  const listener = person(meeting, en, host.code)
  newSpeaker(meeting, host.member, 'secondTurn')
  meeting.audio(host.member, pcm)
  transcripts[1]('두 번째 발언', true)
  transcripts[1]('Second line', false)
  transcripts[0]('첫 번째 발언', true)
  assert.deepEqual(host.peer.get('caption').map(({ caption }) => [caption.language, caption.text]), [
    ['ko', '두 번째 발언'], ['ko', '첫 번째 발언'],
  ])
  assert.deepEqual(listener.peer.get('caption').map(({ caption }) => caption.text), ['Second line'])
  const resumed = new Peer()
  meeting.attach(resumed, host.token)
  assert.deepEqual(resumed.get('snapshot')[0].captions.map((caption) => caption.text), ['첫 번째 발언', '두 번째 발언'])
  await meeting.close(host.member.room)
})

test('documented input and output menus differ and each active target uses a shared translation', async () => {
  assert.equal(new Set(languages.input).size, 74)
  assert.equal(new Set(languages.output).size, 13)
  assert.ok(languages.output.every((language) => languages.input.includes(language)))
  const providers = new Map()
  const meeting = new Meetings({ translation(options) {
    assert.ok(!providers.has(options.language))
    const state = { ...options, input: [], ended: false }
    providers.set(options.language, state)
    return { append: (chunk) => state.input.push(chunk), end() { state.ended = true }, abort: options.onComplete }
  } })
  const host = person(meeting, { name: 'Arabic speaker', spoken: 'ar', receive: 'ko' })
  const firstJapanese = person(meeting, { ...en, receive: 'ja' }, host.code)
  const secondJapanese = person(meeting, { ...en2, receive: 'ja' }, host.code)
  const german = person(meeting, { ...en, receive: 'de' }, host.code)
  assert.throws(() => meeting.enter({ ...en, receive: 'ar', code: host.code }), { status: 400 })
  assert.throws(() => meeting.enter({ ...en, spoken: 'xx', code: host.code }), { status: 400 })
  newSpeaker(meeting, host.member, 'multilingual-turn')
  meeting.audio(host.member, pcm)
  assert.deepEqual([...providers.keys()], ['ja', 'de'])
  const ja = providers.get('ja')
  const de = providers.get('de')
  assert.deepEqual([ja.transcribe, de.transcribe], [true, false])
  assert.deepEqual([ja.input, de.input], [[pcm], [pcm]])
  ja.onCaption('مرحبا', true)
  ja.onCaption('こんにちは', false)
  de.onCaption('Hallo', false)
  ja.onAudio('amE=')
  de.onAudio('ZGU=')
  assert.deepEqual(host.peer.get('caption').map(({ caption }) => caption.text), ['مرحبا'])
  assert.equal(host.peer.get('audio').length, 0)
  assert.deepEqual(firstJapanese.peer.get('caption'), secondJapanese.peer.get('caption'))
  assert.deepEqual(firstJapanese.peer.get('audio'), secondJapanese.peer.get('audio'))
  assert.equal(firstJapanese.peer.get('caption')[0].caption.language, 'ja')
  assert.equal(german.peer.get('caption')[0].caption.language, 'de')
  assert.equal(german.peer.get('audio')[0].audio, 'ZGU=')
  endSpeaker(meeting, host.member, 'multilingual-turn')
  assert.ok(ja.ended && de.ended)
  ja.onComplete()
  assert.equal(host.peer.get('turn:done').length, 0)
  de.onComplete()
  assert.equal(host.peer.get('turn:done').length, 1)
  await meeting.close(host.member.room)
})

test('disconnect and same-tab reattachment release the floor and preserve room identity', async () => {
  const meeting = new Meetings({ floorMs: 30 })
  const mac = person(meeting, ko)
  const iphone = person(meeting, en, mac.code)
  newSpeaker(meeting, mac.member, 'requestMac')
  const replacement = new Peer()
  assert.equal(meeting.attach(replacement, mac.token), mac.member)
  assert.equal(mac.peer.readyState, 3)
  assert.equal(iphone.peer.get('floor:released').length, 1)
  newSpeaker(meeting, iphone.member, 'requestPhone')
  await wait(45)
  assert.equal(mac.member.room.floor, null)
  await meeting.close(mac.member.room)
  assert.throws(() => meeting.lookup(mac.token), { status: 401 })
})

test('audio keeps the floor granted until the client stops sending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date() })
  const meeting = new Meetings()
  const mac = person(meeting, ko)
  const iphone = person(meeting, en, mac.code)
  newSpeaker(meeting, mac.member, 'requestMac')
  for (let i = 0; i < 11; i++) {
    t.mock.timers.tick(9000)
    assert.equal(mac.member.room.floor?.speakerId, mac.member.id)
    meeting.audio(mac.member, Buffer.alloc(4))
  }
  const latestJoin = new Peer()
  meeting.attach(latestJoin, iphone.token)
  assert.equal(latestJoin.get('snapshot')[0].floor.name, mac.member.name)
  t.mock.timers.tick(10000)
  assert.equal(mac.member.room.floor, null)
  await meeting.close(mac.member.room)
})

test('participants can draw simultaneously, undo only their work and recover the presented page and marks', async () => {
  const meeting = new Meetings()
  const mac = person(meeting, ko)
  const iphone = person(meeting, en, mac.code)
  const galaxy = person(meeting, en2, mac.code)
  meeting.addFile(galaxy.member, { id: 'file0001', name: '도면.pdf', size: 47, type: 'application/pdf', uploader: 'Galaxy', location: '/tmp/test' })
  const position = { fileId: 'file0001', page: 2 }
  meeting.message(galaxy.member, { type: 'present', ...position })
  assert.equal(mac.peer.get('present').length, 0)
  meeting.message(mac.member, { type: 'present', ...position })
  assert.deepEqual(galaxy.peer.get('present').at(-1).presentation, position)
  newSpeaker(meeting, mac.member, 'requestMac')
  for (const [id, user] of [['stroke01', iphone], ['stroke02', galaxy]]) {
    meeting.message(user.member, { type: 'stroke:begin', ...position, id, generation: 0, point: [0.25, 0.65] })
    meeting.message(user.member, { type: 'stroke:more', ...position, id, points: [[0.5, 0.9], [0.6, 1]] })
  }
  assert.deepEqual(mac.peer.get('stroke:more').at(-1).points, [[0.5, 0.9], [0.6, 1]])
  assert.equal(mac.member.room.floor?.speakerId, mac.member.id)
  meeting.message(iphone.member, { type: 'stroke:end', ...position, id: 'stroke01' })
  meeting.message(galaxy.member, { type: 'stroke:end', ...position, id: 'stroke02' })
  meeting.message(galaxy.member, { type: 'stroke:clear', ...position })
  meeting.message(iphone.member, { type: 'stroke:undo', ...position })
  assert.equal(mac.peer.get('stroke:remove').at(-1).id, 'stroke01')
  meeting.detach(galaxy.member, galaxy.peer)
  const reconnected = new Peer()
  meeting.attach(reconnected, galaxy.token)
  const snapshot = reconnected.get('snapshot').at(-1)
  assert.deepEqual(snapshot.presentation, position)
  assert.equal(snapshot.files[0].name, '도면.pdf')
  assert.equal('location' in snapshot.files[0], false)
  assert.equal(snapshot.allMarks[0].strokes[0].id, 'stroke02')
  assert.equal(snapshot.allMarks[0].strokes[0].complete, true)
  meeting.message(mac.member, { type: 'stroke:clear', ...position })
  meeting.message(iphone.member, { type: 'stroke:begin', ...position, id: 'stroke03', generation: 0, point: [0.6, 0.7] })
  assert.equal(reconnected.get('stroke:clear')[0].generation, 1)
  assert.equal(reconnected.get('stroke:begin').length, 0)
  await meeting.close(mac.member.room)
})

async function http(handler, method, url, { headers = {}, body } = {}) {
  const request = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))] : [])
  Object.assign(request, { url, method, headers, socket: { remoteAddress: '127.0.0.1' } })
  const chunks = []
  const response = new Writable({ write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done() } })
  const setHeaders = {}
  response.setHeader = (name, value) => { setHeaders[name] = value }
  response.writeHead = (status, responseHeaders) => Object.assign(response, { status, headersSent: true, responseHeaders: { ...setHeaders, ...responseHeaders } })
  const finished = once(response, 'finish')
  await handler(request, response)
  await finished
  const bytes = Buffer.concat(chunks)
  return { status: response.status, headers: response.responseHeaders, bytes, json: () => JSON.parse(bytes) }
}

test('HTTP file isolation, session authentication, size limits and room cleanup', async () => {
  const app = await createMeetingServer({ requestedMode: 'mock', hostCode: 'host-test' })
  const request = (...args) => http(app.handler, ...args)
  try {
    assert.equal((await request('POST', '/api/room', { body: ko })).status, 403)
    const mac = (await request('POST', '/api/room', { body: { ...ko, hostCode: 'host-test' } })).json()
    const aPhone = (await request('POST', '/api/join', { body: { ...en, code: mac.code } })).json()
    const otherRoom = (await request('POST', '/api/room', { body: { ...en, hostCode: 'host-test' } })).json()
    const auth = (session) => ({ authorization: 'Bearer ' + session.token })
    const headers = { ...auth(aPhone), 'x-file-name': encodeURIComponent('현장 도면.pdf') }
    const body = samplePdf()
    assert.equal((await request('POST', '/api/files', { headers: { ...headers, 'content-length': 25 * 1024 * 1024 }, body })).status, 413)
    assert.equal((await request('POST', '/api/files', { headers, body: Buffer.from('fake pdf') })).status, 415)
    assert.equal((await request('POST', '/api/files', { headers: { ...headers, 'x-file-name': '../도면.pdf' }, body })).status, 400)
    const uploaded = await request('POST', '/api/files', { headers, body })
    assert.equal(uploaded.status, 201)
    assert.equal(uploaded.json().name, '현장 도면.pdf')
    const path = '/api/files/' + uploaded.json().id
    assert.equal((await request('GET', path)).status, 401)
    assert.equal((await request('GET', path, { headers: auth(otherRoom) })).status, 404)
    const opened = await request('GET', path, { headers: auth(mac) })
    assert.equal(opened.headers['Content-Type'], 'application/pdf')
    assert.deepEqual(opened.bytes, body)
    await app.meetings.close(app.meetings.lookup(mac.token).room)
    assert.equal((await request('GET', path, { headers: auth(mac) })).status, 401)
  } finally { await app.close() }
})

test('a host can read and delete an archived transcript after restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T15:05:00.000Z') })
  const directory = await mkdtemp(join(tmpdir(), 'sitelingo-transcript-test-'))
  const options = { requestedMode: 'mock', hostCode: 'qa-only-transcript', transcriptDirectory: directory }
  let app = await createMeetingServer(options)
  const request = (...args) => http(app.handler, ...args)
  try {
    const rejected = await request('POST', '/api/room', { body: { ...ko, title: '  ', hostCode: options.hostCode } })
    assert.equal(rejected.status, 400)
    const host = person(app.meetings, { ...ko, title: '안전/작업회의' })
    const guest = person(app.meetings, en, host.code)
    app.meetings.translate = ({ onCaption, onComplete }) => ({
      append() {
        onCaption('작업 구간을 확인했습니다. ', true)
        onCaption('Translation excluded from export.', false)
      },
      end() { queueMicrotask(() => { onCaption('마지막 내용입니다.', true); onComplete() }) },
      abort: onComplete,
    })
    newSpeaker(app.meetings, host.member, 'archive-turn')
    app.meetings.audio(host.member, pcm)
    await app.meetings.message(guest.member, { type: 'room:close' })
    assert.equal(host.peer.get('room:closed').length, 0)
    await app.meetings.message(host.member, { type: 'room:close' })
    assert.equal(host.peer.get('room:closed')[0].transcriptSaved, true)
    assert.equal(guest.peer.get('room:closed')[0].transcriptSaved, false)
    await app.close()
    app = await createMeetingServer(options)
    assert.equal((await request('POST', '/api/transcripts', { body: { hostCode: 'wrong' } })).status, 403)
    const list = await request('POST', '/api/transcripts', { body: { hostCode: options.hostCode } })
    assert.equal(list.status, 200)
    const [record] = list.json().items
    assert.equal(record.fileName, '안전_작업회의_2026-12-01.txt')
    assert.equal((await request('POST', '/api/transcripts/' + record.id, { body: {} })).status, 403)
    const opened = await request('POST', '/api/transcripts/' + record.id, { body: { hostCode: options.hostCode } })
    assert.equal(opened.status, 200)
    assert.match(opened.headers['Content-Disposition'], /_2026-12-01\.txt$/)
    assert.match(opened.bytes.toString(), /\[00:05:00\] Mac\n작업 구간을 확인했습니다\. 마지막 내용입니다\./)
    assert.doesNotMatch(opened.bytes.toString(), /Translation excluded/)
    const path = '/api/transcripts/' + record.id
    assert.equal((await request('DELETE', path, { body: {} })).status, 403)
    assert.equal((await request('DELETE', path, { body: { hostCode: 'wrong' } })).status, 403)
    const credentials = { body: { hostCode: options.hostCode } }
    assert.equal((await request('DELETE', '/api/transcripts/invalid-id', credentials)).status, 404)
    assert.equal((await request('POST', path, credentials)).status, 200)
    assert.equal((await request('DELETE', path, credentials)).status, 200)
    assert.equal((await request('DELETE', path, credentials)).status, 200)
    assert.equal((await request('POST', path, credentials)).status, 404)
    assert.deepEqual((await request('POST', '/api/transcripts', credentials)).json().items, [])
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('OpenAI transport uses translation events and drains residual audio and text before closing', () => {
  class Upstream extends EventEmitter {
    readyState = 1
    sent = []
    send(text) { this.sent.push(JSON.parse(text)) }
    close() { this.readyState = 3 }
    deliver(event) { this.emit('message', Buffer.from(JSON.stringify(event))) }
  }
  const socket = new Upstream()
  const events = []
  const translate = translationProvider({ mode: 'live', apiKey: 'test-only', connect: (url, options) => {
    assert.match(url, /\/v1\/realtime\/translations\?model=gpt-realtime-translate$/)
    assert.equal(options.headers.Authorization, 'Bearer test-only')
    return socket
  } })
  const turn = translate({ language: 'en', transcribe: true, speakerId: 'speaker1', onCaption: (...args) => events.push(args),
    onAudio: (audio) => events.push(['audio', audio]), onError: (error) => events.push(['error', error]), onComplete: () => events.push(['done']) })
  turn.append(pcm)
  turn.end()
  assert.equal(socket.sent.length, 0)
  socket.deliver({ type: 'session.created' })
  assert.equal(socket.sent[0].session.audio.output.language, 'en')
  assert.equal(socket.sent[0].session.audio.input.transcription.model, 'gpt-realtime-whisper')
  socket.deliver({ type: 'session.updated' })
  assert.equal(socket.sent[1].type, 'session.input_audio_buffer.append')
  assert.equal(Buffer.from(socket.sent[1].audio, 'base64').length, 4800)
  assert.deepEqual(Buffer.from(socket.sent[1].audio, 'base64').subarray(0, pcm.length), pcm)
  assert.equal(socket.sent[2].type, 'session.close')
  socket.deliver({ type: 'session.input_transcript.delta', delta: '피복 40mm' })
  socket.deliver({ type: 'session.output_transcript.delta', delta: ' 40 mm' })
  socket.deliver({ type: 'session.output_audio.delta', delta: 'cGNt' })
  assert.equal(socket.readyState, 1)
  socket.deliver({ type: 'session.closed' })
  assert.deepEqual(events, [['피복 40mm', true], [' 40 mm', false], ['audio', 'cGNt'], ['done']])
})

test('external room creation requires a configured host code', async () => {
  const app = await createMeetingServer({ requestedMode: 'mock', hostCode: '' })
  try {
    const headers = { host: 'site-demo.trycloudflare.com', origin: 'https://site-demo.trycloudflare.com' }
    const response = await http(app.handler, 'POST', '/api/room', { headers, body: ko })
    assert.equal(response.status, 403)
    assert.match(response.json().error, /주최자 코드/)
  } finally { await app.close() }
})

test('remembering a host issues a signed cookie only after successful opt-in', async () => {
  const hostCode = 'test-only-private-host-code'
  const app = await createMeetingServer({ requestedMode: 'mock', hostCode })
  const request = (...args) => http(app.handler, ...args)
  try {
    const invalid = await request('POST', '/api/room', { body: { ...ko, rememberHost: true } })
    assert.equal(invalid.status, 403)
    assert.equal(invalid.headers['Set-Cookie'], undefined)
    const regular = await request('POST', '/api/room', { body: { ...ko, hostCode } })
    assert.equal(regular.headers['Set-Cookie'], undefined)
    const saved = await request('POST', '/api/room', { body: { ...ko, hostCode, rememberHost: true } })
    assert.equal(saved.status, 201)
    const header = saved.headers['Set-Cookie']
    assert.match(header, /; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000$/)
    assert.equal(header.includes(hostCode), false)
    const cookie = header.split(';')[0]
    assert.equal((await request('GET', '/api/health', { headers: { cookie } })).json().hostRemembered, true)
    assert.equal((await request('POST', '/api/room', { headers: { cookie }, body: ko })).status, 201)
    const tampered = cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A')
    assert.equal((await request('POST', '/api/room', { headers: { cookie: tampered }, body: ko })).status, 403)
    const forgot = await request('DELETE', '/api/host/remember', { headers: { cookie } })
    assert.match(forgot.headers['Set-Cookie'], /Max-Age=0$/)
    assert.equal((await request('GET', '/api/health')).json().hostRemembered, false)
  } finally { await app.close() }
})
