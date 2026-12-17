import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { finalizeChapter } from './f491-scenarios.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { afterIpc, seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE } from './stage-sample.mjs'

const DEATH = '守塔人倒在灯室的钟绳旁，已经没了呼吸。'
const CHAPTER3 = `${STAGE_SAMPLE.drafts[3].text}\n\n她折回去推开灯室的门。${DEATH}`
const NOTICE = '守塔人第 3 章已死，这一章仍安排其出场。'
const HEADING = '【定稿后的人物状态】'

const withKeeperDyingInChapter3 = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  const done = async (channel, ...args) => {
    const result = await invoke(page, channel, ...args, path, session)
    assert.equal(result.success, true, `${channel}：${JSON.stringify(result.failure)}`)
    return result
  }
  const roster = await invoke(page, 'db:character-roster-read', path, session)
  await done('db:character-roster-commit', { operationId: randomUUID(), expectedRevision: roster.revision, expectedIdentityRevision: roster.identityRevision,
    schemaVersion: 1, intent: 'manual_edit', entries: [...roster.entries, { characterId: `draft:${randomUUID()}`, name: '守塔人', role: 'supporting', gender: '', age: '', appearance: '',
      personality: '', background: '', abilities: '', motivation: '', relationships: [], arc: '', notes: '' }] })
  for (const chapterNumber of [3, 4]) {
    for (const draft of await invoke(page, 'db:draft-list', chapterNumber, path, session)) await done('db:draft-delete', draft.id)
  }
  const draft = await done('db:draft-create', { chapterNumber: 3, version: 1, source: 'write', content: CHAPTER3, wordCount: countUnits(CHAPTER3) })
  await done('db:draft-update-status', draft.id, 'reviewed', undefined)
  for (let chapterNumber = 4; chapterNumber <= STAGE_SAMPLE.titles.length; chapterNumber += 1) await done('db:blueprint-delete', chapterNumber)
} })

const keeperState = physicalState => prompt => {
  const id = /"characterId": "([^"]+)",\s*"name": "守塔人"/u.exec(prompt)?.[1]
  if (!id || !prompt.includes(DEATH)) return '{"updates":[]}'
  return JSON.stringify({ updates: [{ characterId: id, currentState: { physicalState, keyItems: '灯室钥匙留在身上' }, evidence: { text: DEATH } }] })
}
const keeperDies = keeperState('已死，倒在灯室的钟绳旁')
const UNREAD = '人物状态没读到，这次没查完。'

async function failStateReads(app) {
  const wrapped = await app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    if (!(handlers instanceof Map) || !handlers.has('db:character-continuity-preflight-nodes')) return false
    handlers.set('db:character-continuity-preflight-nodes', () => { throw new Error('DRIVE_STATES_UNREADABLE') })
    handlers.set('db:continuity-list-before', () => [{
      draftId: 3, chapterNumber: 3, chapterTitle: '灯室', chapterNotes: '守塔人死在灯室。',
      source: { draftId: 3, finalizationId: 'drive-fixture', chapterNumber: 3, contentHash: 'a'.repeat(64) },
      sourceStatus: 'current',
      facts: [{ category: 'character-state', entities: ['守塔人'], statement: '守塔人已经死亡。', sourceChapter: 3, evidence: '守塔人倒在灯室的钟绳旁，已经没了呼吸。' }],
    }])
    return true
  })
  assert.ok(wrapped, '能在主进程里让人物状态读取失败')
}

const card = page => page.getByRole('region', { name: '第 4 章蓝图' })
const save = page => page.getByRole('button', { name: '保存此章', exact: true }).click()

async function closeRuns(page) {
  if (await runSheet.sheet(page).isVisible()) await page.keyboard.press('Escape')
  await runSheet.sheet(page).waitFor({ state: 'hidden' })
}

