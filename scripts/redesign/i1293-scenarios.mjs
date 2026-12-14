import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { EMPTY_BOOK, inferenceReply, manuscript, openAuthorImport, readBook, seedEmptyBook } from './import-infer-scenarios.mjs'

const REPLACEMENT = 'gpt-4.1-mini'
const NO_MODEL = '没有可用模型，请到「设置 → AI 模型」添加或设为默认。'
const CHAPTERS = [[1, '匿名信'], [2, '茶馆'], [3, '河对岸'], [4, '卷宗'], [5, '口供'], [6, '雨夜'], [7, '真凶']]
const BATCH = /本批必须且只能完整返回以下 chapterNumber：([\d、]+)。/u

const withoutSecondBatch = prompt => BATCH.exec(prompt)?.[1].startsWith('6') ? JSON.stringify({ blueprints: [] }) : inferenceReply(prompt)
const failedStep = page => runSheet.sheet(page).locator('.run-step[data-status="failed"]').first()

async function shownFailure(page) {
  const row = failedStep(page).locator('.run-step-row')
  await row.waitFor({ state: 'visible', timeout: 120_000 })
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  return failedStep(page).locator('.run-step-error').innerText()
}

async function backToBook(page) {
  await page.keyboard.press('Escape')
  await stage.root(page).getByRole('banner').getByRole('button', { name: `《${EMPTY_BOOK}》作品菜单` }).waitFor({ state: 'visible' })
}

async function deleteModel(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, 'AI 模型')
  await stage.root(page).getByRole('button', { name: `「${FAKE_MODEL.name}」更多操作` }).click()
  await page.getByRole('menuitem', { name: '删除模型…' }).click()
  const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).first()
  await dialog.getByRole('button', { name: '删除模型', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await backToBook(page)
}

async function addModel(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, 'AI 模型')
  await stage.root(page).getByRole('button', { name: '添加模型', exact: true }).first().click()
  await stage.providerSelect(page).selectOption('openai')
  await page.locator('input[role="combobox"]').fill(REPLACEMENT)
  await page.locator('input[placeholder="sk-..."]').fill(FAKE_MODEL.apiKey)
  const save = stage.root(page).getByRole('button', { name: '保存配置', exact: true })
  await save.click()
  await save.waitFor({ state: 'detached', timeout: 30_000 })
  await backToBook(page)
}

async function continueImport({ page, fake }, purpose) {
  await stage.openWorkMenuItem(page, EMPTY_BOOK, '小说拆解与仿写…')
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId(`import-purpose-${purpose}`).click()
  if (purpose === 'reference') await dialog.getByTestId('import-target-current').click()
  await dialog.getByTestId('import-resumable-run').waitFor({ state: 'visible' })
  const before = fake.chats.length
  await dialog.getByRole('button', { name: '继续导入', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await runSheet.waitUntilOpen(page)
  await page.waitForTimeout(2500)
  const outcome = await Promise.race([
    failedStep(page).waitFor({ state: 'visible', timeout: 120_000 }).then(() => 'failed'),
    runSheet.lastRun(page).getByText(/已完成/u).waitFor({ state: 'visible', timeout: 120_000 }).then(() => 'done'),
  ])
  const requests = fake.chats.slice(before)
  return { outcome, error: outcome === 'failed' ? await shownFailure(page) : null, requests: requests.length, models: [...new Set(requests.map(chat => chat.model))] }
}

async function startAuthorImport({ app, page, roots }, chapters) {
  const dialog = await openAuthorImport(app, page, EMPTY_BOOK, manuscript(roots, chapters))
  await dialog.getByRole('button', { name: `确认导入（${chapters.length} 章）`, disabled: false }).click()
  await dialog.waitFor({ state: 'hidden' })
  await runSheet.waitUntilOpen(page)
  return shownFailure(page)
}

async function startReferenceImport({ app, page, roots }) {
  const file = manuscript(roots, CHAPTERS)
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }) }, file)
  await stage.openWorkMenuItem(page, EMPTY_BOOK, '小说拆解与仿写…')
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId('import-target-current').click()
  await dialog.getByTestId('import-source-choose').click()
  await dialog.getByRole('button', { name: /7 章/u, disabled: false }).last().click()
  await dialog.waitFor({ state: 'hidden' })
  await runSheet.waitUntilOpen(page)
  return shownFailure(page)
}

