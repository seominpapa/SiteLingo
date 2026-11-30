import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import test from 'node:test'
import { createMeetingServer } from '../server/index.mjs'
import { samplePdf } from './sample-pdf.mjs'

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const wait = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
const enter = async (context, url, name, language, code, useInviteLink = false) => {
  const page = await context.newPage()
  await page.goto(url)
  if (code && !useInviteLink) {
    await page.getByRole('button', { name: '코드로 참가' }).click()
    await page.getByLabel('참가 코드').fill(code)
  }
  if (!code) {
    await page.getByLabel('회의 제목').fill('브라우저 시험 회의')
    const spokenOptions = await page.getByLabel('말할 언어').locator('option').evaluateAll((options) => options.map((option) => option.value))
    const receivedOptions = await page.getByLabel('받을 언어').locator('option').evaluateAll((options) => options.map((option) => option.value))
    assert.equal(spokenOptions.length, 74)
    assert.equal(receivedOptions.length, 13)
    assert.deepEqual(spokenOptions.slice(0, 5), ['ko', 'en', 'vi', 'id', 'ar'])
    assert.deepEqual(receivedOptions.slice(0, 4), ['ko', 'en', 'vi', 'id'])
    assert.ok(!receivedOptions.includes('ar'))
  }
  await page.getByLabel('표시 이름').fill(name)
  await page.getByLabel('말할 언어').selectOption(language)
  await page.getByLabel('받을 언어').selectOption(language)
  await page.getByRole('button', { name: code ? '회의 참가' : '회의 만들기', exact: true }).last().click()
  await wait(page, '모의 통역 모드')
  return page
}

async function draw(page, offsetX) {
  const layer = page.locator('svg.ink-layer')
  const rect = await layer.boundingBox()
  assert.ok(rect)
  const visible = Math.min(rect.height, 145)
  await page.mouse.move(rect.x + rect.width * offsetX, rect.y + visible * 0.23)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * (offsetX + 0.22), rect.y + visible * 0.63, { steps: 12 })
  await page.mouse.up()
}

