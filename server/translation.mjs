import { Buffer } from 'node:buffer'

export const AUDIO_RATE = 24000
const FRAME_BYTES = AUDIO_RATE * 2 / 10
const TRANSLATION_URL = 'wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate'

export function translationProvider({ mode, apiKey, connect }) {
  if (mode === 'mock') return mockTranslation
  if (!apiKey) return null
  if (!connect) throw new TypeError('Translation transport is required')
  return (options) => openTranslation({ ...options, apiKey, connect })
}

function openTranslation({ language, transcribe, onAudio, onCaption, onComplete, onError, apiKey, connect, speakerId }) {
  const socket = connect(TRANSLATION_URL, {
    headers: { Authorization: 'Bearer ' + apiKey, 'OpenAI-Safety-Identifier': speakerId },
    handshakeTimeout: 5000,
  })
  let buffer = Buffer.alloc(0)
  let ready = false
  let ended = false
  let finished = false
  const timer = setTimeout(() => {
    if (!ready) {
      console.warn('OpenAI translation session initialization timed out')
      finish('OpenAI 통역 세션 응답이 지연되었습니다. 잠시 후 다시 발언해 주세요.')
    }
  }, 6500)
  timer.unref?.()
  let drainTimer

  function finish(error) {
    if (finished) return
    finished = true
    clearTimeout(timer)
    clearTimeout(drainTimer)
    if (socket.readyState < 2) socket.close()
    if (error) onError(error)
    onComplete()
  }

  function send(value) {
    if (socket.readyState === 1) socket.send(JSON.stringify(value))
  }

  function writeFrame(frame) {
    send({ type: 'session.input_audio_buffer.append', audio: frame.toString('base64') })
  }

  function flush() {
    if (!ready || finished) return
    while (buffer.length >= FRAME_BYTES) {
      writeFrame(buffer.subarray(0, FRAME_BYTES))
      buffer = buffer.subarray(FRAME_BYTES)
    }
    if (!ended) return
    if (buffer.length) {
      const frame = Buffer.alloc(FRAME_BYTES)
      buffer.copy(frame)
      writeFrame(frame)
      buffer = Buffer.alloc(0)
    }
    send({ type: 'session.close' })
    drainTimer = setTimeout(() => finish('마지막 통역 결과가 시간 안에 도착하지 않았습니다.'), 12000)
    drainTimer.unref?.()
  }

  socket.on('message', (message) => {
    if (finished) return
    let event
    try { event = JSON.parse(message.toString()) } catch { return }
    switch (event.type) {
      case 'session.created':
        send({ type: 'session.update', session: { audio: {
          ...(transcribe ? { input: { transcription: { model: 'gpt-realtime-whisper' } } } : {}),
          output: { language },
        } } })
        break
      case 'session.updated':
        if (!ready) {
          ready = true
          clearTimeout(timer)
          flush()
        }
        break
      case 'session.output_audio.delta':
        if (typeof event.delta === 'string') onAudio(event.delta)
        break
      case 'session.output_transcript.delta':
        if (typeof event.delta === 'string') onCaption(event.delta, false)
        break
      case 'session.input_transcript.delta':
        if (transcribe && typeof event.delta === 'string') onCaption(event.delta, true)
        break
      case 'session.closed':
        finish()
        break
      case 'error':
        console.info('Translation API error:', event.error?.code ?? event.error?.type ?? 'unknown')
        finish('통역 서비스에서 오류가 발생했습니다. 서버 로그와 API 사용 권한을 확인하세요.')
        break
    }
  })
  socket.on('error', (message) => finish(typeof message === 'string' ? message : '통역 서비스에 연결하지 못했습니다.'))
  socket.on('close', () => finish('통역 서비스 연결이 끊겼습니다.'))

  return {
    append(chunk) {
      if (finished || ended) return
      if (!ready && buffer.length + chunk.length > AUDIO_RATE * 2 * 7) {
        finish('통역 서비스 연결이 지연되어 발언 일부를 처리하지 못했습니다.')
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      flush()
    },
    end() {
      if (ended || finished) return
      ended = true
      flush()
    },
    abort() { finish() },
  }
}

function mockTranslation({ language, sourceLanguage, transcribe, onAudio, onCaption, onComplete }) {
  const tone = Buffer.alloc(Math.floor(AUDIO_RATE * 0.18) * 2)
  for (let i = 0; i < tone.length / 2; i++) {
    const envelope = Math.min(1, i / 160, (tone.length / 2 - i) / 160)
    tone.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / AUDIO_RATE) * 4200 * envelope), i * 2)
  }
  let sent = false
  let timer
  return {
    append() {
      if (sent) return
      sent = true
      const translated = { ko: '모의 통역 · 철근 D25, 피복 40mm', en: 'Mock translation · D25 rebar, 40 mm cover' }
      const original = { ko: '모의 원문 · D25 철근', en: 'Mock source · D25 rebar' }
      onCaption(translated[language] ?? '모의 통역 · ' + language, false)
      if (transcribe) onCaption(original[sourceLanguage] ?? '모의 원문 · ' + sourceLanguage, true)
      onAudio(tone.toString('base64'))
    },
    end() {
      timer = setTimeout(() => {
        if (sent) onCaption(language === 'ko' ? ' · 종료' : ' · done', false)
        onComplete()
      }, 50)
    },
    abort() {
      clearTimeout(timer)
      onComplete()
    },
  }
}
