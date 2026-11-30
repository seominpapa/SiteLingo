import WebSocket from 'ws'
import { translationProvider as provider } from './translation.mjs'

export function translationProvider(options) {
  return provider({ ...options, connect: (url, settings) => new WebSocket(url, settings) })
}
