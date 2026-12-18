import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { readDb } from './f537-scenarios.mjs'
import { lastSentence } from './fake-model.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const GOALS = [
  { text: '林岚在灯塔里找到新的线索', quote: '守塔人的屋子在灯塔背风的一侧' },
  { text: '林岚问出守塔人见过父亲', quote: '你父亲也问过钟的事' },
]
const CONTINUITY = { category: '连续性', severity: 'warning', description: '核对钟声提前一刻与潮位的关系。', quote: '他给林岚倒了一杯很淡的茶' }
const WORDING = { category: '措辞', severity: 'warning', description: '“很淡的茶”可以换个说法。', quote: '他给林岚倒了一杯很淡的茶' }

export const seed = context => seedStageSample(context, { beforeReload: async ({ page, invoke, path, session }) => {
  const saved = await invoke(page, 'db:blueprint-upsert', { chapterNumber: 4, title: stageChapterTitle(4), role: '发展',
    purpose: '推进灯塔与沉船的线索', keyEvents: GOALS.map(goal => goal.text).join('\n'), characters: [] }, path, session)
  assert.equal(saved.success, true, saved.failure?.code)
} })

export const idle = page => stage.root(page).locator('.stage-capsule:not([data-tone="ok"], [data-kind="gap"])').waitFor({ state: 'detached', timeout: 90_000 })

export function replyReview(fake, { unmet = GOALS.length, items = [CONTINUITY, WORDING] } = {}) {
  const review = JSON.stringify({ summary: '本章目标还没落地。', items, goalReviews: GOALS.map(({ text, quote }, index) => ({
    id: `ch4:keyEvents:${index + 1}`, status: index < unmet ? 'unmet' : 'completed', description: index < unmet ? '正文还没写到这件事。' : '正文写到了。', evidence: [{ quote }] })) })
  fake.replyReview(prompt => prompt.includes('goalReviews') && !prompt.includes('【已确认纳入本次修稿的审稿项】') ? review : null)
}

export function replyFollowUp(fake, verdictOf, problems = []) {
  const replies = []
  fake.replyFollowUp((_prompt, asked) => {
    const quote = lastSentence(asked.now.find(text => text && text !== '（已删除）') ?? '')
    replies.push(asked.notes.length)
    return JSON.stringify({
      previous: asked.notes.map(note => {
        const status = verdictOf(JSON.stringify(note))
        return { id: note.id, status, quote: status === 'unsure' ? '' : quote, removed: false, description: status === 'open' ? '改后还是没交代。' : '改后的句子交代清楚了。' }
      }),
      checks: asked.now.map((_, index) => ({ change: index + 1, facts: '改了措辞', against: '前后文', ok: problems.length === 0 })),
      items: problems.map(problem => ({ change: 1, quote, ...problem })), summary: '已核对。' })
  })
  return replies
}

export async function selectEveryNote(sheet) {
  const notes = sheet.getByRole('checkbox')
  await notes.first().waitFor({ state: 'visible', timeout: 30_000 })
  for (const note of await notes.all()) await note.setChecked(true)
}

export async function reviewAndRevise(page, { untick } = {}) {
  await chapterView.open(page, 4)
  await chapterView.review(page)
  await idle(page)
  const sheet = chapterView.reviewSheet(page)
  await selectEveryNote(sheet)
  if (untick) await sheet.getByRole('checkbox', { name: untick }).setChecked(false)
  await chapterView.reviseButton(page).click()
  await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
  await idle(page)
}

export async function mergeAll(page) {
  await chapterView.merge(page).getByRole('button', { name: '全部用修稿' }).click()
  await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
}

const MIXED = note => note.includes(GOALS[0].text) ? 'fixed' : note.includes(GOALS[1].text) ? 'open' : 'unsure'
const NEW_PROBLEM = { category: '连续性', severity: 'warning', description: '改成空站台，与前文的人群对不上。' }

async function readResult(page) {
  const sheet = chapterView.followUpSheet(page)
  await sheet.waitFor({ state: 'visible', timeout: 90_000 })
  await idle(page)
  return {
    summary: await sheet.locator('.stage-ch-sheet-summary').innerText(),
    stats: (await sheet.getByLabel('审稿统计').innerText()).split(/\s+/u),
    verdicts: await sheet.locator('.stage-ch-verdict').allTextContents(),
    sections: (await sheet.locator('.stage-ch-followup-head, details > summary').allInnerTexts()).filter(head => /^(上次|这次|另有)/u.test(head)),
    hint: await chapterView.hint(page).innerText(),
    primary: await chapterView.primary(page).innerText(),
    finalizeEnabled: await chapterView.view(page).getByRole('button', { name: '定稿', exact: true }).isEnabled(),
    reviewAgain: await page.getByText('整章重审', { exact: true }).count(),
  }
}

const followUpReports = context => readDb(context, db => db.prepare(`SELECT COUNT(*) FROM reviews r JOIN contents c ON c.id=r.content_id
  WHERE json_valid(c.body) AND json_extract(c.body,'$.followUp.cycleId') IS NOT NULL`).pluck().get())