export const I1346_SCENARIOS = {
  'i1346-finalized-states': { model: true, setup: withKeeperDyingInChapter3, run: async context => {
    const { app, page, fake, shoot } = context
    fake.replyCharacterState(keeperDies)
    fake.replyDirectoryBlueprints()
    await finalizeChapter(page, 3)
    await closeRuns(page)

    await blueprint.open(page)
    await blueprint.generateRange(page, 4, 5)
    await runSheet.waitForRunDone(page)
    const prompt = fake.chats.find(chat => chat.kind === 'directory-blueprints').messages.at(-1).content
    const section = prompt.slice(prompt.indexOf(HEADING))
    assert.ok(prompt.includes(HEADING), '蓝图请求带上了定稿后的人物状态')
    assert.ok(section.includes('- 守塔人：身体状态（第3章定稿）：已死，倒在灯室的钟绳旁；关键物品（第3章定稿）：灯室钥匙留在身上'), section)
    await closeRuns(page)

    await blueprint.planItem(page, 4).click()
    await card(page).waitFor({ state: 'visible' })
    await card(page).getByRole('textbox', { name: '出场人物' }).fill('守塔人')
    await page.keyboard.press('Enter')
    await save(page)
    await page.getByText(NOTICE).waitFor({ state: 'visible' })
    assert.equal(await page.getByText(NOTICE).count(), 1, '保存后只提醒一条')
    await page.getByText(NOTICE).scrollIntoViewIfNeeded()
    await shoot('i1346-after-save')

    const sent = fake.chats.length
    await blueprint.writeNext(page)
    await blueprint.preflight(page).waitFor({ state: 'visible' })
    assert.equal(await blueprint.preflight(page).getByText(NOTICE).count(), 1, '写章前只提醒一条')
    assert.equal(fake.chats.length, sent, '有提醒时不开始写')
    await shoot('i1346-before-write')
    await blueprint.preflight(page).getByRole('button', { name: '这是有意安排' }).click()
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page)
    assert.ok(fake.chats.length > sent, '确认有意安排后开始写')

    await closeRuns(page)
    await blueprint.open(page)
    await blueprint.planItem(page, 4).click()
    await card(page).waitFor({ state: 'visible' })
    await afterIpc(app, page, 'db:continuity-list-before', () => save(page))
    assert.equal(await page.getByText(NOTICE).count(), 0, '确认有意安排后再保存不再提醒')
    await shoot('i1346-after-confirm')
    return { section }
  } },

  'i1346-cause-of-death': { model: true, setup: withKeeperDyingInChapter3, run: async context => {
    const { page, fake, shoot } = context
    fake.replyCharacterState(keeperState('左肋中刀，失血身亡'))
    fake.replyDirectoryBlueprints()
    await finalizeChapter(page, 3)
    await closeRuns(page)

    await blueprint.open(page)
    await blueprint.generateRange(page, 4, 5)
    await runSheet.waitForRunDone(page)
    const prompt = fake.chats.find(chat => chat.kind === 'directory-blueprints').messages.at(-1).content
    assert.ok(prompt.includes(HEADING), '蓝图请求带上了定稿后的人物状态')
    const section = prompt.slice(prompt.indexOf(HEADING))
    assert.ok(section.includes('- 守塔人：身体状态（第3章定稿）：左肋中刀，失血身亡'), section)
    await closeRuns(page)

    await blueprint.planItem(page, 4).click()
    await card(page).waitFor({ state: 'visible' })
    await card(page).getByRole('textbox', { name: '出场人物' }).fill('守塔人')
    await page.keyboard.press('Enter')
    await save(page)
    await page.getByText(NOTICE).waitFor({ state: 'visible' })
    await page.getByText(NOTICE).scrollIntoViewIfNeeded()
    await shoot('cause-after-save')

    await blueprint.writeNext(page)
    await blueprint.preflight(page).getByText(NOTICE).waitFor({ state: 'visible' })
    await shoot('cause-before-write')
    await blueprint.preflight(page).getByRole('button', { name: '仅本次忽略' }).click()
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page)
    await closeRuns(page)

    await chapterView.open(page, 4)
    await chapterView.review(page)
    const sheet = chapterView.reviewSheet(page)
    await sheet.getByText(NOTICE).first().waitFor({ state: 'visible', timeout: 60_000 })
    await sheet.getByText(NOTICE).last().scrollIntoViewIfNeeded()
    await shoot('cause-review')
    return { section, review: await sheet.innerText() }
  } },

  'i1346-states-unread': { model: true, setup: withKeeperDyingInChapter3, run: async context => {
    const { app, page, fake, shoot } = context
    fake.replyCharacterState(keeperDies)
    fake.replyDirectoryBlueprints()
    await finalizeChapter(page, 3)
    await closeRuns(page)
    await blueprint.open(page)
    await blueprint.generateRange(page, 4, 4)
    await runSheet.waitForRunDone(page)
    await closeRuns(page)
    await blueprint.planItem(page, 4).click()
    await card(page).waitFor({ state: 'visible' })
    await card(page).getByRole('textbox', { name: '出场人物' }).fill('守塔人')
    await page.keyboard.press('Enter')
    await save(page)
    await page.getByText(NOTICE).waitFor({ state: 'visible' })

    await failStateReads(app)
    const sent = fake.chats.length
    await blueprint.writeNext(page)
    const preflight = blueprint.preflight(page)
    await preflight.getByText(UNREAD).waitFor({ state: 'visible' })
    assert.equal(fake.chats.length, sent, '有提醒时不开始写')
    await shoot('states-unread')
    return { preflight: await preflight.innerText() }
  } },
}
