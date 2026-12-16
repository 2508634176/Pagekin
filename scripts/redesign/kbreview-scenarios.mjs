import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { switchInterface } from './err914-scenarios.mjs'
import { readNote } from './kbnote-scenarios.mjs'
import { UNRELATED } from './kbuse-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { EDITOR_CONTEXT_BOOK, openChapter, runsStarted, seedBook, seedEvalBook, untilRunEnds } from './real-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const CHAPTER = 4
const HAND = ['守塔人旧伤.txt', '守塔人左手只剩三根手指，小指和无名指是年轻时被缆绳绞断的，端杯子、点灯都用右手。']
const BELL_TONGUE = ['雾钟形制.txt', '雾钟的钟舌是桃木做的，外面包一层铁皮，敲起来声音发闷，传不出三里。']
const REAR_DOOR = ['港务局旧楼.txt', '港务局旧楼的后门是一整块铸铁，从来不上漆，是三十年前沉船之后才换上的。']
const chapterText = ({ hand, bell }) => [
  '守塔人的屋子在灯塔背风的一侧，窗玻璃上积着经年的盐。他给林岚倒了一杯很淡的茶，自己却只是捧着杯子，看着炉火。',
  hand,
  '林岚把那张写着「别在涨潮时敲钟」的纸条放在桌上，没有说是从哪里拿到的。守塔人看了一眼，眼皮跳了一下，又把目光挪回炉子里。',
  bell,
  '「那昨夜提前的那一刻，有多少人听见了？」林岚问。',
  '他没有回答，只往炉子里添了一块煤。过了很久，他才低声说：「你父亲也问过钟的事。」',
  '林岚握着杯子的手停住了。她问父亲是什么时候来的、问了些什么，守塔人却只摇头，说自己年纪大了，记不清那么多年前的话。',
  '她把纸条重新夹进地图。窗外的雾贴着玻璃往上爬，灯塔的光每隔一会儿扫过一次，把屋里两个人的影子推到墙上，又收回去。',
  '临走时，守塔人把门闩拉开，站在门槛里面没有出来。「要问，」他说，「就趁退潮的时候问。」',
].join('\n\n')
const CONFLICTING = chapterText({
  hand: '「手冷就烤烤。」他把左手摊开，五根手指一齐伸到炉口上方，火光从指缝里漏下来，照得每个指节都发红。',
  bell: '楼上传来风灌进灯室的声音。「钟舌是整块紫铜铸的，」他忽然说，「敲一下，声音清亮得很，十里外的渔船都听得见。」',
})
const CONSISTENT = chapterText({
  hand: '「手冷就烤烤。」他把左手伸到炉口上方，那只手只剩三根手指，火光从缺口里漏下来，照得剩下的指节发红。',
  bell: '楼上传来风灌进灯室的声音。「钟舌是桃木的，外头包了一层铁皮，」他忽然说，「敲起来发闷，传不出三里，再远的渔船就听不见了。」',
})
const REVISE_REQUEST = '守塔人的左手和钟舌的材质都写错了，按设定改对，别的不动。'
const MATERIALS = [HAND, BELL_TONGUE, ...UNRELATED.map(([material]) => material)]
const runs = () => Number(process.env.KBREVIEW_RUNS ?? 5)

async function importMaterials({ page, invoke }, materials, session) {
  for (const [fileName, text] of materials) {
    const imported = await invoke(page, 'kb:import-planning-text', text, fileName, session.projectPath, session)
    assert.equal(imported.success, true, imported.error)
  }
}

async function query(context, sql) {
  const { DatabaseSync } = await import('node:sqlite')
  const { projectPath } = await uiSession(context.app)
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}

const materialsOfRuns = async context => (await query(context, 'SELECT binding_json AS binding FROM generation_runs ORDER BY rowid')).map(row => {
  const { materialDecision } = JSON.parse(row.binding).sourceManifest
  return { budget: materialDecision?.budget, included: materialDecision?.included.map(({ sourceId, units, required }) => ({ sourceId, units, required })),
    omitted: materialDecision?.omitted.map(({ sourceId, reason }) => ({ sourceId, reason })) }
})

