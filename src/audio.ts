type PlaybackTurn = { chunks: { audio: string; source: boolean; onPlay: () => void }[]; done: boolean; started: boolean }

const PCM_RATE = 24000
const LEAD_IN_SAMPLES = PCM_RATE * 0.02

function sampleAt(pcm: string, index: number) {
  return ((pcm.charCodeAt(index * 2) | (pcm.charCodeAt(index * 2 + 1) << 8)) << 16) >> 16
}

export class MeetingAudio {
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private encoder: AudioWorkletNode | null = null
  private micSource: MediaStreamAudioSourceNode | null = null
  private silentOutput: GainNode | null = null
  private micOpening: Promise<MediaTrackSettings> | null = null
  private speakerVolume: GainNode | null = null
  private nextTime = 0
  private scheduled = new Set<AudioBufferSourceNode>()
  private onChunk: ((buffer: ArrayBuffer) => void) | null = null
  private finishCapture: (() => void) | null = null
  private turns = new Map<string, PlaybackTurn>()
  private muted = false

  async activate() {
    if (!window.AudioContext) throw new Error('이 브라우저에서 음성을 재생할 수 없습니다.')
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: 'interactive' })
      this.speakerVolume = this.context.createGain()
      this.speakerVolume.gain.value = this.muted ? 0 : 1
      this.speakerVolume.connect(this.context.destination)
    }
    if (this.context.state !== 'running') await this.context.resume()
    this.playReady()
  }

  async prepareMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('마이크를 사용하려면 HTTPS 또는 localhost에서 접속하세요.')
    await this.activate()
    const active = this.stream?.getAudioTracks().find((track) => track.readyState === 'live')
    if (active && this.encoder) return active.getSettings()
    if (!this.micOpening) {
      this.micOpening = this.openMic().finally(() => { this.micOpening = null })
    }
    return this.micOpening
  }

  private async openMic() {
    const context = this.context!
    this.stopMic()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 1 }, echoCancellation: { ideal: true }, noiseSuppression: { ideal: true } },
    })
    try {
      await context.audioWorklet.addModule('/pcm-capture.js')
      if (this.context !== context) throw new Error('회의가 종료되었습니다.')
      this.stream = stream
      this.micSource = context.createMediaStreamSource(stream)
      this.encoder = new AudioWorkletNode(context, 'site-lingo-pcm')
      this.silentOutput = context.createGain()
      this.silentOutput.gain.value = 0
      this.micSource.connect(this.encoder).connect(this.silentOutput).connect(context.destination)
      this.encoder.port.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) this.onChunk?.(data)
        if (data === 'flushed') this.finishCapture?.()
      }
      return stream.getAudioTracks()[0].getSettings()
    } catch (error) {
      for (const track of stream.getTracks()) track.stop()
      throw error
    }
  }

  begin(onChunk: (buffer: ArrayBuffer) => void) {
    this.onChunk = onChunk
    this.encoder?.port.postMessage('start')
  }

  async end() {
    const encoder = this.encoder
    if (!this.onChunk || !encoder) return
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        this.finishCapture = null
        this.onChunk = null
        resolve()
      }
      const timer = window.setTimeout(finish, 70)
      this.finishCapture = finish
      encoder.port.postMessage('stop')
    })
  }

  stopCapture() {
    this.finishCapture?.()
    this.onChunk = null
    this.encoder?.port.postMessage('stop')
  }

  private stopMic() {
    this.stopCapture()
    this.micSource?.disconnect()
    this.encoder?.disconnect()
    this.silentOutput?.disconnect()
    this.encoder = null
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.stream = null
  }

  startTurn(id: string) {
    if (!this.turns.has(id)) this.turns.set(id, { chunks: [], done: false, started: false })
  }

  enqueue(id: string, audio: string, source: boolean, onPlay: () => void) {
    this.startTurn(id)
    const turn = this.turns.get(id)!
    if (turn.chunks.length < 128) turn.chunks.push({ audio, source, onPlay })
    this.playReady()
  }

  finishTurn(id: string) {
    const turn = this.turns.get(id)
    if (turn) turn.done = true
    this.playReady()
  }

  setMuted(value: boolean) {
    this.muted = value
    if (this.context && this.speakerVolume) this.speakerVolume.gain.setValueAtTime(value ? 0 : 1, this.context.currentTime)
    if (value) {
      for (const turn of this.turns.values()) turn.chunks = []
      for (const source of this.scheduled) source.stop()
      this.scheduled.clear()
      this.nextTime = 0
    }
  }

  private playReady() {
    for (const [id, turn] of this.turns) {
      if (this.muted) turn.chunks = []
      if (this.context?.state === 'running') {
        while (turn.chunks.length > 0) {
          const { audio, source, onPlay } = turn.chunks.shift()!
          this.playChunk(turn, audio, source, onPlay)
        }
      }
      if (!turn.done || turn.chunks.length > 0) break
      this.turns.delete(id)
    }
  }

  private playChunk(turn: PlaybackTurn, encoded: string, source: boolean, onPlay: () => void) {
    const context = this.context!
    if (!this.speakerVolume) return
    const raw = atob(encoded)
    const length = Math.floor(raw.length / 2)
    if (!length) return
    let offset = 0
    if (!source && !turn.started) {
      while (offset < length && Math.abs(sampleAt(raw, offset)) < 128) offset++
      if (offset === length) return
      offset = Math.max(0, offset - LEAD_IN_SAMPLES)
    }
    const buffer = context.createBuffer(1, length - offset, PCM_RATE)
    const samples = buffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = sampleAt(raw, i + offset) / 32768
    const time = Math.max(context.currentTime + 0.035, this.nextTime)
    if (time - context.currentTime > 14) return
    this.nextTime = time + buffer.duration
    turn.started = true
    const node = context.createBufferSource()
    node.buffer = buffer
    node.connect(this.speakerVolume)
    node.onended = () => this.scheduled.delete(node)
    this.scheduled.add(node)
    node.start(time)
    window.setTimeout(() => {
      if (this.context === context && context.state === 'running' && !this.muted && this.scheduled.has(node)) onPlay()
    }, Math.max(0, time - context.currentTime) * 1000)
  }

  async playTest() {
    await this.activate()
    const context = this.context!
    const oscillator = context.createOscillator()
    const volume = context.createGain()
    oscillator.frequency.value = 520
    volume.gain.setValueAtTime(0.09, context.currentTime)
    volume.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.22)
    oscillator.connect(volume).connect(context.destination)
    oscillator.start()
    oscillator.stop(context.currentTime + 0.23)
  }

  resetTurns() {
    this.turns.clear()
    for (const node of this.scheduled) node.stop()
    this.scheduled.clear()
    this.nextTime = 0
  }

  close() {
    this.stopMic()
    this.resetTurns()
    void this.context?.close().catch(() => {})
    this.context = null
  }
}
