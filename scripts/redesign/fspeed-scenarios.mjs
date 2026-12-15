import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import { FAKE_MODEL, streamingProse } from './fake-model.mjs'
import { QUALITY_CAST, QUALITY_CHAPTERS } from './finalize-quality-fixture.mjs'
import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { openChapter, runsStarted, untilRunEnds } from './real-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const BOOK = '潮汐与钟'
const TOTAL_CHAPTERS = 23
const textModule = process.env.FSPEED_TEXT ? await import(pathToFileURL(path.resolve(process.env.FSPEED_TEXT)).href) : null
const TEXT_OVERRIDE = textModule ? textModule.CHAPTERS ?? textModule.PROBE_CHAPTERS : null
const chapterText = number => TEXT_OVERRIDE ? TEXT_OVERRIDE[number] : QUALITY_CHAPTERS[number].text

function chapterList(fallback) {
  const spec = process.env.FSPEED_CHAPTERS?.trim()
  if (!spec) return fallback
  return spec.split(',').flatMap(part => {
    const [from, to] = part.split('-').map(Number)
    return Array.from({ length: (to ?? from) - from + 1 }, (_, index) => from + index)
  })
}

async function instrument(app) {
  await app.evaluate(({ ipcMain }) => {
    globalThis.__fspeedIpc = []
    for (const [channel, original] of ipcMain._invokeHandlers) {
      if (original.__fspeed) continue
      const wrapped = async (event, ...args) => {
        const t0 = Date.now()
        let ok = true
        try { return await original(event, ...args) } catch (error) { ok = false; throw error } finally {
          globalThis.__fspeedIpc.push({ channel, t0, t1: Date.now(), ok })
        }
      }
      wrapped.__fspeed = true
      ipcMain._invokeHandlers.set(channel, wrapped)
    }
    if (globalThis.fetch.__fspeed) return
    const inner = globalThis.fetch
    globalThis.__fspeedChats = []
    const traced = async (input, options) => {
      const url = String(input instanceof Request ? input.url : input)
      const t0 = Date.now()
      const response = await inner(input, options)
      if (!url.includes('/chat/completions')) return response
      let body = {}
      try { body = JSON.parse(String(options?.body ?? '{}')) } catch { body = {} }
      const messages = Array.isArray(body.messages) ? body.messages : []
      const entry = { t0, maxTokens: body.max_tokens, enableThinking: body.enable_thinking ?? null, reasoningEffort: body.reasoning_effort ?? null,
        system: String(messages[0]?.content ?? '').slice(0, 120) }
      globalThis.__fspeedChats.push(entry)
      response.clone().text().then(text => {
        let content = ''
        let reasoning = 0
        let usage = null
        let unparsedLines = 0
        for (const line of text.split('\n')) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue
          try {
            const chunk = JSON.parse(line.slice(5))
            const delta = chunk.choices?.[0]?.delta ?? {}
            reasoning += (delta.reasoning_content ?? '').length
            content += delta.content ?? ''
            if (chunk.usage) usage = chunk.usage
          } catch { unparsedLines += 1 }
        }
        if (!text.startsWith('data:') && content === '') {
          try { content = JSON.parse(text).choices?.[0]?.message?.content ?? '' } catch { content = text.slice(0, 4000) }
        }
        Object.assign(entry, { totalMs: Date.now() - t0, content, reasoningChars: reasoning, usage, unparsedLines })
      }).catch(error => { entry.readError = String(error) })
      return response
    }
    traced.__fspeed = true
    globalThis.fetch = traced
  })
}

