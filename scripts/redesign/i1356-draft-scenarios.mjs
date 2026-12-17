import assert from 'node:assert/strict'

import { switchInterface } from './err914-scenarios.mjs'
import { actions, assign, batches, buttonNames, CONTINUE, deleteJia, JIA, PASSAGES, press, recovery, scenario, startBatch, SWITCH, untilRunEnds, YI } from './i1356-scenarios.mjs'
import { trackOpenedSession } from './opened-session.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const CHANGE_FIRST = '内容被模型服务拦截。请给「写稿」换模型再继续。'
const LIMIT = '这一批的额度用完了。请点「不再恢复」，重新开批。'
const SAVED = { auto_finalize: true, draft_review: false }
const MAX_REQUESTS = 32

const failure = page => runSheet.lastRun(page).locator('.pi-notice[data-tone="danger"]')

function took(requests) {
  const chapters = requests.takeTexts().map(({ kind, text }) => ['细纲', '正文'].includes(kind)
    ? Number(/第(\d+)章/u.exec(text)[1]) - 1 : text.includes(PASSAGES[0]) ? 3 : 4)
  return requests.take().map((sent, index) => `${chapters[index]}${sent}`)
}

const chapter = (number, model, mode = 'auto_finalize') =>
  ['细纲', '正文', ...(mode === 'auto_finalize' ? ['要点', '角色'] : [])].map(kind => `${number}${kind}→${model}`)

async function finished(context, mode = 'auto_finalize') {
  assert.deepEqual(await batches(context), [{ next: null, saved: [[3, SAVED[mode]], [4, SAVED[mode]]] }])
  assert.equal(await recovery(context.page).count(), 0)
}

async function reopen(context) {
  await context.restart()
  await trackOpenedSession(context.app)
  await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
  await runSheet.openFromPalette(context.page)
  await actions(context.page).waitFor({ state: 'visible' })
}

const stopped = kind => kind === '细纲' ? ['3细纲→甲'] : ['3细纲→甲', '3正文→甲']

const switched = (name, block, { mode = 'auto_finalize', restart = false } = {}) => scenario(block, async (context, requests) => {
  const { shoot } = context, onlySwitch = block.shape === 'stream'
  assert.deepEqual(took(requests), stopped(block.kind))
  assert.deepEqual(await buttonNames(context.page), [CONTINUE])
  if (onlySwitch) {
    await actions(context.page).getByRole('button', { name: CONTINUE, exact: true }).click()
    await recovery(context.page).getByRole('alert').filter({ hasText: CHANGE_FIRST }).waitFor({ state: 'visible' })
    assert.deepEqual(took(requests), [], '模型没换，点继续不发请求')
    await shoot(`${name}-same-model`)
  }
  await assign(context.page, 'drafting', YI.id, name === 'i1356-draft-stream' ? () => shoot(`${name}-settings`) : undefined)
  if (restart) await reopen(context)
  else await runSheet.openFromPalette(context.page)
  assert.deepEqual(await buttonNames(context.page), onlySwitch ? [SWITCH] : [CONTINUE, SWITCH])
  await shoot(`${name}-switch`)
  assert.deepEqual(took(requests), [])
  await press(context.page, SWITCH)
  assert.deepEqual(took(requests), [...chapter(3, '乙', mode), ...chapter(4, '乙', mode)])
  await finished(context, mode)
  await shoot(`${name}-done`)
}, mode)

const continued = (kind, shape, { restart = false, fix } = {}) => {
  const block = { kind, shape }
  return scenario(block, async (context, requests) => {
    const again = kind === '细纲' || shape === '401' ? stopped(kind) : ['3正文→甲']
    assert.deepEqual(took(requests), stopped(kind))
    const first = (await failure(context.page).innerText()).replace(/\s+/gu, ' ')
    await press(context.page, CONTINUE)
    assert.deepEqual(took(requests), again, '还没好就点继续：只重发没成的那一步')
    assert.deepEqual(await buttonNames(context.page), [CONTINUE])
    if (fix) await fix(context)
    else block.kind = null
    if (restart) await reopen(context)
    await press(context.page, CONTINUE)
    assert.deepEqual(took(requests), [...again, ...chapter(3, '甲').slice(kind === '细纲' ? 1 : 2), ...chapter(4, '甲')])
    await finished(context)
    return { 停下时的提示: first }
  })
}

