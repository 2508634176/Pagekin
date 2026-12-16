import assert from 'node:assert/strict'

import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { deleteChapter3Drafts } from './auth401-scenarios.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'

const BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
const KEYS = { rejected: 'oc-fixture-rejected', expired: 'oc-fixture-expired', limited: 'oc-fixture-limited', active: 'oc-fixture-active' }
const MODEL = 'glm-5.3'
const FIXED_SAMPLING_MODEL = 'kimi-k3'
const LIST = [
  { id: MODEL, object: 'model', name: 'GLM-5.3', type: 'chat', limit: { context: 1_000_000, output: 131_072 }, capabilities: { temperature: true } },
  { id: FIXED_SAMPLING_MODEL, object: 'model', name: 'Kimi K3', type: 'chat', limit: { context: 262_144, output: 65_536 }, capabilities: { temperature: false } },
  { id: 'fixture-judge', object: 'model', name: 'Fixture Judge', type: 'decision', limit: { context: 64_000 } },
  { id: 'fixture-vector', object: 'model', name: 'Fixture Vector', type: 'embedding', limit: { context: 8_192 } },
]
const COPY = {
  'zh-CN': { models: 'AI 模型', add: '添加模型', form: '新建模型配置', save: '保存配置', keyPage: '去 OpenCode Go 获取 API Key',
    rejected: 'API Key 不可用，请检查或换一个。', expired: '订阅已到期，或服务商控制台没放行这个模型，请到控制台处理。',
    limited: '请求太频繁或额度用完，请等一分钟再试，或查看额度。' },
  'en-US': { models: 'AI models', add: 'Add model', form: 'New model configuration', save: 'Save configuration', keyPage: 'Get an API key from OpenCode Go',
    expired: 'Your subscription has ended, or the provider’s console does not allow this model. Fix it there.' },
  'ja-JP': { models: 'AIモデル', add: 'モデルを追加', form: 'モデル設定を新規作成', save: '設定を保存', keyPage: 'OpenCode Go で API Key を取得',
    expired: 'サブスクリプションが終了したか、プロバイダーの管理画面でこのモデルが許可されていません。管理画面で確認してください。' },
}

async function stubGateway(app, fakePort) {
  await app.evaluate((_, { base, list, keys, fakePort, fakeKey }) => {
    const guarded = globalThis.fetch
    globalThis.__opencodeGo = []
    globalThis.fetch = async (input, options) => {
      const url = String(input instanceof Request ? input.url : input)
      if (new URL(url).hostname !== 'opencode.ai') return guarded(input, options)
      const headers = new Headers(options?.headers)
      const session = headers.get('x-opencode-session')
      const key = headers.get('authorization')?.replace('Bearer ', '')
      const reply = (status, type, message) => Response.json({ error: { type, message } }, { status })
      const known = Object.values(keys).includes(key) && key !== keys.rejected
      if (url === `${base}/models`) return known ? Response.json({ object: 'list', data: list }) : reply(401, 'authentication_error', 'Invalid credential')
      globalThis.__opencodeGo.push({ session, agent: headers.get('user-agent'), model: JSON.parse(options.body).model, sendsTemperature: 'temperature' in JSON.parse(options.body) })
      if (!known) return reply(401, 'authentication_error', 'Invalid credential')
      if (key === keys.expired) return reply(403, 'permission_error', 'Your OpenCode Go subscription has ended. Get it back at https://opencode.ai/console/org_fixture/go')
      if (key === keys.limited) return reply(429, 'GoUsageLimitError', 'Go usage limit exceeded')
      headers.set('authorization', `Bearer ${fakeKey}`)
      return guarded(`http://127.0.0.1:${fakePort}/v1/chat/completions`, { ...options, headers })
    }
  }, { base: BASE_URL, list: LIST, keys: KEYS, fakePort, fakeKey: FAKE_MODEL.apiKey })
  return () => app.evaluate(() => globalThis.__opencodeGo)
}

const button = (page, name) => stage.root(page).getByRole('button', { name, exact: true })
const keyField = page => page.locator('input[placeholder="sk-..."]')
const modelField = page => page.locator('input[role="combobox"]')
const modelOptions = page => page.locator('[role="option"]')

async function openForm(page, locale, copy) {
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
    await page.getByRole('navigation').getByRole('button', { name: copy.models, exact: true }).click()
  } else await stage.showSettingsPage(page, copy.models)
  await button(page, copy.add).first().click()
  await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'visible' })
  await stage.providerSelect(page).selectOption('opencode-go')
  assert.equal(await page.getByPlaceholder('https://api.openai.com').inputValue(), BASE_URL)
  await button(page, copy.keyPage).waitFor({ state: 'visible' })
}

async function pickModel(page) {
  await modelField(page).press('ArrowDown')
  await modelOptions(page).first().waitFor({ state: 'visible', timeout: 30_000 })
  return modelOptions(page).allInnerTexts()
}