function rejectKeyFromThirdRequest(fake) {
  let posts = 0
  fake.setScenarioRequestHandler((request, response) => {
    if (request.method !== 'POST' || !request.url.includes('completions')) return false
    posts += 1
    if (posts < 3) return false
    request.resume()
    response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid api key' } }))
    return true
  })
}

const blueprintNumbers = async context => (await readBook(context)).blueprints.map(blueprint => blueprint.chapterNumber)

async function stoppedAtBlueprints(context, purpose) {
  const { page, fake, shoot } = context
  fake.replyReview(withoutSecondBatch)
  const first = purpose === 'author' ? await startAuthorImport(context, CHAPTERS) : await startReferenceImport(context)
  assert.deepEqual(await blueprintNumbers(context), [1, 2, 3, 4, 5])
  fake.replyReview(inferenceReply)
  await deleteModel(page)

  const noModel = await continueImport(context, purpose)
  assert.deepEqual(noModel, { outcome: 'failed', error: NO_MODEL, requests: 0, models: [] })
  await shoot(`i1293-${purpose}-no-model`)
  await addModel(page)
  const resumed = await continueImport(context, purpose)
  assert.equal(resumed.outcome, 'done', resumed.error ?? '')
  assert.deepEqual(resumed.models, [REPLACEMENT])
  const blueprints = await blueprintNumbers(context)
  assert.deepEqual(blueprints, [1, 2, 3, 4, 5, 6, 7])
  await shoot(`i1293-${purpose}-done`)
  return { first, noModel, resumed, blueprints }
}

async function postProcessPanel(page, chapterNumber) {
  if (!await stage.chapterButton(page, chapterNumber).isVisible()) await stage.stageButton(page, '正文').click()
  await chapterView.open(page, chapterNumber)
  return page.getByRole('region', { name: '定稿后处理' })
}

export const I1293_SCENARIOS = {
  'i1293-blueprint-model-deleted': { model: true, setup: seedEmptyBook, run: context => stoppedAtBlueprints(context, 'author') },
  'i1293-reference-model-deleted': { model: true, setup: seedEmptyBook, run: context => stoppedAtBlueprints(context, 'reference') },
  'i1293-postprocess-model-deleted': { model: true, setup: seedEmptyBook, run: async context => {
    const { page, fake, shoot } = context
    rejectKeyFromThirdRequest(fake)
    const first = await startAuthorImport(context, CHAPTERS.slice(0, 3))
    assert.match(first, /API Key 无效或没余额/u)
    fake.setScenarioRequestHandler(null)
    fake.replyReview(inferenceReply)
    await deleteModel(page)
    const noModel = await continueImport(context, 'author')
    assert.equal(noModel.outcome, 'failed')
    assert.ok(noModel.error.includes('设置 → AI 模型'), noModel.error)
    assert.ok(!noModel.error.includes('重新选择'), noModel.error)
    assert.equal(noModel.requests, 0)
    await shoot('i1293-postprocess-no-model')
    await addModel(page)

    const panel = await postProcessPanel(page, 2)
    const before = fake.chats.length
    await panel.getByRole('button', { name: /重试/u }).first().click()
    await panel.getByText('3 / 3 完成').waitFor({ state: 'visible', timeout: 60_000 })
    const retried = fake.chats.slice(before).map(chat => chat.model)
    assert.deepEqual(retried, [REPLACEMENT, REPLACEMENT])
    await shoot('i1293-postprocess-chapter-retried')
    const resumed = await continueImport(context, 'author')
    assert.equal(resumed.outcome, 'done', resumed.error ?? '')
    assert.deepEqual(resumed.models, [REPLACEMENT])
    const blueprints = await blueprintNumbers(context)
    assert.deepEqual(blueprints, [1, 2, 3])
    await shoot('i1293-postprocess-done')
    return { first, noModel, retried, resumed, blueprints }
  } },
  'i1293-postprocess-key-fixed': { model: true, setup: seedEmptyBook, run: async context => {
    const { fake, shoot } = context
    rejectKeyFromThirdRequest(fake)
    const first = await startAuthorImport(context, CHAPTERS.slice(0, 3))
    assert.match(first, /API Key 无效或没余额/u)
    fake.setScenarioRequestHandler(null)
    fake.replyReview(inferenceReply)
    const resumed = await continueImport(context, 'author')
    assert.equal(resumed.outcome, 'done', resumed.error ?? '')
    assert.deepEqual(resumed.models, [FAKE_MODEL.modelName])
    await shoot('i1293-postprocess-key-fixed')
    return { first, resumed, blueprints: await blueprintNumbers(context) }
  } },
}
