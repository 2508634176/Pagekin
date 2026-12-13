import assert from 'node:assert/strict'

import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { contrastRatios, recordOpenedUrls, seedFinalized, starStrip } from './star-prompt-scenarios.mjs'

const KEY = 'sk-first-model-fixture'
const HOSTS = { deepseek: 'api.deepseek.com', openai: 'api.openai.com' }
const COPY = {
  'zh-CN': { provider: 'deepseek', model: 'deepseek-v4-flash', add: '添加模型', form: '新建模型配置', save: '保存配置', keyPage: '去 DeepSeek 获取 API Key',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    failed: '连接失败：服务商拒绝了这个 API Key。请确认 Key 复制完整、没有多余空格，并且是这个服务商的 Key。', retry: '改一下再试', anyway: '仍然保存', connected: '「deepseek-v4-flash」已连通' },
  'en-US': { provider: 'openai', model: 'gpt-4.1', models: 'AI models', add: 'Add model', form: 'New model configuration', save: 'Save configuration', keyPage: 'Get an API key from OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    failed: 'Connection failed: The provider rejected this API key. Make sure you copied the whole key with no extra spaces, and that it belongs to this provider.', retry: 'Edit and try again', anyway: 'Save anyway', connected: '“gpt-4.1” is connected' },
  'ja-JP': { provider: 'openai', model: 'gpt-4.1', models: 'AIモデル', add: 'モデルを追加', form: 'モデル設定を新規作成', save: '設定を保存', keyPage: 'OpenAI で API Key を取得',
    keyUrl: 'https://platform.openai.com/api-keys',
    failed: /^接続できませんでした：/u, retry: '修正して再試行', anyway: 'このまま保存', connected: '「gpt-4.1」に接続できました' },
}

async function stubProvider(app, host) {
  await app.evaluate((_, { host, key }) => {
    const guarded = globalThis.fetch
    globalThis.__firstModelTests = []
    globalThis.fetch = async (input, options) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.hostname !== host) return guarded(input, options)
      if (url.pathname.endsWith('/models')) return Response.json({ data: [] })
      const accepted = new Headers(options?.headers).get('authorization') === `Bearer ${key}`
      globalThis.__firstModelTests.push(accepted)
      return accepted ? Response.json({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] })
        : Response.json({ error: { message: 'Authentication Fails' } }, { status: 401 })
    }
  }, { host, key: KEY })
  return () => app.evaluate(() => globalThis.__firstModelTests)
}

async function openFirstForm(page, locale, copy) {
  if (locale === 'zh-CN') await stage.modelMissingNotice(page).getByRole('button', { name: copy.add, exact: true }).click()
  else {
    await stage.openSettings(page)
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
    await page.getByRole('navigation').getByRole('button', { name: copy.models, exact: true }).click()
    await stage.root(page).getByRole('button', { name: copy.add, exact: true }).first().click()
  }
  await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'visible' })
  const shown = { provider: await stage.providerSelect(page).inputValue(),
    baseUrl: await page.getByPlaceholder('https://api.openai.com').inputValue(), modelName: await page.locator('input[role="combobox"]').inputValue() }
  assert.deepEqual(shown, { provider: copy.provider, baseUrl: `https://${HOSTS[copy.provider]}`, modelName: locale === 'zh-CN' ? copy.model : '' })
  if (!shown.modelName) await page.locator('input[role="combobox"]').fill(copy.model)
  return shown
}

const keyField = page => page.locator('input[placeholder="sk-..."]')
const button = (page, name) => stage.root(page).getByRole('button', { name, exact: true })

