import test from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../public/pcm-capture.js', import.meta.url), 'utf-8')
for (const sampleRate of [44100, 48000]) {
  test('AudioWorklet sends PCM16 little-endian at 24 kHz and flushes the tail from ' + sampleRate + ' Hz', () => {
    let Constructor
    const messages = []
    class Processor {
      port = { postMessage: (value) => messages.push(value), onmessage: null }
    }
    runInNewContext(source, {
      sampleRate,
      AudioWorkletProcessor: Processor,
      registerProcessor(_name, implementation) { Constructor = implementation },
    })
    const target = new Constructor()
    const samples = new Float32Array(sampleRate / 10).fill(-0.5)
    target.port.onmessage({ data: 'start' })
    for (let start = 0; start < samples.length; start += 128) {
      assert.equal(target.process([[samples.subarray(start, start + 128)]]), true)
    }
    target.port.onmessage({ data: 'stop' })
    assert.deepEqual(messages.slice(0, 3).map((chunk) => chunk.byteLength), [1920, 1920, 960])
    assert.equal(messages[3], 'flushed')
    for (const bytes of messages.slice(0, 3)) assert.equal(new DataView(bytes).getInt16(0, true), -16384)
    target.process([[samples]])
    assert.equal(messages.length, 4)
  })
}
