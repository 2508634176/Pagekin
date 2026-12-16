import assert from 'node:assert/strict'

import { switchInterface } from './err914-scenarios.mjs'
import { leaveSearchBehind, readNote } from './kbnote-scenarios.mjs'
import { importReferenceNovel } from './kbshelf-scenarios.mjs'
import { BELL, FERRY, finishWriting, seed, SHORT_EVENTS, startWriting } from './kbuse-scenarios.mjs'
import * as refs from './pages/refs.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'

const NAME = '雾隐渡设定'
const EDITED = '雾隐渡：石碑背面刻着暗号「雪满五更」。'
const MISSING = /有 \d+ 段资料还不能按意思查找/u
const WORDS = {
  'zh-CN': { mark: '还查不到', notice: '还查不到这份资料', retry: '重试', failed: '已保存，还查不到', done: '现在能查到这份资料了', search: '查找内容' },
  'en-US': { mark: 'Not found yet', notice: 'This material can’t be found yet', retry: 'Retry', failed: 'Saved, but it can’t be found yet', done: 'This material can now be found', search: 'Search text' },
  'ja-JP': { mark: '未反映', notice: 'この資料はまだ検索できません', retry: '再試行', failed: '保存しましたが、まだ検索できません', done: 'この資料を検索できるようになりました', search: '検索内容' },
}
const materials = page => page.locator('.stage-kb-list')
const material = (page, name) => materials(page).getByRole('button', { name: new RegExp(`^${name}`, 'u') })
const toast = (page, text) => stage.toastStack(page).locator(stage.LIVE_TOAST).filter({ hasText: text }).last()

async function dismissToasts(page) {
  await stage.toastStack(page).locator('button').evaluateAll(buttons => { for (const button of buttons) button.click() })
  await stage.toastStack(page).locator(stage.LIVE_TOAST).waitFor({ state: 'detached' })
}

async function edit({ page }, text) {
  await refs.open(page, 'knowledge')
  await material(page, NAME).click()
  await refs.copyEditor(page).fill(text)
  await page.getByRole('button', { name: '保存副本', exact: true }).click()
  await toast(page, '已保存，现在能查到新内容').waitFor({ state: 'visible' })
}

async function failNextSave(app) {
  await app.evaluate(({ ipcMain }) => {
    const save = ipcMain._invokeHandlers.get('kb:save-document-copy')
    const read = ipcMain._invokeHandlers.get('kb:read-document-copy')
    ipcMain._invokeHandlers.set('kb:save-document-copy', async (event, docId, _content, _hash, ...rest) => {
      ipcMain._invokeHandlers.set('kb:save-document-copy', save)
      return { success: true, copy: await read(event, docId, ...rest), searchError: 'CATALOG_WRITE_FAILED' }
    })
  })
}

async function fitsWindow(page) {
  for (const selector of ['.stage-kb-doc-stale', '.stage-kb-reader .pi-notice', '.stage-kb-result-source']) {
    const clipped = await page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).length)
    assert.equal(clipped, 0, `${selector} 没有被截断`)
  }
}

