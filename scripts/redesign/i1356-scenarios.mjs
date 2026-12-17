import assert from 'node:assert/strict'

import { switchInterface } from './err914-scenarios.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

export const JIA = FAKE_MODEL
export const YI = { ...FAKE_MODEL, id: 'i1356-yi', name: '模型乙', modelName: 'gpt-4.1-mini' }
const NAME = { [JIA.modelName]: '甲', [YI.modelName]: '乙' }
export const CONTINUE = '继续此批次'
export const SWITCH = `改用「${YI.name}」继续`
export const CHANGE_FIRST = '内容被模型服务拦截。请给「定稿后处理」换模型再继续。'
export const PASSAGES = [
  '林岚沿着旧港的石阶往下走，潮水刚退，青石上留着一层薄盐。她把父亲的地图摊在膝头，对照灯塔的位置一格一格数过去。守塔人在塔下朝她招手，却没有说话，只把一串生锈的钥匙放在栏杆上，转身回了屋。她拾起钥匙，数了数，一共七把，最小的那把还带着体温。',
  '第二天清早，港务局的档案室刚开门，林岚就把那把最小的钥匙插进了角落的铁柜。柜里没有账册，只有半张沉船的舱单，墨迹被水洇开，船名只剩下最后一个字。管理员端着茶走过来，看了一眼，忽然把门反锁，低声问她这东西是从哪里找到的。她没有回答。',
]
const REFUSALS = {
  400: [400, { error: { message: 'Input data may contain inappropriate content.', type: 'data_inspection_failed', code: 'data_inspection_failed' } }],
  401: [401, { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } }],
  503: [503, { error: { message: 'Service temporarily unavailable.' } }],
}

function kindOf(text) {
  if (text.includes('{\\"updates\\"')) return '角色'
  if (text.includes('结构化章节要点')) return '要点'
  if (text.includes('只写短细纲')) return '细纲'
  return '正文'
}

