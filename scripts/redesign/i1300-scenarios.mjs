import assert from 'node:assert/strict'
import path from 'node:path'

import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { exportOnce, ZH } from './cch-scenarios.mjs'
import { readDb, writeDb } from './f537-scenarios.mjs'
import { idle, replyReview, seed, selectEveryNote } from './followup-scenarios.mjs'
import { untilGateHolds } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const REVIEW = { unmet: 1, items: [{ category: '措辞', severity: 'pass', description: '语言自然。' }] }
const REVISE_EN = /^Revise with \d+ notes?$/u

const reviewRoot = database => database.prepare(`SELECT root.root_action_id AS id, json_extract(root.action_json,'$.status') AS status,
    root.blocked_code AS blockedCode, (SELECT COUNT(*) FROM generation_attempts a WHERE a.root_action_id=root.root_action_id) AS requests
  FROM review_cycles cycle JOIN generation_roots root ON root.root_action_id=cycle.root_action_id
  ORDER BY cycle.rowid DESC LIMIT 1`).get()

const almostAnHourSpent = context => writeDb(context, database => database.exec(`CREATE TRIGGER i1300_slow AFTER INSERT ON generation_runs
  BEGIN UPDATE generation_roots SET active_elapsed_ms=json_extract(budget_json,'$.maxActiveElapsedMs')-3000 WHERE root_action_id=NEW.root_action_id; END;`))

const useUpRequests = context => writeDb(context, database => {
  database.exec('DROP TRIGGER i1300_slow')
  const { id, requests } = reviewRoot(database)
  const limit = database.prepare(`SELECT json_extract(budget_json,'$.maxPhysicalRequests') FROM generation_roots WHERE root_action_id=?`).pluck().get(id)
  const copy = database.prepare(`INSERT INTO generation_attempts(attempt_id,reservation_id,run_id,root_action_id,attempt_json,usage_receipt_json,invocation_nonce)
    SELECT @request,@request,run_id,root_action_id,json_set(attempt_json,'$.attemptId',@request,'$.reservationId',@request),usage_receipt_json,@request
    FROM generation_attempts WHERE root_action_id=@root ORDER BY rowid DESC LIMIT 1`)
  for (let number = requests + 1; number <= limit; number++) assert.equal(copy.run({ request: `i1300-request-${number}`, root: id }).changes, 1)
})

async function reviewChapter({ page, fake }) {
  replyReview(fake, REVIEW)
  await page.setViewportSize({ width: 1280, height: 900 })
  await chapterView.open(page, 4)
  await chapterView.review(page)
  await idle(page)
  await selectEveryNote(chapterView.reviewSheet(page))
}

async function cancelWhileWaiting({ page, fake }, start) {
  fake.gate.hold()
  await start()
  await untilGateHolds(fake.gate, 60_000)
  await runSheet.openFromPalette(page)
  await runSheet.sheet(page).getByRole('button', { name: /^取消「/u }).first().click()
  await idle(page)
  fake.gate.release()
}

const closeSheet = page => runSheet.sheet(page).getByRole('button', { name: '收起运行侧页' }).first().click()

async function shownError(page) {
  const step = runSheet.sheet(page).locator('.run-step[data-status="failed"]').first()
  const row = step.locator('.run-step-row')
  await row.waitFor({ state: 'visible', timeout: 60_000 })
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  return (await step.locator('.run-step-error').innerText()).trim()
}

async function openChapterInEnglish({ page, invoke, reload }) {
  assert.equal((await invoke(page, 'config:set', { locale: 'en-US' })).success, true)
  await reload()
  await stage.openFromLibraryEn(page, STAGE_SAMPLE.name)
  await page.getByRole('navigation', { name: 'Writing flow' }).getByRole('button', { name: /^4\D/ }).click()
  await selectEveryNote(page.getByRole('complementary', { name: 'Review report' }))
}