async function saveFails(page, copy, kind) {
  await keyField(page).fill(KEYS[kind])
  await button(page, copy.save).click()
  const alert = stage.connectionFailure(page).and(page.getByText(copy[kind], { exact: true }))
  await alert.waitFor({ state: 'visible', timeout: 30_000 })
  assert.doesNotMatch(await stage.root(page).innerText(), /org_fixture/u, '对方的续订链接不进界面')
  await alert.scrollIntoViewIfNeeded()
}

const writeWithFixedSampling = async ({ app, page, fake, invoke, shoot }) => {
  const copy = COPY['zh-CN']
  const requests = await stubGateway(app, fake.port)
  await openForm(page, 'zh-CN', copy)
  await modelField(page).fill(FIXED_SAMPLING_MODEL)
  await keyField(page).fill(KEYS.active)
  await page.getByText('已获取 2 个模型。', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  await button(page, copy.save).click()
  await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'detached', timeout: 30_000 })
  await button(page, `「${FIXED_SAMPLING_MODEL}」更多操作`).click()
  await page.getByRole('menuitem', { name: '设为默认', exact: true }).click()
  await page.locator('.stage-set-model').filter({ hasText: FIXED_SAMPLING_MODEL }).getByText('默认', { exact: true }).waitFor({ state: 'visible' })
  const { capabilities } = (await invoke(page, 'llm:list-models')).find(model => model.provider === 'opencode-go')
  assert.deepEqual([capabilities.temperature, capabilities.contextWindowTokens], [false, 262_144], '先填名、列表后到，两项都存下')
  await stage.closeSettings(page)
  await blueprint.open(page)
  await blueprint.writeNext(page)
  await runSheet.waitForRunDone(page)
  await shoot('opencode-go-fixed-sampling')
  const sent = await requests()
  assert.ok(sent.length >= 3, '测试连接、细纲、正文都发了')
  assert.ok(sent.every(({ model, sendsTemperature }) => model === FIXED_SAMPLING_MODEL && !sendsTemperature), '测试连接和写章都不带温度')
  return { requests: sent.length }
}

const setup = context => seedStageSample(context, { landOnChapter3: false, beforeReload: deleteChapter3Drafts })

const connect = locale => ({ model: true, setup,
  run: async ({ app, page, fake, invoke, shoot }) => {
    const copy = COPY[locale]
    const suffix = locale === 'zh-CN' ? '' : `-${locale}`
    const requests = await stubGateway(app, fake.port)
    await openForm(page, locale, copy)
    await keyField(page).fill(KEYS.expired)
    const options = await pickModel(page)
    assert.deepEqual(options.map(option => option.split('\n')[0]), [MODEL, FIXED_SAMPLING_MODEL], '只列写作模型')
    await shoot(`opencode-go-list${suffix}`)
    await modelOptions(page).filter({ hasText: MODEL }).click()
    await saveFails(page, copy, 'expired')
    await shoot(`opencode-go-expired${suffix}`)
    if (locale !== 'zh-CN') return { options }
    await saveFails(page, copy, 'rejected')
    await shoot('opencode-go-rejected')
    await saveFails(page, copy, 'limited')
    await shoot('opencode-go-limited')

    await keyField(page).fill(KEYS.active)
    await button(page, copy.save).click()
    await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'detached', timeout: 30_000 })
    await shoot('opencode-go-connected')
    const saved = (await invoke(page, 'llm:list-models')).find(model => model.provider === 'opencode-go')
    assert.equal(saved.baseUrl, BASE_URL)
    assert.equal(saved.modelName, MODEL)
    assert.equal(saved.capabilities.contextWindowTokens, 1_000_000)
    await button(page, `「${MODEL}」更多操作`).click()
    await page.getByRole('menuitem', { name: '设为默认', exact: true }).click()
    await page.locator('.stage-set-model').filter({ hasText: MODEL }).getByText('默认', { exact: true }).waitFor({ state: 'visible' })
    await stage.closeSettings(page)

    const before = (await requests()).length
    await blueprint.open(page)
    await blueprint.writeNext(page)
    await runSheet.waitForRunDone(page)
    await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 30_000 })
    await shoot('opencode-go-chapter')
    const all = await requests()
    const chapter = all.slice(before)
    assert.ok(chapter.length >= 2, '细纲和正文都走 OpenCode Go')
    assert.equal(new Set(chapter.map(({ session }) => session)).size, 1, '一章的几次请求用同一个会话标识')
    assert.ok(all.every(({ session, agent, model }) => session && /^ai-novel-writer\//u.test(agent) && model === MODEL))
    assert.ok(all.every(({ sendsTemperature }) => sendsTemperature), '收温度的模型照发')
    return { options, tests: before, chapterRequests: chapter.length }
  } })

export const OPENCODE_GO_SCENARIOS = {
  'opencode-go': connect('zh-CN'),
  'opencode-go-en': connect('en-US'),
  'opencode-go-ja': connect('ja-JP'),
  'opencode-go-fixed-sampling': { model: true, setup, run: writeWithFixedSampling },
}
