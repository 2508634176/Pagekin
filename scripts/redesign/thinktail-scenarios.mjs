import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

import { switchInterface } from './err914-scenarios.mjs'
import { exportAndRestore } from './f491-scenarios.mjs'
import { seed, SHORT_EVENTS, startWriting } from './kbuse-scenarios.mjs'
import { uiSession } from './opened-session.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { EDITOR_CONTEXT_BOOK, seedEvalBook, writeChapter } from './real-scenarios.mjs'
import { countUnits, STAGE_SAMPLE } from './stage-sample.mjs'

const replies = name => JSON.parse(fs.readFileSync(new URL(`../../src/shared/__tests__/fixtures/${name}.json`, import.meta.url), 'utf8'))
const [REWRITTEN, FINAL] = replies('draft-final-start').marked.find(item => item.id === 'old#42').content.split('</think>')
const REVISION = replies('revision-final-start')
const [REVISED_FIRST, REVISED] = REVISION.replies.find(item => item.id === 'rd-long#5').content.split('</think>')
const PLANNING = REWRITTEN.split('\n').filter(line => /let me|word count/iu.test(line))
const OPENING = Array.from({ length: 32 }, (_, index) =>
  `林岚走到第${index + 1}级台阶，手电照着墙上的水痕。楼里没有别人，雨声从后门那边传过来，一阵紧一阵慢。`).join('\n\n')
const NOTE = { 'zh-CN': 'AI 重写过这一段，已用重写后的文字', 'en-US': 'AI rewrote this passage; the rewritten text was used', 'ja-JP': 'AIがこの部分を書き直したため、書き直した文章を使いました' }
const TOGGLE = /^(查看被换掉的文字|View the replaced text|置き換えられた文章を表示)$/
const CHAPTER = 5

const longChapters = async (projectPath, { page, invoke }, session) => {
  const saved = await invoke(page, 'db:project-core-update', { wordsPerChapter: 2000 }, projectPath, session)
  assert.equal(saved.success, true, saved.failure?.code)
}

function rewriteMidReply(fake, { breakAfterSwap = false, rewritten = REWRITTEN, final = FINAL, rewriting = 'continuation' } = {}) {
  const requests = [], stops = [Promise.withResolvers(), Promise.withResolvers()], reached = [Promise.withResolvers(), Promise.withResolvers()]
  const parts = [rewritten, `</think>${final.slice(0, 480)}`, final.slice(480)]
  const kindOf = prompt => prompt.includes('只写短细纲') ? 'outline' : prompt.includes('请无缝续写') ? 'continuation' : prompt.includes('【待压缩正文】') ? 'condense' : 'draft'
  const answer = async (request, response) => {
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
    const prompt = body.messages.map(message => message.content).join('\n'), kind = kindOf(prompt)
    requests.push({ kind, prompt })
    const write = content => response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (kind === rewriting) for (const [index, part] of parts.entries()) {
      for (let at = 0; at < part.length; at += 7) write(part.slice(at, at + 7))
      if (!stops[index]) continue
      reached[index].resolve()
      await stops[index].promise
      if (breakAfterSwap && index === 1) { response.destroy(); return }
    } else write(kind === 'outline' ? '林岚下到地下室门前，门推不开，门缝里有光。' : OPENING)
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    response.write('data: {"choices":[],"usage":{"prompt_tokens":400,"completion_tokens":200,"total_tokens":600}}\n\n')
    response.end('data: [DONE]\n\n')
  }
  fake.setScenarioRequestHandler((request, response) => {
    if (request.url !== '/v1/chat/completions') return false
    void answer(request, response)
    return true
  })
  const reach = index => Promise.race([reached[index].promise, delay(60_000, undefined, { ref: false }).then(() => {
    throw new Error(`60 秒内回复没写到第 ${index + 1} 个停顿点，收到的请求：${requests.map(item => item.kind)}`)
  })])
  return { requests, reach, resume: index => stops[index].resolve() }
}

const note = page => runSheet.sheet(page).locator('.run-step-note').filter({ hasText: /重写过|rewritten|書き直した/u })
const outputText = page => runSheet.output(page).innerText()