async function seed(context, fakeMode, chapters) {
  const { app, page, roots, invoke, reload } = context
  await trackOpenedSession(app)
  const created = await invoke(page, 'project:create', { parentGrantId: (await chooseProjectDirectoryGrant(app, page, roots.projects)).grantId,
    name: BOOK, genre: '悬疑', targetAudience: '成年读者', writingLanguage: 'zh-CN' }, randomUUID(), null)
  assert.equal(created.success, true, created.error)
  const opened = await invoke(page, 'project:open', created.projectPath, randomUUID(), null)
  assert.equal(opened.success, true, opened.error)
  const projectPath = created.projectPath
  context.samplePath = projectPath
  const session = { projectId: created.projectId, projectPath, leaseId: opened.project.sessionLease }
  if (fakeMode) {
    assert.equal((await invoke(page, 'llm:save-model', FAKE_MODEL)).success, true)
    assert.equal((await invoke(page, 'llm:set-default-model', FAKE_MODEL.id)).success, true)
  } else await context.installRealModels()
  const entries = QUALITY_CAST.map(({ name, role, background }) => ({ characterId: `draft:${randomUUID()}`, name, role, gender: '', age: '',
    appearance: '', personality: '', background, abilities: '', motivation: '', relationships: [], arc: '', notes: '' }))
  const roster = await invoke(page, 'db:character-roster-read', projectPath, session)
  assert.equal((await invoke(page, 'db:character-roster-commit', { operationId: randomUUID(), expectedRevision: roster.revision,
    expectedIdentityRevision: roster.identityRevision, schemaVersion: 1, intent: 'manual_edit', entries }, projectPath, session)).success, true)
  const core = await invoke(page, 'db:project-core-update', { ...STAGE_SAMPLE.core, totalChapters: TOTAL_CHAPTERS, wordsPerChapter: 1000 }, projectPath, session)
  assert.equal(core.success, true, core.failure?.code)
  const title = number => QUALITY_CHAPTERS[number]?.title ?? stageChapterTitle(number)
  for (let chapterNumber = 1; chapterNumber <= TOTAL_CHAPTERS; chapterNumber++) {
    assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber, title: title(chapterNumber), role: '发展',
      purpose: '推进灯塔与沉船的线索', keyEvents: `林岚继续追查（${title(chapterNumber)}）`, characters: QUALITY_CAST.map(member => member.name) },
    projectPath, session)).success, true)
  }
  const imported = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(),
    chapters: [1, 2].map(number => ({ chapterNumber: number, title: title(number), content: STAGE_SAMPLE.finalized[number],
      wordCount: countUnits(STAGE_SAMPLE.finalized[number]) })) }, projectPath, session)
  assert.equal(imported.success, true, imported.failure?.code)
  for (const number of chapters) {
    const content = chapterText(number)
    const draft = await invoke(page, 'db:draft-create', { chapterNumber: number, version: 1, source: 'write', content, wordCount: countUnits(content) }, projectPath, session)
    assert.equal(draft.success, true, draft.failure?.code)
  }
  await reload()
  await stage.openFromLibrary(page, BOOK)
}

async function clearCompletionToasts(page) {
  const ignore = page.getByRole('button', { name: '打开查看', exact: true }).locator('xpath=following-sibling::button[1]')
  for (let round = 0; round < 10 && await ignore.count() > 0; round++) {
    await ignore.first().click().catch(() => {})
    await page.waitForTimeout(200)
  }
}

const hits = (text, groups) => groups.some(group => group.every(word => text.includes(word)))

async function finalizeOne(context, chapterNumber) {
  const { app, page } = context
  await openChapter(page, chapterNumber)
  await chapterView.prose(page).filter({ hasText: /\S/ }).first().waitFor({ state: 'visible', timeout: 30_000 })
  await instrument(app)
  await app.evaluate(() => { globalThis.__fspeedIpc = []; globalThis.__fspeedChats = [] })
  const before = await runsStarted(page)
  let t0
  await chapterView.finalize(page, chapterNumber, { beforeConfirm: () => { t0 = Date.now() } })
  const readOnlyMs = Date.now() - t0
  await untilRunEnds(page, before, `第 ${chapterNumber} 章定稿`)
  const runEndMs = Date.now() - t0
  await clearCompletionToasts(page)
  const ipc = (await app.evaluate(() => globalThis.__fspeedIpc)).map(e => ({ ch: e.channel, start: e.t0 - t0, ms: e.t1 - e.t0, ok: e.ok }))
  const marks = ipc.filter(e => e.ch === 'db:post-process-mark-step-ok' || e.ch === 'db:post-process-mark-step-failed')
  const fsCalls = ipc.filter(e => e.ch.startsWith('fs:'))
  const session = await uiSession(app)
  const run = await context.invoke(page, 'db:post-process-get-latest-run', 'chapter_finalize', String(chapterNumber), session.projectPath, session)
  const steps = run ? (await context.invoke(page, 'db:post-process-get-steps', run.id, session.projectPath, session))
    .map(s => ({ key: s.stepKey, ok: Boolean(s.ok), attempts: s.attemptCount, error: s.errorMsg || undefined })) : []
  let chats = []
  for (let waited = 0; waited < 30_000; waited += 500) {
    chats = await app.evaluate(() => globalThis.__fspeedChats ?? [])
    if (chats.every(chat => 'content' in chat || chat.readError)) break
    await page.waitForTimeout(500)
  }
  chats = chats.map(chat => ({ ...chat, t0: chat.t0 - t0 }))
  const isCharacter = chat => /角色|character/iu.test(chat.system) && /状态|state/iu.test(chat.system)
  const notesText = chats.filter(chat => !isCharacter(chat)).map(chat => chat.content ?? '').join('\n')
  const characterText = chats.filter(isCharacter).map(chat => chat.content ?? '').join('\n')
  const fixture = TEXT_OVERRIDE ? { events: [], states: [] } : QUALITY_CHAPTERS[chapterNumber]
  const record = {
    chapterNumber, units: countUnits(chapterText(chapterNumber)), readOnlyMs, runEndMs,
    writableMs: marks[1] && steps.filter(s => s.key === 'kb_import' || s.key === 'chapter_notes').every(s => s.ok) ? marks[1].start + marks[1].ms : null,
    settledMs: marks.at(-1) ? marks.at(-1).start + marks.at(-1).ms : null,
    fsBeforeReadOnly: fsCalls.filter(e => e.start < readOnlyMs).map(e => `${e.ch}@${e.start}+${e.ms}`),
    fsBeforeRunEnd: fsCalls.filter(e => e.start < runEndMs).map(e => `${e.ch}@${e.start}+${e.ms}`),
    steps,
    chats: chats.map(({ content, ...rest }) => ({ ...rest, contentChars: content?.length ?? 0 })),
    events: fixture.events.map(item => ({ id: item.id, hit: hits(notesText, item.any) })),
    states: fixture.states.map(item => ({ who: item.who, kind: item.kind, hit: hits(characterText, item.any), inNotes: hits(notesText, item.any) })),
    notesText, characterText,
  }
  if (process.env.FSPEED_LOG) fs.appendFileSync(process.env.FSPEED_LOG, `${JSON.stringify(record)}\n`)
  return record
}