test('three browser sessions join, share a PDF, carry translated speech and synchronize marks', { timeout: 60000 }, async () => {
  const transcriptDirectory = await mkdtemp(join(tmpdir(), 'sitelingo-browser-transcripts-'))
  const app = await createMeetingServer({ requestedMode: 'mock', apiKey: '', transcriptDirectory })
  let chrome
  try {
    app.http.listen(0, '127.0.0.1')
    await once(app.http, 'listening')
    const root = 'http://127.0.0.1:' + app.http.address().port
    const executablePath = process.env.TEST_CHROME_PATH || (existsSync(macChrome) ? macChrome : undefined)
    chrome = await chromium.launch({
      executablePath, headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    })
    const desktop = await chrome.newContext({ viewport: { width: 1200, height: 850 }, permissions: ['microphone'] })
    const iphone = await chrome.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['microphone'] })
    const galaxy = await chrome.newContext({ viewport: { width: 440, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['microphone'] })
    const hostPage = await enter(desktop, root, 'Mac', 'ko')
    await hostPage.getByRole('button', { name: '초대' }).click()
    const invite = await hostPage.getByLabel('참가 링크').inputValue()
    const code = new URL(invite).searchParams.get('join')
    assert.match(code, /^[A-Z2-9]{8}$/)
    await hostPage.getByAltText('회의 참가 QR 코드').waitFor()
    await hostPage.getByRole('button', { name: '닫기' }).click()
    const ios = await enter(iphone, invite, 'iPhone', 'en', code, true)
    const android = await enter(galaxy, root, 'Galaxy', 'en', code)
    await hostPage.locator('.room-sub').filter({ hasText: /3명 연결/ }).waitFor()

    for (const page of [hostPage, ios, android]) {
      const tabs = page.getByRole('group', { name: '회의 패널' })
      assert.deepEqual((await tabs.getByRole('button').allTextContents()).map((text) => text.trim()), ['자막', '자료', '참가자'])
      assert.equal(await tabs.getByRole('button', { name: '자막' }).getAttribute('aria-pressed'), 'true')
      await page.getByRole('heading', { name: '실시간 자막' }).waitFor()
      await tabs.getByRole('button', { name: '자료' }).click()
    }

    await android.getByLabel('공유 자료 올리기').setInputFiles({ name: 'fixture.pdf', mimeType: 'application/pdf', buffer: samplePdf() })
    await hostPage.getByRole('button', { name: /fixture\.pdf.*Galaxy/ }).click()
    await hostPage.getByRole('button', { name: '다음 페이지' }).click()
    await wait(hostPage, '2 / 2')
    await hostPage.getByRole('button', { name: '전체에 표시' }).click()
    await wait(ios, '2 / 2')
    await wait(android, '2 / 2')

    await hostPage.getByRole('button', { name: '마이크 확인' }).click()
    await ios.getByRole('button', { name: '음성 테스트' }).click()
    await android.getByRole('button', { name: '음성 테스트' }).click()
    await ios.getByRole('button', { name: '연필' }).click()
    await ios.getByRole('button', { name: '확대', exact: true }).click()
    await hostPage.getByTestId('current-speaker').filter({ hasText: '발언자 없음' }).waitFor()
    await hostPage.getByRole('button', { name: '발언 시작' }).click()
    await hostPage.getByTestId('current-speaker').filter({ hasText: 'Mac 발언 중' }).waitFor()
    await ios.getByTestId('current-speaker').filter({ hasText: 'Mac 발언 중' }).waitFor()
    const ownPreview = hostPage.getByRole('region', { name: '자료 보기 중 자막' })
    await ownPreview.getByText('Mac (나)', { exact: true }).waitFor()
    await ownPreview.getByText(/모의 원문/).waitFor()
    const captionPreview = ios.getByRole('region', { name: '자료 보기 중 자막' })
    await captionPreview.getByText(/Mock translation/).waitFor({ timeout: 5000 })
    assert.ok(await captionPreview.locator('p').evaluate((text) => parseFloat(getComputedStyle(text).fontSize) >= 18))
    await draw(ios, 0.19)
    await hostPage.locator('polyline[data-stroke]').first().waitFor()
    const hostPoints = await hostPage.locator('polyline[data-stroke]').first().getAttribute('points')
    assert.ok(hostPoints)
    await android.locator('polyline[data-stroke]').first().waitFor()
    assert.equal(await android.locator('polyline[data-stroke]').first().getAttribute('points'), hostPoints)
    await hostPage.getByRole('button', { name: '발언 종료', exact: true }).click()
    await hostPage.getByTestId('current-speaker').filter({ hasText: '발언자 없음' }).waitFor()
    await ios.getByRole('button', { name: '마이크 확인' }).click()
    await ios.getByRole('button', { name: '발언 시작' }).tap()
    await hostPage.getByTestId('current-speaker').filter({ hasText: 'iPhone 발언 중' }).waitFor()
    await hostPage.getByRole('button', { name: '자막', exact: true }).click()
    await hostPage.locator('.captions').getByText(/모의 통역 · 철근 D25/).waitFor()
    assert.deepEqual(await hostPage.locator('.captions .caption-meta strong').allTextContents(), ['Mac (나)', 'iPhone'])
    await ios.getByRole('button', { name: '발언 종료', exact: true }).tap()
    await galaxy.getByTestId('current-speaker').filter({ hasText: '발언자 없음' }).waitFor()

    await android.reload()
    await android.getByRole('button', { name: '자료', exact: true }).click()
    await wait(android, '2 / 2')
    await android.locator('[data-stroke]').first().waitFor()
    await ios.getByRole('button', { name: '내 마지막 선 취소' }).click()
    await hostPage.getByRole('button', { name: '자료', exact: true }).click()
    await hostPage.locator('[data-stroke]').first().waitFor({ state: 'detached' })
  } finally {
    await chrome?.close()
    await app.close()
    await rm(transcriptDirectory, { recursive: true, force: true })
  }
})
