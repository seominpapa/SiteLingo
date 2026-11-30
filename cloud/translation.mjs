const connectionErrors = {
  401: 'OpenAI API 키가 거부되었습니다. Cloudflare의 OPENAI_API_KEY 값을 확인하세요.',
  403: 'OpenAI 프로젝트가 실시간 통역 API에 접근할 권한이 없습니다.',
  429: 'OpenAI API 사용 한도에 도달했습니다. 프로젝트의 크레딧과 사용 한도를 확인하세요.',
}

export function connectTranslation(url, { headers }) {
  const upstream = new URL(url)
  upstream.protocol = 'https:'
  const listeners = new Map()
  const handshake = new AbortController()
  let socket
  let closed = false
  function emit(type, value) {
    for (const listener of listeners.get(type) ?? []) listener(value)
  }

  const connection = {
    get readyState() { return closed ? 3 : socket?.readyState ?? 0 },
    on(type, callback) { listeners.set(type, [...(listeners.get(type) ?? []), callback]) },
    send(message) { socket.send(message) },
    close() {
      closed = true
      if (socket?.readyState === 1) socket.close(1000)
      else if (!socket) handshake.abort()
    },
  }

  void fetch(upstream.toString(), {
    headers: { ...headers, Upgrade: 'websocket' },
    signal: handshake.signal,
    redirect: 'manual',
  }).then((response) => {
    socket = response.webSocket
    if (!socket) {
      console.warn('OpenAI translation WebSocket upgrade refused', response.status)
      if (!closed) emit('error', connectionErrors[response.status])
      void response.body?.cancel().catch(() => {})
      return
    }
    socket.accept()
    if (closed) return socket.close(1000)
    socket.addEventListener('message', (event) => emit('message', event.data))
    socket.addEventListener('error', () => {
      console.warn('OpenAI translation WebSocket reported an error')
      emit('error')
    })
    socket.addEventListener('close', (event) => emit('close', event))
  }).catch((error) => {
    if (!closed) {
      const detail = String(error?.message ?? '').replace(/[\w-]{24,}/g, '[redacted]').slice(0, 240)
      console.warn('OpenAI translation WebSocket fetch failed', detail)
      emit('error', 'Cloudflare에서 OpenAI 실시간 통역 서버에 연결하지 못했습니다.')
    }
  })
  return connection
}
