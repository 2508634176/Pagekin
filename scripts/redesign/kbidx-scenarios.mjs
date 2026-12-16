import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as refs from './pages/refs.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { firstLine, seedStageSample, untilGateHolds } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'
import { HARBOR, seedHarbor } from './x1-scenarios.mjs'

const EMBEDDING_MODEL = Object.freeze({ ...FAKE_MODEL, id: 'kbidx-embedding', name: '驱动检索模型', modelName: 'text-embedding-3-small', purposes: ['embedding'] })
const EXISTING = [['修炼体系', '灵脉分九品，九品最低，一品最高；修士突破时需服用玄冰丹压住心火。'], ['灯塔旧事', '灯塔建成那年雾季特别长，守塔人每天记潮汐。']]
const FERRY = ['雾隐渡设定', '雾隐渡是旧港北岸废弃的渡口。渡口石碑背面刻着守夜人的暗号「潮落三更」，只有在退潮后才露出水面。']
const EXTRACT = '把资料发给模型提取角色卡？'
const BUSY = '创作任务仍在运行'

const embeddingCount = fake => fake.requests.filter(kind => kind === 'embedding').length
const textOf = chat => chat.messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
const dialogTitled = (page, name) => refs.dialog(page).filter({ has: page.getByRole('heading', { name }) })
const importRun = page => runSheet.sheet(page).getByRole('article').filter({ hasText: '导入创作资料' })

function seed(context, { keyEvents } = {}) {
  return seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    if (keyEvents) {
      const finalized = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: [3, 4].map(number => {
        const content = STAGE_SAMPLE.drafts[number].text
        return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
      }) }, projectPath, session)
      assert.equal(finalized.success, true, finalized.failure?.code)
      assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: 5, title: '夜渡', role: '发展', purpose: '推进灯塔与沉船的线索',
        keyEvents, characters: ['林岚'] }, projectPath, session)).success, true)
    }
    assert.equal((await invoke(page, 'llm:save-model', EMBEDDING_MODEL)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', EMBEDDING_MODEL.id)).success, true)
    for (const [name, text] of EXISTING) {
      const imported = await invoke(page, 'kb:import-planning-text', text, `${name}.txt`, projectPath, session)
      assert.equal(imported.success, true, imported.error)
    }
    const rebuilt = await invoke(page, 'kb:backfill-vectors', projectPath, session)
    assert.equal(rebuilt.success, true, rebuilt.error)
    const status = await invoke(page, 'kb:get-vector-rebuild-status', projectPath, session)
    assert.deepEqual([status.activeVectorDimension, status.vectorlessCount], [3, 0], '重建后索引在用')
    await trackOpenedSession(context.app)
  } })
}

async function chooseFile({ app, page, roots }, [name, content]) {
  const file = path.join(roots.temp, `${name}.txt`)
  fs.writeFileSync(file, content)
  await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }) }, [file])
  await refs.open(page, 'knowledge')
  await refs.materials(page).getByRole('button', { name: '导入创作资料' }).click()
}

async function importOne(context, material) {
  await chooseFile(context, material)
  const extract = dialogTitled(context.page, EXTRACT)
  await extract.getByRole('button', { name: '取消', exact: true }).click({ timeout: 30_000 })
  await extract.waitFor({ state: 'detached' })
  await refs.materialButton(context.page, material[0]).waitFor({ state: 'visible' })
}

async function library({ app, page, invoke }) {
  const session = await uiSession(app)
  const documents = await invoke(page, 'kb:list-documents', session.projectPath, session)
  const { activeVectorDimension, vectorlessCount, totalChunks } = await invoke(page, 'kb:get-vector-rebuild-status', session.projectPath, session)
  return { names: documents.map(document => document.fileName).sort(), activeVectorDimension, vectorlessCount, totalChunks }
}

const EXISTING_FILES = EXISTING.map(([name]) => `${name}.txt`).sort()
const ALL_FILES = [...EXISTING_FILES, `${FERRY[0]}.txt`].sort()

const INDEXED = { activeVectorDimension: 3, vectorlessCount: 0 }

async function searchByMeaning({ app, page, invoke }) {
  const session = await uiSession(app)
  return (await invoke(page, 'kb:search', '密语', 5, session.projectPath, session)).map(hit => hit.fileName)
}

