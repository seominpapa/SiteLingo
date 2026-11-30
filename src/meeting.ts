import { useEffect, useReducer, useRef, useState } from 'react'
import { MeetingAudio } from './audio'
import languages from '../shared/languages.json'

export type Language = string
export type Mode = 'mock' | 'live' | 'off'
export type Session = { code: string; token: string }
export type Person = { id: string; name: string; spoken: Language; receive: Language; host: boolean; online: boolean }
export type SharedFile = { id: string; name: string; type: string; size: number; uploader: string }
export type Point = [number, number]
export type Page = { fileId: string; page: number }
export type Stroke = Page & { id: string; authorId: string; points: Point[]; complete: boolean }
export type Marks = Page & { generation: number; strokes: Stroke[] }
export type Caption = { id: string; speakerId: string; name: string; text: string; language: Language; source: boolean; order?: number }
type Floor = { id: string; speakerId: string; name?: string }
type State = { title?: string; self: Person | null; people: Person[]; files: SharedFile[]; presentation: Page | null; marks: Map<string, Marks>; floor: Floor | null; captions: Caption[]; mode: Mode }
type Snapshot = Omit<State, 'marks'> & { type: 'snapshot'; allMarks: Marks[] }
type Event = Snapshot
  | { type: 'people'; people: Person[] }
  | { type: 'file'; file: SharedFile }
  | { type: 'present'; presentation: Page }
  | ({ type: 'turn:start'; name: string } & Floor)
  | { type: 'turn:input'; id: string; serverTime: number }
  | { type: 'floor:released' | 'turn:done'; id: string }
  | { type: 'floor:granted'; requestId: string; id: string }
  | { type: 'floor:denied'; requestId: string; reason: string }
  | { type: 'notice'; message: string }
  | { type: 'room:closed'; transcriptSaved?: boolean }
  | { type: 'caption'; caption: Caption }
  | { type: 'audio'; id: string; audio: string; speakerId: string; source: boolean }
  | { type: 'stroke:begin'; stroke: Stroke }
  | ({ type: 'stroke:more'; id: string; points: Point[] } & Page)
  | ({ type: 'stroke:remove'; id: string } & Page)
  | ({ type: 'stroke:end'; id: string } & Page)
  | ({ type: 'stroke:clear'; generation: number } & Page)

export const keyOf = ({ fileId, page }: Page) => fileId + '/' + page
const koreanLanguageNames = new Intl.DisplayNames(['ko'], { type: 'language' })
const preferredLanguages = new Map(['ko', 'en', 'vi', 'id', 'ar'].map((code, index) => [code, index]))
export const languageName = (language: Language) => koreanLanguageNames.of(language) ?? language

function languageOptions(codes: Language[]) {
  const collator = new Intl.Collator('ko')
  return codes.map((code) => {
    const korean = languageName(code)
    const native = new Intl.DisplayNames([code], { type: 'language' }).of(code)
    return { code, korean, priority: preferredLanguages.get(code) ?? preferredLanguages.size,
      label: native && native !== korean && native !== code ? korean + ' · ' + native : korean }
  }).sort((a, b) => a.priority - b.priority || collator.compare(a.korean, b.korean))
}

export const spokenLanguageOptions = languageOptions(languages.input)
export const receiveLanguageOptions = languageOptions(languages.output)
export const sessionStorageKey = 'sitelingo.session.v1'
const initialState: State = { self: null, people: [], files: [], presentation: null, marks: new Map(), floor: null, captions: [], mode: 'off' }

function reducer(state: State, event: Event): State {
  switch (event.type) {
    case 'snapshot': {
      const { type, allMarks, ...next } = event
      return { ...next, marks: new Map(allMarks.map((mark) => [keyOf(mark), mark])) }
    }
    case 'people': return { ...state, people: event.people }
    case 'file': return { ...state, files: [...state.files.filter((file) => file.id !== event.file.id), event.file] }
    case 'present': return { ...state, presentation: event.presentation }
    case 'turn:start': return { ...state, floor: { id: event.id, speakerId: event.speakerId, name: event.name } }
    case 'floor:released': return state.floor?.id === event.id ? { ...state, floor: null } : state
    case 'caption': {
      const captions = state.captions.slice()
      const index = captions.findIndex((caption) => caption.id === event.caption.id)
      if (index >= 0) captions[index] = event.caption
      else {
        captions.push(event.caption)
        captions.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      }
      return { ...state, captions: captions.slice(-100) }
    }
    case 'stroke:begin': {
      const key = keyOf(event.stroke)
      const previous = state.marks.get(key)
      return { ...state, marks: new Map(state.marks).set(key, {
        fileId: event.stroke.fileId, page: event.stroke.page, generation: previous?.generation ?? 0,
        strokes: [...(previous?.strokes ?? []), event.stroke],
      }) }
    }
    case 'stroke:clear':
      return { ...state, marks: new Map(state.marks).set(keyOf(event), {
        fileId: event.fileId, page: event.page, generation: event.generation, strokes: [],
      }) }
    case 'stroke:more':
    case 'stroke:end':
    case 'stroke:remove': {
      const key = keyOf(event)
      const previous = state.marks.get(key)
      if (!previous) return state
      const strokes = event.type === 'stroke:remove' ? previous.strokes.filter((stroke) => stroke.id !== event.id)
        : previous.strokes.map((stroke) => {
          if (stroke.id !== event.id) return stroke
          if (event.type === 'stroke:end') return { ...stroke, complete: true }
          return { ...stroke, points: [...stroke.points, ...event.points] }
        })
      return { ...state, marks: new Map(state.marks).set(key, { ...previous, strokes }) }
    }
    default: return state
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/' + path, init)
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error ?? '요청을 처리하지 못했습니다.')
  return payload as T
}

