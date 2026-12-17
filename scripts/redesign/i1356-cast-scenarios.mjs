import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { switchInterface } from './err914-scenarios.mjs'
import { actions, assign, batches, buttonNames, CHANGE_FIRST, CONTINUE, PASSAGES, press, recovery, restartToBatch, scenario, SWITCH, YI } from './i1356-scenarios.mjs'
import { uiSession } from './opened-session.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { appendSentence, finalizeReopened, reopen } from './reopen-scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const PLACE = { 3: '灯塔下的石阶', 4: '反锁的档案室' }
const chapterOf = text => text.includes(PASSAGES[0]) ? 3 : text.includes(PASSAGES[1]) ? 4 : null
const heroine = text => /"characterId": "([^"]+)",\s*"name": "林岚"/u.exec(text)?.[1]

function castWithoutHeroine(text) {
  const chapter = chapterOf(text)
  const characterId = heroine(text)
  return JSON.stringify({ updates: !characterId ? [] : [{ characterId, currentState: { location: PLACE[chapter], recentEvents: `第 ${chapter} 章的近况` },
    evidence: { text: `${PASSAGES[chapter - 3].split('。')[0]}。` } }], relations: [] })
}

function cast(text) {
  assert.ok(heroine(text), '角色步骤的提示里没有林岚')
  return castWithoutHeroine(text)
}

const FIRST = ['细纲→甲', '正文→甲', '要点→甲', '角色→甲']
const REST = ['细纲→甲', '正文→甲', '要点→乙', '角色→乙']
const failure = page => runSheet.lastRun(page).locator('.pi-notice[data-tone="danger"]')
const toRetry = page => runSheet.lastRun(page).getByRole('button', { name: '去重试', exact: true })
const castChapters = texts => texts.filter(item => item.kind === '角色').map(item => chapterOf(item.text))

async function stoppedAfterChapter3(context, requests) {
  assert.deepEqual(requests.take(), FIRST)
  assert.deepEqual(castChapters(requests.takeTexts()), [3])
  assert.deepEqual(await batches(context), [{ next: 4, saved: [[3, true]] }])
  assert.equal(await toRetry(context.page).count(), 0)
  return failure(context.page).innerText()
}

async function finished(context, requests) {
  assert.deepEqual(requests.take(), ['角色→乙', ...REST])
  const texts = requests.takeTexts()
  assert.deepEqual(castChapters(texts), [3, 4])
  assert.ok(texts.find(item => item.kind === '正文').text.includes('定稿记录·位置（第3章'), '第 4 章的正文请求里有补好的状态')
  assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
}

const blocked = shape => scenario({ kind: '角色', shape, cast }, async (context, requests) => {
  const { page, shoot } = context
  const failed = await stoppedAfterChapter3(context, requests)
  assert.deepEqual(await buttonNames(page), [CONTINUE])
  await actions(page).getByRole('button', { name: CONTINUE, exact: true }).click()
  await recovery(page).getByRole('alert').filter({ hasText: CHANGE_FIRST }).waitFor({ state: 'visible' })
  assert.deepEqual(requests.take(), [], '模型没换，点继续不发请求')
  await shoot(`i1356-cast-${shape}-same-model`)
  await assign(page, 'finalization', YI.id)
  await runSheet.openFromPalette(page)
  assert.deepEqual(await buttonNames(page), [SWITCH])
  await shoot(`i1356-cast-${shape}-switch`)
  await press(page, SWITCH)
  await finished(context, requests)
  return { 停下时的提示: failed }
})

const BY_AUTHOR = '作者改过的北堤尽头'

async function roster({ app, page, invoke }) {
  const session = await uiSession(app)
  return (await invoke(page, 'db:character-roster-read', session.projectPath, session)).entries
}

