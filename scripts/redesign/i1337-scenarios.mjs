import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const ORIGINAL = STAGE_SAMPLE.drafts[3].text
const PARAGRAPHS = ORIGINAL.split('\n\n')
const ADDED = PARAGRAPHS.toSpliced(2, 0, '潮位表的封皮内侧写着一行小字，日期正是沉船的那一夜。').join('\n\n')
const REMOVED = PARAGRAPHS.toSpliced(2, 1).join('\n\n')

async function reviseAndMerge({ page, fake, shoot }, revision, choice, shot) {
  fake.replyReview(prompt => prompt.includes('以具体、克制的修改') ? revision : null)
  await chapterView.more(page, '直接修稿…')
  await page.getByRole('dialog', { name: '直接修稿' }).getByRole('button', { name: '开始修稿', exact: true }).click()
  await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
  await stage.root(page).locator('.stage-capsule:not([data-tone="ok"], [data-kind="gap"])').waitFor({ state: 'detached', timeout: 90_000 })
  await chapterView.merge(page).getByRole('button', { name: choice }).click()
  await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
  await chapterView.merge(page).waitFor({ state: 'detached', timeout: 30_000 })
  await shoot(shot)
}

export const I1337_SCENARIOS = {
  'i1337-merge-blank-lines': { model: true, setup: async context => { await trackOpenedSession(context.app); await seedStageSample(context) }, run: async context => {
    const saved = async () => (await chapterView.savedDraft(context, await uiSession(context.app), 3)).content
    await chapterView.open(context.page, 3)
    await reviseAndMerge(context, ADDED, '全部用原稿', 'i1337-keep-original')
    const kept = await saved()
    await reviseAndMerge(context, REMOVED, '全部用修稿', 'i1337-use-revision')
    const revised = await saved()
    assert.deepEqual({ kept, revised }, { kept: ORIGINAL, revised: REMOVED }, '存下的正文段落之间只有一个空行')
    return { paragraphs: [kept, revised].map(content => content.split('\n\n').length) }
  } },
}
