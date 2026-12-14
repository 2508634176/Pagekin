import assert from 'node:assert/strict'

import { replyWith } from './connection-advice-scenarios.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import * as refs from './pages/refs.mjs'
import * as stage from './pages/stage.mjs'
import { importMaterials } from './refs-scenarios.mjs'
import { chromeContrastFailures, seedStageSample } from './scenarios.mjs'

const SPARE = { ...FAKE_MODEL, id: 'setup-spare', name: 'DeepSeek V4 Flash', provider: 'deepseek', modelName: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com/v1' }
const FAKE_RETRIEVAL = Object.freeze({ ...FAKE_MODEL, id: 'setup-retrieval', name: '驱动检索模型', modelName: 'text-embedding-3-small', purposes: ['embedding'] })
const RETRIEVAL = { ...FAKE_MODEL, id: 'setup-bge', name: 'SiliconFlow BGE', provider: 'siliconflow', modelName: 'BAAI/bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', purposes: ['embedding'] }
const RERANK = { ...RETRIEVAL, id: 'setup-rerank', name: 'SiliconFlow 重排', modelName: 'BAAI/bge-reranker-v2-m3', purposes: ['rerank'] }
const ANSWERED = JSON.stringify({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] })

const COPY = {
  'zh-CN': { pages: ['AI 模型', '检索模型'], marks: ['未选默认', '未选默认'], picked: '必需', set: '设为默认', setSpare: '将「DeepSeek V4 Flash」设为默认', edit: '编辑「DeepSeek V4 Flash」', save: '保存配置', retry: '再试一次',
    noBalance: '余额或额度不足，请充值或换一个 API Key。', notice: '还没有选默认的检索模型' },
  'en-US': { pages: ['AI models', 'Retrieval model'], marks: ['No default', 'No default'], picked: 'Required', set: 'Make default', setSpare: 'Make default: “DeepSeek V4 Flash”', edit: 'Edit “DeepSeek V4 Flash”', save: 'Save configuration', retry: 'Try again',
    noBalance: 'Not enough balance or quota. Top up or use another API key.', notice: 'No default retrieval model' },
  'ja-JP': { pages: ['AIモデル', '検索モデル'], marks: ['デフォルト未設定', 'デフォルト未設定'], picked: '必須', set: 'デフォルトに設定', setSpare: '「DeepSeek V4 Flash」をデフォルトに設定', edit: '「DeepSeek V4 Flash」を編集', save: '設定を保存', retry: 'もう一度試す',
    noBalance: '残高または利用枠が足りません。チャージするか、別の API Key を使ってください。', notice: 'デフォルトの検索モデルが未設定です' },
}

const withoutDefaults = context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
  for (const model of [SPARE, RETRIEVAL, RERANK]) assert.equal((await invoke(page, 'llm:save-model', model)).success, true)
  assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
} })

const navigation = page => page.locator('.stage-set-nav')
const link = (page, name) => navigation(page).getByRole('button', { name, exact: true })
const button = (page, name) => stage.root(page).locator('.stage-set-body').getByRole('button', { name, exact: true })
const marksOf = (page, copy) => Promise.all(copy.pages.map(name => link(page, name).locator('.stage-set-required').innerText()))
const cutOff = page => page.locator('.stage-set-model, .stage-set-model-name > span:first-child').evaluateAll(parts => parts
  .filter(part => part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight).map(part => part.textContent))