export function useMeeting(session: Session, audio: MeetingAudio, onExit: (reason?: string) => void) {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting')
  const [notice, setNotice] = useState('')
  const [floorAction, setFloorAction] = useState<'idle' | 'starting' | 'stopping'>('idle')
  const [timings, setTimings] = useState<{ id: string; firstCaption?: number; firstAudio?: number }[]>([])
  const socket = useRef<WebSocket | null>(null)
  const request = useRef<{ id: string; sent: boolean; turn?: string; ending?: boolean } | null>(null)
  const self = useRef('')
  const timingData = useRef(new Map<string, { received: number; caption?: number; audio?: number }>())
  const closed = useRef(onExit)
  closed.current = onExit

  function recordTime(id: string, kind: 'caption' | 'audio') {
    const item = timingData.current.get(id)
    if (!item || item[kind] !== undefined) return
    item[kind] = Math.round(Math.max(0, performance.now() - item.received))
    setTimings((previous) => [...previous.filter((it) => it.id !== id), { id, firstCaption: item.caption, firstAudio: item.audio }].slice(-30))
  }

  function send(message: object | ArrayBuffer) {
    const current = socket.current
    if (current?.readyState !== WebSocket.OPEN || (message instanceof ArrayBuffer && current.bufferedAmount > 384 * 1024)) return false
    current.send(message instanceof ArrayBuffer ? message : JSON.stringify(message))
    return true
  }

  async function toggleFloor(prepareMic: () => Promise<boolean>) {
    if (request.current) {
      await releaseFloor()
      return
    }
    if (connection !== 'online') return
    const current = { id: crypto.randomUUID(), sent: false }
    request.current = current
    setNotice('')
    setFloorAction('starting')
    const microphoneReady = await prepareMic()
    if (request.current !== current) return
    if (microphoneReady) {
      current.sent = send({ type: 'floor:request', requestId: current.id })
      if (current.sent) return
      setNotice('연결이 복구된 뒤 다시 시도하세요.')
    }
    request.current = null
    setFloorAction('idle')
  }

  async function releaseFloor(immediate = false) {
    const current = request.current
    if (!current) return
    if (!current.turn) {
      request.current = null
      setFloorAction('idle')
      if (current.sent) send({ type: 'floor:release', requestId: current.id })
      return
    }
    if (immediate) audio.stopCapture()
    if (current.ending) return
    current.ending = true
    setFloorAction('stopping')
    if (!immediate) await audio.end()
    if (request.current === current) {
      request.current = null
      send({ type: 'floor:release', requestId: current.id })
      setFloorAction('idle')
    }
  }

  useEffect(() => {
    let stopped = false
    let retry: number | undefined
    let failures = 0
    function start() {
      if (stopped) return
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(scheme + '//' + location.host + '/meeting?room=' + encodeURIComponent(session.code))
      socket.current = ws
      ws.onopen = () => ws.send(JSON.stringify({ type: 'connect', token: session.token }))
      ws.onmessage = ({ data }) => {
        if (stopped) return
        const event = JSON.parse(data) as Event
        switch (event.type) {
          case 'snapshot':
            self.current = event.self?.id ?? ''
            failures = 0
            setConnection('online')
            break
          case 'notice': setNotice(event.message); break
          case 'room:closed':
            closed.current(event.transcriptSaved ? '회의가 종료됐습니다. 첫 화면의 전사록에서 저장된 내용을 볼 수 있습니다.' : '회의가 종료되었습니다.')
            return
          case 'turn:start':
            if (event.speakerId !== self.current) audio.startTurn(event.id)
            break
          case 'turn:input':
            if (timingData.current.size >= 50) timingData.current.delete(timingData.current.keys().next().value!)
            timingData.current.set(event.id, { received: performance.now() })
            break
          case 'caption':
            if (!event.caption.source && event.caption.text.trim()) recordTime(event.caption.id, 'caption')
            break
          case 'audio':
            audio.enqueue(event.id, event.audio, event.source, () => {
              if (!event.source) recordTime(event.id, 'audio')
            })
            return
          case 'turn:done':
            audio.finishTurn(event.id)
            return
          case 'floor:granted':
            if (request.current?.id === event.requestId && !request.current.ending) {
              request.current.turn = event.id
              audio.begin((chunk) => send(chunk))
              setFloorAction('idle')
            } else {
              send({ type: 'floor:release', requestId: event.requestId })
            }
            return
          case 'floor:denied':
            if (request.current?.id === event.requestId) {
              request.current = null
              setFloorAction('idle')
              setNotice(event.reason)
            }
            return
          case 'floor:released':
            if (request.current?.turn === event.id) {
              audio.stopCapture()
              request.current = null
              setFloorAction('idle')
            }
            break
        }
        dispatch(event)
      }
      ws.onclose = (event) => {
        if (stopped) return
        request.current = null
        setFloorAction('idle')
        audio.stopCapture()
        audio.resetTurns()
        setConnection('offline')
        if ([4000, 4001, 4003].includes(event.code)) {
          closed.current(event.code === 4001 ? '다른 탭에서 이 참가자 세션을 열었습니다.' : '회의가 종료됐거나 참가 세션이 만료되었습니다.')
          return
        }
        retry = window.setTimeout(start, Math.min(5000, 750 * 2 ** failures++))
      }
      ws.onerror = () => ws.close()
    }
    start()
    return () => {
      stopped = true
      clearTimeout(retry)
      socket.current?.close()
      socket.current = null
      audio.stopCapture()
    }
  }, [session.token, audio])

  return { ...state, send, connection, notice, setNotice, floorAction, toggleFloor, releaseFloor, timings }
}
