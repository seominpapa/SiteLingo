import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'

const COOKIE_NAME = '__Host-sitelingo-host'
const MAX_AGE = 365 * 24 * 60 * 60
const now = () => Math.floor(Date.now() / 1000)

export function matchesHostCode(value, expected) {
  if (typeof value !== 'string' || !expected) return false
  const a = Buffer.from(value)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function signature(hostCode, expires) {
  return createHmac('sha256', hostCode).update('sitelingo-host-v1:' + expires).digest('base64url')
}

export function rememberedHost(cookies, hostCode) {
  if (!hostCode || !cookies) return false
  const cookie = cookies.split(';').map((item) => item.trim()).find((item) => item.startsWith(COOKIE_NAME + '='))
  const match = cookie?.slice(COOKIE_NAME.length + 1).match(/^(\d{10})\.([A-Za-z0-9_-]{43})$/)
  if (!match) return false
  const time = now()
  const expires = Number(match[1])
  return expires > time && expires <= time + MAX_AGE && matchesHostCode(match[2], signature(hostCode, match[1]))
}

export function hostCookie(hostCode) {
  const expires = now() + MAX_AGE
  const value = hostCode ? expires + '.' + signature(hostCode, expires) : ''
  return COOKIE_NAME + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + (hostCode ? MAX_AGE : 0)
}