const MIXED_EXPECTED = {
  summary: '上次勾选 3 条：已改好 1，没改好 1，说不准 1',
  stats: ['严重', '1', '建议', '2', '待核实', '1'],
  verdicts: ['没改好', '说不准', '已改好'],
  sections: ['上次勾选的意见', '这次修改带来的问题', '上次没勾选的 1 条'],
  hint: '还有 1 条严重问题没解决',
  primary: '按勾选修稿',
  finalizeEnabled: true,
  reviewAgain: 1,
}

export const FOLLOWUP_SCENARIOS = {
  'followup-result': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    replyReview(fake)
    const replies = replyFollowUp(fake, MIXED, [NEW_PROBLEM])
    await reviewAndRevise(page, { untick: /措辞/u })
    fake.gate.hold()
    await mergeAll(page)
    await chapterView.hint(page).filter({ hasText: '正在复查这次改动…' }).waitFor({ state: 'visible', timeout: 60_000 })
    const running = { hint: await chapterView.hint(page).innerText(),
      finalizeEnabled: await chapterView.view(page).getByRole('button', { name: '定稿', exact: true }).isEnabled(),
      reviewAgain: await chapterView.view(page).getByRole('button', { name: '整章重审', exact: true }).count(),
      cancel: await chapterView.view(page).getByRole('button', { name: '取消复查', exact: true }).isEnabled() }
    await shoot('followup-running')
    fake.gate.release()
    const result = await readResult(page)
    await shoot('followup-result-top')
    const sheet = chapterView.followUpSheet(page)
    await sheet.locator('details > summary').filter({ hasText: '上次没勾选的 1 条' }).click()
    await sheet.getByText('没改动的段落这次没有重审。').scrollIntoViewIfNeeded()
    await shoot('followup-result-bottom')
    const measured = { running, result, asked: replies, saved: followUpReports(context) }
    assert.deepEqual(measured, { running: { hint: '正在复查这次改动…', finalizeEnabled: true, reviewAgain: 0, cancel: true }, result: MIXED_EXPECTED, asked: [3], saved: 1 }, JSON.stringify(measured))
    return measured
  } },

  'followup-narrow': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    await page.setViewportSize({ width: 1024, height: 768 })
    replyReview(fake)
    replyFollowUp(fake, MIXED, [NEW_PROBLEM])
    await reviewAndRevise(page, { untick: /措辞/u })
    await mergeAll(page)
    const result = await readResult(page)
    const row = await chapterView.hint(page).evaluate(hint => ({ oneLine: hint.getBoundingClientRect().height < 24,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }))
    await shoot('followup-narrow')
    const measured = { result, row }
    assert.deepEqual(measured, { result: MIXED_EXPECTED, row: { oneLine: true, overflow: false } }, JSON.stringify(measured))
    return measured
  } },

  'followup-all-fixed': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    replyReview(fake, { items: [CONTINUITY] })
    await reviewAndRevise(page)
    await mergeAll(page)
    const result = await readResult(page)
    await shoot('followup-all-fixed')
    assert.deepEqual(result, { summary: '上次勾选 3 条：已改好 3，没改好 0，说不准 0', stats: ['严重', '0', '建议', '0', '待核实', '0'],
      verdicts: ['已改好', '已改好', '已改好'], sections: ['上次勾选的意见', '另有 2 条已改好'], hint: '没有未解决的严重问题，可以定稿',
      primary: '定稿', finalizeEnabled: true, reviewAgain: 1 }, JSON.stringify(result))
    return result
  } },

  'followup-failed': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    replyReview(fake, { items: [CONTINUITY] })
    fake.replyFollowUp(() => '{"previous": 没写完')
    await reviewAndRevise(page)
    await mergeAll(page)
    await chapterView.hint(page).filter({ hasText: '复查没跑成，不影响定稿。' }).waitFor({ state: 'visible', timeout: 90_000 })
    await idle(page)
    if (!await chapterView.reviewSheet(page).isVisible()) await chapterView.more(page, '审稿报告')
    const notice = chapterView.reviewSheet(page).locator('.pi-notice')
    await notice.waitFor({ state: 'visible' })
    const measured = { hint: await chapterView.hint(page).innerText(), title: await notice.locator('.pi-notice-title').innerText(),
      reason: await notice.locator('.pi-notice-text').innerText(), retry: await notice.getByRole('button', { name: '重新复查' }).count(),
      finalizeEnabled: await chapterView.view(page).getByRole('button', { name: '定稿', exact: true }).isEnabled(), saved: followUpReports(context) }
    await shoot('followup-failed')
    assert.deepEqual(measured, { hint: '复查没跑成，不影响定稿。', title: '复查没跑成，不影响定稿。', reason: 'AI 两次给的审稿结果都不能用，没有保存。请重试。',
      retry: 1, finalizeEnabled: true, saved: 0 }, JSON.stringify(measured))
    return measured
  } },

  'followup-mark-open': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    replyReview(fake)
    replyFollowUp(fake, MIXED, [NEW_PROBLEM])
    await reviewAndRevise(page, { untick: /措辞/u })
    await mergeAll(page)
    await readResult(page)
    const sheet = chapterView.followUpSheet(page)
    await sheet.locator('.stage-ch-issue').filter({ has: page.locator('.stage-ch-verdict[data-verdict="fixed"]') })
      .getByRole('button', { name: '标为没改好' }).click()
    const marked = { summary: await sheet.locator('.stage-ch-sheet-summary').innerText(), stats: (await sheet.getByLabel('审稿统计').innerText()).split(/\s+/u),
      hint: await chapterView.hint(page).innerText() }
    await shoot('followup-marked')
    const merged = await chapterView.prose(page).innerText()
    const review = JSON.stringify({ summary: '', items: [CONTINUITY, WORDING], goalReviews: [] })
    fake.replyReview(prompt => prompt.includes('【已确认纳入本次修稿的审稿项】') ? `${merged.trim()}\n\n她又核对了一遍潮位表。` : prompt.includes('goalReviews') ? review : null)
    await chapterView.reviseChecked(page).click()
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    const snapshot = readDb(context, db => JSON.parse(db.prepare(`SELECT c.body FROM reviews r JOIN contents c ON c.id=r.content_id
      WHERE json_extract(c.body,'$.kind')='human-confirmed-review' ORDER BY r.id DESC LIMIT 1`).pluck().get()))
    const marks = snapshot.items.filter(item => item.follows).map(item => [item.verdict, item.severity, item.decision]).sort()
    const measured = { marked, marks }
    assert.deepEqual(measured, {
      marked: { summary: '上次勾选 3 条：已改好 0，没改好 2，说不准 1', stats: ['严重', '2', '建议', '2', '待核实', '1'], hint: '还有 2 条严重问题没解决' },
      marks: [['open', 'error', 'apply'], ['unsure', 'unknown', 'ignore'], ['open', 'error', 'apply'], ['skipped', 'warning', 'ignore']].sort(),
    }, JSON.stringify(measured))
    return measured
  } },

  'followup-hand-edit': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    replyReview(fake, { items: [CONTINUITY] })
    await reviewAndRevise(page)
    fake.gate.hold()
    await mergeAll(page)
    await chapterView.hint(page).filter({ hasText: '正在复查这次改动…' }).waitFor({ state: 'visible', timeout: 60_000 })
    const during = await chapterView.prose(page).getAttribute('contenteditable')
    await chapterView.prose(page).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText('她听见钟声。')
    const typedDuring = (await chapterView.prose(page).innerText()).includes('她听见钟声。')
    await shoot('followup-hand-edit-running')
    fake.gate.release()
    await chapterView.followUpSheet(page).waitFor({ state: 'visible', timeout: 90_000 })
    await idle(page)
    const after = await chapterView.prose(page).getAttribute('contenteditable')
    const measured = { during, typedDuring, after, saved: followUpReports(context), hint: await chapterView.hint(page).innerText() }
    await shoot('followup-hand-edit')
    assert.deepEqual(measured, { during: 'false', typedDuring: false, after: 'true', saved: 1, hint: '没有未解决的严重问题，可以定稿' }, JSON.stringify(measured))
    return measured
  } },
}

