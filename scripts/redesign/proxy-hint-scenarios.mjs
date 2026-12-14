import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'

const HOST = 'relay.example.com'
const TYPED_URL = `https://${HOST}/v1`

const COPY = {
  'zh-CN': { models: 'AI 模型', edit: `编辑「${FAKE_MODEL.name}」`, test: '测试连接', toProxy: '设置代理',
    hint: '用代理软件上网的话，请到「设置 → 网络代理」填写地址。', login: '代理要求登录，请到「设置 → 网络代理」换成不用登录的。' },
  'en-US': { models: 'AI models', edit: `Edit “${FAKE_MODEL.name}”`, test: 'Test connection', toProxy: 'Set up proxy',
    hint: 'If you use a proxy app, enter its address in Settings > Network proxy.', login: 'The proxy needs a login. Switch to one without a login in Settings > Network proxy.' },
  'ja-JP': { models: 'AIモデル', edit: `「${FAKE_MODEL.name}」を編集`, test: '接続をテスト', toProxy: 'プロキシを設定',
    hint: 'プロキシアプリを使っている場合は、「設定 → ネットワークプロキシ」にアドレスを入力してください。', login: 'プロキシにログインが必要です。「設定 → ネットワークプロキシ」でログイン不要のものに変えてください。' },
}

const TIMED_OUT = { code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error' }
const PROXY_WANTS_LOGIN = { message: 'Request was cancelled.', cause: { message: 'Proxy response (407) !== 200 when HTTP Tunneling' } }

async function failRequests(app, reason) {
  await app.evaluate((_, { host, reason }) => {
    globalThis.__proxyHintFetch ??= globalThis.fetch
    const guarded = globalThis.__proxyHintFetch
    globalThis.fetch = async (input, options) => {
      if (new URL(String(input instanceof Request ? input.url : input)).hostname !== host) return guarded(input, options)
      throw Object.assign(new TypeError('fetch failed'), { cause: reason })
    }
  }, { host: HOST, reason })
}

const baseUrl = page => page.getByText('Base URL', { exact: true }).locator('xpath=..').getByRole('textbox')

async function openForm(page, locale) {
  const copy = COPY[locale]
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
    await page.getByRole('navigation').getByRole('button', { name: copy.models, exact: true }).click()
  }
  await page.getByRole('button', { name: copy.edit, exact: true }).click()
  await baseUrl(page).fill(TYPED_URL)
  return copy
}

const toProxy = (page, copy) => page.getByRole('button', { name: copy.toProxy, exact: true })

async function testFails(page, copy, sentence) {
  await page.getByRole('button', { name: copy.test, exact: true }).click()
  const shown = sentence === copy.hint ? page.getByText(copy.hint, { exact: true }) : stage.connectionFailure(page).filter({ hasText: sentence })
  await shown.waitFor({ state: 'visible', timeout: 30_000 })
}

async function testFailsWithButton(page, copy, sentence) {
  await testFails(page, copy, sentence)
  await toProxy(page, copy).scrollIntoViewIfNeeded()
}

const translated = locale => ({ model: true, setup: seedStageSample, run: async ({ app, page, shoot }) => {
  await failRequests(app, TIMED_OUT)
  const copy = await openForm(page, locale)
  await testFailsWithButton(page, copy, copy.hint)
  await shoot(`proxy-hint-form-${locale}`)
} })

export const PROXY_HINT_SCENARIOS = {
  'proxy-hint': { model: true, setup: seedStageSample, run: async ({ app, page, invoke, shoot }) => {
    await failRequests(app, TIMED_OUT)
    const copy = await openForm(page, 'zh-CN')
    await testFailsWithButton(page, copy, copy.hint)
    await shoot('proxy-hint-form')

    await toProxy(page, copy).click()
    await page.getByText('放弃未保存的修改？', { exact: true }).waitFor({ state: 'visible' })
    await shoot('proxy-hint-unsaved')
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    assert.equal(await baseUrl(page).inputValue(), TYPED_URL, '继续编辑后填过的内容还在')

    await page.setViewportSize({ width: 1024, height: 640 })
    await testFailsWithButton(page, copy, copy.hint)
    await shoot('proxy-hint-1024x640')
    await page.setViewportSize({ width: 1440, height: 900 })

    assert.deepEqual(await invoke(page, 'config:set', { proxy: { enabled: true, type: 'http', host: '127.0.0.1', port: 9 } }), { success: true })
    await page.getByRole('button', { name: copy.test, exact: true }).click()
    await page.getByText(copy.hint, { exact: true }).waitFor({ state: 'detached' })
    await testFails(page, copy, '连接模型服务超时，请检查网络或代理。')
    assert.equal(await page.getByText(copy.hint, { exact: true }).count() + await toProxy(page, copy).count(), 0, '代理已经在用时不提示')

    await failRequests(app, PROXY_WANTS_LOGIN)
    await testFailsWithButton(page, copy, copy.login)
    await shoot('proxy-hint-login')

    await toProxy(page, copy).click()
    await page.getByRole('button', { name: '放弃修改', exact: true }).click()
    await stage.root(page).getByRole('heading', { level: 1, name: '网络代理', exact: true }).waitFor({ state: 'visible' })
    await shoot('proxy-hint-proxy-page')
  } },
  'proxy-hint-en': translated('en-US'),
  'proxy-hint-ja': translated('ja-JP'),
}
