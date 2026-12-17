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
  await blueprint.openGenerate(page)
  const dialog = blueprint.generateDialog(page)
  await dialog.getByLabel('蓝图起始章').fill('13')
  await dialog.getByLabel('蓝图结束章').fill('16')
  await dialog.getByLabel(/节奏与风格/).fill(pacing)
  await dialog.getByRole('button', { name: '开始生成' }).click()
  await blueprint.continuePastArchitectureWarning(page)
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

async function replaceHandler(app, channel, facts) {
  const replaced = await app.evaluate(({ ipcMain }, [channel, facts]) => {
    const handlers = ipcMain._invokeHandlers
    if (!(handlers instanceof Map) || !handlers.has(channel)) return false
    ;(globalThis.__driveOriginals ??= {})[channel] ??= handlers.get(channel)
    handlers.set(channel, () => {
      if (facts) return facts
      throw new Error('drive: read failed')
    })
    return true
  }, [channel, facts ?? null])
  assert.ok(replaced, `能在主进程里替换 ${channel}`)
}

const restoreHandler = (app, channel) => app.evaluate(({ ipcMain }, channel) => {
  ipcMain._invokeHandlers.set(channel, globalThis.__driveOriginals[channel])
}, channel)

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
      await replaceHandler(app, channel)
      await save(page)
      await page.getByText(message).waitFor({ state: 'visible' })
      assert.equal(await notice.count(), 1, `${channel} 读不出来时原来的提醒还在`)
      await notice.scrollIntoViewIfNeeded()
      await shoot(shot)
      await restoreHandler(app, channel)
    }
    await replaceHandler(app, 'db:blueprint-relationship-hints', {})
    await save(page)
    await notice.waitFor({ state: 'hidden' })
    return { keptWhenUnread: true, clearedAfterFullCheck: true }
  } },

  'i1361-name-case': { model: false, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    await replaceHandler(app, 'db:continuity-list-before', [{
      draftId: 1, chapterNumber: 1, chapterTitle: '旧港', chapterNotes: 'Anna died at the pier.',
      source: { draftId: 1, finalizationId: 'drive-fixture', chapterNumber: 1, contentHash: 'a'.repeat(64) }, sourceStatus: 'current',
      facts: [{ category: 'character-state', entities: ['Anna'], statement: 'Anna died at the pier.', sourceChapter: 1, evidence: 'Anna died at the pier.' }],
    }])
    await blueprint.open(page)
    await blueprint.planItem(page, 3).click()
    const card = page.getByRole('region', { name: '第 3 章蓝图' })
    await card.getByRole('textbox', { name: '出场人物' }).fill('anna')
    await page.keyboard.press('Enter')
    await save(page)
    await page.getByText('Anna第 1 章已死，这一章仍安排其出场。').waitFor({ state: 'visible' })
    await shoot('i1361-name-case')
  } },
}