const NEXT_CHAPTERS = [
  { chapterNumber: 14, title: '门缝', purpose: '林岚弄清地下室的门为什么推不开', keyEvents: '林岚退回值班室翻潮汐表；守夜人说起旧楼灌水的老事；她算出下一次退潮的钟点', suspenseHook: '表上那个钟点被人圈过' },
  { chapterNumber: 15, title: '退潮', purpose: '林岚等到退潮，第一次走进地下档案室', keyEvents: '林岚独自守到退潮；铁门松动；她走进档案室，只看见一只锁着的铁柜和一盏还亮着的灯', suspenseHook: '灯座上有新鲜的指印' },
]
const repliesOf = (projectPath, since) => {
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try {
    return db.prepare(`SELECT a.rowid AS id, json_extract(t.usage_receipt_json,'$.purpose') AS purpose, a.artifact_json AS artifact
      FROM generation_artifacts a JOIN generation_attempts t ON t.attempt_id=a.attempt_id WHERE a.rowid>? ORDER BY a.rowid`).all(since)
      .map(({ id, purpose, artifact }) => ({ id, purpose, ...JSON.parse(artifact) }))
  } finally { db.close() }
}

const draftToRevise = async (projectPath, context, session) => {
  await longChapters(projectPath, context, session)
  const content = REVISION.sources['rd-long']
  const created = await context.invoke(context.page, 'db:draft-create', { chapterNumber: CHAPTER, version: 1, source: 'write', content, wordCount: countUnits(content) }, projectPath, session)
  assert.equal(created.success, true, created.error)
}
const revisionsOf = projectPath => {
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try { return db.prepare('SELECT r.status, c.body FROM revisions r JOIN contents c ON c.id=r.content_id').all().map(row => ({ ...row })) } finally { db.close() }
}

