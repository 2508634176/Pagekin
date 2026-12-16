import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const OLD_MODEL = Object.freeze({ ...FAKE_MODEL, id: 'kbrebuild-old', name: '旧检索模型', modelName: 'embedding-old', purposes: ['embedding'] })
const NEW_MODEL = Object.freeze({ ...OLD_MODEL, id: 'kbrebuild-new', name: '新检索模型', modelName: 'embedding-new', embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 2 } })
const MATERIALS = 60
const COPY = {
  'zh-CN': { open: stage.openFromLibrary, spine: '创作流程', settings: '设置', retrieval: '检索模型', section: '当前作品的检索索引', start: '检查并重建向量索引', resume: '继续重建', back: /^返回作品$/, write: '写作此章',
    running: '正在重建检索，可以照常写', progress: /已完成 \d+ \/ 60 段，(约还要 \d+ 分钟|还要不到 1 分钟)/, capsule: '重建检索', remaining: /还要/, waiting: '等限额恢复后接着做', stop: '停止重建检索', stopped: '已停下', unfinished: /已完成 (\d+) \/ 60 段/ },
  'en-US': { open: stage.openFromLibraryEn, spine: 'Writing flow', settings: 'Settings', retrieval: 'Retrieval model', section: 'Search index of the current book', start: 'Check and rebuild vector index', resume: 'Continue rebuilding', back: /^Back to the book$/, write: 'Write this chapter',
    running: 'Rebuilding search. You can keep writing', progress: /\d+ \/ 60 done, (about \d+|under 1) min left/, capsule: 'Rebuilding search', remaining: /min left/, waiting: 'waiting on the rate limit', stop: 'Stop rebuilding search', stopped: 'Stopped.', unfinished: /(\d+) \/ 60 done/ },
  'ja-JP': { open: stage.openFromLibraryJa, spine: '執筆工程', settings: '設定', retrieval: '検索モデル', section: 'この作品の検索インデックス', start: 'ベクトルインデックスを確認して再構築', resume: '再構築を続ける', back: /^作品に戻る$/, write: 'この章を執筆',
    running: '検索を再構築しています。執筆は続けられます', progress: /60件中\d+件完了、残り(約\d+分|1分未満)/, capsule: '検索を再構築中', remaining: /残り/, waiting: '利用上限の解除待ち', stop: '検索の再構築を停止', stopped: '停止しました', unfinished: /60件中(\d+)件完了/ },
}

const capsule = page => stage.root(page).locator('.stage-capsule')
const indexStatus = async ({ app, page, invoke }) => {
  const session = await uiSession(app)
  return invoke(page, 'kb:get-vector-rebuild-status', session.projectPath, session)
}

function seed(context, locale = 'zh-CN') {
  return seedStageSample(context, { landOnChapter3: false, open: false, beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    const finalized = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [3, 4].map(number => {
      const content = STAGE_SAMPLE.drafts[number].text
      return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
    }) }, projectPath, session)
    assert.equal(finalized.success, true, finalized.failure?.code)
    for (const model of [OLD_MODEL, NEW_MODEL]) assert.equal((await invoke(page, 'llm:save-model', model)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', OLD_MODEL.id)).success, true)
    for (let index = 1; index <= MATERIALS; index += 1) {
      const imported = await invoke(page, 'kb:import-planning-text', `第${index}处渡口有一座灯塔，守塔人每天记潮汐。`, `渡口${index}.txt`, projectPath, session)
      assert.equal(imported.success, true, imported.error)
    }
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', NEW_MODEL.id)).success, true)
    assert.equal((await invoke(page, 'config:set', { locale })).success, true)
    await trackOpenedSession(context.app)
  } })
}

function servePassages(fake, delayMs) {
  const served = { delayMs, limited: false, passages: 0 }
  fake.setScenarioRequestHandler((request, response) => {
    if (request.url !== '/v1/embeddings') return false
    if (request.headers.authorization !== `Bearer ${FAKE_MODEL.apiKey}`) return false
    void (async () => {
      const { input } = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
      if (served.limited) {
        response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' }).end('{"message":"TPM limit reached"}')
        return
      }
      served.passages += input.length
      await new Promise(resolve => setTimeout(resolve, served.delayMs))
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [0.3, 0.2, 0.1, 0.4] })) }))
    })()
    return true
  })
  return served
}

