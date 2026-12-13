import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'

const HOST = 'api.deepseek.com'
const URL_KEY = 'q7Zr9Lm2xK4v'
const REQUEST_URL = `https://${HOST}/v1/chat/completions`
const PAGE = '<!DOCTYPE html><html><head><title>DeepSeek</title></head><body>Welcome</body></html>'
const finished = (message, finish_reason) => JSON.stringify({ choices: [{ message, finish_reason }] })

const CASES = [
  ['401', 401, '{"error":{"message":"Authentication Fails"}}', 'API Key 不可用，请检查或换一个。'],
  ['402', 402, '{"error":{"message":"Insufficient Balance"}}', '余额或额度不足，请充值或换一个 API Key。'],
  ['403', 403, '{"error":{"message":"Forbidden"}}', 'API Key 不可用，请检查或换一个。'],
  ['404-model', 404, '{"error":{"code":"model_not_found","message":"The model does not exist"}}', '没有这个模型，请换一个模型名称。'],
  ['404-address', 404, '{"error":"Not Found"}', 'Base URL 不对。多数以 /v1 结尾，请照文档改。'],
  ['429', 429, '', '请求太频繁或额度用完，请等一分钟再试，或查看额度。'],
  ['html', 200, PAGE, '这个 Base URL 打开的是网页，请照服务商的文档填写。'],
  ['empty', 200, finished({ content: '' }, 'stop'), '模型没有回复，请换一个模型。'],
]
const THINKING = [200, finished({ content: '', reasoning_content: 'The user wants hello.' }, 'length')]

const COPY = {
  'zh-CN': { models: 'AI 模型', edit: `编辑「${FAKE_MODEL.name}」`, test: '测试连接', details: '查看请求地址和服务返回',
    thinking: '已连通。这是思考模型，测试回复被思考占满，写作时不受影响。' },
  'en-US': { models: 'AI models', edit: `Edit “${FAKE_MODEL.name}”`, test: 'Test connection', details: 'Show request URL and response',
    thinking: 'Connected. This is a reasoning model, and its thinking used up the test reply. Writing is not affected.' },
  'ja-JP': { models: 'AIモデル', edit: `「${FAKE_MODEL.name}」を編集`, test: '接続をテスト', details: 'リクエスト先とサービスの応答を表示',
    thinking: '接続できました。これは思考モデルで、テストの応答が思考で埋まりました。執筆には影響しません。' },
}

export async function replyWith(app, status, body) {
  await app.evaluate((_, { host, status, body }) => {
    globalThis.__connectionAdviceFetch ??= globalThis.fetch
    const guarded = globalThis.__connectionAdviceFetch
    globalThis.fetch = async (input, options) => new URL(String(input instanceof Request ? input.url : input)).hostname === host
      ? new Response(body, { status }) : guarded(input, options)
  }, { host: HOST, status, body })
}

async function openForm(page, locale) {
  const copy = COPY[locale]
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
    await page.getByRole('navigation').getByRole('button', { name: copy.models, exact: true }).click()
  }
  await page.getByRole('button', { name: copy.edit, exact: true }).click()
  await page.getByText('Base URL', { exact: true }).locator('xpath=..').getByRole('textbox').fill(`https://${HOST}/v1?key=${URL_KEY}`)
  return copy
}

async function testAndOpenDetails(page, copy) {
  await page.getByRole('button', { name: copy.test, exact: true }).click()
  const result = stage.connectionFailure(page)
  await result.waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByText(copy.details, { exact: true }).click()
  const box = result.locator('xpath=..')
  await stage.root(page).locator('.star-strip').scrollIntoViewIfNeeded()
  const details = await box.innerText()
  assert.ok(details.includes(REQUEST_URL), details)
  assert.ok(!details.includes(URL_KEY) && !details.includes(FAKE_MODEL.apiKey), '地址和服务返回里没有 Key')
  return { shown: (await result.innerText()).trim(), details }
}

async function showThinking(page, app, copy) {
  await replyWith(app, ...THINKING)
  await page.getByRole('button', { name: copy.test, exact: true }).click()
  await page.getByText(copy.thinking, { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  const strip = stage.root(page).locator('.star-strip')
  await strip.scrollIntoViewIfNeeded()
  assert.equal(await strip.count(), 1, 'Star 条照常在')
}

const translated = locale => ({ model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
  await replyWith(app, 402, `{"error":{"message":"Insufficient Balance","path":"/v1?key=${URL_KEY}"}}`)
  const copy = await openForm(page, locale)
  const failed = await testAndOpenDetails(page, copy)
  await shoot(`connection-advice-402-${locale}`)
  await showThinking(page, app, copy)
  await shoot(`connection-advice-thinking-${locale}`)
  return failed
} })

const MISSING = '没有可用模型，请到「设置 → AI 模型」添加或设为默认。'

export const CONNECTION_ADVICE_SCENARIOS = {
  'connection-advice-no-default': { model: false, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
    assert.equal((await invoke(page, 'llm:save-model', { ...FAKE_MODEL, id: 'advice-spare', name: '备用模型' })).success, true)
    assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
  } }), run: async ({ page, shoot }) => {
    await stage.stageButton(page, '设定').click()
    const notice = stage.root(page).getByRole('status').filter({ hasText: '还没有选默认的 AI 模型' })
    await notice.waitFor({ state: 'visible' })
    const shown = await notice.innerText()
    await shoot('connection-advice-no-default-setup')
    await notice.getByRole('button', { name: '去设置', exact: true }).click()
    await page.getByText('备用模型', { exact: true }).first().waitFor({ state: 'visible' })
    await shoot('connection-advice-no-default-settings')
    const row = stage.root(page).locator('.stage-set-model')
    const measured = { notice: shown, row: await row.getByRole('button').allInnerTexts(), form: await page.getByText('新建模型配置', { exact: true }).count() }
    assert.deepEqual([measured.row.includes('设为默认'), measured.form], [true, 0], JSON.stringify(measured))
    return measured
  } },
  'connection-advice-no-model': { model: false, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
    assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
  } }), run: async ({ page, shoot }) => {
    await stage.stageButton(page, '设定').click()
    await stage.modelMissingNotice(page).waitFor({ state: 'visible' })
    await shoot('connection-advice-no-model-setup')
    await blueprint.open(page)
    await blueprint.writeNext(page)
    const message = page.getByText(MISSING, { exact: true }).first()
    await message.waitFor({ state: 'visible', timeout: 30_000 })
    await shoot('connection-advice-no-model-write')
    return { shown: await message.innerText() }
  } },
  'connection-advice': { model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    await replyWith(app, ...CASES[0].slice(1, 3))
    const copy = await openForm(page, 'zh-CN')
    const observed = {}
    for (const [name, status, body, expected] of CASES) {
      await replyWith(app, status, body)
      const { shown, details } = await testAndOpenDetails(page, copy)
      assert.equal(shown, expected)
      assert.ok(details.includes(`服务返回（HTTP ${status}）`), details)
      await page.waitForTimeout(3_500)
      assert.equal(await stage.connectionFailure(page).count(), 1, `${name}：失败不自动消失`)
      await shoot(`connection-advice-${name}`)
      observed[name] = shown
    }
    await showThinking(page, app, copy)
    await shoot('connection-advice-thinking')
    await page.setViewportSize({ width: 1024, height: 640 })
    await replyWith(app, 200, PAGE)
    await testAndOpenDetails(page, copy)
    await shoot('connection-advice-html-1024x640')
    return observed
  } },
  'connection-advice-en': translated('en-US'),
  'connection-advice-ja': translated('ja-JP'),
}