export const THINKTAIL_SCENARIOS = {
  'thinktail-refine': { model: true, setup: seed({ chapter: CHAPTER, keyEvents: SHORT_EVENTS, materials: [], prepare: draftToRevise }), run: async context => {
    const { page, fake, shoot } = context
    const reply = rewriteMidReply(fake, { rewritten: REVISED_FIRST, final: REVISED, rewriting: 'draft' })
    const { projectPath } = await uiSession(context.app)
    const lastThought = REVISED_FIRST.trim().split('\n').at(-1)
    await chapterView.open(page, CHAPTER)
    await chapterView.more(page, '直接修稿…')
    await page.getByRole('dialog', { name: '直接修稿' }).getByRole('button', { name: '开始修稿', exact: true }).click()
    await runSheet.openFromPalette(page)
    await reply.reach(0)
    await runSheet.output(page).getByText(lastThought).first().waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await note(page).count(), 0, '还没换时没有那一行')
    await shoot('thinktail-refine-first-pass')

    reply.resume(0)
    await reply.reach(1)
    await note(page).waitFor({ state: 'visible', timeout: 30_000 })
    assert.ok(!(await outputText(page)).includes(lastThought), '显示里没有先写的那一遍和盘算')
    await shoot('thinktail-refine-switched')

    reply.resume(1)
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    await runSheet.openFromPalette(page)
    await runSheet.waitForRunDone(page)
    assert.deepEqual(revisionsOf(projectPath), [{ status: 'pending', body: REVISED.trim() }])
    assert.deepEqual(reply.requests.map(item => item.kind), ['draft'])
    const toggle = runSheet.sheet(page).getByRole('button', { name: TOGGLE })
    await shoot('thinktail-refine-done')

    await chapterView.merge(page).getByRole('button', { name: '全部用修稿' }).click()
    await chapterView.merge(page).getByRole('button', { name: '完成合并' }).click()
    await chapterView.merge(page).waitFor({ state: 'detached', timeout: 30_000 })
    const { content } = await chapterView.savedDraft(context, await uiSession(context.app), CHAPTER)
    assert.deepEqual(content.trim().split(/\n+/u), REVISED.trim().split(/\n+/u))
    await shoot('thinktail-refine-merged')

    const notes = {}
    for (const [index, locale] of Object.keys(NOTE).entries()) {
      if (index) await switchInterface(page, locale)
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      notes[locale] = await note(page).innerText()
      assert.equal(notes[locale], NOTE[locale])
      assert.equal(await runSheet.sheet(page).locator('.run-step-replaced-text').evaluate(node => node.textContent), REVISED_FIRST.trim())
      await shoot(`thinktail-refine-open-${locale}`)
    }
    return { notes, requests: reply.requests.map(item => item.kind), revised: content.length }
  } },
  'thinktail-rewrite': { model: true, setup: seed({ chapter: CHAPTER, keyEvents: SHORT_EVENTS, materials: [], prepare: longChapters }), run: async context => {
    const { page, fake, shoot } = context
    const reply = rewriteMidReply(fake)
    await startWriting(context, CHAPTER)
    await runSheet.openFromPalette(page)
    await reply.reach(0)
    await runSheet.output(page).getByText(PLANNING.at(-1).slice(0, 40)).first().waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await note(page).count(), 0, '还没换时没有那一行')
    await page.evaluate(() => {
      globalThis.thinktailShown = [document.querySelector('.run-output').textContent.length]
      new MutationObserver(() => globalThis.thinktailShown.push(document.querySelector('.run-output')?.textContent?.length ?? 0))
        .observe(document.querySelector('.run-output'), { childList: true, subtree: true, characterData: true })
    })
    await shoot('thinktail-first-pass')

    reply.resume(0)
    await reply.reach(1)
    await note(page).waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await note(page).innerText(), NOTE['zh-CN'])
    const switched = await outputText(page)
    for (const line of PLANNING) assert.ok(!switched.includes(line), `显示里没有盘算：${line}`)
    await shoot('thinktail-switched')

    reply.resume(1)
    await runSheet.waitForRunDone(page)
    const shownLengths = await page.evaluate(() => globalThis.thinktailShown)
    assert.ok(shownLengths.every(length => length > 0), `显示从不为空：${shownLengths}`)
    assert.equal(shownLengths.filter((length, index) => index && length < shownLengths[index - 1]).length, 1, `只缩短一次：${shownLengths}`)
    await shoot('thinktail-done')

    const { content } = await chapterView.savedDraft(context, await uiSession(context.app), CHAPTER)
    assert.equal(content, `${OPENING}\n\n${FINAL.trim()}`)
    assert.deepEqual(reply.requests.map(item => item.kind), ['outline', 'draft', 'continuation'])
    const toggle = runSheet.sheet(page).getByRole('button', { name: TOGGLE })
    await toggle.click()
    const list = runSheet.sheet(page).locator('.run-step-materials')
    const notes = {}
    for (const [index, locale] of Object.keys(NOTE).entries()) {
      if (index) await switchInterface(page, locale)
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      notes[locale] = await note(page).innerText()
      assert.equal(notes[locale], NOTE[locale])
      assert.equal(await list.locator('.run-step-replaced-text').evaluate(node => node.textContent), REWRITTEN.trim())
      await shoot(`thinktail-open-${locale}`)
    }
    const selected = await list.evaluate(node => { getSelection().selectAllChildren(node); const text = getSelection().toString(); getSelection().removeAllRanges(); return text })
    assert.ok(selected.includes(PLANNING[0].trim()), '被换掉的文字可以选中')
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 900 })
      assert.ok(await runSheet.sheet(page).evaluate(node => node.scrollWidth - node.clientWidth) <= 0, `${width} 宽时侧页没有横向溢出`)
      await shoot(`thinktail-open-${width}`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    return { notes, requests: reply.requests.map(item => item.kind), shownLengths, draftUnits: content.length }
  } },
  'thinktail-cut': { model: true, setup: seed({ chapter: CHAPTER, keyEvents: SHORT_EVENTS, materials: [], prepare: longChapters }), run: async context => {
    const { page, fake, shoot } = context
    const reply = rewriteMidReply(fake, { breakAfterSwap: true })
    reply.resume(0)
    await startWriting(context, CHAPTER)
    await runSheet.openFromPalette(page)
    await note(page).waitFor({ state: 'visible', timeout: 60_000 })
    reply.resume(1)
    await runSheet.lastRun(page).and(page.locator('[data-state="failed"]')).waitFor({ state: 'visible', timeout: 90_000 })
    assert.equal(await note(page).count(), 1, '断开后卡片留着重写后的文字，那一行也留着')
    const card = runSheet.recovery(page)
    const recovered = async () => {
      await card.waitFor({ state: 'visible' })
      const text = await card.evaluate(node => node.textContent)
      for (const line of [REWRITTEN.trim().split('\n')[0], PLANNING[0], FINAL.trim().split('\n')[0]]) assert.ok(text.includes(line.trim()), `恢复卡里有原文：${line}`)
      await card.getByText(REWRITTEN.trim().split('\n')[0].slice(0, 12)).last().scrollIntoViewIfNeeded()
    }
    await recovered()
    await shoot('thinktail-cut-card')
    await context.reload()
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await runSheet.openFromPalette(page)
    await recovered()
    await shoot('thinktail-cut-reloaded')
    return { requests: reply.requests.map(item => item.kind) }
  } },
  'thinktail-kept': { model: true, setup: seed({ chapter: CHAPTER, keyEvents: SHORT_EVENTS, materials: [], prepare: longChapters }), run: async context => {
    const { page, fake, shoot } = context
    const reply = rewriteMidReply(fake)
    reply.resume(0)
    reply.resume(1)
    await startWriting(context, CHAPTER)
    await runSheet.openFromPalette(page)
    await runSheet.waitForRunDone(page)
    await note(page).waitFor({ state: 'visible' })
    await runSheet.tab(page, '历史').click()
    await runSheet.sheet(page).getByText('第 5 章 · 写稿').first().click()
    await note(page).waitFor({ state: 'visible' })
    await shoot('thinktail-history')
    await context.reload()
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await runSheet.openFromPalette(page)
    assert.equal(await note(page).count(), 0, '重新载入后这一行和上一次运行一起没了')
    const reloaded = await uiSession(context.app)
    assert.equal((await chapterView.savedDraft(context, reloaded, CHAPTER)).content, `${OPENING}\n\n${FINAL.trim()}`)
    await shoot('thinktail-kept')
    const restoredPath = await exportAndRestore(context, reloaded.projectPath, '导出再恢复')
    const opened = await context.invoke(page, 'project:open', restoredPath, randomUUID(), null)
    assert.equal(opened.success, true, opened.error)
    const restored = { projectId: opened.project.id, projectPath: restoredPath, leaseId: opened.project.sessionLease }
    assert.equal((await chapterView.savedDraft(context, restored, CHAPTER)).content, `${OPENING}\n\n${FINAL.trim()}`)
    const starts = repliesOf(restoredPath, 0).filter(item => item.finalStart !== undefined)
    assert.deepEqual(starts.map(item => item.text.slice(item.finalStart)), [FINAL], '备份恢复后起点还在，指着同一处')
    return { requests: reply.requests.map(item => item.kind), finalStarts: starts.map(item => item.finalStart) }
  } },
  'real-thinktail': { real: true, requires: { env: { [EDITOR_CONTEXT_BOOK]: '指向本机的夹具书 JSON（batch11 用过 .audit/shutong-sweep/batch11/editor-context/book.json）' } },
    setup: context => seedEvalBook(context, JSON.parse(fs.readFileSync(process.env[EDITOR_CONTEXT_BOOK], 'utf8')), { withDraft: false, beforeReload: async session => {
      for (const blueprint of NEXT_CHAPTERS) {
        const saved = await context.invoke(context.page, 'db:blueprint-upsert', { role: '发展', characters: ['林岚'], ...blueprint }, session.projectPath, session)
        assert.equal(saved.success, true, saved.failure?.code)
      }
    } }),
    run: async context => {
      const { page, app, shoot } = context
      const { projectPath } = await uiSession(app)
      const chapters = []
      let since = 0
      for (const chapterNumber of [13, 14, 15]) {
        const { ms, units } = await writeChapter(context, chapterNumber, [])
        const replies = repliesOf(projectPath, since)
        since = replies.at(-1)?.id ?? since
        const { content } = await chapterView.savedDraft(context, await uiSession(app), chapterNumber)
        await runSheet.openFromPalette(page)
        chapters.push({ chapterNumber, ms, units, content, noteShown: await note(page).count(), leaked: content.split('\n').filter(line => /<\/?think|let me|word count|字数|续写/iu.test(line)),
          replies: replies.map(({ purpose, text, finalStart }) => ({ purpose, length: text?.length, finalStart })) })
        await shoot(`real-thinktail-${chapterNumber}`)
        if (chapterNumber === 15) break
        await chapterView.finalize(page, chapterNumber)
        await page.waitForTimeout(2000)
        await page.waitForFunction(() => !document.querySelector('.stage-capsule:not([data-tone="ok"], [data-kind="gap"])'), null, { timeout: 600_000, polling: 1000 })
      }
      assert.deepEqual(chapters.flatMap(chapter => chapter.leaked), [], '草稿里没有盘算')
      return { chapters }
    } },
}
