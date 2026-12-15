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
const QUIET_MS = 3_000
const COPY = {
  'zh-CN': { open: stage.openFromLibrary, spine: '创作流程', write: '写作此章', capsule: '正在整理知识库，可以照常写第 2/5 步', card: ['正在整理知识库，可以照常写', '第 2 步，共 5 步'], lookup: '正在查资料', stop: '停止整理知识库', stopping: '做完这一步就停，以后会再整理', firstCapsule: '资料已存好，正在整理知识库第 1/5 步', firstCard: ['资料已存好，正在整理知识库', '第 1 步，共 5 步'] },
  'en-US': { open: stage.openFromLibraryEn, spine: 'Writing flow', write: 'Write this chapter', capsule: 'Tidying knowledge base, keep writing2/5', card: ['Tidying the knowledge base. You can keep writing', 'Step 2 of 5'], lookup: 'Looking up reference material', stop: 'Stop tidying the knowledge base', stopping: 'Stops after this step and tidies again later', firstCapsule: 'Material saved, tidying knowledge base1/5', firstCard: ['Your material is saved. Tidying the knowledge base', 'Step 1 of 5'] },
  'ja-JP': { open: stage.openFromLibraryJa, spine: '執筆工程', write: 'この章を執筆', capsule: 'ナレッジベース整理中、執筆は続けられます2/5', card: ['ナレッジベースを整理しています。執筆は続けられます', '全5手順中の2番目'], lookup: '資料を調べています', stop: 'ナレッジベースの整理を停止', stopping: 'この手順が終わると停止します。整理はまた後で行います', firstCapsule: '資料は保存済み、ナレッジベース整理中1/5', firstCard: ['資料は保存済みです。ナレッジベースを整理しています', '全5手順中の1番目'] },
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

async function slowTidy(app, projectPath, holdFrom = 3) {
  await app.evaluate(async ({ app: electronApp, BrowserWindow }, [directory, holdFrom, quietMs]) => {
    const { createRequire } = process.getBuiltinModule('module')
    const { join } = process.getBuiltinModule('path')
    const lance = createRequire(join(electronApp.getAppPath(), 'package.json'))('@lancedb/lancedb')
    const db = await lance.connect(join(directory, '.ai-novel', 'lancedb'))
    const table = await db.openTable('chunks')
    const prototype = Object.getPrototypeOf(table)
    const { optimize } = prototype
    const state = globalThis.__tidy = { calls: 0, gate: Promise.withResolvers(), timerAt: 0, startedAt: 0, shownAt: 0, stopping: false, started: Promise.withResolvers(), stopped: Promise.withResolvers(), ended: Promise.withResolvers() }
    const { webContents } = BrowserWindow.getAllWindows()[0]
    const { send } = webContents
    webContents.send = function (channel, ...args) {
      if (channel === 'kb:tidy-progress') {
        if (args[0].ended) state.ended.resolve()
        else {
          state.shownAt ||= performance.now()
          state.stopping ||= args[0].stopping
          if (state.stopping) state.stopped.resolve()
        }
      }
      return send.call(this, channel, ...args)
    }
    const { setTimeout: startTimer } = globalThis
    globalThis.setTimeout = function (callback, delay, ...args) {
      if (delay === quietMs) state.timerAt = performance.now()
      return startTimer.call(this, callback, delay, ...args)
    }
    prototype.optimize = async function (options) {
      state.startedAt ||= state.timerAt
      state.started.resolve()
      state.calls += 1
      if (state.calls < holdFrom) await new Promise(resolve => setTimeout(resolve, 1_200))
      else await state.gate.promise
      return optimize.call(this, options)
    }
    table.close()
  }, [projectPath, holdFrom, QUIET_MS])
}

const finishTidy = app => app.evaluate(() => globalThis.__tidy.gate.resolve())
const tidyStarted = app => app.evaluate(() => globalThis.__tidy.started.promise)
const tidyStopped = app => app.evaluate(() => globalThis.__tidy.stopped.promise)
const tidyEnded = app => app.evaluate(() => globalThis.__tidy.ended.promise)
const tidyCounts = app => app.evaluate(() => ({ optimizeCalls: globalThis.__tidy.calls, stopping: globalThis.__tidy.stopping, shownAfterMs: globalThis.__tidy.startedAt ? Math.round(globalThis.__tidy.shownAt - globalThis.__tidy.startedAt) : null }))
const capsule = page => stage.root(page).locator('.stage-capsule')

async function startTidy(context) {
  const { app, page, invoke } = context
  const session = await uiSession(app)
  await slowTidy(app, session.projectPath)
  await importText(invoke, page, session, LIMIT)
  return session
}

async function materials({ page, invoke }, session) {
  return (await invoke(page, 'kb:list-documents', session.projectPath, session)).length
}

async function deleteWhileTidying({ app, page, invoke }, session, importing) {
  const deleting = invoke(page, 'project:delete', session.projectPath, session.projectId, session.leaseId, session)
  const waited = await Promise.race([deleting.then(() => false), tidyStopped(app).then(() => true)])
  await finishTidy(app)
  await Promise.allSettled([importing, deleting])
  assert.equal(waited, true, '收到停止之后、手上这一步做完之前，删除不能先完成')
  await importing
  const deleted = await deleting
  const measured = { success: deleted.success, directoryDeleted: deleted.directoryDeleted, code: deleted.failure?.code }
  assert.deepEqual(measured, { success: true, directoryDeleted: true, code: undefined }, '删除作品等手上这一步做完，然后成功')
  return measured
}

function assertShownAfterThreeSeconds(measured) {
  assert.ok(measured.shownAfterMs >= QUIET_MS - 50, `从整理开始计时，满 3 秒才显示：${JSON.stringify(measured)}`)
}

async function cutWidths({ page, shoot }, name) {
  const cutAt = {}
  for (const width of [1280, 1200, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForFunction(expected => window.innerWidth === expected, width)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    cutAt[width] = await capsule(page).locator('.stage-capsule-label').evaluate(label => label.scrollWidth > label.clientWidth)
    await shoot(`${name}-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  return cutAt
}

const firstStep = locale => ({ model: true, setup: context => seed(context, locale), run: async context => {
  const { app, page, invoke, shoot } = context
  const copy = COPY[locale]
  const name = `kbtidy-${locale.slice(0, 2)}-first`
  await copy.open(page, STAGE_SAMPLE.name)
  await page.getByRole('navigation', { name: copy.spine }).waitFor({ state: 'visible' })
  const session = await uiSession(app)
  await slowTidy(app, session.projectPath, 1)
  const importing = importText(invoke, page, session, LIMIT)
  await capsule(page).filter({ hasText: copy.firstCapsule }).waitFor({ state: 'visible', timeout: 10_000 })
  await shoot(name)
  const cutAt = await cutWidths(context, name)
  await capsule(page).click()
  const tidyCard = runSheet.anyCard(page).filter({ hasText: copy.firstCard[0] })
  await tidyCard.waitFor({ state: 'visible' })
  const card = await tidyCard.innerText()
  await shoot(`${name}-sheet`)
  await tidyCard.getByRole('button', { name: copy.stop }).click()
  await tidyCard.getByText(copy.stopping).waitFor({ state: 'visible' })
  await finishTidy(app)
  await importing
  await tidyEnded(app)
  const measured = { ...await tidyCounts(app), cutAt, card, materials: await materials(context, session) }
  assertShownAfterThreeSeconds(measured)
  assert.equal(cutAt[1280], false, `1280 宽时整句看得见：${JSON.stringify(measured)}`)
  assert.ok(card.includes(copy.firstCard[1]), JSON.stringify(measured))
  assert.deepEqual([measured.optimizeCalls, measured.materials], [2, LIMIT], `第一步期间点停止，做完这一步就停，资料照样存好：${JSON.stringify(measured)}`)
  return measured
} })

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

  const session = await startTidy(context)
  await capsule(page).filter({ hasText: copy.capsule }).waitFor({ state: 'visible', timeout: 10_000 })
  const wide = await capsule(page).innerText()
  await shoot(`kbtidy-${suffix}-capsule`)
  const cutAt = await cutWidths(context, `kbtidy-${suffix}-capsule`)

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
  const measured = { ...await tidyCounts(app), wide, cutAt, capsuleWhileWriting, card, materials: await materials(context, session) }
  assertShownAfterThreeSeconds(measured)
  assert.equal(cutAt[1280], false, `1280 宽时整句看得见：${JSON.stringify(measured)}`)
  assert.ok(card.includes(copy.card[1]), JSON.stringify(measured))
  assert.equal(measured.optimizeCalls, 3, `停止后不再做下一步：${JSON.stringify(measured)}`)
  assert.equal(measured.materials, LIMIT)
  return measured
} })

export const KBTIDY_SCENARIOS = {
  'kbtidy-zh': shown('zh-CN'),
  'kbtidy-en': shown('en-US'),
  'kbtidy-ja': shown('ja-JP'),
  'kbtidy-first-zh': firstStep('zh-CN'),
  'kbtidy-first-en': firstStep('en-US'),
  'kbtidy-first-ja': firstStep('ja-JP'),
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
    await tidyEnded(app)
    const { optimizeCalls, stopping } = await tidyCounts(app)
    const measured = { dialogs, capsules, optimizeCalls, stopping }
    assert.deepEqual(measured, { dialogs: 0, capsules: 0, optimizeCalls: 3, stopping: true }, '切走时不拦、不提示，做完这一步就停')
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
    await stage.openFromLibrary(context.page, STAGE_SAMPLE.name)
    return deleteWhileTidying(context, await startTidy(context))
  } },
  'kbtidy-delete-first': { model: true, setup: context => seed(context), run: async context => {
    const { app, page, invoke } = context
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    const session = await uiSession(app)
    await slowTidy(app, session.projectPath, 1)
    const importing = importText(invoke, page, session, LIMIT)
    await tidyStarted(app)
    return deleteWhileTidying(context, session, importing)
  } },
}