async function openIndex(page, copy) {
  await page.getByRole('navigation', { name: copy.spine }).getByRole('button', { name: copy.settings, exact: true }).click()
  await stage.root(page).locator('.stage-set-nav').getByRole('button', { name: copy.retrieval, exact: true }).click()
  const index = stage.root(page).getByRole('region', { name: copy.section })
  await index.waitFor({ state: 'visible' })
  return index
}

async function layouts({ app, page, shoot }, name) {
  const measured = {}
  const { projectPath } = await uiSession(app)
  const report = update => app.evaluate(({ BrowserWindow, ipcMain }, value) => {
    const channel = 'kb:get-vector-rebuild-status'
    const status = globalThis.rebuildStatus ??= ipcMain._invokeHandlers.get(channel)
    ipcMain._invokeHandlers.set(channel, value.ended ? status : async (...args) => ({ ...await status(...args), rebuilding: value }))
    BrowserWindow.getAllWindows()[0].webContents.send('kb:rebuild-progress', value)
  }, { projectPath, ...update })
  await report({ done: 12_345, total: 26_200, waiting: true })
  await capsule(page).waitFor({ state: 'visible' })
  await shoot(`${name}-1440`)
  await report({ done: 12_345, total: 26_200, waiting: false, remainingMs: 25 * 60_000 })
  for (const width of [1280, 1200, 1100, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForFunction(expected => window.innerWidth === expected, width)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    measured[width] = await capsule(page).evaluate(element => {
      const right = element.getBoundingClientRect().right
      const value = element.querySelector('.stage-capsule-value').getBoundingClientRect()
      const wait = element.querySelector('.stage-capsule-wait').getBoundingClientRect()
      return { inside: Math.max(value.right, wait.right) <= right, page: document.documentElement.scrollWidth - window.innerWidth }
    })
    await shoot(`${name}-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await report({ ended: true })
  return measured
}

const shown = locale => ({ model: true, setup: context => seed(context, locale), run: async context => {
  const { page, fake, shoot } = context
  const copy = COPY[locale]
  const name = `kbrebuild-${locale.slice(0, 2)}`
  const served = servePassages(fake, 3_000)
  await copy.open(page, STAGE_SAMPLE.name)
  const spine = page.getByRole('navigation', { name: copy.spine })
  await spine.waitFor({ state: 'visible' })
  let index = await openIndex(page, copy)
  await index.getByRole('button', { name: copy.start }).click()
  await index.getByText(copy.running).waitFor({ state: 'visible', timeout: 10_000 })
  const early = await index.innerText()
  await index.getByText(copy.progress).waitFor({ state: 'visible', timeout: 40_000 })
  const section = await index.innerText()
  await shoot(`${name}-settings`)

  await stage.root(page).locator('.stage-set-nav').getByRole('button', { name: copy.back }).click()
  await capsule(page).filter({ hasText: copy.capsule }).filter({ hasText: copy.remaining }).waitFor({ state: 'visible', timeout: 15_000 })
  const alone = await capsule(page).innerText()
  await shoot(`${name}-capsule`)

  served.limited = true
  await capsule(page).filter({ hasText: copy.waiting }).waitFor({ state: 'visible', timeout: 30_000 })
  await shoot(`${name}-waiting`)
  const chapter = spine.getByRole('list').getByRole('button', { name: /^5\D/ })
  await chapter.click()
  fake.gate.hold()
  await stage.root(page).getByRole('button', { name: copy.write, exact: true }).first().click()
  const card = runSheet.anyCard(page).filter({ hasText: copy.running })
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForFunction(label => !document.querySelector('.stage-capsule')?.textContent.includes(label), copy.capsule, { timeout: 15_000 })
  const whileWriting = await capsule(page).innerText()
  const cards = await runSheet.anyCard(page).count()
  await shoot(`${name}-sheet`)
  await card.getByRole('button', { name: copy.stop }).click()
  await card.waitFor({ state: 'detached', timeout: 10_000 })
  await stage.toastStack(page).getByText(copy.stopped).waitFor({ state: 'visible', timeout: 10_000 })
  await shoot(`${name}-stopped`)
  fake.gate.release()
  await stage.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 120_000 })

  index = await openIndex(page, copy)
  await index.getByRole('button', { name: copy.resume }).waitFor({ state: 'visible' })
  const unfinished = await index.innerText()
  await shoot(`${name}-resume`)
  const done = Number(unfinished.match(copy.unfinished)?.[1])
  Object.assign(served, { limited: false, delayMs: 0, passages: 0 })
  await index.getByRole('button', { name: copy.resume }).click()
  await index.getByRole('button', { name: copy.start }).waitFor({ state: 'visible', timeout: 30_000 })
  const status = await indexStatus(context)
  const narrow = await layouts(context, `${name}-width`)
  const measured = { early, section, alone, narrow, whileWriting, cards, unfinished, done, askedAgain: served.passages, vectorlessCount: status.vectorlessCount }
  assert.ok(done > 0 && done < MATERIALS, JSON.stringify(measured))
  assert.deepEqual([measured.askedAgain, measured.vectorlessCount], [MATERIALS - done, 0], `继续时只补剩下的：${JSON.stringify(measured)}`)
  for (const [width, layout] of Object.entries(narrow)) assert.deepEqual(layout, { inside: true, page: 0 }, `${width} 宽时进度看得见、不溢出`)
  assert.equal(cards, 2, `写作和重建各列一张：${JSON.stringify(measured)}`)
  return measured
} })

export const KBREBUILD_SCENARIOS = {
  'kbrebuild-zh': shown('zh-CN'),
  'kbrebuild-en': shown('en-US'),
  'kbrebuild-ja': shown('ja-JP'),
  'kbrebuild-killed': { model: true, setup: context => seed(context), run: async context => {
    const { fake, shoot, invoke } = context
    const copy = COPY['zh-CN']
    const served = servePassages(fake, 2_000)
    await stage.openFromLibrary(context.page, STAGE_SAMPLE.name)
    const index = await openIndex(context.page, copy)
    await index.getByRole('button', { name: copy.start }).click()
    const session = await uiSession(context.app)
    const imported = await invoke(context.page, 'kb:import-planning-text', '重建途中来了一位摆渡人。', '摆渡人.txt', session.projectPath, session)
    assert.equal(imported.success, true, imported.error)
    for (const deadline = Date.now() + 30_000; Date.now() < deadline && (await indexStatus(context)).vectorlessCount > 45;) await context.page.waitForTimeout(300)
    await context.restart({ killed: true })
    await trackOpenedSession(context.app)
    const askedBefore = served.passages
    await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
    await context.page.waitForTimeout(2_000)
    const askedByItself = served.passages - askedBefore
    const left = (await indexStatus(context)).vectorlessCount
    const again = await openIndex(context.page, copy)
    await again.getByRole('button', { name: copy.resume }).waitFor({ state: 'visible' })
    await shoot('kbrebuild-killed-resume')
    Object.assign(served, { delayMs: 0, passages: 0 })
    await again.getByRole('button', { name: copy.resume }).click()
    await again.getByRole('button', { name: copy.start }).waitFor({ state: 'visible', timeout: 30_000 })
    const measured = { askedByItself, left, askedAgain: served.passages, after: await indexStatus(context) }
    assert.equal(askedByItself, 0, '重开软件不自动继续')
    assert.ok(left > 0 && left <= 45, `强行结束前存下的还在：${JSON.stringify(measured)}`)
    assert.equal(measured.askedAgain, left, `只补剩下的：${JSON.stringify(measured)}`)
    assert.deepEqual([measured.after.totalChunks, measured.after.vectorlessCount, measured.after.resumable], [MATERIALS + 1, 0, undefined], JSON.stringify(measured))
    return measured
  } },
}