async function finalizeAll(context, chapters) {
  const runs = []
  for (const number of chapters) runs.push(await finalizeOne(context, number))
  const median = values => { const sorted = values.filter(v => v !== null).sort((a, b) => a - b); const middle = sorted.length >> 1; return sorted.length === 0 ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2 }
  return {
    summary: { chapters, readOnlyMedianMs: median(runs.map(r => r.readOnlyMs)), writableMedianMs: median(runs.map(r => r.writableMs)),
      settledMedianMs: median(runs.map(r => r.settledMs)), eventsMissed: runs.flatMap(r => r.events.filter(e => !e.hit).map(e => e.id)),
      statesMissed: runs.flatMap(r => r.states.filter(s => !s.hit).map(s => `${r.chapterNumber}:${s.who}:${s.kind}`)),
      stepFailures: runs.flatMap(r => r.steps.filter(s => !s.ok).map(s => `${r.chapterNumber}:${s.key}`)),
      retries: runs.flatMap(r => r.steps.filter(s => s.attempts > 1).map(s => `${r.chapterNumber}:${s.key}x${s.attempts}`)) },
    runs,
  }
}

const QUEUED_LOCATION = '北堤尽头的石屋'
const QUEUED_NOTE = '林岚发现钟锤最近被人换过'
const queuedNotes = prompt => prompt.includes('【结构化章节要点】') && prompt.includes(`第3章 ${QUALITY_CHAPTERS[3].title}`)
  ? `# 第3章 要点\n\n## 剧情节点\n- ${QUEUED_NOTE}，钟绳上系着「别在涨潮时敲钟」的纸条。\n`
  : null

function queuedCharacterState(prompt) {
  const id = /"characterId": "([^"]+)",\s*"name": "林岚"/u.exec(prompt)?.[1]
  const evidence = `${chapterText(3).split('。').find(sentence => sentence.includes('林岚'))}。`
  if (!id || !prompt.includes(evidence)) return '{"updates":[]}'
  return JSON.stringify({ updates: [{ characterId: id, currentState: { location: QUEUED_LOCATION }, evidence: { text: evidence } }] })
}

const promptText = chat => (chat.messages ?? []).map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')