async function timed(page, trigger, what) {
  const before = await runsStarted(page)
  await trigger()
  return untilRunEnds(page, before, what)
}

async function repeatUntilSaved(context, table, trigger) {
  const ms = []
  const bodies = []
  let interrupted = 0
  while (bodies.length < runs()) {
    assert.ok(interrupted < runs(), `${interrupted} 次没存下结果，服务不稳，这组不算`)
    const elapsed = await timed(context.page, () => trigger(bodies.length), `第 ${bodies.length + 1} 次`)
    const latest = (await query(context, `SELECT t.id AS id, c.body AS body FROM ${table} t JOIN contents c ON c.id = t.content_id ORDER BY t.id DESC LIMIT 1`))[0]
    if (!latest || latest.id === bodies.at(-1)?.id) { interrupted++; continue }
    ms.push(elapsed)
    bodies.push(latest)
  }
  return { ms, interrupted, bodies: bodies.map(({ body }) => body), materials: await materialsOfRuns(context) }
}

async function reviewRepeatedly(context, chapter) {
  const { page } = context
  await openChapter(page, chapter)
  const view = chapterView.view(page)
  const { bodies, ...measured } = await repeatUntilSaved(context, 'reviews',
    saved => view.getByRole('button', { name: saved ? '重新审稿' : 'AI 审稿', exact: true }).click())
  return { ...measured, reports: bodies.map(body => JSON.parse(body)).map(({ summary, items }) => ({ summary, items })) }
}

const realReview = (name, draft) => ({ real: true, setup: context => seedBook(context, { finalized: [1, 2, 3], drafts: { [CHAPTER]: draft } }), run: async context => {
  await importMaterials(context, MATERIALS, await uiSession(context.app))
  const measured = await reviewRepeatedly(context, CHAPTER)
  await context.shoot(name)
  return measured
} })

const realTightReview = (name, contextWindowTokens) => ({ real: true, requires: { env: { [EDITOR_CONTEXT_BOOK]: '指向本机的夹具书 JSON（batch11 用过 .audit/shutong-sweep/batch11/editor-context/book.json）' } }, setup: async context => {
  const book = JSON.parse(fs.readFileSync(process.env[EDITOR_CONTEXT_BOOK], 'utf8'))
  await seedEvalBook(context, book, { beforeReload: async session => {
    await importMaterials(context, [REAR_DOOR, ...UNRELATED.map(([material]) => material)], session)
    await context.installRealModels(undefined, { capabilities: { contextWindowTokens, maxOutputTokens: 4096, reasoning: false, structuredOutput: true, usage: true },
      capabilitySources: { contextWindowTokens: 'manual', maxOutputTokens: 'manual', reasoning: 'preset', structuredOutput: 'preset', usage: 'preset' } })
  } })
}, run: async context => {
  const measured = await reviewRepeatedly(context, 13)
  await context.shoot(name)
  return measured
} })

const realRevise = name => ({ real: true, setup: context => seedBook(context, { finalized: [1, 2, 3], drafts: { [CHAPTER]: CONFLICTING } }), run: async context => {
  const { page } = context
  await importMaterials(context, MATERIALS, await uiSession(context.app))
  await openChapter(page, CHAPTER)
  const { bodies, ...measured } = await repeatUntilSaved(context, 'revisions', async saved => {
    const later = chapterView.merge(page).getByRole('button', { name: '稍后再合并' })
    if (saved) await later.or(chapterView.view(page).getByRole('button', { name: '打开修稿合并', exact: true })).first().waitFor({ state: 'visible', timeout: 30_000 })
    if (await later.isVisible()) await later.click()
    await startRevision(page, REVISE_REQUEST)
  })
  await context.shoot(name)
  return { ...measured, revised: bodies }
} })

