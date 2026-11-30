import { Buffer } from 'node:buffer'
import { extname } from 'node:path'
import { MeetingError } from './rooms.mjs'

export function checkFile(name, data) {
  const ext = extname(name).toLowerCase()
  if (ext === '.pdf' && data.subarray(0, 5).toString() === '%PDF-') return 'application/pdf'
  if (['.jpg', '.jpeg'].includes(ext) && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg'
  if (ext === '.png' && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  throw new MeetingError(415, 'PDF·JPG·PNG 형식의 파일을 올려주세요.')
}