const afterAuthorChange = (change, script, reply = cast) => scenario({ kind: '角色', shape: 'stream', cast: reply }, async (context, requests) => {
  const { app, page, invoke } = context
  await stoppedAfterChapter3(context, requests)
  const session = await uiSession(app), current = await invoke(page, 'db:character-roster-read', session.projectPath, session)
  const saved = await invoke(page, 'db:character-roster-commit', { operationId: randomUUID(), expectedRevision: current.revision, expectedIdentityRevision: current.identityRevision,
    schemaVersion: 1, intent: 'manual_edit', entries: change(current.entries) }, session.projectPath, session)
  assert.equal(saved.success, true, JSON.stringify(saved.failure))
  await assign(page, 'finalization', YI.id)
  await runSheet.openFromPalette(page)
  return script(context, requests)
})

const inLanguage = (locale, resume, retry) => {
  const block = { kind: '角色', shape: '503', passage: PASSAGES[0], cast }
  return scenario(block, async (context, requests) => {
    const { page, shoot } = context
    await stoppedAfterChapter3(context, requests)
    await switchInterface(page, locale)
    block.passage = PASSAGES[1]
    await actions(page).getByRole('button', { name: resume, exact: true }).click()
    const button = page.locator('.run-card[data-state="failed"] .run-notice-actions').getByRole('button', { name: retry, exact: true })
    await button.waitFor({ state: 'visible', timeout: 60_000 })
    assert.deepEqual(requests.take(), ['角色→甲', ...FIRST])
    assert.deepEqual(castChapters(requests.takeTexts()), [3, 4])
    await shoot(`i1356-cast-last-${locale.slice(0, 2)}`)
  })
}