export const I1300_SCENARIOS = {
  'i1300-cancel-then-revise-en': { model: true, setup: seed, run: async context => {
    const { page, shoot } = context
    await reviewChapter(context)
    await cancelWhileWaiting(context, () => chapterView.reviseButton(page).click())
    await openChapterInEnglish(context)
    await chapterView.view(page).getByRole('button', { name: REVISE_EN }).click()
    await page.getByRole('region', { name: 'Revision merge' }).waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    await shoot('i1300-revised-en')
    return readDb(context, reviewRoot)
  } },

  'i1300-cancel-then-revise': { model: true, setup: seed, run: async context => {
    const { page, shoot, roots } = context
    await reviewChapter(context)
    await cancelWhileWaiting(context, () => chapterView.reviseButton(page).click())
    const afterCancel = readDb(context, reviewRoot)
    assert.equal(afterCancel.status, 'cancelled')
    await shoot('i1300-cancelled')
    await closeSheet(page)

    await chapterView.reviseButton(page).click()
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    await shoot('i1300-revised')
    const afterRevise = readDb(context, reviewRoot)
    assert.equal(afterRevise.id, afterCancel.id)
    assert.equal(afterRevise.requests, afterCancel.requests + 1)

    await cancelWhileWaiting(context, async () => {
      await chapterView.merge(page).getByRole('button', { name: '全部用修稿' }).click()
      await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
    })
    await closeSheet(page)
    if (!await chapterView.reviewSheet(page).isVisible()) await chapterView.more(page, '审稿报告')
    await chapterView.reviewSheet(page).getByText('复查已取消。', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
    await chapterView.reviewSheet(page).getByRole('button', { name: '重新复查' }).click()
    await chapterView.followUpSheet(page).waitFor({ state: 'visible', timeout: 90_000 })
    await chapterView.hint(page).filter({ hasText: '没有未解决的严重问题，可以定稿' }).waitFor({ state: 'visible', timeout: 30_000 })
    await idle(page)
    const hint = await chapterView.hint(page).innerText()
    await shoot('i1300-followed-up')

    await context.restart()
    await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
    await chapterView.open(context.page, 4)
    await chapterView.hint(context.page).filter({ hasText: hint }).waitFor({ state: 'visible', timeout: 30_000 })
    await chapterView.finalize(context.page, 4)
    await stage.openSettings(context.page)
    const exported = await exportOnce(context, path.join(roots.projects, 'i1300.ainovel'), ZH, 'status', /SHA-256|[0-9a-f]{64}/u)
    assert.doesNotMatch(exported, /审稿/u)
    await context.shoot('i1300-exported')
    return { afterCancel, afterRevise, hint, exported }
  } },

  'i1300-followup-slow': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    await reviewChapter(context)
    await chapterView.reviseButton(page).click()
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    almostAnHourSpent(context)
    fake.gate.hold()
    await chapterView.merge(page).getByRole('button', { name: '全部用修稿' }).click()
    await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
    await runSheet.openFromPalette(page)
    const slow = await shownError(page)
    assert.equal(slow, '模型太慢，1 小时没复查完。换个模型再点「重新复查」。')
    fake.gate.release()
    await idle(page)
    await closeSheet(page)
    await chapterView.hint(page).filter({ hasText: '复查没跑成，不影响定稿。' }).waitFor({ state: 'visible', timeout: 30_000 })
    if (!await chapterView.reviewSheet(page).isVisible()) await chapterView.more(page, '审稿报告')
    assert.equal(await chapterView.reviewSheet(page).locator('.pi-notice-text').innerText(), slow)
    const reviewAgain = chapterView.view(page).getByRole('button', { name: '整章重审', exact: true })
    assert.equal(await reviewAgain.isEnabled(), true)
    await shoot('i1300-followup-too-slow')
    const before = readDb(context, reviewRoot)
    writeDb(context, database => database.exec('DROP TRIGGER i1300_slow'))
    await reviewAgain.click()
    let after = before
    for (const deadline = Date.now() + 60_000; after.id === before.id; after = readDb(context, reviewRoot)) {
      assert.ok(Date.now() < deadline, '整章重审没有存下新的审稿')
      await page.waitForTimeout(100)
    }
    await idle(page)
    return { slow, before, after }
  } },

  'i1300-slow-and-used-up': { model: true, setup: seed, run: async context => {
    const { page, fake, shoot } = context
    await reviewChapter(context)
    almostAnHourSpent(context)
    fake.gate.hold()
    await chapterView.reviseButton(page).click()
    await runSheet.openFromPalette(page)
    const slow = await shownError(page)
    await shoot('i1300-too-slow-zh')
    fake.gate.release()
    await idle(page)

    useUpRequests(context)
    const before = fake.chats.length
    await closeSheet(page)
    await chapterView.reviseButton(page).click()
    await runSheet.openFromPalette(page)
    await runSheet.sheet(page).getByText('用满次数').first().waitFor({ state: 'visible', timeout: 30_000 })
    const usedUp = await shownError(page)
    await shoot('i1300-used-up-zh')

    await openChapterInEnglish(context)
    await chapterView.view(page).getByRole('button', { name: REVISE_EN }).click()
    await runSheet.waitUntilOpen(page)
    const usedUpEn = await shownError(page)
    await shoot('i1300-used-up-en')
    const measured = { slow, usedUp, usedUpEn, requests: fake.chats.length - before }
    assert.deepEqual(measured, {
      slow: '模型太慢，满 1 小时没写完，没有保存。请换模型，再点修稿。',
      usedUp: '这份审稿用满次数了。请点正文上方「整章重审」。',
      usedUpEn: 'This review has used all its AI requests. Choose Full review above the text.',
      requests: 0,
    }, JSON.stringify(measured))
    return measured
  } },
}
