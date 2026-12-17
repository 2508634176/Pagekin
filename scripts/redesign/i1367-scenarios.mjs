import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { finalizeChapter, openChapter, openCharacterState, stateFields } from './f491-scenarios.mjs'
import { switchInterface } from './err914-scenarios.mjs'
import { FIXTURE_PROSE } from './fake-model.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { appendSentence, finalizeReopened, reopen } from './reopen-scenarios.mjs'
import { firstLine, seedStageSample } from './scenarios.mjs'

const REVISIONS = ['她把灯室的门重新掩上。', '她数着台阶走回塔底。']
const PLACES = [
  { marker: '守塔人站在塔下朝她招手', location: '旧港石阶' },
  { marker: REVISIONS[1], location: '塔底' },
  { marker: REVISIONS[0], location: '灯室门外' },
  { marker: '灯室的门没有锁', location: '灯塔顶层灯室' },
  { marker: '守塔人的屋子在灯塔背风的一侧', location: '守塔人的屋子' },
]

function reply(prompt) {
  const id = /"characterId": "([^"]+)",\s*"name": "林岚"/u.exec(prompt)?.[1]
  const place = PLACES.find(item => prompt.includes(item.marker))
  if (!id || !place) return '{"updates":[],"relations":[]}'
  return JSON.stringify({ updates: [{ characterId: id, currentState: { location: place.location }, evidence: { text: place.marker } }], relations: [] })
}

function storedDrafts(projectPath) {
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try {
    return db.prepare('SELECT version,status FROM drafts_all WHERE chapter_number=3 ORDER BY version').all().map(row => `v${row.version}:${row.status}`)
  } finally { db.close() }
}

const chapterLine = async page => (await stage.root(page).locator('.cast-profile-sub').allInnerTexts()).filter(line => line.includes('更新了当前状态'))
const stateStep = async page => (await chapterView.postProcessSteps(page)).find(step => step.label === '角色状态更新')

const updatedBy = chapter => `第 ${chapter} 章更新了当前状态`
const NO_RECORD = '第 4 章还没定稿，定稿后更新。'

async function look(context, label, loaded) {
  await openCharacterState(context.page)
  await stage.root(context.page).getByText(loaded, { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  const [location] = await stateFields(context.page)
  await context.shoot(`i1367-${label}`)
  return { chapterLine: await chapterLine(context.page), location, drafts: storedDrafts(context.samplePath) }
}

async function finalizeThreeVersions(page) {
  await finalizeChapter(page, 3)
  for (const sentence of REVISIONS) {
    await reopen(page, 3)
    await appendSentence(page, sentence)
    await finalizeReopened(page, 3)
  }
}

async function moveToTrash(page, chapterNumber = 3) {
  await openChapter(page, chapterNumber)
  await chapterView.more(page, '删除正文…')
  const confirm = page.getByRole('dialog', { name: '删除正文' })
  await confirm.getByRole('button', { name: '删除', exact: true }).click()
  await confirm.waitFor({ state: 'hidden' })
  await page.getByText(/^已把「.+」移到回收站/u).first().waitFor({ state: 'visible', timeout: 30_000 })
}

const trashDialog = page => page.getByRole('dialog', { name: /^回收站（\d+）$/u })

async function openTrash(page) {
  await openChapter(page, 4)
  await page.getByRole('button', { name: /^回收站（1）$/u }).click()
  await trashDialog(page).waitFor({ state: 'visible' })
}

async function purge(page) {
  await openTrash(page)
  await trashDialog(page).getByRole('button', { name: '彻底删除…' }).click()
  await page.getByRole('button', { name: '彻底删除', exact: true }).click()
  await trashDialog(page).getByText('回收站是空的').waitFor({ state: 'visible', timeout: 30_000 })
  await trashDialog(page).getByRole('button', { name: '关闭' }).click()
}

async function rewrite(page) {
  await openChapter(page, 3)
  await chapterView.view(page).getByRole('button', { name: '写作此章', exact: true }).click()
  await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 90_000 })
  await stage.root(page).locator('.stage-capsule:not([data-tone="ok"], [data-kind="gap"])').waitFor({ state: 'detached', timeout: 90_000 })
  await finalizeChapter(page, 3)
}