async function stillProcessing(context, from = 'chapter') {
  const shot = from === 'chapter' ? 'fspeed-still-processing' : 'fspeed-still-processing-blueprint'
  const { app, page, fake } = context
  fake.replyCharacterState(queuedCharacterState)
  fake.replyReview(queuedNotes)
  await instrument(app)
  await openChapter(page, 3)
  await chapterView.prose(page).filter({ hasText: /\S/ }).first().waitFor({ state: 'visible', timeout: 30_000 })
  fake.gate.hold()
  await chapterView.finalize(page, 3)
  if (from === 'chapter') await openChapter(page, 4)
  else await blueprint.open(page)
  const write = from === 'chapter'
    ? chapterView.view(page).getByRole('button', { name: '写作此章', exact: true })
    : blueprint.writeButton(page)
  const runsBeforeWrite = await runsStarted(page)
  await write.click()
  const queued = stage.root(page).getByRole('status').filter({ hasText: '第 3 章整理完就开始写' })
  await queued.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await write.isDisabled(), true, '排队期间「写作此章」不能再点')
  assert.equal(await page.getByText('请稍后再试', { exact: false }).count(), 0, '不再要作者稍后再试')
  await page.waitForTimeout(400)
  await context.shoot(`${shot}-queued`)
  assert.equal(await page.evaluate(b => window.__realRunsStarted.count > b, runsBeforeWrite), false, '上一章还在整理时不起写作运行')

  const capsule = stage.root(page).locator('.stage-capsule')
  assert.match(await capsule.innerText(), /第 3 章 · 定稿/u, '放行前只有第 3 章定稿在跑')
  assert.doesNotMatch(await capsule.innerText(), /项运行中/u, '放行前没有第二个运行')
  const chatsBeforeRelease = fake.chats.length
  const released = () => fake.chats.slice(chatsBeforeRelease).map(chat => ({ kind: chat.kind, prompt: promptText(chat) }))
  const isWrite = chat => chat.prompt.includes('林岚继续追查（北堤刻痕）')
  const writePrompts = () => released().filter(isWrite).map(chat => chat.prompt)
  fake.streamProse({ chunks: streamingProse(40, 40), intervalMs: 250 })
  await app.evaluate(() => { globalThis.__fspeedIpc = [] })
  const releasedAt = Date.now()
  fake.gate.release()
  for (let waited = 0; waited < 60_000 && writePrompts().length === 0; waited += 50) await page.waitForTimeout(50)
  assert.ok(writePrompts().length > 0, '第 3 章整理完后不用再点就开始写第 4 章')
  const autoStartMs = Date.now() - releasedAt
  await queued.waitFor({ state: 'detached', timeout: 10_000 })
  await page.getByText('第 4 章 · 写稿', { exact: true }).first().waitFor({ state: 'visible', timeout: 10_000 })
  await context.shoot(`${shot}-autostarted`)
  await page.getByText('运行已完成', { exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 })

  const ipcLog = await app.evaluate(() => globalThis.__fspeedIpc)
  const draftStarts = ipcLog.filter(entry => entry.channel === 'generation:prepare-draft-context').map(entry => entry.t0)
  assert.ok(draftStarts.length > 0, '放行后记到了第 4 章准备写作上下文')
  const draftStart = Math.min(...draftStarts)
  const stepsDone = ipcLog.filter(entry => entry.channel === 'db:post-process-mark-step-ok' || entry.channel === 'db:post-process-mark-step-failed')
  assert.ok(stepsDone.length > 0, '放行后记到了第 3 章整理步骤落库')
  assert.ok(Math.max(...stepsDone.map(entry => entry.t1)) <= draftStart, '第 3 章各整理步骤落库之后，第 4 章才开始准备写作上下文')
  const [firstWrite] = writePrompts()
  assert.ok(firstWrite.includes('【定稿原文 · 第3章'), '第 4 章第一条写作请求带上了靠第 3 章新要点定位的定稿原文')
  assert.ok(firstWrite.includes('定稿记录·位置（第3章'), '第 4 章第一条写作请求带上了第 3 章刚整理的角色状态')
  const session = await uiSession(app)
  assert.ok((await context.invoke(page, 'db:blueprint-get', 3, session.projectPath, session))?.notes?.includes(QUEUED_NOTE), '第 3 章的要点已落库')
  return { autoStartMs, writeRequests: writePrompts().length }
}

export const FSPEED_SCENARIOS = {
  'fspeed-finalize': { model: true, setup: context => seed(context, true, chapterList([3, 4, 5, 6])), run: context => finalizeAll(context, chapterList([3, 4, 5, 6])) },
  'fspeed-still-processing': { model: true, setup: context => seed(context, true, [3]), run: context => stillProcessing(context) },
  'fspeed-still-processing-blueprint': { model: true, setup: context => seed(context, true, [3]), run: context => stillProcessing(context, 'blueprint') },
  'real-fspeed-finalize': { real: true, setup: context => seed(context, false, chapterList(Object.keys(QUALITY_CHAPTERS).map(Number))),
    run: context => finalizeAll(context, chapterList(Object.keys(QUALITY_CHAPTERS).map(Number))) },
}