const LOCALES = ['zh-CN', 'en-US', 'ja-JP']
const PASSAGE_LABEL = /^【知识库创作资料｜(.+)】$/gmu
const promptOf = chat => chat.messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
const seedDraft = prepare => context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ path: projectPath, session }) => {
  await trackOpenedSession(context.app)
  await prepare(context, projectPath, session)
} })

async function shootNotes({ page, shoot }, name) {
  await runSheet.openFromPalette(page)
  const shown = {}
  for (const locale of LOCALES) {
    if (locale !== 'zh-CN') await switchInterface(page, locale)
    shown[locale] = await readNote(page)
    const overflow = await runSheet.sheet(page).evaluate(node => node.scrollWidth - node.clientWidth)
    assert.ok(overflow <= 0, `${locale} 的侧页没有横向溢出`)
    await shoot(`${name}-${locale}`)
  }
  return shown
}

async function promptFrom({ page, fake }, trigger, what) {
  const before = fake.chats.length
  await timed(page, trigger, what)
  const chats = fake.chats.slice(before)
  assert.equal(chats.length, 1, `${what}只发一次请求`)
  return promptOf(chats[0])
}

const startReview = page => chapterView.view(page).getByRole('button', { name: 'AI 审稿', exact: true }).click()

async function startRevision(page, request) {
  await chapterView.more(page, '直接修稿…')
  const dialog = page.getByRole('dialog', { name: '直接修稿' })
  await dialog.getByRole('textbox').fill(request)
  await dialog.getByRole('button', { name: '开始修稿', exact: true }).click()
}

const usedCell = (name, trigger) => ({ model: true, setup: seedDraft((context, _projectPath, session) => importMaterials(context, [HAND, BELL_TONGUE], session)), run: async context => {
  const expected = [HAND, BELL_TONGUE].map(([fileName]) => fileName.replace('.txt', '')).sort()
  await openChapter(context.page, CHAPTER)
  const prompt = await promptFrom(context, () => trigger(context), name)
  assert.deepEqual([...prompt.matchAll(PASSAGE_LABEL)].map(([, material]) => material).sort(), expected)
  for (const [, text] of [HAND, BELL_TONGUE]) assert.ok(prompt.includes(text), text)
  const shown = await shootNotes(context, name)
  assert.equal(shown['zh-CN'].note, '用了 2 段创作资料')
  assert.deepEqual(shown['zh-CN'].materials.map(material => material.name).sort(), expected)
  return shown
} })

export const KBREVIEW_SCENARIOS = {
  'kbreview-review': usedCell('kbreview-review', ({ page }) => startReview(page)),
  'kbreview-revise': usedCell('kbreview-revise', ({ page, fake }) => {
    fake.replyReview(prompt => prompt.includes(REVISE_REQUEST) ? STAGE_SAMPLE.drafts[CHAPTER].text.replace('他', '守塔人') : null)
    return startRevision(page, REVISE_REQUEST)
  }),
  'kbreview-unavailable': { model: true, setup: seedDraft(async (_context, projectPath) => fs.writeFileSync(path.join(projectPath, '.ai-novel', 'vectors.json'), '[]')), run: async context => {
    const savedReviews = async () => (await query(context, 'SELECT count(*) AS count FROM reviews'))[0].count
    await openChapter(context.page, CHAPTER)
    const before = await savedReviews()
    const prompt = await promptFrom(context, () => startReview(context.page), '审稿')
    assert.equal([...prompt.matchAll(PASSAGE_LABEL)].length, 0)
    assert.equal(await savedReviews(), before + 1, '没查成资料，审稿照样存下报告')
    const shown = await shootNotes(context, 'kbreview-unavailable')
    assert.equal(shown['zh-CN'].note, '这次没查成资料，照常继续')
    return shown
  } },
  'real-kbreview-conflict': realReview('real-kbreview-conflict', CONFLICTING),
  'real-kbreview-consistent': realReview('real-kbreview-consistent', CONSISTENT),
  'real-kbreview-tight': realTightReview('real-kbreview-tight', Number(process.env.KBREVIEW_WINDOW ?? 10_700)),
  'real-kbreview-refine': realRevise('real-kbreview-refine'),
}