async function failOnce(page, copy) {
  await keyField(page).fill('sk-wrong')
  await button(page, copy.save).click()
  await page.getByText(copy.failed, { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  await button(page, copy.anyway).scrollIntoViewIfNeeded()
  assert.equal(await starStrip(stage.root(page)).count(), 1, '表单里只有一条 Star 条')
}

async function savedList(page, copy) {
  await stage.root(page).getByRole('heading', { name: copy.form, exact: true }).waitFor({ state: 'detached', timeout: 30_000 })
  await page.mouse.move(0, 0)
  assert.equal(await starStrip(stage.root(page)).count(), 1, '列表页只有一条 Star 条')
  return page.getByText(copy.connected, { exact: true }).count()
}

const connect = locale => ({ model: false, run: async ({ app, page, shoot, invoke }) => {
  const copy = COPY[locale]
  const suffix = locale === 'zh-CN' ? '' : `-${locale}`
  const tests = await stubProvider(app, HOSTS[copy.provider])
  const opened = await recordOpenedUrls(app)
  const form = await openFirstForm(page, locale, copy)
  await button(page, copy.keyPage).scrollIntoViewIfNeeded()
  await button(page, copy.keyPage).click()
  await shoot(`first-model-form${suffix}`)

  await failOnce(page, copy)
  await shoot(`first-model-failed${suffix}`)
  const ratios = await contrastRatios(page, ['.star-strip-text'])
  await button(page, copy.retry).click()
  assert.equal(await keyField(page).evaluate(field => field === document.activeElement), true, '光标回到 Key')
  assert.deepEqual(await invoke(page, 'llm:list-models'), [], '失败时没有保存')
  if (locale === 'zh-CN') {
    await page.setViewportSize({ width: 1024, height: 640 })
    await button(page, copy.anyway).scrollIntoViewIfNeeded()
    await shoot('first-model-failed-1024x640')
  }

  await keyField(page).fill(KEY)
  await button(page, copy.save).click()
  assert.equal(await savedList(page, copy), 1, '列表上方写着已连通')
  if (locale === 'zh-CN') {
    await shoot('first-model-connected-1024x640')
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await shoot(`first-model-connected${suffix}`)
  const saved = (await invoke(page, 'llm:list-models')).map(({ provider, baseUrl, modelName }) => ({ provider, baseUrl, modelName }))
  assert.deepEqual(saved, [{ provider: copy.provider, baseUrl: form.baseUrl, modelName: copy.model }])
  assert.deepEqual(await tests(), [false, true], '每次点保存只测一次')
  assert.deepEqual(await opened(), [copy.keyUrl], 'Key 链接打开默认服务商的后台')
  return { form, saved, ratios }
} })

export const FIRST_MODEL_SCENARIOS = {
  'first-model': connect('zh-CN'),
  'first-model-en': connect('en-US'),
  'first-model-ja': connect('ja-JP'),
  'first-model-save-anyway': { model: false, run: async ({ app, page, shoot }) => {
    const copy = COPY['zh-CN']
    const tests = await stubProvider(app, HOSTS.deepseek)
    await openFirstForm(page, 'zh-CN', copy)
    await failOnce(page, copy)
    await button(page, copy.anyway).click()
    assert.equal(await savedList(page, copy), 0, '没测通过就不写已连通')
    await shoot('first-model-save-anyway-list')
    assert.deepEqual(await tests(), [false], '仍然保存不再测')
  } },
  'first-model-one-star': { model: true, setup: seedFinalized(3), run: async ({ page, fake, shoot }) => {
    const copy = COPY['zh-CN']
    const strips = () => page.locator('.star-strip').count()
    const spineStrip = starStrip(stage.spine(page))
    await spineStrip.waitFor({ state: 'visible' })
    await stage.openSettings(page)
    await spineStrip.waitFor({ state: 'detached' })
    await button(page, `编辑「${FAKE_MODEL.name}」`).click()
    assert.equal(await strips(), 1, '编辑表单开着时整页一条')
    const before = fake.chats.length
    await button(page, copy.save).click()
    await page.getByText(`「${FAKE_MODEL.name}」已连通`, { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await strips(), 1, '保存后整页一条')
    assert.equal(fake.chats.length - before, 1, '保存只测一次')
    await page.mouse.move(0, 0)
    await shoot('first-model-one-star-list')
    await stage.closeSettings(page)
    await spineStrip.waitFor({ state: 'visible' })
    assert.equal(await strips(), 1, '关掉设置后左栏那条回来')
  } },
}
