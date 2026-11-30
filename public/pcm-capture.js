class PcmCapture extends AudioWorkletProcessor {
  active = false
  clock = 0
  sum = 0
  count = 0
  frame = new Int16Array(960)
  written = 0

  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      if (data === 'start') {
        this.active = true
        this.clock = 0
        this.sum = 0
        this.count = 0
        this.written = 0
      }
      if (data === 'stop') {
        this.active = false
        this.send()
        this.port.postMessage('flushed')
      }
    }
  }

  send() {
    if (this.written === 0) return
    const bytes = new ArrayBuffer(this.written * 2)
    const view = new DataView(bytes)
    for (let i = 0; i < this.written; i++) view.setInt16(i * 2, this.frame[i], true)
    this.port.postMessage(bytes, [bytes])
    this.written = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!this.active || !channel) return true
    for (const sample of channel) {
      this.sum += sample
      this.count += 1
      this.clock += 24000
      if (this.clock < sampleRate) continue
      this.clock -= sampleRate
      const value = Math.min(1, Math.max(-1, this.sum / this.count))
      this.frame[this.written++] = value * (value < 0 ? 32768 : 32767)
      this.sum = 0
      this.count = 0
      if (this.written === this.frame.length) this.send()
    }
    return true
  }
}
registerProcessor('site-lingo-pcm', PcmCapture)