const translated = (locale, { open, spine, title, summary, hint, revise }) => ({ model: true, setup: seed, run: async context => {
  const { page, invoke, reload, fake, shoot } = context
  replyReview(fake)
  replyFollowUp(fake, MIXED, [NEW_PROBLEM])
  await reviewAndRevise(page, { untick: /措辞/u })
  await mergeAll(page)
  await readResult(page)
  assert.equal((await invoke(page, 'config:set', { locale })).success, true)
  await reload()
  await open(page, STAGE_SAMPLE.name)
  await page.getByRole('navigation', { name: spine }).getByRole('button', { name: /^4\D/u }).click()
  const sheet = page.getByRole('complementary', { name: title })
  await sheet.waitFor({ state: 'visible', timeout: 30_000 })
  const measured = { summary: await sheet.locator('.stage-ch-sheet-summary').innerText(), hint: await chapterView.hint(page).innerText(),
    primary: await chapterView.primary(page).innerText() }
  await shoot(`followup-${locale.slice(0, 2)}`)
  assert.deepEqual(measured, { summary, hint, primary: revise }, JSON.stringify(measured))
  return measured
} })

Object.assign(FOLLOWUP_SCENARIOS, {
  'followup-en': translated('en-US', { open: stage.openFromLibraryEn, spine: 'Writing flow', title: 'Follow-up review',
    summary: 'Of 3 selected last time: 1 fixed, 1 not fixed, 1 unclear', hint: '1 critical issue is still open', revise: 'Revise checked notes' }),
  'followup-ja': translated('ja-JP', { open: stage.openFromLibraryJa, spine: '執筆工程', title: '再確認の結果',
    summary: '前回選んだ3件：直った1、直っていない1、判断できない1', hint: '未解決の重大な問題が1件あります', revise: '選んだ指摘で改稿' }),
})
