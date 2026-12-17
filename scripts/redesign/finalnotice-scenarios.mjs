import assert from 'node:assert/strict'

import { deleteChapter3Drafts } from './auth401-scenarios.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { assignFinalization } from './i552-scenarios.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { reopen } from './reopen-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'

const FILTERED = '内容被模型服务拦截。请给「定稿后处理」换模型再重试。'
const OTHER_MODEL = { ...FAKE_MODEL, id: 'finalnotice-other-model', name: '另一个模型', modelName: 'gpt-4.1-mini' }
const BLOCKED_REPLY = { error: { message: 'Input data may contain inappropriate content.', type: 'data_inspection_failed', code: 'data_inspection_failed' } }
const GOOD_STATE = '{"updates":[],"relations":[]}'

const capsule = page => stage.root(page).locator('.stage-capsule')
const toast = page => page.locator('.pi-toast:not([data-exiting])')
const busy = '.stage-capsule:not([data-tone="ok"], [data-kind="gap"])'

function answerCharacterState(fake, respond) {
  const asked = []
  fake.setScenarioRequestHandler((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return false
    void (async () => {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
      const stream = (content, finish) => {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`)
        response.write('data: {"choices":[],"usage":{"prompt_tokens":400,"completion_tokens":200,"total_tokens":600}}\n\n')
        response.end('data: [DONE]\n\n')
      }
      if (!JSON.stringify(body.messages).includes('{\\"updates\\"')) return stream('- **主要事件**：林岚在灯塔里找到纸条。', 'stop')
      asked.push(body.model)
      if (body.model === OTHER_MODEL.modelName) return stream(GOOD_STATE, 'stop')
      respond({ stream, reject: error => response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(error)) })
    })()
    return true
  })
  return asked
}

async function watchToasts(page) {
  await page.evaluate(() => {
    window.__toasts = []
    new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
      if (!(node instanceof Element)) return
      for (const card of [node, ...node.querySelectorAll('.pi-toast')]) if (card.matches('.pi-toast')) window.__toasts.push(card.innerText.replace(/\s+/gu, ' '))
    }))).observe(document.body, { childList: true, subtree: true })
  })
}

async function finalizeChapter3(page) {
  await chapterView.open(page, 3)
  await watchToasts(page)
  await chapterView.finalize(page, 3)
}

const idle = page => page.waitForFunction(selector => !document.querySelector(selector), busy, { timeout: 90_000 })
const toasts = page => page.evaluate(() => [...window.__toasts])

async function waitUntil(ready, what) {
  for (const deadline = Date.now() + 60_000; !ready();) {
    assert.ok(Date.now() < deadline, `等了 60 秒：${what}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

async function openHistory(page) {
  await runSheet.openFromPalette(page)
  await runSheet.tab(page, '历史').click()
  return (await runSheet.sheet(page).locator('.run-history-title, .run-history-meta').allInnerTexts()).map(line => line.replace(/\s+/gu, ' ').trim())
}

const failing = (name, respond, reason, { switchModel = false } = {}) => ({ model: true, setup: context => seedStageSample(context, { beforeReload: async ({ page, invoke }) => {
  assert.equal((await invoke(page, 'llm:save-model', OTHER_MODEL)).success, true)
} }), run: async ({ page, fake, shoot }) => {
  const asked = answerCharacterState(fake, respond)
  await finalizeChapter3(page)
  const card = toast(page).filter({ hasText: '角色没更新' })
  await card.waitFor({ state: 'visible', timeout: 90_000 })
  await card.hover()
  await idle(page)
  const automatic = asked.length
  if (reason === FILTERED) assert.equal(automatic, 1, '被拦截后不自动重做')
  const measured = { toast: (await card.innerText()).split('\n').map(line => line.trim()).filter(Boolean), capsule: await capsule(page).innerText(), automatic }
  assert.deepEqual(measured.toast, ['第 3 章已定稿，角色没更新', reason, '去重试'])
  assert.equal(measured.capsule, '角色没更新')
  assert.equal((await toasts(page)).some(line => line.includes('已完成')), false, '没有弹「已完成」')
  await shoot(`${name}-toast`)

  await chapterView.view(page).evaluate(view => { for (let node = view; node; node = node.parentElement) node.scrollTop = node.scrollHeight })
  await card.getByRole('button', { name: '去重试', exact: true }).click()
  await runSheet.sheet(page).waitFor({ state: 'detached' })
  const post = chapterView.postProcess(page)
  await page.waitForFunction(() => {
    const box = document.querySelector('.stage-ch-post')?.getBoundingClientRect()
    return box && box.top >= 0 && box.bottom <= innerHeight
  }, null, { timeout: 10_000 })
  assert.ok((await post.innerText()).includes(reason))
  await shoot(`${name}-retry-place`)

  await runSheet.openFromPalette(page)
  const run = runSheet.lastRun(page)
  measured.card = (await run.innerText()).replace(/\s+/gu, ' ')
  assert.match(measured.card, /角色没更新/u)
  assert.ok(measured.card.includes(reason), measured.card)
  assert.doesNotMatch(measured.card, /已完成/u)
  await shoot(`${name}-sheet`)
  measured.historyFailed = await openHistory(page)
  assert.match(measured.historyFailed.join(' '), /角色没更新/u)
  await shoot(`${name}-history`)

  if (switchModel) {
    await post.getByRole('button', { name: '重试失败步骤' }).click()
    await waitUntil(() => asked.length > automatic, '不换模型重试也会重新请求')
    await idle(page)
    await post.getByText(reason).waitFor({ state: 'visible', timeout: 10_000 })
    measured.sameModel = { asked: asked.length - automatic, capsules: await capsule(page).allInnerTexts(), toasts: (await toasts(page)).length }
    await shoot(`${name}-same-model`)
    await assignFinalization(page, OTHER_MODEL.id)
  }
  else answerCharacterState(fake, ({ stream }) => stream(GOOD_STATE, 'stop'))
  await post.getByRole('button', { name: '重试失败步骤' }).click()
  await post.getByText('4 / 4 完成').waitFor({ state: 'visible', timeout: 60_000 })
  await idle(page)
  await page.waitForFunction(() => !document.querySelector('.stage-capsule'), null, { timeout: 10_000 })
  assert.equal(await toast(page).filter({ hasText: '角色没更新' }).count(), 0, '警告已撤掉')
  measured.historyRepaired = await openHistory(page)
  assert.doesNotMatch(measured.historyRepaired.join(' '), /没更新|没完成/u)
  measured.models = asked
  await shoot(`${name}-repaired`)
  return measured
} })

export const FINALNOTICE_SCENARIOS = {
  'finalnotice-reopened': { model: true, setup: seedStageSample, run: async ({ page, fake, shoot }) => {
    answerCharacterState(fake, ({ stream }) => stream('抱歉，这段内容我无法处理。', 'stop'))
    await finalizeChapter3(page)
    await toast(page).filter({ hasText: '角色没更新' }).waitFor({ state: 'visible', timeout: 90_000 })
    await idle(page)
    await reopen(page, 3)
    await runSheet.openFromPalette(page)
    await runSheet.lastRun(page).getByRole('button', { name: '去重试', exact: true }).click()
    const post = chapterView.postProcess(page)
    await post.getByRole('button', { name: '重试失败步骤' }).waitFor({ state: 'visible', timeout: 10_000 })
    await shoot('finalnotice-reopened')
    answerCharacterState(fake, ({ stream }) => stream(GOOD_STATE, 'stop'))
    await post.getByRole('button', { name: '重试失败步骤' }).click()
    await post.getByText('3 / 3 完成').waitFor({ state: 'visible', timeout: 60_000 })
    return { post: (await post.innerText()).replace(/\s+/gu, ' ') }
  } },
  'finalnotice-filter': failing('finalnotice-filter', ({ stream }) => stream('', 'content_filter'), FILTERED, { switchModel: true }),
  'finalnotice-blocked400': failing('finalnotice-blocked400', ({ reject }) => reject(BLOCKED_REPLY), FILTERED, { switchModel: true }),
  'finalnotice-unknown400': failing('finalnotice-unknown400', ({ reject }) => reject({ error: { message: 'Content Exists Risk', type: 'invalid_request_error', code: 'invalid_request_error' } }), '定稿已保存，这一步没拿到结果。请重试。'),
  'finalnotice-broken': failing('finalnotice-broken', ({ stream }) => stream('抱歉，这段内容我无法处理。', 'stop'), '定稿已保存，角色没更新。请重试，或给「定稿后处理」换模型。'),
  'finalnotice-success': { model: true, setup: seedStageSample, run: async ({ page, fake }) => {
    answerCharacterState(fake, ({ stream }) => stream(GOOD_STATE, 'stop'))
    await finalizeChapter3(page)
    await toast(page).filter({ hasText: '已完成' }).waitFor({ state: 'visible', timeout: 90_000 })
    await idle(page)
    const shown = await toasts(page)
    assert.equal(shown.some(line => line.includes('没更新') || line.includes('没完成')), false)
    await page.waitForFunction(() => !document.querySelector('.stage-capsule'), null, { timeout: 10_000 })
    return { shown }
  } },
  'finalnotice-cancel': { model: true, setup: seedStageSample, run: async ({ page, fake, shoot }) => {
    const asked = answerCharacterState(fake, () => undefined)
    await finalizeChapter3(page)
    await runSheet.openFromPalette(page)
    await waitUntil(() => asked.length > 0, '角色更新的请求已发出')
    await runSheet.sheet(page).getByRole('button', { name: /^取消「/u }).click()
    await runSheet.lastRun(page).and(page.locator('[data-state="cancelled"]')).waitFor({ state: 'visible', timeout: 60_000 })
    const shown = await toasts(page)
    assert.equal(shown.some(line => line.includes('已完成') || line.includes('没更新')), false, shown.join('\n'))
    assert.equal(await capsule(page).count(), 0)
    await shoot('finalnotice-cancel')
    return { shown, card: (await runSheet.lastRun(page).innerText()).replace(/\s+/gu, ' ') }
  } },
  'finalnotice-batch': { model: true, setup: context => seedStageSample(context, { landOnChapter3: false, beforeReload: deleteChapter3Drafts }), run: async ({ page, fake, shoot }) => {
    fake.breakCharacterState()
    await blueprint.open(page)
    await watchToasts(page)
    await page.getByRole('button', { name: '批量创作' }).click()
    const dialog = blueprint.batchDialog(page)
    await dialog.getByLabel(/写几章/).fill('2')
    await dialog.locator('input[type="radio"][value="auto_finalize"]').check({ force: true })
    await dialog.getByRole('button', { name: '继续确认自动定稿' }).click()
    await dialog.getByRole('button', { name: '确认自动定稿并开始' }).click()
    await runSheet.waitUntilOpen(page)
    const run = runSheet.lastRun(page).and(page.locator('[data-state="failed"]'))
    await run.waitFor({ state: 'visible', timeout: 120_000 })
    const card = (await run.innerText()).replace(/\s+/gu, ' ')
    const shown = await toasts(page)
    assert.match(card, /角色状态更新/u, '写明是哪一步')
    assert.equal(shown.some(line => line.includes('已完成')), false, shown.join('\n'))
    assert.equal(await capsule(page).count(), 0)
    await chapterView.postProcess(page).getByRole('button', { name: '重试失败步骤' }).waitFor({ state: 'visible', timeout: 10_000 })
    await shoot('finalnotice-batch')
    return { card, shown, post: (await chapterView.postProcess(page).innerText()).replace(/\s+/gu, ' ') }
  } },
}
