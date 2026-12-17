import assert from 'node:assert/strict'

import { FAKE_MODEL } from './fake-model.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const GO = { ...FAKE_MODEL, id: 'advice-go', name: 'OpenCode Go 主力', provider: 'opencode-go', modelName: 'iceman-contributor-free', baseUrl: 'https://opencode.ai/inference/go/openai/v1' }
const FREE = { ...GO, id: 'advice-free', name: 'OpenCode 免费模型', provider: 'custom', modelName: 'big-pickle', baseUrl: 'https://opencode.ai/inference/openai/v1' }
const REPLIES = {
  [GO.baseUrl]: [400, { error: { type: 'invalid_request_error', message: 'Every provider serving this model trains on request data. An owner or admin can turn on "Allow paid endpoints that train on request data" at https://opencode.ai/console/org_fixture/settings/privacy#training to use it.' } }],
  [FREE.baseUrl]: [429, { type: 'error', error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go?utm_source=gateway&utm_medium=refusal&utm_campaign=free-limit' } }],
}
const COPY = {
  'zh-CN': { models: 'AI 模型', edit: name => `编辑「${name}」`, save: '保存配置', retry: '再试一次', fix: '改一下再试',
    training: '订阅已到期，或服务商控制台没放行这个模型，请到控制台处理。', free: '免费模型只能在 OpenCode 里用，请换付费模型，或改用 OpenCode Go。' },
  'en-US': { models: 'AI models', edit: name => `Edit “${name}”`, save: 'Save configuration', retry: 'Try again', fix: 'Edit and try again',
    training: 'Your subscription has ended, or the provider’s console does not allow this model. Fix it there.', free: 'Free models only work in OpenCode. Use a paid model or switch to OpenCode Go.' },
  'ja-JP': { models: 'AIモデル', edit: name => `「${name}」を編集`, save: '設定を保存', retry: 'もう一度試す', fix: '修正して再試行',
    training: 'サブスクリプションが終了したか、プロバイダーの管理画面でこのモデルが許可されていません。管理画面で確認してください。', free: '無料モデルは OpenCode でしか使えません。有料モデルか OpenCode Go を使ってください。' },
}

const stubOpenCode = app => app.evaluate((_, { replies, models }) => {
  const guarded = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    const url = String(input instanceof Request ? input.url : input)
    if (new URL(url).hostname !== 'opencode.ai') return guarded(input, options)
    if (url.endsWith('/models')) return Response.json({ object: 'list', data: models.map(id => ({ id, object: 'model', type: 'chat' })) })
    const [status, body] = replies[url.replace(/\/chat\/completions$/u, '')]
    return Response.json(body, { status })
  }
}, { replies: REPLIES, models: [GO.modelName, FREE.modelName] })

const refuse = locale => ({ model: true, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
  for (const model of [GO, FREE]) assert.equal((await invoke(page, 'llm:save-model', model)).success, true)
} }), run: async ({ app, page, shoot }) => {
  const copy = COPY[locale]
  const suffix = locale === 'zh-CN' ? '' : `-${locale}`
  const button = name => stage.root(page).getByRole('button', { name, exact: true })
  await stubOpenCode(app)
  await stage.openSettings(page)
  if (locale !== 'zh-CN') {
    await stage.showSettingsPage(page, '外观')
    await page.getByLabel('界面语言').selectOption(locale)
  }
  const shown = {}
  for (const [name, model, next] of [['training', GO, copy.retry], ['free', FREE, copy.fix]]) {
    await page.getByRole('navigation').getByRole('button', { name: copy.models, exact: true }).click()
    await button(copy.edit(model.name)).click()
    await button(copy.save).click()
    const failure = stage.connectionFailure(page)
    await failure.waitFor({ state: 'visible', timeout: 30_000 })
    await failure.scrollIntoViewIfNeeded()
    shown[name] = { text: await failure.innerText(), next: await button(next).count() }
    if (name === 'free' && shown.free.next) {
      await button(next).click()
      shown.free.focused = await page.evaluate(() => document.activeElement.value)
    }
    await shoot(`opencode-advice-${name}${suffix}`)
    await button({ 'zh-CN': '取消', 'en-US': 'Cancel', 'ja-JP': 'キャンセル' }[locale]).click()
  }
  assert.deepEqual(shown, { training: { text: copy.training, next: 1 }, free: { text: copy.free, next: 1, focused: FREE.modelName } })
  return shown
} })

export const OPENCODE_ADVICE_SCENARIOS = {
  'opencode-advice': refuse('zh-CN'),
  'opencode-advice-en': refuse('en-US'),
  'opencode-advice-ja': refuse('ja-JP'),
}
