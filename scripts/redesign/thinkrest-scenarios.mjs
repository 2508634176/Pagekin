import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { seedArch } from './arch-scenarios.mjs'
import { switchInterface } from './err914-scenarios.mjs'
import { exportAndRestore } from './f491-scenarios.mjs'
import { confirmAndWait, EMPTY_BOOK, inferenceReply, manuscript, openAuthorImport, readBook, seedEmptyBook } from './import-infer-scenarios.mjs'
import { seed, SHORT_EVENTS, startWriting } from './kbuse-scenarios.mjs'
import { uiSession } from './opened-session.mjs'
import * as arch from './pages/architecture.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'

const { marked } = JSON.parse(fs.readFileSync(new URL('../../src/shared/__tests__/fixtures/planning-final-start.json', import.meta.url), 'utf8'))
const [, STYLE] = marked['field-writingStyle'].split('</think>')
const [OUTLINE_FIRST, OUTLINE] = marked.outline.split('</think>')
const [SHORT_OUTLINE_FIRST, SHORT_OUTLINE] = marked['short-outline'].split('</think>')
const FIRST = '先写的一遍。\n\n字数不够，再写一遍。\n\n'
const PREMISE = '林岚带着父亲留下的地图回到旧港，发现潮汐表上每逢忌日都少了七分钟。'.repeat(10)
const WORLD = '旧港靠钟声定潮汐，钟声早七分钟，出港登记就错七分钟，谁握着钟绳谁就握着那一夜。'.repeat(10)
const NOTE = { 'zh-CN': 'AI 重写过这一段，已用重写后的文字', 'en-US': 'AI rewrote this passage; the rewritten text was used', 'ja-JP': 'AIがこの部分を書き直したため、書き直した文章を使いました' }
const TOGGLE = /^(查看被换掉的文字|View the replaced text|置き換えられた文章を表示)$/
const notes = page => runSheet.sheet(page).locator('.run-step-note').filter({ hasText: /重写过|rewrote|書き直した/u })
const readCore = async ({ app, page, invoke }, session) => {
  const opened = session ?? await uiSession(app)
  return invoke(page, 'db:project-core-get', opened.projectPath, opened)
}
const startsOf = projectPath => {
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try {
    return Object.fromEntries(db.prepare(`SELECT json_extract(t.usage_receipt_json,'$.purpose') AS purpose, a.artifact_json AS artifact
      FROM generation_artifacts a JOIN generation_attempts t ON t.attempt_id=a.attempt_id ORDER BY a.rowid`).all()
      .map(({ purpose, artifact }) => [purpose, JSON.parse(artifact)]).filter(([, artifact]) => artifact.finalStart !== undefined)
      .map(([purpose, artifact]) => [purpose, [artifact.text.slice(0, artifact.finalStart), artifact.text.slice(artifact.finalStart)]]))
  } finally { db.close() }
}

