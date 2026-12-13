import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'

const HOST = 'api.deepseek.com'
const URL_KEY = 'q7Zr9Lm2xK4v'
const REQUEST_URL = `https://${HOST}/v1/chat/completions`
const PAGE = '<!DOCTYPE html><html><head><title>DeepSeek</title></head><body>Welcome</body></html>'
const finished = (message, finish_reason) => JSON.stringify({ choices: [{ message, finish_reason }] })

const CASES = [
  ['401', 401, '{"error":{"message":"Authentication Fails"}}', '服务商拒绝了这个 API Key。请确认 Key 复制完整、没有多余空格，并且是这个服务商的 Key。'],
  ['402', 402, '{"error":{"message":"Insufficient Balance"}}', '账户余额不足或额度已用完。请到服务商后台充值，或换一个 Key。'],
  ['403', 403, '{"error":{"message":"Forbidden"}}', '服务商拒绝了这个 API Key。请确认 Key 复制完整、没有多余空格，并且是这个服务商的 Key。'],
  ['404-model', 404, '{"error":{"code":"model_not_found","message":"The model does not exist"}}', '服务商找不到这个模型名。请从模型名列表里重新选择，或核对拼写。'],
  ['404-address', 404, '{"error":"Not Found"}', '这个地址上没有模型接口。请核对 Base URL，多数服务商的地址以 /v1 结尾。'],
  ['429', 429, '', '请求太频繁，或额度暂时用完。稍等一分钟再测，或检查套餐额度。'],
  ['html', 200, PAGE, '这个地址返回的是网页，不是模型接口。Base URL 要填服务商 API 文档里的地址，不是官网首页。'],
  ['empty', 200, finished({ content: '' }, 'stop'), '模型回了空内容。请换一个模型名，或确认中转站支持这个模型。'],
]
const THINKING = [200, finished({ content: '', reasoning_content: 'The user wants hello.' }, 'length')]

const COPY = {
  'zh-CN': { models: 'AI 模型', edit: `编辑「${FAKE_MODEL.name}」`, test: '测试连接', details: '查看请求地址和服务返回', failed: /^连接失败：/u,
    thinking: '已连通。这是思考模型，测试回复被思考占满，写作时不受影响。' },
  'en-US': { models: 'AI models', edit: `Edit “${FAKE_MODEL.name}”`, test: 'Test connection', details: 'Show request URL and response', failed: /^Connection failed: /u,
    thinking: 'Connected. This is a reasoning model, and its thinking used up the test reply. Writing is not affected.' },
  'ja-JP': { models: 'AIモデル', edit: `「${FAKE_MODEL.name}」を編集`, test: '接続をテスト', details: 'リクエスト先とサービスの応答を表示', failed: /^接続できませんでした：/u,
    thinking: '接続できました。これは思考モデルで、テストの応答が思考で埋まりました。執筆には影響しません。' },
}

async function replyWith(app, status, body) {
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
  await page.getByText('base_url', { exact: true }).locator('xpath=..').getByRole('textbox').fill(`https://${HOST}/v1?key=${URL_KEY}`)
  return copy
}

async function testAndOpenDetails(page, copy) {
  await page.getByRole('button', { name: copy.test, exact: true }).click()
  const result = page.getByText(copy.failed)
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

export const CONNECTION_ADVICE_SCENARIOS = {
  'connection-advice': { model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
    await replyWith(app, ...CASES[0].slice(1, 3))
    const copy = await openForm(page, 'zh-CN')
    const observed = {}
    for (const [name, status, body, expected] of CASES) {
      await replyWith(app, status, body)
      const { shown, details } = await testAndOpenDetails(page, copy)
      assert.equal(shown, `连接失败：${expected}`)
      assert.ok(details.includes(`服务返回（HTTP ${status}）`), details)
      await page.waitForTimeout(3_500)
      assert.equal(await page.getByText(copy.failed).count(), 1, `${name}：失败不自动消失`)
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
