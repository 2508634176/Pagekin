import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FIXTURE_PROSE } from './fake-model.mjs'
import { characterStateReply } from './f491-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const RETITLE = '改章名…'
const setup = async context => {
  await trackOpenedSession(context.app)
  await seedStageSample(context)
}
const finalizedFirst = async context => {
  await trackOpenedSession(context.app)
  await seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
    const imported = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [3, 4].map(number => {
      const content = STAGE_SAMPLE.drafts[number].text
      return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
    }) }, path, session)
    assert.equal(imported.success, true, imported.failure?.code)
  } })
}
const tabNames = page => page.locator(stage.CONTENT_TAB).allInnerTexts()
const dialog = page => page.getByRole('dialog', { name: '改章名' })
const ownTitle = page => dialog(page).getByRole('textbox', { name: '自拟章名' })

async function renameOnBlueprint(page, number, title) {
  await blueprint.open(page)
  await blueprint.planItem(page, number).click()
  await blueprint.titleInput(page).fill(title)
  await page.getByRole('button', { name: '保存此章' }).click()
}

async function menuItems(page) {
  await chapterView.view(page).getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem').first().waitFor({ state: 'visible' })
  const items = await page.getByRole('menuitem').allInnerTexts()
  await page.keyboard.press('Escape')
  await page.getByRole('menuitem').first().waitFor({ state: 'hidden' })
  return items.map(item => item.split('\n')[0])
}

export const RTTAIL_SCENARIOS = {
  'rttail-title-follows': { model: true, setup, run: async context => {
    const { page, fake, shoot } = context
    fake.replyCharacterState(characterStateReply)
    await renameOnBlueprint(page, 3, '蓝图页改的章名')
    const renamed = stage.tab(page, '第 3 章 · 蓝图页改的章名')
    await renamed.waitFor({ state: 'visible' })
    await renamed.click()
    await chapterView.title(page).filter({ hasText: '蓝图页改的章名' }).waitFor({ state: 'visible' })
    await shoot('rttail-tab-renamed')
    await renameOnBlueprint(page, 3, '')
    const untitled = stage.tab(page, /^第 3 章$/)
    await untitled.waitFor({ state: 'visible' })
    await untitled.click()
    await chapterView.title(page).filter({ hasText: /^第 3 章$/ }).waitFor({ state: 'visible' })
    await chapterView.more(page, '定稿…')
    await chapterView.finalizeDialog(page, 3).getByText('还没有章名').waitFor({ state: 'visible' })
    await shoot('rttail-no-title-confirm')
    await chapterView.finalizeDialog(page, 3).getByRole('button', { name: '确认定稿', exact: true }).click()
    await chapterView.view(page).getByText('已定稿，只读', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    const files = fs.readdirSync(context.samplePath).filter(name => name.startsWith('第3章'))
    assert.deepEqual(files, ['第3章.txt'], '确认框写还没有章名，定稿文件名里就没有章名')
    return { files, tabs: await tabNames(page) }
  } },
  'rttail-written-then-renamed': { model: true, setup: finalizedFirst, run: async context => {
    const { page, shoot } = context
    await blueprint.open(page)
    await blueprint.writeNext(page)
    await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 90_000 })
    await stage.tab(page, `第 5 章 · ${stageChapterTitle(5)}`).first().waitFor({ state: 'visible' })
    const before = await tabNames(page)
    await chapterView.view(page).getByRole('button', { name: '更多操作' }).waitFor({ state: 'visible', timeout: 60_000 })
    await chapterView.more(page, RETITLE)
    await ownTitle(page).fill('作者自己写的章名')
    await ownTitle(page).press('Enter')
    await dialog(page).waitFor({ state: 'hidden' })
    await stage.tab(page, '第 5 章 · 作者自己写的章名').first().waitFor({ state: 'visible' })
    const after = await tabNames(page)
    assert.ok(!after.some(name => name.includes(stageChapterTitle(5))), `没有标签还是旧名：${JSON.stringify(after)}`)
    await shoot('rttail-written-then-renamed')
    return { before, after }
  } },
  'rttail-recovery-discarded': { model: true, setup, run: async context => {
    const { page, invoke, shoot } = context
    const session = await uiSession(context.app)
    const recorded = await invoke(page, 'db:recovery-candidate-record', { runId: randomUUID(), stepId: '写稿', chapterNumber: 3, chapterTitle: stageChapterTitle(3),
      source: { chapterNumber: 3, title: stageChapterTitle(3), role: '发展', purpose: '', keyEvents: '', characters: [] },
      sourceDraft: null, visibleText: '潮水退去，钟声早了一刻。', failureCode: 'timeout', failureReason: '模型长时间没有响应' }, session.projectPath, session)
    assert.equal(recorded.success, true, recorded.error)
    await runSheet.openFromPalette(page)
    const discard = runSheet.sheet(page).getByRole('button', { name: /^放弃/ }).first()
    await discard.waitFor({ state: 'visible' })
    let pending = await menuItems(page)
    for (let left = 10; left > 0 && pending.includes(RETITLE); left -= 1) {
      await page.waitForTimeout(200)
      pending = await menuItems(page)
    }
    assert.ok(!pending.includes(RETITLE), `有恢复稿时没有改章名：${JSON.stringify(pending)}`)
    await discard.click()
    await runSheet.sheet(page).getByRole('button', { name: '放弃', exact: true }).click()
    await discard.waitFor({ state: 'hidden' })
    assert.equal(await runSheet.sheet(page).isVisible(), true, '侧页一直开着')
    await chapterView.view(page).getByRole('button', { name: '更多操作' }).click()
    const entry = page.getByRole('menuitem', { name: RETITLE })
    await entry.waitFor({ state: 'visible', timeout: 5_000 })
    await shoot('rttail-entry-back')
    await entry.click()
    await dialog(page).waitFor({ state: 'visible' })
    return { pending }
  } },
  'rttail-own-row': { model: true, setup, run: async context => {
    const { page, shoot } = context
    await chapterView.more(page, RETITLE)
    await dialog(page).getByRole('button', { name: '再来一组' }).waitFor({ state: 'visible' })
    const own = dialog(page).getByRole('radio', { name: '用自拟的' })
    await own.locator('..').click({ position: { x: 4, y: 4 } })
    assert.equal(await own.isChecked(), true, '点空白处选中自拟')
    assert.equal(await ownTitle(page).evaluate(input => input === document.activeElement), true, '光标进输入框')
    await shoot('rttail-own-row')
    await page.keyboard.type('作者自己写的章名')
    assert.equal(await ownTitle(page).inputValue(), '作者自己写的章名')
    return {}
  } },
}