export const KBIDX_SCENARIOS = {
  'kbidx-import': { model: true, setup: context => seed(context, { keyEvents: '林岚来到雾隐渡，在石碑下发现守夜人的暗号。' }), run: async context => {
    const { page, fake, shoot } = context
    const requestsBefore = embeddingCount(fake)
    await importOne(context, FERRY)
    const requests = embeddingCount(fake) - requestsBefore
    const imported = await library(context)
    const foundByMeaning = await searchByMeaning(context)
    await shoot('kbidx-import-library')
    const chatsBefore = fake.chats.length
    await stage.tab(page, /^第 5 章/).click()
    await chapterView.view(page).waitFor({ state: 'visible' })
    await chapterView.view(page).getByRole('button', { name: '写作此章', exact: true }).click()
    await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 120_000 })
    const prompt = textOf(fake.chats.slice(chatsBefore).filter(chat => chat.kind === 'prose').at(-1))
    const quoted = prompt.split('\n').filter(line => /^【知识库创作资料｜|^\[\d+\] \(.*相关度/u.test(line))
    const measured = { imported, requests, foundByMeaning, quoted, materialInPrompt: prompt.includes('潮落三更') }
    assert.deepEqual(imported, { names: ALL_FILES, ...INDEXED, totalChunks: 3 }, `重建后再导入，索引还在用，新资料也在里面：${JSON.stringify(measured)}`)
    assert.equal(requests, 1, '只为新资料请求一次')
    assert.ok(foundByMeaning.includes(`${FERRY[0]}.txt`), `原文没有的词也查得到：${JSON.stringify(measured)}`)
    assert.ok(measured.materialInPrompt, `写作提示词里有新资料：${JSON.stringify(measured)}`)
    return measured
  } },
  'kbidx-offline': { model: true, setup: context => seed(context), run: async context => {
    const { app, page, invoke, fake, shoot } = context
    let refused = 0
    fake.setScenarioRequestHandler((request, response) => {
      if (request.url !== '/v1/embeddings') return false
      refused += 1
      response.destroy()
      return true
    })
    await importOne(context, FERRY)
    const refusedOnImport = refused
    const offline = await library(context)
    await refs.search(page, '守夜人')
    const foundByWords = await refs.results(page).innerText()
    await shoot('kbidx-offline')
    fake.setScenarioRequestHandler(null)
    const requestsBefore = embeddingCount(fake)
    const session = await uiSession(app)
    const filled = await invoke(page, 'kb:backfill-vectors', session.projectPath, session)
    const requests = embeddingCount(fake) - requestsBefore
    const afterFill = await library(context)
    const measured = { refusedOnImport, offline, foundByWords, filled, requests, afterFill }
    assert.equal(refusedOnImport, 1, '导入时请求过检索模型')
    assert.deepEqual(offline, { names: ALL_FILES, activeVectorDimension: 3, vectorlessCount: 1, totalChunks: 3 }, `连不上时资料照样存下，原来的索引还在用：${JSON.stringify(measured)}`)
    assert.match(foundByWords, /守夜人/u)
    assert.equal(filled.success, true, filled.error)
    assert.equal(requests, 1, `只为缺的一段请求：${JSON.stringify(measured)}`)
    assert.deepEqual(afterFill, { names: ALL_FILES, ...INDEXED, totalChunks: 3 })
    return measured
  } },
  'kbidx-partial': { model: true, setup: context => seed(context), run: async context => {
    const { app, page, invoke, fake, shoot } = context
    const session = await uiSession(app)
    const refuse = (request, response) => {
      if (request.url !== '/v1/embeddings') return false
      response.destroy()
      return true
    }
    const importText = async (name, content) => {
      const imported = await invoke(page, 'kb:import-planning-text', content, `${name}.txt`, session.projectPath, session)
      assert.equal(imported.success, true, imported.error)
    }
    fake.setScenarioRequestHandler(refuse)
    await importText(...FERRY)
    await importText('码头', '码头夜里点三盏灯。')
    let asked = 0
    fake.setScenarioRequestHandler(request => {
      if (request.url === '/v1/embeddings' && ++asked === 2) fake.gate.hold({ embeddings: true })
      return false
    })
    await stage.openSettings(page)
    await stage.showSettingsPage(page, '检索模型')
    const index = stage.root(page).getByRole('region', { name: '当前作品的检索索引' })
    await index.getByRole('button', { name: '检查并重建向量索引' }).click()
    await untilGateHolds(fake.gate)
    fake.setScenarioRequestHandler(refuse)
    await importText('潮汐表', '初一十五是大潮。')
    fake.setScenarioRequestHandler(null)
    fake.gate.release()
    const toast = stage.toastStack(page).locator(stage.LIVE_TOAST).filter({ hasText: '没补上' })
    await toast.waitFor({ state: 'visible', timeout: 15_000 })
    const shown = (await toast.innerText()).trim()
    await index.getByText('当前作品有 1 段资料').waitFor({ state: 'visible' })
    await shoot('kbidx-partial')
    const measured = { shown, ...await library(context) }
    assert.equal(shown, '补了 2 段，还有 1 段没补上，请再检查一次。', JSON.stringify(measured))
    assert.deepEqual([measured.activeVectorDimension, measured.vectorlessCount, measured.totalChunks], [3, 1, 5], JSON.stringify(measured))
    return measured
  } },
  'kbidx-cancel': { model: true, setup: context => seed(context), run: async context => {
    const { page, fake, shoot } = context
    fake.gate.hold({ embeddings: true })
    await chooseFile(context, FERRY)
    await untilGateHolds(fake.gate)
    await runSheet.openFromPalette(page)
    const startedAt = Date.now()
    await importRun(page).getByRole('button', { name: '取消「导入创作资料」' }).click()
    await importRun(page).and(page.locator('[data-state="cancelled"]')).waitFor({ state: 'visible', timeout: 10_000 })
    const stoppedInMs = Date.now() - startedAt
    await shoot('kbidx-cancel-stopped')
    const cancelled = await library(context)
    fake.gate.release()
    await page.waitForTimeout(500)
    const afterLateReply = await library(context)
    await importOne(context, FERRY)
    const importedAgain = await library(context)
    const measured = { stoppedInMs, cancelled, afterLateReply, importedAgain }
    const untouched = { names: EXISTING_FILES, ...INDEXED, totalChunks: 2 }
    assert.deepEqual([cancelled, afterLateReply], [untouched, untouched], `取消后没有存进去，索引不变：${JSON.stringify(measured)}`)
    assert.deepEqual(importedAgain, { names: ALL_FILES, ...INDEXED, totalChunks: 3 })
    return measured
  } },
  'kbidx-switch': { model: true, setup: async context => { await seedHarbor(context); await seed(context) }, run: async context => {
    const { page, fake, shoot } = context
    fake.gate.hold({ embeddings: true })
    await chooseFile(context, FERRY)
    await untilGateHolds(fake.gate)
    const startedAt = Date.now()
    await stage.backToLibrary(page, STAGE_SAMPLE.name)
    await stage.previewBook(page, HARBOR)
    await stage.overview(page, HARBOR).getByRole('button', { name: `打开《${HARBOR}》` }).click()
    await dialogTitled(page, BUSY).getByRole('button', { name: '取消任务并继续', exact: true }).click()
    await stage.root(page).getByRole('banner').getByText(HARBOR).first().waitFor({ state: 'visible', timeout: 10_000 })
    const switchedInMs = Date.now() - startedAt
    fake.gate.release()
    await page.waitForTimeout(500)
    const harbor = await library(context)
    await shoot('kbidx-switch-other')
    await stage.backToLibrary(page, HARBOR)
    await stage.previewBook(page, STAGE_SAMPLE.name)
    await stage.overview(page, STAGE_SAMPLE.name).getByRole('button', { name: `打开《${STAGE_SAMPLE.name}》` }).click()
    await stage.spine(page).waitFor({ state: 'visible' })
    await stage.root(page).getByRole('banner').getByText(STAGE_SAMPLE.name).first().waitFor({ state: 'visible' })
    const original = await library(context)
    const measured = { switchedInMs, harbor, original }
    assert.ok(!harbor.names.includes(`${FERRY[0]}.txt`), `没有写进另一部作品：${JSON.stringify(measured)}`)
    assert.deepEqual(original, { names: EXISTING_FILES, ...INDEXED, totalChunks: 2 }, `原作品没有变：${JSON.stringify(measured)}`)
    return measured
  } },
}