const newKey = async ({ page, invoke }) => assert.equal((await invoke(page, 'llm:save-model', { ...JIA, apiKey: 'redesign-drive-new-key' })).success, true)

export const I1356_DRAFT_SCENARIOS = {
  'i1356-draft-stream': switched('i1356-draft-stream', { kind: '正文', shape: 'stream' }),
  'i1356-draft-partial': switched('i1356-draft-partial', { kind: '正文', shape: 'stream', partial: PASSAGES[1].slice(0, 40) }),
  'i1356-outline-stream': switched('i1356-outline-stream', { kind: '细纲', shape: 'stream' }),
  'i1356-draft-400': switched('i1356-draft-400', { kind: '正文', shape: '400' }),
  'i1356-outline-400': switched('i1356-outline-400', { kind: '细纲', shape: '400' }),
  'i1356-draft-503': switched('i1356-draft-503', { kind: '正文', shape: '503' }),
  'i1356-draft-401': switched('i1356-draft-401', { kind: '正文', shape: '401' }),
  'i1356-draft-review': switched('i1356-draft-review', { kind: '正文', shape: 'stream' }, { mode: 'draft_review' }),
  'i1356-draft-restart': switched('i1356-draft-restart', { kind: '正文', shape: 'stream' }, { restart: true }),
  'i1356-draft-400-continue': continued('正文', '400'),
  'i1356-outline-400-continue': continued('细纲', '400'),
  'i1356-draft-503-continue': continued('正文', '503'),
  'i1356-draft-503-restart-continue': continued('正文', '503', { restart: true }),
  'i1356-draft-401-continue': continued('正文', '401', { fix: newKey }),
  'i1356-draft-401-restart-continue': continued('正文', '401', { fix: newKey, restart: true }),
  'i1356-outline-401-continue': continued('细纲', '401', { fix: newKey }),
  'i1356-draft-model-deleted': scenario({ kind: '正文', shape: 'stream' }, async (context, requests) => {
    took(requests)
    await deleteJia(context.page)
    await runSheet.openFromPalette(context.page)
    assert.deepEqual(await buttonNames(context.page), [SWITCH])
    await press(context.page, SWITCH)
    assert.deepEqual(took(requests), [...chapter(3, '乙'), ...chapter(4, '乙')])
    await finished(context)
  }),
  'i1356-draft-limit': scenario({ kind: '正文', shape: '503' }, async (context, requests) => {
    const { page, shoot } = context
    let sent = took(requests).length
    while (sent < MAX_REQUESTS) {
      await press(page, CONTINUE)
      const more = took(requests)
      assert.deepEqual(more, ['3正文→甲'])
      sent += more.length
    }
    await press(page, CONTINUE)
    assert.ok((await failure(page).innerText()).includes(LIMIT))
    await shoot('i1356-draft-limit-told')
    await assign(page, 'drafting', YI.id)
    await runSheet.openFromPalette(page)
    await press(page, SWITCH)
    assert.ok((await failure(page).innerText()).includes(LIMIT))
    assert.deepEqual(took(requests), [], '额度用完后不再发请求')
    assert.deepEqual(await batches(context), [{ next: 3, saved: [] }])
    await recovery(page).getByRole('button', { name: '不再恢复' }).click()
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /不再恢复/u }))
    if (await confirm.count()) await confirm.getByRole('button', { name: /不再恢复/u }).click()
    await recovery(page).waitFor({ state: 'detached' })
    requests.block.kind = null
    await untilRunEnds(page, () => startBatch(page, 'auto_finalize'))
    assert.deepEqual(took(requests), [...chapter(3, '甲'), ...chapter(4, '甲')])
  }),
  'i1356-draft-languages': scenario({ kind: '正文', shape: 'stream' }, async ({ page, shoot }) => {
    const said = {}
    for (const [locale, label] of [['en-US', 'Continue this batch'], ['ja-JP', 'この一括執筆を続行']]) {
      await switchInterface(page, locale)
      await actions(page).getByRole('button', { name: label, exact: true }).click()
      const alert = recovery(page).getByRole('alert')
      await alert.waitFor({ state: 'visible' })
      said[locale] = await alert.innerText()
      await shoot(`i1356-draft-${locale.slice(0, 2)}`)
    }
    assert.deepEqual(said, { 'en-US': 'The model service blocked this content. Change the model for Drafting, then continue.',
      'ja-JP': 'モデルサービスが内容をブロックしました。「執筆」のモデルを変えてから続行してください。' })
  }),
}
