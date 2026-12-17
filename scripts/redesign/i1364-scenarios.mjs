import assert from 'node:assert/strict'

import { seedArch } from './arch-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import * as arch from './pages/architecture.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { runsStarted, untilRunEnds } from './real-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'

const GUIDANCE = '每章只写一个场景，章末必须落在钟声上。'
const CONTINUE = '继续生成缺少的章节'
const SAVED = '本次恢复已保存，后续修改仅供复制。'
const CHAPTER = /本次只写第 (\d+) 章/u

const outlinePrompts = fake => fake.chats.map(chat => JSON.stringify(chat.messages)).filter(prompt => CHAPTER.test(prompt))
const failChapter = (fake, number) => fake.replyReview(prompt => prompt.includes(`本次只写第 ${number} 章`) ? '没有按章写。' : null)
const recoveryDraft = page => page.getByRole('region', { name: '大纲恢复' })
const chaptersOf = prompts => prompts.map(prompt => Number(CHAPTER.exec(prompt)[1]))

async function openRecoveryDraft(page) {
  const edit = arch.section(page, 'synopsis').getByRole('button', { name: '编辑恢复稿' })
  await edit.waitFor({ timeout: 90_000 })
  if (await runSheet.sheet(page).isVisible()) await page.keyboard.press('Escape')
  await edit.click()
  await recoveryDraft(page).waitFor()
}

async function saveDraft(page) {
  await recoveryDraft(page).getByRole('button', { name: '保存恢复大纲' }).click()
  await recoveryDraft(page).getByText(SAVED).waitFor({ timeout: 20_000 })
}

async function untilStoppedAt(page, number) {
  await runSheet.openFromPalette(page)
  await runSheet.lastRun(page).getByText(`第 ${number} 章两次没写好`, { exact: false }).waitFor({ timeout: 90_000 })
  await page.keyboard.press('Escape')
  await runSheet.sheet(page).waitFor({ state: 'hidden' })
}

export const I1364_SCENARIOS = {
  'i1364-outline-guidance': { model: true, setup: seedArch({ clear: ['synopsis'], totalChapters: 24 }), run: async ({ page, fake, shoot }) => {
    failChapter(fake, 3)
    await arch.open(page)
    await arch.primary(page).click()
    await arch.selectOnly(page, ['synopsis'])
    await arch.dialog(page).getByRole('button', { name: /^作者指导/u }).click()
    await arch.dialog(page).getByLabel('情节大纲', { exact: true }).and(page.locator('textarea')).fill(GUIDANCE)
    await arch.startGenerate(page)
    await openRecoveryDraft(page)
    await saveDraft(page)
    const first = outlinePrompts(fake)
    assert.ok(first.length > 0 && first.every(prompt => prompt.includes(GUIDANCE)), '第一次生成的请求都带着作者填的指导')

    failChapter(fake, 4)
    await recoveryDraft(page).getByRole('button', { name: CONTINUE }).click()
    await untilStoppedAt(page, 4)
    const second = outlinePrompts(fake).slice(first.length)
    await shoot('i1364-outline-guidance-stopped')
    assert.deepEqual([...new Set(chaptersOf(second))], [3, 4])
    assert.ok(second.every(prompt => prompt.includes(GUIDANCE)), '接着生成的请求也都带着那段指导')

    const runs = await runsStarted(page)
    await recoveryDraft(page).getByRole('button', { name: CONTINUE }).click()
    await untilRunEnds(page, runs, '同一份恢复稿再点一次')
    await untilStoppedAt(page, 4)
    assert.equal(outlinePrompts(fake).length, first.length + second.length, '同一份恢复稿再点一次认得是同一次，不重发请求')

    fake.replyReview(null)
    await arch.open(page)
    await openRecoveryDraft(page)
    await saveDraft(page)
    await recoveryDraft(page).getByRole('button', { name: CONTINUE }).click()
    await arch.open(page)
    await arch.badge(page, 'synopsis').filter({ hasText: '部分完成 · 5 / 24 章' }).waitFor({ timeout: 60_000 })
    const third = outlinePrompts(fake).slice(first.length + second.length)
    assert.deepEqual(chaptersOf(third), [4, 5])
    assert.ok(third.every(prompt => prompt.includes(GUIDANCE)), '第二次接着生成仍带着那段指导')
    return { requests: [first.length, second.length, third.length] }
  } },

  'i1364-latin-names': { model: false, setup: async context => { await trackOpenedSession(context.app); await seedStageSample(context) }, run: async ({ app, page, invoke, shoot }) => {
    await blueprint.open(page)
    await blueprint.planItem(page, 4).click()
    const card = page.getByRole('region', { name: '第 4 章蓝图' })
    const session = await uiSession(app)
    const stored = async () => (await invoke(page, 'db:blueprint-get', 4, session.projectPath, session)).characters
    const before = await stored()
    const input = card.getByRole('textbox', { name: '出场人物' })
    for (const typed of ['John Smith', '沈砚 何婆婆']) {
      await input.fill(typed)
      await page.keyboard.press('Enter')
    }
    await page.getByRole('button', { name: '保存此章', exact: true }).click()
    await page.getByRole('button', { name: '保存此章', exact: true, disabled: false }).waitFor()
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'))
    await shoot('i1364-latin-names')
    const added = (await stored()).slice(before.length)
    assert.deepEqual(added, ['John Smith', '沈砚', '何婆婆'])
    return { added }
  } },
}