const setup = locale => ({ model: false, setup: withoutDefaults, run: async ({ app, page, invoke, shoot }) => {
  const copy = COPY[locale]
  const suffix = locale === 'zh-CN' ? '' : `-${locale}`
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
  }
  const [models, retrieval] = copy.pages
  await link(page, retrieval).click()
  await stage.root(page).getByText(copy.notice, { exact: true }).waitFor({ state: 'visible' })
  const marks = await marksOf(page, copy)
  assert.deepEqual(marks, copy.marks)
  await shoot(`model-setup-retrieval${suffix}`)
  if (locale === 'zh-CN') {
    await page.locator('[data-rerank-section] button[aria-expanded]').click()
    await button(page, '将「SiliconFlow 重排」设为默认').waitFor({ state: 'visible' })
    await shoot('model-setup-rerank')
  }

  await link(page, models).click()
  await button(page, copy.setSpare).waitFor({ state: 'visible' })
  assert.equal(await button(page, copy.setSpare).innerText(), copy.set)
  await shoot(`model-setup-unpicked${suffix}`)
  await page.setViewportSize({ width: 1024, height: 640 })
  const overflowing = await cutOff(page)
  await shoot(`model-setup-unpicked${suffix}-1024x640`)
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.deepEqual(overflowing, [], '窄窗口里按钮没有撑出这一行，模型名显示完整')

  await button(page, copy.edit).click()
  await replyWith(app, 402, '{"error":{"message":"Insufficient Balance"}}')
  await button(page, copy.save).click()
  const failure = stage.connectionFailure(page)
  await failure.waitFor({ state: 'visible', timeout: 30_000 })
  await button(page, copy.retry).scrollIntoViewIfNeeded()
  const shown = await failure.innerText()
  assert.equal(shown, copy.noBalance)
  await shoot(`model-setup-retry${suffix}`)
  await replyWith(app, 200, ANSWERED)
  await button(page, copy.retry).click()
  await button(page, copy.setSpare).waitFor({ state: 'visible', timeout: 30_000 })

  await button(page, copy.setSpare).click()
  await button(page, copy.setSpare).waitFor({ state: 'detached' })
  assert.equal(await invoke(page, 'llm:get-default-model'), SPARE.id)
  assert.equal((await marksOf(page, copy))[0], copy.picked)
  if (locale === 'zh-CN') {
    assert.deepEqual(await chromeContrastFailures(page), [], '设置页文字对比度不足')
    await shoot('model-setup-picked')
  }
  return { marks, shown }
} })

export const MODEL_SETUP_SCENARIOS = {
  'model-setup': setup('zh-CN'),
  'model-setup-en': setup('en-US'),
  'model-setup-ja': setup('ja-JP'),
  'model-setup-keyword-search': { model: true, setup: seedStageSample, run: async context => {
    const { page, invoke, shoot } = context
    assert.equal(await invoke(page, 'llm:get-default-embedding-model'), null, '没有配检索模型')
    await importMaterials(context)
    await refs.search(page, '守塔人')
    const status = await stage.root(page).getByText(/^可以按字词查找。/u).innerText()
    assert.ok(status.includes('配置检索模型后，还能按意思查找。'), status)
    const found = await refs.results(page).locator('mark').allInnerTexts()
    await shoot('model-setup-keyword-search')
    return { status, found }
  } },
  'model-setup-retrieval-deleted': { model: true, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
    assert.equal((await invoke(page, 'llm:save-model', FAKE_RETRIEVAL)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-embedding-model', FAKE_RETRIEVAL.id)).success, true)
  } }), run: async context => {
    const { page, shoot } = context
    await importMaterials(context)
    const promise = () => stage.root(page).getByText(/^可以按.*查找。/u)
    await stage.openSettings(page)
    await stage.showSettingsPage(page, '检索模型')
    const index = stage.root(page).getByRole('region', { name: '当前作品的检索索引' })
    await index.getByRole('button', { name: '检查并重建向量索引' }).click()
    await index.getByRole('heading', { name: '检查当前模型的向量索引' }).waitFor({ state: 'visible', timeout: 30_000 })
    await stage.closeSettings(page)
    await stage.root(page).getByText('可以按意思和字词查找。', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
    const before = await promise().innerText()

    await stage.openSettings(page)
    await stage.showSettingsPage(page, '检索模型')
    await stage.root(page).getByRole('button', { name: `「${FAKE_RETRIEVAL.name}」更多操作` }).click()
    await page.getByRole('menuitem', { name: '删除' }).click()
    await page.getByRole('button', { name: '删除模型', exact: true }).click()
    await stage.root(page).getByText('还没有配置检索模型', { exact: true }).waitFor({ state: 'visible' })
    await stage.closeSettings(page)

    await promise().waitFor({ state: 'visible' })
    const after = await promise().innerText()
    await shoot('model-setup-words-only')
    assert.ok(after.includes('可以按字词查找。配置检索模型后，还能按意思查找。'), JSON.stringify({ before, after }))
    await refs.search(page, '守塔人')
    await stage.root(page).getByRole('button', { name: '去设置', exact: true }).click()
    await stage.root(page).getByRole('heading', { name: '检索模型', level: 1 }).waitFor({ state: 'visible' })
    return { before, after }
  } },
}