export const I1367_SCENARIOS = {
  'i1367-purged-rewrite': { model: true, setup: seedStageSample, run: async context => {
    const { page, fake } = context
    fake.replyCharacterState(reply)
    await finalizeThreeVersions(page)
    const before = await look(context, '1-before', updatedBy(3))
    assert.deepEqual([before.location.value, before.chapterLine], ['塔底', [updatedBy(3)]])
    await moveToTrash(page)
    const trashed = await look(context, '2-trashed', NO_RECORD)
    await purge(page)
    const purged = await look(context, '3-purged', NO_RECORD)
    await rewrite(page)
    const steps = await chapterView.postProcessSteps(page)
    const prompt = fake.chats.filter(chat => chat.kind === 'character-state').at(-1).messages.at(-1).content
    await context.shoot('i1367-4-rewritten')
    const after = await look(context, '5-after', updatedBy(3))
    const seen = { before, trashed, purged, steps, after }
    console.log(`[i1367] ${JSON.stringify(seen)}`)
    assert.deepEqual(after.drafts, ['v1:finalized'], '稿号从 1 重新开始')
    assert.ok(steps.length > 1 && steps.every(step => step.state === 'success'), `重写后的定稿各步都成功：${JSON.stringify(steps)}`)
    assert.match(prompt, /【本章替换了旧定稿：逐项重新给出】[\s\S]*林岚（characterId：[^）]+）：location/u, '旧稿整理出的栏要求按新正文重新给出')
    assert.deepEqual([after.location.value, after.chapterLine], ['旧港石阶', [updatedBy(3)]])
    assert.deepEqual([trashed.chapterLine, purged.chapterLine], [[], []], '删掉那一章后不再写它更新过')
    return seen
  } },

  'i1367-trashed-rewrite': { model: true, setup: seedStageSample, run: async context => {
    const { page, fake } = context
    fake.replyCharacterState(reply)
    await finalizeThreeVersions(page)
    await moveToTrash(page)
    await rewrite(page)
    const step = await stateStep(page)
    const rewritten = await look(context, 'trash-1-rewritten', updatedBy(3))
    await openTrash(page)
    const restoreButton = trashDialog(page).getByRole('button', { name: '恢复' })
    const toasts = page.locator('#ai-novel-ink-toasts')
    await restoreButton.click()
    const changed = toasts.getByText(/这一章刚变过/u), done = toasts.getByText(/放回成了旧版本/u)
    await changed.or(done).first().waitFor({ state: 'visible', timeout: 30_000 })
    const askedAgain = await changed.count() > 0
    if (askedAgain) {
      await trashDialog(page).getByText('恢复后作为旧版本放回').waitFor({ state: 'visible' })
      await restoreButton.click()
    }
    await done.waitFor({ state: 'visible', timeout: 30_000 })
    await trashDialog(page).getByText('回收站是空的').waitFor({ state: 'visible', timeout: 30_000 })
    await trashDialog(page).getByRole('button', { name: '关闭' }).click()
    const restored = await look(context, 'trash-2-restored', updatedBy(3))
    const seen = { step, rewritten, askedAgain, restored }
    console.log(`[i1367] ${JSON.stringify(seen)}`)
    assert.equal(step.state, 'success')
    assert.deepEqual(rewritten.drafts, ['v1:deleted', 'v2:deleted', 'v3:deleted', 'v4:finalized'], '只进回收站时稿号接着往下算')
    assert.deepEqual(restored.drafts, ['v1:superseded', 'v2:superseded', 'v3:superseded', 'v4:finalized'], '恢复的旧稿是旧版本')
    assert.deepEqual([rewritten.location.value, restored.location.value], ['旧港石阶', '旧港石阶'], '恢复旧稿不盖掉新稿的状态')
    return seen
  } },

  'i1367-updated-chapter': { model: true, setup: seedStageSample, run: async context => {
    const { page, fake } = context
    fake.replyCharacterState(reply)
    await finalizeChapter(page, 3)
    await finalizeChapter(page, 4)
    const both = await look(context, 'line-1-both', updatedBy(4))
    await moveToTrash(page, 4)
    const earlier = await look(context, 'line-2-earlier', updatedBy(3))
    const lines = {}
    for (const locale of ['en-US', 'ja-JP']) {
      await switchInterface(page, locale)
      await page.getByRole('tab', { name: { 'en-US': 'Cast', 'ja-JP': '登場人物' }[locale] }).first().click()
      await stage.root(page).locator('.cast-profile-sub').first().waitFor({ state: 'visible' })
      await context.shoot(`i1367-line-3-${locale}`)
      lines[locale] = await stage.root(page).locator('.cast-profile-sub').allInnerTexts()
    }
    const seen = { both: both.chapterLine, earlier: earlier.chapterLine, lines }
    console.log(`[i1367] ${JSON.stringify(seen)}`)
    assert.deepEqual(seen, { both: [updatedBy(4)], earlier: [updatedBy(3)], lines: {
      'en-US': ['Current state updated in chapter 3'], 'ja-JP': ['第3章で現在の状態を更新しました。'] } })
    return seen
  } },
}