function serve(fake, block) {
  const sent = [], texts = []
  let drafts = 0
  fake.setScenarioRequestHandler((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return false
    void (async () => {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
      const kind = kindOf(JSON.stringify(body.messages)), text = body.messages.map(message => message.content).join('\n')
      const refused = body.model === JIA.modelName && kind === block.kind && text.includes(block.passage ?? '')
        && (block.shape !== '401' || request.headers.authorization === `Bearer ${JIA.apiKey}`)
      texts.push({ kind, text })
      sent.push(`${kind}→${NAME[body.model]}`)
      if (refused && block.shape === 'offline') return request.socket.destroy()
      if (refused && REFUSALS[block.shape]) {
        const [status, error] = REFUSALS[block.shape]
        return response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(error))
      }
      const content = refused ? block.partial ?? '' : kind === '角色' ? block.cast?.(text) ?? '{"updates":[],"relations":[]}' : kind === '要点' ? '## 剧情节点\n- [触发] 林岚拿到一把钥匙。'
        : kind === '细纲' ? '林岚得到钥匙，前往档案室，发现沉船舱单。' : PASSAGES[drafts++ % PASSAGES.length]
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: refused ? 'content_filter' : 'stop' }] })}\n\n`)
      response.write('data: {"choices":[],"usage":{"prompt_tokens":400,"completion_tokens":200,"total_tokens":600}}\n\n')
      response.end('data: [DONE]\n\n')
    })().catch(error => {
      sent.push(`假服务出错：${error.message}`)
      response.destroy()
    })
    return true
  })
  return { block, take: () => sent.splice(0), takeTexts: () => texts.splice(0) }
}

async function setup(context) {
  await trackOpenedSession(context.app)
  await seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
    assert.equal((await invoke(page, 'llm:save-model', YI)).success, true)
    for (const chapter of [3, 4]) for (const draft of await invoke(page, 'db:draft-list', chapter, path, session)) {
      assert.equal((await invoke(page, 'db:draft-delete', draft.id, path, session)).success, true)
    }
    for (const chapter of [3, 4]) {
      const blueprint = await invoke(page, 'db:blueprint-get', chapter, path, session)
      assert.equal((await invoke(page, 'db:blueprint-upsert', { ...blueprint, characters: ['林岚'] }, path, session)).success, true)
    }
  } })
}

export const recovery = page => page.locator('.run-recovery')
export const actions = page => recovery(page).locator('.run-card-buttons').first()
export const buttonNames = page => actions(page).getByRole('button').allInnerTexts()

async function endedRuns(page) {
  await runSheet.openFromPalette(page)
  await runSheet.tab(page, '历史').click()
  const count = await runSheet.sheet(page).locator('.run-history-item').count()
  await runSheet.tab(page, '进行中').click()
  return count
}

export async function untilRunEnds(page, act) {
  const before = await endedRuns(page)
  await act()
  for (const deadline = Date.now() + 120_000; Date.now() < deadline;) {
    if (await endedRuns(page) > before) return page.waitForTimeout(800)
    await page.waitForTimeout(400)
  }
  assert.fail('等不到这次运行结束')
}

export async function startBatch(page, mode) {
  await runSheet.sheet(page).getByRole('button', { name: '收起运行侧页' }).first().click()
  await blueprint.open(page)
  await page.getByRole('button', { name: '批量创作' }).click()
  const dialog = blueprint.batchDialog(page)
  await dialog.getByLabel(/写几章/).fill('2')
  await dialog.getByLabel(/本次模型/).selectOption(JIA.id)
  await dialog.locator(`input[type="radio"][value="${mode}"]`).check({ force: true })
  if (mode === 'auto_finalize') {
    await dialog.getByRole('button', { name: '继续确认自动定稿' }).click()
    await dialog.getByRole('button', { name: '确认自动定稿并开始' }).click()
  } else await dialog.getByRole('button', { name: /^开始/ }).click()
  await runSheet.waitUntilOpen(page)
}

export async function assign(page, select, modelId, shown) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, '分工模型')
  const box = page.locator(`select[id$="-${select}"]`)
  await box.selectOption(modelId)
  await page.waitForFunction(([name, value]) => {
    const element = document.querySelector(`select[id$="-${name}"]`)
    return element && !element.disabled && element.value === value && element.getAttribute('aria-busy') !== 'true'
  }, [select, modelId], { timeout: 10_000 })
  await shown?.()
  await stage.closeSettings(page)
}

export async function deleteJia(page) {
  await stage.openSettings(page)
  await stage.showSettingsPage(page, 'AI 模型')
  await stage.root(page).getByRole('button', { name: `「${YI.name}」更多操作` }).click()
  await page.getByRole('menuitem', { name: '设为默认', exact: true }).click()
  await stage.root(page).locator('.stage-set-model[data-default]').filter({ hasText: YI.name }).waitFor()
  await stage.root(page).getByRole('button', { name: `「${JIA.name}」更多操作` }).click()
  await page.getByRole('menuitem', { name: '删除模型…' }).click()
  const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).first()
  await dialog.getByRole('button', { name: '删除模型', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await stage.closeSettings(page)
}

export async function batches({ app, page, invoke }) {
  return (await invoke(page, 'generation:list-batches', await uiSession(app)))
    .map(batch => ({ next: batch.nextChapterNumber, saved: batch.completedChapters.map(chapter => [chapter.chapterNumber, chapter.postProcessComplete]) }))
}

export const press = (page, name) => untilRunEnds(page, () => actions(page).getByRole('button', { name, exact: true }).click())

export const scenario = (block, script, mode = 'auto_finalize') => ({ model: true, setup, run: async context => {
  const requests = serve(context.fake, block)
  await runSheet.openFromPalette(context.page)
  await untilRunEnds(context.page, () => startBatch(context.page, mode))
  return script(context, requests)
} })

const WITH_YI = ['要点→乙', '角色→乙', '细纲→甲', '正文→甲', '要点→乙', '角色→乙']

async function finishedWithYi(context, requests) {
  assert.deepEqual(requests.take(), WITH_YI)
  assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
}

const blockedThenSwitched = shape => scenario({ kind: '要点', shape }, async (context, requests) => {
  const { page, shoot } = context
  assert.deepEqual(requests.take(), ['细纲→甲', '正文→甲', '要点→甲'])
  assert.deepEqual(await buttonNames(page), [CONTINUE])
  await actions(page).getByRole('button', { name: CONTINUE, exact: true }).click()
  await recovery(page).getByRole('alert').filter({ hasText: CHANGE_FIRST }).waitFor({ state: 'visible' })
  assert.deepEqual(requests.take(), [])
  await shoot(`i1356-${shape}-same-model`)
  await assign(page, 'finalization', YI.id)
  await runSheet.openFromPalette(page)
  assert.deepEqual(await buttonNames(page), [SWITCH])
  assert.equal(await recovery(page).getByRole('alert').count(), 0)
  await shoot(`i1356-${shape}-switch`)
  assert.deepEqual(requests.take(), [])
  await press(page, SWITCH)
  await finishedWithYi(context, requests)
})

export async function restartToBatch(context) {
  await context.restart()
  await trackOpenedSession(context.app)
  await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
  await runSheet.openFromPalette(context.page)
  await actions(context.page).waitFor({ state: 'visible' })
}

export const I1356_SCENARIOS = {
  'i1356-notes-stream': blockedThenSwitched('stream'),
  'i1356-notes-400': blockedThenSwitched('400'),
  'i1356-notes-503': scenario({ kind: '要点', shape: '503' }, async (context, requests) => {
    const { page, shoot } = context
    assert.deepEqual(requests.take(), ['细纲→甲', '正文→甲', '要点→甲'])
    assert.deepEqual(await buttonNames(page), [CONTINUE])
    await assign(page, 'finalization', YI.id)
    await runSheet.openFromPalette(page)
    assert.deepEqual(await buttonNames(page), [CONTINUE, SWITCH])
    await shoot('i1356-503-both')
    await press(page, CONTINUE)
    assert.deepEqual(requests.take(), ['要点→甲'])
    await press(page, SWITCH)
    await finishedWithYi(context, requests)
  }),
  'i1356-restart': scenario({ kind: '要点', shape: 'stream' }, async (context, requests) => {
    requests.take()
    await assign(context.page, 'finalization', YI.id)
    await restartToBatch(context)
    assert.deepEqual(await buttonNames(context.page), [SWITCH])
    assert.deepEqual(requests.take(), [])
    await press(context.page, SWITCH)
    await finishedWithYi(context, requests)
  }),
  'i1356-model-deleted': scenario({ kind: '要点', shape: 'stream' }, async (context, requests) => {
    const { page, shoot } = context
    requests.take()
    await deleteJia(page)
    await runSheet.openFromPalette(page)
    assert.deepEqual(await buttonNames(page), [SWITCH])
    await press(page, SWITCH)
    assert.deepEqual(requests.take(), ['要点→乙', '角色→乙'])
    assert.deepEqual(await batches(context), [{ next: 4, saved: [[3, true]] }])
    await shoot('i1356-deleted-next-chapter')
    const nextChapter = (await runSheet.lastRun(page).innerText()).replace(/\s+/gu, ' ')
    assert.deepEqual(await buttonNames(page), [SWITCH])
    await press(page, SWITCH)
    assert.deepEqual(requests.take(), ['细纲→乙', '正文→乙', '要点→乙', '角色→乙'])
    assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
    return { 下一章: nextChapter }
  }),
  'i1356-languages': scenario({ kind: '要点', shape: 'stream' }, async ({ page, shoot }) => {
    await assign(page, 'finalization', YI.id)
    await switchInterface(page, 'en-US')
    await actions(page).waitFor({ state: 'visible' })
    const en = await buttonNames(page)
    await shoot('i1356-en')
    await switchInterface(page, 'ja-JP')
    await actions(page).waitFor({ state: 'visible' })
    const ja = await buttonNames(page)
    await shoot('i1356-ja')
    assert.deepEqual({ en, ja }, { en: [`Continue with ${YI.name}`], ja: [`「${YI.name}」で続行`] })
  }),
}
