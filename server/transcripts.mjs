import { randomUUID } from 'node:crypto'

export const TRANSCRIPT_KEY = /^[0-9]{13}-[a-f0-9-]{36}$/
export const TRANSCRIPT_PAGE_SIZE = 30
const SEOUL = 'Asia/Seoul'
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: SEOUL, year: 'numeric', month: '2-digit', day: '2-digit' })
const time = new Intl.DateTimeFormat('en-GB', { timeZone: SEOUL, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

export function newTranscriptId(createdAt) {
  return String(9999999999999 - createdAt).padStart(13, '0') + '-' + randomUUID()
}

export function buildTranscript(room, lines) {
  const endedAt = room.endedAt
  const day = date.format(endedAt)
  const safeTitle = room.title.replace(/[<>:"/\\|?*]/g, '_').replace(/^[.]+|[. ]+$/g, '') || '회의'
  const passages = Array.from(lines)
    .filter(({ text }) => text.trim())
    .sort((a, b) => a.order - b.order)
    .map((line) => '[' + time.format(line.at) + '] ' + line.name.replace(/[\r\n]/g, ' ') + '\n' + line.text.trim())
  const text = [room.title, '회의 종료 ' + day + ' ' + time.format(endedAt) + ' (한국 시간)',
    ...(passages.length ? passages : ['저장된 발언이 없습니다.'])].join('\n\n') + '\n'
  return { id: room.transcriptId, title: room.title, endedAt, fileName: safeTitle + '_' + day + '.txt', text }
}

export function transcriptHeaders(fileName) {
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
  const encoded = encodeURIComponent(fileName).replace(/['()*!]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  headers['Content-Disposition'] = 'attachment; filename="transcript.txt"; filename*=UTF-8\'\'' + encoded
  return headers
}
