import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'
import { HARBOR, seedHarbor } from './x1-scenarios.mjs'

const EMBEDDING_MODEL = Object.freeze({ ...FAKE_MODEL, id: 'kbtidy-embedding', name: '驱动检索模型', modelName: 'text-embedding-3-small', purposes: ['embedding'] })
const LIMIT = 50
const COPY = {
  'zh-CN': { open: stage.openFromLibrary, spine: '创作流程', write: '写作此章', capsule: '正在整理知识库，可以照常写第 2/5 步', card: ['正在整理知识库，可以照常写', '第 2 步，共 5 步'], lookup: '正在查资料', stop: '停止整理知识库', stopping: '做完这一步就停，以后会再整理' },
  'en-US': { open: stage.openFromLibraryEn, spine: 'Writing flow', write: 'Write this chapter', capsule: 'Tidying knowledge base, keep writing2/5', card: ['Tidying the knowledge base. You can keep writing', 'Step 2 of 5'], lookup: 'Looking up reference material', stop: 'Stop tidying the knowledge base', stopping: 'Stops after this step and tidies again later' },
  'ja-JP': { open: stage.openFromLibraryJa, spine: '執筆工程', write: 'この章を執筆', capsule: 'ナレッジベース整理中、執筆は続けられます2/5', card: ['ナレッジベースを整理しています。執筆は続けられます', '全5手順中の2番目'], lookup: '資料を調べています', stop: 'ナレッジベースの整理を停止', stopping: 'この手順が終わると停止します。整理はまた後で行います' },
}

async function importText(invoke, page, session, index) {
  const imported = await invoke(page, 'kb:import-planning-text', `第${index}处渡口有一座灯塔，守塔人每天记潮汐。`, `渡口${index}.txt`, session.projectPath, session)
  assert.equal(imported.success, true, imported.error)
}

function seed(context, locale = 'zh-CN') {
  return seedStageSample(context, { landOnChapter3: false, open: false, beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    const finalized = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [3, 4].map(number => {
      const content = STAGE_SAMPLE.drafts[number].text
      return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
    }) }, projectPath, session)
    assert.equal(finalized.success, true, finalized.failure?.code)
    assert.equal((await invoke(page, 'llm:save-model', EMBEDDING_MODEL)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', EMBEDDING_MODEL.id)).success, true)
    for (let index = 1; index < LIMIT; index += 1) await importText(invoke, page, session, index)
    assert.equal((await invoke(page, 'config:set', { locale })).success, true)
    await trackOpenedSession(context.app)
  } })
}

async function slowTidy(app, projectPath) {
  await app.evaluate(async ({ app: electronApp }, directory) => {
    const { createRequire } = process.getBuiltinModule('module')
    const { join } = process.getBuiltinModule('path')
    const lance = createRequire(join(electronApp.getAppPath(), 'package.json'))('@lancedb/lancedb')
    const db = await lance.connect(join(directory, '.ai-novel', 'lancedb'))
    const table = await db.openTable('chunks')
    const prototype = Object.getPrototypeOf(table)
    const { optimize } = prototype
    const state = globalThis.__tidy = { calls: 0, gate: Promise.withResolvers() }
    prototype.optimize = async function (options) {
      state.calls += 1
      if (state.calls <= 2) await new Promise(resolve => setTimeout(resolve, 1_200))
      else await state.gate.promise
      return optimize.call(this, options)
    }
    table.close()
  }, projectPath)
}

const finishTidy = app => app.evaluate(() => globalThis.__tidy.gate.resolve())
const capsule = page => stage.root(page).locator('.stage-capsule')

async function startTidy(context) {
  const { app, page, invoke } = context
  const session = await uiSession(app)
  await slowTidy(app, session.projectPath)
  await importText(invoke, page, session, LIMIT)
  return { session, importedAt: Date.now() }
}

async function materials({ page, invoke }, session) {
  return (await invoke(page, 'kb:list-documents', session.projectPath, session)).length
}

