import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const LM_STUDIO = { origin: 'http://127.0.0.1:1234', model: 'qwen3-14b' }
const LAN = { origin: 'http://192.168.1.20:11434', model: 'qwen3:14b' }
const RERANK = { id: 'local-rerank', name: 'SiliconFlow 重排', provider: 'siliconflow', protocol: 'openai', modelName: 'BAAI/bge-reranker-v2-m3',
  baseUrl: 'https://api.siliconflow.cn/v2', apiKey: 'sk-local-model-fixture', temperature: 0, maxTokens: 4096, purposes: ['rerank'] }

const FETCHED = /^(?:已获取 2 个模型。|Fetched 2 models\.|2件のモデルを取得しました。)$/u

const COPY = {
  'zh-CN': { models: 'AI 模型', retrieval: '检索模型', add: '添加模型', form: '新建模型配置', save: '保存配置', keyHint: '本地部署可留空',
    connected: name => `「${name}」已连通`, editRerank: `编辑「${RERANK.name}」`, wrongAddress: 'Base URL 不对。多数以 /v1 结尾，请照文档改。', retry: '改一下再试' },
  'en-US': { models: 'AI models', retrieval: 'Retrieval model', add: 'Add model', form: 'New model configuration', save: 'Save configuration', keyHint: 'Optional for local deployment',
    connected: name => `“${name}” is connected`, editRerank: `Edit “${RERANK.name}”`, wrongAddress: 'The Base URL is wrong. Most end in /v1. Check the provider’s docs.', retry: 'Edit and try again' },
  'ja-JP': { models: 'AIモデル', retrieval: '検索モデル', add: 'モデルを追加', form: 'モデル設定を新規作成', save: '設定を保存', keyHint: 'ローカル環境では省略可',
    connected: name => `「${name}」に接続できました`, editRerank: `「${RERANK.name}」を編集`, wrongAddress: 'Base URL が違います。多くは /v1 で終わります。プロバイダーのドキュメントを確認してください。', retry: '修正して再試行' },
}

async function serveLocally(app) {
  await app.evaluate((_, { services, rerankHost }) => {
    const guarded = globalThis.fetch
    globalThis.__localModelRequests = []
    globalThis.fetch = async (input, options) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.hostname === rerankHost) return Response.json({ error: 'Not Found' }, { status: 404 })
      const service = services.find(({ origin }) => origin === url.origin)
      if (!service) return guarded(input, options)
      globalThis.__localModelRequests.push({ url: url.href, authorization: new Headers(options?.headers).get('authorization') })
      if (url.pathname === '/v1/models') return Response.json({ data: [{ id: service.model }, { id: 'text-embedding-nomic-embed-text-v1.5' }] })
      if (url.pathname === '/v1/chat/completions') return Response.json({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] })
      return Response.json({}, { status: 404 })
    }
  }, { services: [LM_STUDIO, LAN], rerankHost: new URL(RERANK.baseUrl).hostname })
  return () => app.evaluate(() => globalThis.__localModelRequests)
}

const button = (page, name) => stage.root(page).locator('.stage-set-body').getByRole('button', { name, exact: true })
const link = (page, name) => page.locator('.stage-set-nav').getByRole('button', { name, exact: true })
const baseUrl = page => page.getByPlaceholder('https://api.openai.com')

async function openForm(page, copy, provider) {
  await button(page, copy.add).first().click()
  await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'visible' })
  await stage.providerSelect(page).selectOption(provider)
}

async function openModelList(page, model) {
  await page.getByText(FETCHED).waitFor({ state: 'visible', timeout: 30_000 })
  await page.locator('input[role="combobox"]').press('ArrowDown')
  const option = page.getByRole('option').filter({ hasText: model })
  await option.waitFor({ state: 'visible' })
  return option
}

async function saveConnected(page, copy, model) {
  await button(page, copy.save).click()
  await page.getByText(copy.connected(model), { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  await page.mouse.move(0, 0)
}

const connect = locale => ({ model: true, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
  assert.equal((await invoke(page, 'llm:save-model', RERANK)).success, true)
} }), run: async ({ app, page, shoot, invoke }) => {
  const copy = COPY[locale]
  const suffix = locale === 'zh-CN' ? '' : `-${locale}`
  const requests = await serveLocally(app)
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
    await link(page, copy.models).click()
  }

  await openForm(page, copy, 'lmstudio')
  assert.equal(await baseUrl(page).inputValue(), `${LM_STUDIO.origin}/v1`)
  await page.getByPlaceholder(copy.keyHint).waitFor({ state: 'visible' })
  const listed = await openModelList(page, LM_STUDIO.model)
  await shoot(`local-model-lmstudio-list${suffix}`)
  await listed.click()
  await shoot(`local-model-lmstudio-form${suffix}`)
  if (locale === 'zh-CN') {
    await page.setViewportSize({ width: 1024, height: 640 })
    await shoot('local-model-lmstudio-form-1024x640')
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await saveConnected(page, copy, LM_STUDIO.model)

  await openForm(page, copy, 'custom')
  await baseUrl(page).fill(`${LAN.origin}/v1`)
  await page.getByPlaceholder(copy.keyHint).waitFor({ state: 'visible' })
  await (await openModelList(page, LAN.model)).click()
  await shoot(`local-model-lan-form${suffix}`)
  await saveConnected(page, copy, LAN.model)
  await shoot(`local-model-lan-connected${suffix}`)

  const saved = (await invoke(page, 'llm:list-models')).filter(model => model.apiKey === '')
    .map(({ provider, baseUrl, modelName }) => ({ provider, baseUrl, modelName }))
  assert.deepEqual(saved, [
    { provider: 'lmstudio', baseUrl: `${LM_STUDIO.origin}/v1`, modelName: LM_STUDIO.model },
    { provider: 'custom', baseUrl: `${LAN.origin}/v1`, modelName: LAN.model },
  ])
  const sent = await requests()
  assert.deepEqual([LM_STUDIO, LAN].map(({ origin }) => sent.filter(({ url }) => url === `${origin}/v1/chat/completions`).length), [1, 1], JSON.stringify(sent))

  assert.deepEqual(sent.filter(({ authorization }) => !/^(?:Bearer)?$/u.test(authorization ?? '')), [], '没填 Key 时不带 Key')

  await link(page, copy.retrieval).click()
  await page.locator('[data-rerank-section] button[aria-expanded]').click()
  await button(page, copy.editRerank).click()
  await button(page, copy.save).click()
  const failure = stage.connectionFailure(page)
  await failure.waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal((await failure.innerText()).trim(), copy.wrongAddress)
  await button(page, copy.retry).click()
  assert.equal(await baseUrl(page).evaluate(field => field === document.activeElement), true, '光标在 Base URL')
  await failure.scrollIntoViewIfNeeded()
  await shoot(`local-model-rerank-404${suffix}`)
  return { saved, sent }
} })

export const LOCAL_MODEL_SCENARIOS = {
  'local-model': connect('zh-CN'),
  'local-model-en': connect('en-US'),
  'local-model-ja': connect('ja-JP'),
}