export const I1356_CAST_SCENARIOS = {
  'i1356-cast-stream': blocked('stream'),
  'i1356-cast-400': blocked('400'),
  'i1356-cast-503': scenario({ kind: '角色', shape: '503', cast }, async (context, requests) => {
    const { page, shoot } = context
    const failed = await stoppedAfterChapter3(context, requests)
    assert.deepEqual(await buttonNames(page), [CONTINUE])
    await press(page, CONTINUE)
    assert.deepEqual(requests.take(), ['角色→甲'], '只补第 3 章的角色，不写第 4 章')
    assert.deepEqual(castChapters(requests.takeTexts()), [3])
    assert.equal(await failure(page).innerText(), failed, '补不成时的提示和首次一致')
    assert.deepEqual(await batches(context), [{ next: 4, saved: [[3, true]] }])
    await assign(page, 'finalization', YI.id)
    await runSheet.openFromPalette(page)
    assert.deepEqual(await buttonNames(page), [CONTINUE, SWITCH])
    await shoot('i1356-cast-503-again')
    await press(page, SWITCH)
    await finished(context, requests)
    return { 停下时的提示: failed }
  }),
  'i1356-cast-restart': scenario({ kind: '角色', shape: 'stream', cast }, async (context, requests) => {
    await stoppedAfterChapter3(context, requests)
    await assign(context.page, 'finalization', YI.id)
    await restartToBatch(context)
    assert.deepEqual(await buttonNames(context.page), [SWITCH])
    await press(context.page, SWITCH)
    await finished(context, requests)
  }),
  'i1356-cast-last': scenario({ kind: '角色', shape: 'stream', passage: PASSAGES[1], cast }, async (context, requests) => {
    const { page, shoot } = context
    assert.deepEqual(requests.take(), [...FIRST, ...FIRST])
    assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
    assert.equal(await recovery(page).count(), 0)
    await shoot('i1356-cast-last-card')
    assert.equal(await runSheet.lastRun(page).getByText('还没有创作资料').count(), 1, '只有写完的第 3 章还说没有创作资料')
    await toRetry(page).click()
    const post = chapterView.postProcess(page)
    await post.waitFor({ state: 'visible' })
    assert.match(await chapterView.title(page).innerText(), new RegExp(STAGE_SAMPLE.titles[3], 'u'))
    await shoot('i1356-cast-last-chapter')
    await assign(page, 'finalization', YI.id)
    requests.takeTexts()
    await post.getByRole('button', { name: '重试失败步骤' }).click()
    await post.getByRole('button', { name: '重试失败步骤' }).waitFor({ state: 'detached', timeout: 60_000 })
    assert.deepEqual(requests.take(), ['角色→乙'])
    assert.deepEqual(castChapters(requests.takeTexts()), [4])
    await runSheet.openFromPalette(page)
    await runSheet.tab(page, '历史').click()
    const old = runSheet.sheet(page).locator('.run-history-item').filter({ hasText: '批量自动定稿' })
    await old.getByRole('button').first().click()
    assert.equal(await runSheet.sheet(page).getByRole('button', { name: '去重试', exact: true }).count(), 0, '补好之后旧卡不再给「去重试」')
    await shoot('i1356-cast-last-done')
  }),
  'i1356-cast-edited': afterAuthorChange(entries => entries.map(entry => ({ ...entry, currentState: { powerLevel: '', physicalState: '', mentalState: '', keyItems: '', recentEvents: '', updatedAtChapter: 2, ...entry.currentState, location: BY_AUTHOR } })), async (context, requests) => {
    await press(context.page, SWITCH)
    assert.deepEqual(requests.take(), ['角色→乙', ...REST])
    const draft = requests.takeTexts().find(item => item.kind === '正文').text
    assert.ok(draft.includes(BY_AUTHOR) && !draft.includes('定稿记录·位置（第3章'), '第 4 章按作者写的位置写')
    const [heroineEntry] = await roster(context)
    assert.equal(heroineEntry.currentState.location, BY_AUTHOR)
    assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
  }),
  'i1356-cast-removed': afterAuthorChange(() => [{ characterId: `draft:${randomUUID()}`, name: '守塔人', role: 'supporting', gender: '', age: '', appearance: '', personality: '',
    background: '', abilities: '', motivation: '', relationships: [], arc: '', notes: '' }], async (context, requests) => {
    await press(context.page, SWITCH)
    assert.deepEqual(requests.take(), [], '第一次点：角色补不了，也不写第 4 章')
    assert.deepEqual(await batches(context), [{ next: 4, saved: [[3, true]] }])
    const stopped = await failure(context.page).innerText()
    assert.match(stopped, /有角色被删了，这章的角色没更新。请再点「继续此批次」。/u)
    await context.shoot('i1356-cast-removed-first')
    await press(context.page, (await buttonNames(context.page))[0])
    const second = requests.take()
    assert.deepEqual(second.slice(0, REST.length), REST, '第二次点：直接写第 4 章')
    assert.deepEqual(await batches(context), [{ next: null, saved: [[3, true], [4, true]] }])
    await stage.openChapter(context.page, 3)
    const post = chapterView.postProcess(context.page)
    await post.waitFor({ state: 'visible' })
    const left = (await post.innerText()).replace(/\s+/gu, ' ')
    assert.match(left, /3 \/ 4 完成.*角色状态更新 .*有角色被删了/u, '放行之后，第 3 章仍标着角色没更新和原因')
    await context.shoot('i1356-cast-removed-chapter3')
    await reopen(context.page, 3)
    await appendSentence(context.page, '潮声退远了。')
    await finalizeReopened(context.page, 3)
    const again = (await post.innerText()).replace(/\s+/gu, ' ')
    assert.match(again, /6 \/ 6 完成/u, '批次写完后重新打开第 3 章定稿，后处理六步都完成')
    await context.shoot('i1356-cast-removed-refinalized')
    return { 停下时的提示: stopped, 第二次的请求: second, 第3章后处理: left }
  }, castWithoutHeroine),
  'i1356-cast-en': inLanguage('en-US', 'Continue this batch', 'Go to retry'),
  'i1356-cast-ja': inLanguage('ja-JP', 'この一括執筆を続行', '再試行へ'),
}