export const KBSAVE_SCENARIOS = {
  'kbsave-edit-write': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, BELL], embedding: true }), run: async context => {
    const { page, fake, shoot } = context
    await edit(context, EDITED)
    await shoot('kbsave-edit-saved')
    const before = fake.chats.length
    await stage.stageButton(page, '正文').click()
    await startWriting(context, 5)
    const prompt = await finishWriting(context, before)
    await runSheet.openFromPalette(page)
    const { materials: used } = await readNote(page)
    await shoot('kbsave-edit-write')
    const openings = used.flatMap(item => item.openings)
    assert.ok(openings.some(opening => opening.includes('雪满五更')), `收据里是新内容：${JSON.stringify(used)}`)
    assert.ok(prompt.split('\n').some(line => line.includes('雪满五更')), '提示词里是新内容')
    assert.ok(!prompt.includes('潮落三更'), '提示词里没有旧内容')
    return { used }
  } },
  'kbsave-offline': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, BELL], embedding: true }), run: async context => {
    const { page, fake, shoot } = context
    let asked = 0
    fake.setScenarioRequestHandler((request, response) => {
      if (request.url !== '/v1/embeddings') return false
      asked += 1
      response.writeHead(503, { 'Content-Type': 'application/json' }).end('{"message":"service unavailable"}')
      return true
    })
    await edit(context, EDITED)
    await page.getByText(MISSING).waitFor({ state: 'visible', timeout: 60_000 })
    const missing = MISSING.exec(await page.locator('body').innerText())[0]
    assert.equal(await page.locator('.stage-kb-doc-stale').count(), 0, '字词已更新，这份不标「还查不到」')
    await refs.search(page, '雪满五更')
    assert.match(await refs.results(page).innerText(), /雪满五更/u)
    await shoot('kbsave-offline')
    assert.ok(asked > 0)
    return { missing, asked }
  } },
  'kbsave-retry': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, BELL], prepare: leaveSearchBehind(FERRY[0]) }), run: async context => {
    const { app, page, shoot } = context
    await refs.open(page, 'knowledge')
    await material(page, NAME).click()
    const shown = {}
    for (const [index, locale] of Object.keys(WORDS).entries()) {
      const words = WORDS[locale]
      if (index) await switchInterface(page, locale)
      await material(page, NAME).filter({ hasText: words.mark }).waitFor({ state: 'visible' })
      assert.equal(await page.locator('.stage-kb-doc-stale').count(), 1, '只标这一份')
      await page.getByText(words.notice, { exact: true }).waitFor({ state: 'visible' })
      await fitsWindow(page)
      await shoot(`kbsave-retry-${locale}`)
      await page.setViewportSize({ width: 1024, height: 800 })
      await fitsWindow(page)
      const { bottom } = await page.getByRole('button', { name: words.retry, exact: true }).evaluate(node => node.getBoundingClientRect().toJSON())
      assert.ok(bottom < 800, `1024 宽时不用滚动就看得到重试：${bottom}`)
      await shoot(`kbsave-retry-narrow-${locale}`)
      await page.setViewportSize({ width: 1440, height: 900 })
      await failNextSave(app)
      await page.getByRole('button', { name: words.retry, exact: true }).click()
      await toast(page, words.failed).waitFor({ state: 'visible' })
      shown[locale] = await toast(page, words.failed).innerText()
      await shoot(`kbsave-retry-failed-${locale}`)
      await dismissToasts(page)
    }
    await page.getByRole('button', { name: WORDS['ja-JP'].retry, exact: true }).click()
    await toast(page, WORDS['ja-JP'].done).waitFor({ state: 'visible' })
    await page.locator('.stage-kb-doc-stale').waitFor({ state: 'detached' })
    await shoot('kbsave-retry-done')
    return shown
  } },
  'kbsave-results': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, BELL] }), run: async context => {
    const { page, shoot } = context
    await importReferenceNovel(context)
    await refs.open(page, 'knowledge')
    const shelves = {}
    for (const [index, locale] of Object.keys(WORDS).entries()) {
      if (index) await switchInterface(page, locale)
      const input = page.locator('form[role="search"] input')
      await input.fill('灯塔 石碑 证人')
      await input.press('Enter')
      await page.locator('.stage-kb-result').first().waitFor({ state: 'visible' })
      shelves[locale] = [...new Set(await page.locator('.stage-kb-result-shelf').allInnerTexts())].sort()
      assert.equal(await page.locator('.stage-kb-result-shelf').count(), await page.locator('.stage-kb-result').count(), '每条结果都标出书架')
      await fitsWindow(page)
      await shoot(`kbsave-results-${locale}`)
    }
    assert.equal(shelves['zh-CN'].length, 3, JSON.stringify(shelves))
    return shelves
  } },
}
