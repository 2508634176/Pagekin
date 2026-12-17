import assert from 'node:assert/strict'

import { RELATION_NOTICE, saveChapter, withRelationConflict } from './blueprint-scenarios.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const PACING = '前缓后急，第 15 章起少用对白。'
const UNCHECKED = '前后矛盾没查成，下次保存会再查。'
const STATES_UNREAD = '人物状态没读到，这次没查完。'
const save = page => page.getByRole('button', { name: '保存此章', exact: true }).click()

const directoryPrompts = fake => fake.chats.map(chat => JSON.stringify(chat.messages)).filter(prompt => prompt.includes('chapterNumber'))

async function failThenOpenRecovery(page, pacing) {
  await blueprint.open(page)
  await blueprint.generateRange(page, 13, 16, pacing)
  await runSheet.waitUntilOpen(page)
  const notice = page.getByRole('status').filter({ hasText: '有一份蓝图恢复稿' })
  await notice.waitFor({ state: 'visible', timeout: 60_000 })
  await notice.getByRole('button', { name: '编辑恢复稿' }).click()
  await stage.tab(page, '蓝图恢复稿').waitFor({ state: 'visible' })
  return page.getByLabel('蓝图恢复').getByRole('button', { name: '继续生成缺少的章节' })
}

async function nextDirectoryPrompt(page, fake, sent) {
  const deadline = Date.now() + 30_000
  while (directoryPrompts(fake).length === sent) {
    assert.ok(Date.now() < deadline, '继续生成没有发出蓝图请求')
    await page.waitForTimeout(200)
  }
  return directoryPrompts(fake)[sent]
}

async function replaceHandler(app, channel, value = null) {
  const replaced = await app.evaluate(({ ipcMain }, [channel, value]) => {
    const handlers = ipcMain._invokeHandlers
    if (!(handlers instanceof Map) || !handlers.has(channel)) return false
    ;(globalThis.__driveOriginals ??= {})[channel] ??= handlers.get(channel)
    handlers.set(channel, () => {
      if (value === null) throw new Error('drive: read failed')
      return value
    })
    return true
  }, [channel, value])
  assert.ok(replaced, `能在主进程里替换 ${channel}`)
}

const restoreHandler = (app, channel) => app.evaluate(({ ipcMain }, channel) => {
  ipcMain._invokeHandlers.set(channel, globalThis.__driveOriginals[channel])
}, channel)

async function withHandlerReplaced(app, channel, value, work) {
  await replaceHandler(app, channel, value)
  try { await work() } finally { await restoreHandler(app, channel) }
}

export const I1361_SCENARIOS = {
  'i1361-recovery-pacing': { model: true, setup: context => seedStageSample(context, { totalChapters: 16 }), run: async ({ page, fake, shoot }) => {
    const proceed = await failThenOpenRecovery(page, PACING)
    const sent = directoryPrompts(fake).length
    assert.ok(sent > 0 && directoryPrompts(fake).every(prompt => prompt.includes(PACING)), '第一次生成的请求带着作者填的节奏指导')
    await proceed.click()
    const next = await nextDirectoryPrompt(page, fake, sent)
    await shoot('i1361-recovery-pacing')
    assert.ok(next.includes(PACING), '从恢复稿继续生成的请求也带着作者填的节奏指导')
    return { firstRequests: sent, continuedHasPacing: true }
  } },

  'i1361-notice-kept': { model: false, setup: withRelationConflict, run: async ({ app, page, shoot }) => {
    const notice = page.getByText(RELATION_NOTICE)
    await saveChapter(page, 5)
    await notice.waitFor({ state: 'visible' })
    for (const [channel, message, shot] of [
      ['db:consistency-exemption-list', UNCHECKED, 'i1361-check-failed'],
      ['db:character-continuity-preflight-nodes', STATES_UNREAD, 'i1361-states-unread'],
    ]) {
      await withHandlerReplaced(app, channel, null, async () => {
        await save(page)
        await page.getByText(message).waitFor({ state: 'visible' })
        assert.equal(await notice.count(), 1, `${channel} 读不出来时原来的提醒还在`)
        await notice.scrollIntoViewIfNeeded()
        await shoot(shot)
      })
    }
    await withHandlerReplaced(app, 'db:blueprint-relationship-hints', {}, async () => {
      await save(page)
      await notice.waitFor({ state: 'hidden' })
    })
    return { keptWhenUnread: true, clearedAfterFullCheck: true }
  } },
}
