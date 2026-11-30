import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { translationProvider } from '../server/node-translation.mjs'

const apiKey = process.env.OPENAI_API_KEY
if (!apiKey) {
  console.error('미검증 · .env에 OPENAI_API_KEY를 설정한 뒤 실제 API 시험을 실행하세요.')
  process.exit(1)
}
const provided = process.argv.slice(2)
if (![0, 2].includes(provided.length)) {
  console.error('사용법 npm run test:live -- <한국어 오디오 파일> <영어 오디오 파일>')
  process.exit(1)
}

const examples = [
  { speakerId: 'sitelingo-test-ko', output: 'en', voice: 'Yuna', text: 'D25 철근을 설치하고 피복 두께는 40 밀리미터로 맞춥니다.' },
  { speakerId: 'sitelingo-test-en', output: 'ko', voice: 'Samantha', text: 'Install D25 rebar and maintain a concrete cover of forty millimeters.' },
]
const temp = await mkdtemp(join(tmpdir(), 'sitelingo-live-'))
const translate = translationProvider({ apiKey })

try {
  for (const [index, example] of examples.entries()) {
    const input = provided[index] ?? join(temp, example.speakerId + '.aiff')
    if (!provided[index]) execFileSync('say', ['-v', example.voice, '-o', input, example.text], { stdio: 'pipe' })
    const sample = execFileSync('ffmpeg', ['-v', 'error', '-i', input, '-ac', '1', '-ar', '24000', '-f', 's16le', '-'], { maxBuffer: 2 * 1024 * 1024 })
    let transcript = ''
    const outputAudio = []
    let serviceFailure
    let firstCaption
    let firstAudio
    const started = performance.now()
    let resolve
    const done = new Promise((doneResolve) => { resolve = doneResolve })
    const turn = translate({
      language: example.output, speakerId: example.speakerId,
      onAudio(chunk) {
        firstAudio ??= Math.round(performance.now() - started)
        outputAudio.push(Buffer.from(chunk, 'base64'))
      },
      onCaption(delta, source) {
        if (source) return
        if (delta.trim()) firstCaption ??= Math.round(performance.now() - started)
        transcript += delta
      },
      onError(message) { serviceFailure = message },
      onComplete: resolve,
    })
    for (let pos = 0; pos < sample.length; pos += 9600) {
      turn.append(sample.subarray(pos, pos + 9600))
      await wait(200)
    }
    turn.end()
    await done
    assert.ok(!serviceFailure, serviceFailure)
    assert.ok(transcript.trim(), '번역 자막이 수신되지 않았습니다.')
    assert.ok(outputAudio.length, '번역 음성이 수신되지 않았습니다.')
    const output = join(process.cwd(), example.output + '-live-review.wav')
    const wav = execFileSync('ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', '-', '-f', 'wav', '-'], { input: Buffer.concat(outputAudio) })
    await writeFile(output, wav)
    console.log(example.output, { firstCaption, firstAudio, transcript, output, numbersInCaption: /(?:D\s*25)/i.test(transcript) && /40/.test(transcript) })
  }
  console.log('실제 API 연결 및 양방향 자막·음성 수신 통과. 출력 WAV의 숫자·규격을 직접 확인하세요.')
} finally {
  await rm(temp, { recursive: true, force: true })
}