const shown = locale => ({ model: true, setup: context => seed(context, locale), run: async context => {
  const { app, page, shoot } = context
  const copy = COPY[locale]
  const suffix = locale.slice(0, 2)
  await copy.open(page, STAGE_SAMPLE.name)
  const spine = page.getByRole('navigation', { name: copy.spine })
  await spine.waitFor({ state: 'visible' })
  await spine.getByRole('list').getByRole('button', { name: /^5\D/ }).click()
  const write = stage.root(page).getByRole('button', { name: copy.write, exact: true }).first()
  await write.waitFor({ state: 'visible' })

  const { session, importedAt } = await startTidy(context)
  await page.waitForTimeout(2_000)
  const early = await capsule(page).count()
  await capsule(page).filter({ hasText: copy.capsule }).waitFor({ state: 'visible', timeout: 10_000 })
  const shownAfterMs = Date.now() - importedAt
  const wide = await capsule(page).innerText()
  await shoot(`kbtidy-${suffix}-capsule`)
  const cutAt = {}
  for (const width of [1280, 1200, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(300)
    cutAt[width] = await capsule(page).locator('.stage-capsule-label').evaluate(label => label.scrollWidth > label.clientWidth)
    await shoot(`kbtidy-${suffix}-capsule-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })

  await write.click()
  const tidyCard = runSheet.anyCard(page).filter({ hasText: copy.card[0] })
  await tidyCard.waitFor({ state: 'visible', timeout: 15_000 })
  await runSheet.sheet(page).getByText(copy.lookup, { exact: true }).waitFor({ state: 'visible', timeout: 15_000 })
  const capsuleWhileWriting = await capsule(page).innerText()
  const card = await tidyCard.innerText()
  await shoot(`kbtidy-${suffix}-sheet`)

  await tidyCard.getByRole('button', { name: copy.stop }).click()
  await tidyCard.getByText(copy.stopping).waitFor({ state: 'visible' })
  await shoot(`kbtidy-${suffix}-stopping`)
  await finishTidy(app)
  await tidyCard.waitFor({ state: 'detached', timeout: 15_000 })
  await stage.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 120_000 })
  const measured = { early, shownAfterMs, wide, cutAt, capsuleWhileWriting, card, optimizeCalls: await app.evaluate(() => globalThis.__tidy.calls), materials: await materials(context, session) }
  assert.equal(early, 0, `3 秒以内不显示：${JSON.stringify(measured)}`)
  assert.ok(shownAfterMs >= 2_900, JSON.stringify(measured))
  assert.equal(cutAt[1280], false, `1280 宽时整句看得见：${JSON.stringify(measured)}`)
  assert.match(card, new RegExp(copy.card[1]))
  assert.equal(measured.optimizeCalls, 3, `停止后不再做下一步：${JSON.stringify(measured)}`)
  assert.equal(measured.materials, LIMIT)
  return measured
} })

export const KBTIDY_SCENARIOS = {
  'kbtidy-zh': shown('zh-CN'),
  'kbtidy-en': shown('en-US'),
  'kbtidy-ja': shown('ja-JP'),
  'kbtidy-switch': { model: true, setup: async context => { await seedHarbor(context); await seed(context) }, run: async context => {
    const { app, page, shoot } = context
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await startTidy(context)
    await capsule(page).waitFor({ state: 'visible', timeout: 10_000 })
    await stage.backToLibrary(page, STAGE_SAMPLE.name)
    await stage.previewBook(page, HARBOR)
    await stage.overview(page, HARBOR).getByRole('button', { name: `打开《${HARBOR}》` }).click()
    await stage.root(page).getByRole('banner').getByText(HARBOR).first().waitFor({ state: 'visible', timeout: 10_000 })
    const dialogs = await page.getByRole('dialog').count()
    const capsules = await capsule(page).count()
    await shoot('kbtidy-switch-other')
    await finishTidy(app)
    await page.waitForTimeout(1_000)
    const measured = { dialogs, capsules, optimizeCalls: await app.evaluate(() => globalThis.__tidy.calls) }
    assert.deepEqual(measured, { dialogs: 0, capsules: 0, optimizeCalls: 3 }, '切走时不拦、不提示，做完这一步就停')
    return measured
  } },
  'kbtidy-quit': { model: true, setup: context => seed(context), run: async context => {
    await stage.openFromLibrary(context.page, STAGE_SAMPLE.name)
    await startTidy(context)
    await capsule(context.page).waitFor({ state: 'visible', timeout: 10_000 })
    const startedAt = Date.now()
    await context.restart()
    const restartedInMs = Date.now() - startedAt
    await trackOpenedSession(context.app)
    await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
    const session = await uiSession(context.app)
    const kept = await materials(context, session)
    const found = (await context.invoke(context.page, 'kb:search', '守塔人', 5, session.projectPath, session)).length
    await importText(context.invoke, context.page, session, LIMIT + 1)
    const measured = { restartedInMs, kept, found, afterImport: await materials(context, session) }
    assert.deepEqual([kept, found, measured.afterImport], [LIMIT, 5, LIMIT + 1], JSON.stringify(measured))
    return measured
  } },
  'kbtidy-delete': { model: true, setup: context => seed(context), run: async context => {
    const { app, page, invoke } = context
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    const { session } = await startTidy(context)
    const deleting = invoke(page, 'project:delete', session.projectPath, session.projectId, session.leaseId, session)
    await page.waitForTimeout(500)
    await finishTidy(app)
    const deleted = await deleting
    const measured = { success: deleted.success, directoryDeleted: deleted.directoryDeleted, code: deleted.failure?.code }
    assert.deepEqual(measured, { success: true, directoryDeleted: true, code: undefined }, '正在整理时也能删掉作品')
    return measured
  } },
}
