import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FIXTURE_PROSE } from './fake-model.mjs'
import { characterStateReply, openChapter } from './f491-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const RETITLE = '改章名…'
const REWRITTEN = '林岚把钟声记进了日志。'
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
    const { page, fake, invoke, shoot } = context
    const session = await uiSession(context.app)
    const latest = await invoke(page, 'db:draft-get-latest', 3, session.projectPath, session)
    const recorded = await invoke(page, 'db:recovery-candidate-record', { runId: randomUUID(), stepId: '写稿', chapterNumber: 3, chapterTitle: stageChapterTitle(3),
      source: await invoke(page, 'db:blueprint-get', 3, session.projectPath, session),
      sourceDraft: { id: latest.id, version: latest.version }, visibleText: '潮水退去，钟声早了一刻。', failureCode: 'timeout', failureReason: '模型长时间没有响应' }, session.projectPath, session)
    assert.equal(recorded.success, true, recorded.failure?.code)
    await runSheet.openFromPalette(page)
    await runSheet.sheet(page).getByRole('button', { name: '继续编辑', exact: true }).click()
    await stage.tab(page, /^恢复候选/).waitFor({ state: 'visible' })
    await openChapter(page, 3)
    await chapterView.more(page, RETITLE)
    await dialog(page).getByText('有恢复候选没处理。用完后到「运行」放弃，再改章名。').waitFor({ state: 'visible' })
    assert.equal(fake.chats.length, 0, '没有去拟章名')
    await shoot('rttail-recovery-pending')
    await dialog(page).getByRole('button', { name: '去运行', exact: true }).click()
    const discard = runSheet.sheet(page).getByRole('button', { name: /^放弃/ }).first()
    await discard.waitFor({ state: 'visible' })
    await shoot('rttail-recovery-card')
    await stage.tab(page, /^恢复候选/).click()
    const recoveryText = page.locator('.stage-doc .cm-content')
    await recoveryText.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type(REWRITTEN)
    await page.getByRole('button', { name: '保存候选', exact: true }).click()
    await page.getByRole('button', { name: '保存候选', exact: true, disabled: true }).waitFor({ state: 'visible' })
    const stored = async () => (await invoke(page, 'db:recovery-candidate-list', session.projectPath, session)).map(item => item.visibleText)
    assert.deepEqual(await stored(), [REWRITTEN], '编辑标签里保存进了库')
    await openChapter(page, 3)
    await runSheet.sheet(page).getByRole('button', { name: '继续编辑', exact: true }).click()
    await recoveryText.waitFor({ state: 'visible' })
    assert.equal(await recoveryText.innerText(), REWRITTEN, '标签里还是存过的新内容')
    assert.deepEqual(await stored(), [REWRITTEN], '库里还是存过的新内容')
    await shoot('rttail-recovery-continued')
    await openChapter(page, 3)
    await chapterView.more(page, RETITLE)
    await dialog(page).getByRole('button', { name: '去运行', exact: true }).click()
    await discard.waitFor({ state: 'visible' })
    await discard.click()
    await runSheet.sheet(page).getByRole('button', { name: '放弃', exact: true }).click()
    await discard.waitFor({ state: 'hidden' })
    assert.equal(await runSheet.sheet(page).isVisible(), true, '侧页一直开着')
    await chapterView.more(page, RETITLE)
    await ownTitle(page).waitFor({ state: 'visible' })
    await shoot('rttail-entry-back')
    return {}
  } },
  'rttail-own-row': { model: true, setup, run: async context => {
    const { page, shoot } = context
    await chapterView.more(page, RETITLE)
    await dialog(page).getByRole('button', { name: '再来一组' }).waitFor({ state: 'visible' })
    const own = dialog(page).getByRole('radio', { name: '用自拟的' })
    await own.locator('..').click({ position: { x: 4, y: 4 } })
    assert.equal(await own.isChecked(), true, '点空白处选中自拟')
    assert.equal(await ownTitle(page).evaluate(input => input === document.activeElement), true, '光标进输入框')
    await shoot('rttail-own-row-empty')
    await page.keyboard.type('作者自己写的章名')
    assert.equal(await ownTitle(page).inputValue(), '作者自己写的章名')
    return {}
  } },
}