export const THINKREST_SCENARIOS = {
  'thinkrest-arch': { model: true, setup: seedArch({ clear: ['premise', 'worldbuilding', 'synopsis'] }), run: async context => {
    const { page, fake, shoot } = context
    fake.replyReview(prompt => prompt.includes('本次只写第 1 章') ? marked.outline
      : prompt.includes('世界观设计师') ? `${FIRST}</think>${WORLD}` : prompt.includes('构建可持续发展的故事前提') ? `${FIRST}</think>${PREMISE}` : null)
    await arch.waitReady(page)
    await arch.primary(page).click()
    await arch.startGenerate(page)
    await runSheet.openFromPalette(page)
    await runSheet.waitForRunDone(page)
    const core = await readCore(context)
    assert.ok(core.premise.includes(PREMISE) && core.worldbuilding.includes(WORLD) && core.synopsis.includes(OUTLINE.trim()))
    for (const value of [core.premise, core.worldbuilding, core.synopsis]) assert.doesNotMatch(value, /再写一遍|本章约 600 字/u)
    assert.deepEqual(startsOf((await uiSession(context.app)).projectPath), {
      'generate-core-seed': [FIRST, PREMISE], 'generate-world-building': [FIRST, WORLD], 'plot-outline:chapter:1:normal': [OUTLINE_FIRST, OUTLINE] })
    assert.equal(await notes(page).count(), 3, '前提、世界观、大纲三步各有一行')
    await shoot('thinkrest-arch-done')
    const shown = {}
    for (const [index, locale] of Object.keys(NOTE).entries()) {
      if (index) await switchInterface(page, locale)
      const toggle = runSheet.sheet(page).getByRole('button', { name: TOGGLE }).last()
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      shown[locale] = await notes(page).last().innerText()
      assert.equal(shown[locale], NOTE[locale])
      assert.equal(await runSheet.sheet(page).locator('.run-step-replaced-text').last().evaluate(node => node.textContent), OUTLINE_FIRST.trim())
      await notes(page).last().scrollIntoViewIfNeeded()
      await shoot(`thinkrest-arch-open-${locale}`)
    }
    const restoredPath = await exportAndRestore(context, (await uiSession(context.app)).projectPath, '导出再恢复')
    const opened = await context.invoke(page, 'project:open', restoredPath, randomUUID(), null)
    assert.equal(opened.success, true, opened.error)
    const restored = await readCore(context, { projectId: opened.project.id, projectPath: restoredPath, leaseId: opened.project.sessionLease })
    assert.deepEqual([restored.premise, restored.worldbuilding, restored.synopsis], [core.premise, core.worldbuilding, core.synopsis])
    return { shown, synopsis: core.synopsis.length }
  } },
  'thinkrest-field': { model: true, setup: seedArch(), run: async context => {
    const { page, fake, shoot } = context
    fake.replyReview(() => marked['field-writingStyle'])
    await stage.stageButton(page, '设定').click()
    const generate = page.getByRole('button', { name: 'AI 生成「文风」' })
    await generate.click()
    await page.waitForFunction(text => [...document.querySelectorAll('textarea')].some(node => node.value.includes(text)), STYLE.trim(), { timeout: 60_000 })
    const { writingStyle } = await readCore(context)
    assert.ok(writingStyle.endsWith(STYLE.trim()))
    assert.doesNotMatch(writingStyle, /That's about|No markdown/u)
    assert.deepEqual(Object.keys(startsOf((await uiSession(context.app)).projectPath)), ['generate-field-writing-style'])
    await generate.scrollIntoViewIfNeeded()
    await shoot('thinkrest-field')
    return { writingStyle }
  } },
  'thinkrest-import': { model: true, setup: seedEmptyBook, run: async context => {
    const { app, page, roots, fake, shoot } = context
    fake.replyReview(prompt => prompt.includes('【风格档案】与【仿写指南】') ? marked['field-writingStyle'] : inferenceReply(prompt))
    const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, [[1, '匿名信'], [2, '茶馆'], [3, '河对岸']]))
    await confirmAndWait(page, dialog, 3)
    const { core } = await readBook(context)
    assert.equal(core.writingStyle, STYLE.trim())
    assert.equal(await notes(page).count(), 1)
    await notes(page).scrollIntoViewIfNeeded()
    await shoot('thinkrest-import')
    return { writingStyle: core.writingStyle }
  } },
  'thinkrest-short-outline': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [] }), run: async context => {
    const { page, fake, shoot } = context
    fake.replyReview(prompt => prompt.includes('只写短细纲') ? marked['short-outline'] : null)
    await startWriting(context, 5)
    await runSheet.openFromPalette(page)
    await runSheet.waitForRunDone(page)
    const drafting = fake.chats.map(chat => chat.messages.map(message => message.content).join('\n')).filter(prompt => prompt.includes(SHORT_OUTLINE.trim()))
    assert.ok(drafting.length > 0, '写正文的请求带着重写后的短细纲')
    const firstTail = SHORT_OUTLINE_FIRST.trim().slice(-100)
    assert.ok(fake.chats.every(chat => !JSON.stringify(chat.messages).includes(JSON.stringify(firstTail).slice(1, -1))), '没有请求带着先写的一遍')
    assert.equal(await notes(page).count(), 0)
    await shoot('thinkrest-short-outline')
    return { requests: fake.requests }
  } },
}
