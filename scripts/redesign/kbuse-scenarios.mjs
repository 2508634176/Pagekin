import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { switchInterface } from './err914-scenarios.mjs'
import { FAKE_MODEL, FIXTURE_PROSE } from './fake-model.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { EDITOR_CONTEXT_BOOK, seedBook, seedEvalBook, writeChapter } from './real-scenarios.mjs'
import { firstLine, seedStageSample, untilGateHolds } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const EMBEDDING_MODEL = Object.freeze({ ...FAKE_MODEL, id: 'kbuse-embedding', name: '驱动检索模型', modelName: 'text-embedding-3-small', purposes: ['embedding'] })
const SHORT_EVENTS = '林岚来到雾隐渡，在石碑下发现守夜人的暗号。'
const LONG_EVENTS = '林岚在灯塔里找到父亲留下的旧日志，日志提到沉船当晚有人在码头点灯示警；她决定趁退潮沿北岸礁石搜寻，途中遇见守塔人，两人争执后结伴而行，最终在雾隐渡的石碑下发现暗号。'
const FERRY = ['雾隐渡设定.txt', '雾隐渡：石碑背面刻着暗号「潮落三更」。']
const CULTIVATION = ['修炼体系.txt', '灵脉分九品，九品最低，一品最高；修士突破时需服用玄冰丹压住心火。']
const PASSWORD = ['门规.txt', '开门的口令是「潮落三更」，喊错一个字，铜铃就响。']
const RULE = ['守塔人规矩.txt', '守塔人世代相传一条规矩：灯灭之后不许开门，哪怕门外喊的是自己的名字。']
const STREETS = Array.from({ length: 20 }, (_, index) => [`街巷${index + 1}.txt`, `集市往东第${index + 1}条街，铺子天亮才开。`])
const BELL = ['雾钟来历.txt', '雾钟的钟舌是用沉船「白鹭号」的船钉熔铸的，敲响时尾音会带一丝铁锈般的颤。']
const UNRELATED = [
  [CULTIVATION, ['灵脉', '玄冰丹', '心火']],
  [['宫廷礼制.txt', '皇帝寿辰，百官着绛纱袍入太和殿，行三跪九叩之礼。'], ['绛纱袍', '太和殿', '三跪九叩']],
  [['星舰编制.txt', '曙光级星舰配备两座反物质引擎，舰员三百二十人。'], ['星舰', '反物质', '曙光级']],
  [['药膳方子.txt', '当归炖乌鸡要先焯水，文火三个时辰，起锅前撒枸杞。'], ['当归', '乌鸡', '枸杞']],
  [['股市旧闻.txt', '那年橡胶期货连跌七天，交易所门口挤满了要平仓的人。'], ['橡胶期货', '交易所', '平仓']],
  [['电竞战队.txt', '赤焰战队的中单选手惯用左手，决赛时换了一副新键盘。'], ['赤焰战队', '中单', '键盘']],
  [['草原部落.txt', '白鹿部每逢那达慕赛马，胜者可得一柄镶狼牙的弯刀。'], ['白鹿部', '那达慕', '狼牙']],
  [['机甲规格.txt', '重装机甲的肩炮射程八公里，驾驶舱用神经接驳操控。'], ['机甲', '肩炮', '神经接驳']],
  [['学院社团.txt', '天文社每周五在教学楼顶楼聚会，社长总忘带望远镜。'], ['天文社', '教学楼', '望远镜']],
  [['沙漠商队.txt', '驼队穿越赤砂海要走四十天，领队腰间挂着银壶。'], ['驼队', '赤砂海', '银壶']],
]
const MEANINGS = [/暗号|口令/u, /集市|铺子/u, /灯塔|沉船/u]
const crowdText = chapter => `林岚在灯塔里翻看父亲的旧日志，沉船当晚码头有人点灯。第${chapter}次退潮时她沿北岸礁石搜寻，守塔人与她争执后结伴而行。`
const textOf = chat => chat.messages.map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')

export { BELL, CULTIVATION, crowdText, FERRY, finishWriting, measure, seed, SHORT_EVENTS, startWriting, STREETS, textOf, UNRELATED }

function answerEmbeddingsByMeaning(fake) {
  const answer = async (request, response) => {
    const { input } = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'))
    const data = [input].flat().map((text, index) => ({ index, embedding: [...MEANINGS.map(meaning => meaning.test(text) ? 1 : 0), 0.1] }))
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }))
  }
  fake.setScenarioRequestHandler((request, response) => {
    if (request.url !== '/v1/embeddings') return false
    void answer(request, response)
    return true
  })
}

async function importMaterial({ page, invoke }, [fileName, text], session) {
  const imported = await invoke(page, 'kb:import-planning-text', text, fileName, session.projectPath, session)
  assert.equal(imported.success, true, imported.error)
}

async function importFinalizedChapter({ page, invoke }, number, session) {
  const imported = await invoke(page, 'kb:import-text', crowdText(number), `第${number}章 定稿.txt`, session.projectPath, session)
  assert.equal(imported.success, true, imported.error)
  const { id } = await invoke(page, 'db:draft-get-finalized', number, session.projectPath, session)
  assert.equal((await invoke(page, 'db:finalization-link-knowledge-document', id, imported.docId, session.projectPath, session)).success, true)
}

const seed = ({ chapter, keyEvents, materials, embedding = false, chapterText = crowdText, prepare }) => context => seedStageSample(context, { landOnChapter3: false, totalChapters: 12,
  beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    await trackOpenedSession(context.app)
    const later = Array.from({ length: chapter - 3 }, (_, index) => index + 3)
    const finalized = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: later.map(number => {
      const content = (chapterText === crowdText ? STAGE_SAMPLE.drafts[number]?.text : undefined) ?? chapterText(number)
      return { chapterNumber: number, title: stageChapterTitle(number), content, wordCount: countUnits(content) }
    }) }, projectPath, session)
    assert.equal(finalized.success, true, finalized.failure?.code)
    assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: chapter, title: '夜渡', role: '发展', purpose: '推进灯塔与沉船的线索',
      keyEvents, characters: ['林岚', '守塔人'] }, projectPath, session)).success, true)
    if (embedding) {
      answerEmbeddingsByMeaning(context.fake)
      assert.equal((await invoke(page, 'llm:save-model', EMBEDDING_MODEL)).success, true)
      assert.equal((await invoke(page, 'llm:set-default-embedding-model', EMBEDDING_MODEL.id)).success, true)
    }
    for (let number = 1; number < chapter; number++) await importFinalizedChapter(context, number, session)
    for (const material of materials) await importMaterial(context, material, session)
    if (embedding) {
      const rebuilt = await invoke(page, 'kb:backfill-vectors', projectPath, session)
      assert.equal(rebuilt.success, true, rebuilt.error)
    }
    await prepare?.(projectPath, context, session)
  } })

async function startWriting({ page }, chapter) {
  await chapterView.open(page, chapter)
  await chapterView.view(page).getByRole('button', { name: '写作此章', exact: true }).click()
}

async function finishWriting({ page, fake }, before) {
  await chapterView.prose(page).getByText(firstLine(FIXTURE_PROSE)).first().waitFor({ state: 'visible', timeout: 120_000 })
  const prose = fake.chats.slice(before).filter(chat => chat.kind === 'prose')
  assert.ok(prose.length >= 1, '写出了正文')
  return textOf(prose.at(-1))
}

function measure(prompt, fileName) {
  const passages = prompt.split('\n').filter(line => /^\[\d+\] \(.*相关度/u.test(line))
  return {
    materialInPrompt: passages.some(line => line.includes(`(${fileName},`)),
    materials: passages.filter(line => !/\(第\d+章/u.test(line)).length,
    chapters: passages.filter(line => /\(第\d+章/u.test(line)).length,
    passages,
  }
}

const cell = (name, options, fileName = FERRY[0]) => ({ model: true, setup: seed(options), run: async context => {
  const before = context.fake.chats.length
  await startWriting(context, options.chapter)
  const measured = measure(await finishWriting(context, before), fileName)
  await runSheet.openFromPalette(context.page)
  await context.shoot(name)
  assert.equal(measured.materialInPrompt, true, `创作资料进了提示词：${JSON.stringify(measured.passages)}`)
  return measured
} })

const realCell = (name, materials, keyEvents) => ({ real: true, setup: context => seedBook(context, { finalized: [1, 2, 3] }), run: async context => {
  const session = await uiSession(context.app)
  for (const number of [1, 2, 3]) await importFinalizedChapter(context, number, session)
  for (const material of materials) await importMaterial(context, material, session)
  if (keyEvents) {
    assert.equal((await context.invoke(context.page, 'db:blueprint-upsert', { chapterNumber: 4, title: stageChapterTitle(4), role: '发展', purpose: '推进灯塔与沉船的线索',
      keyEvents, characters: ['林岚'] }, session.projectPath, session)).success, true)
    await context.reload()
    await stage.openFromLibrary(context.page, STAGE_SAMPLE.name)
  }
  const written = await writeChapter(context, 4, [])
  const { content } = await chapterView.savedDraft(context, await uiSession(context.app), 4)
  await context.shoot(name)
  return { ...written, leaked: UNRELATED.flatMap(([, marks]) => marks).filter(mark => content.includes(mark)), usedBell: /白鹭号|船钉/u.test(content), content }
} })

const smallWindow = tokens => ({ capabilities: { contextWindowTokens: tokens, maxOutputTokens: 4096, reasoning: false, structuredOutput: true, usage: true },
  capabilitySources: { contextWindowTokens: 'manual', maxOutputTokens: 'manual', reasoning: 'preset', structuredOutput: 'preset', usage: 'preset' } })

async function recordContinuity(projectPath, evidenceByChapter) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(projectPath, '.ai-novel', 'project.db'))
  try {
    const insert = db.prepare(`INSERT INTO summary_snapshots_all (draft_id, chapter_number, chapter_notes, continuity_facts, source_finalization_id, source_content_hash, projection_generation)
      SELECT d.id, d.chapter_number, ?, ?, o.finalization_id, o.content_hash, m.generation
      FROM drafts d JOIN finalization_outbox o ON o.draft_id = d.id JOIN continuity_projection_meta m ON m.id = 'main' WHERE d.chapter_number = ? AND d.status = 'finalized'`)
    for (const [chapter, evidence] of evidenceByChapter) {
      const facts = [{ category: 'character-state', entities: ['林岚'], statement: evidence, sourceChapter: chapter, evidence }]
      assert.equal(insert.run(evidence, JSON.stringify(facts), chapter).changes, 1, `第 ${chapter} 章写进了定稿要点`)
    }
  } finally { db.close() }
}

async function captureSelections(app) {
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('generation:begin')
    globalThis.__kbuseDecisions = []
    ipcMain._invokeHandlers.set('generation:begin', async (event, request, ...rest) => {
      if (request.materialDecision) globalThis.__kbuseDecisions.push(request.materialDecision)
      return original(event, request, ...rest)
    })
  })
}

async function selectionOf({ app, page, invoke }) {
  const decision = (await app.evaluate(() => globalThis.__kbuseDecisions)).at(-1)
  assert.ok(decision, '写章时记下了材料收据')
  const session = await uiSession(app)
  const documents = new Map((await invoke(page, 'kb:list-documents', session.projectPath, session)).map(document => [document.id, document.fileName]))
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(session.projectPath, '.ai-novel', 'project.db'), { readOnly: true })
  const chapters = new Map(db.prepare('SELECT id, chapter_number AS chapter FROM drafts').all().map(row => [String(row.id), row.chapter]))
  db.close()
  const label = ({ sourceId }) => {
    const [kind, id] = sourceId.split(':')
    if (kind === 'kb') return `${/^第\d+章/u.test(documents.get(id)) ? '定稿库段' : '创作资料'} ${documents.get(id)}`
    if (kind === 'finalized') return `定稿取证 第${chapters.get(id)}章`
    return kind === 'reference' ? '线索' : '作者资料'
  }
  return {
    budget: decision.budget,
    included: decision.included.map(item => ({ label: label(item), units: item.units, required: item.required })),
    omitted: decision.omitted.map(item => ({ label: label(item), reason: item.reason })),
  }
}

const tightText = chapter => [
  `第${chapter}天，雾比前一天更低。林岚沿着旧港的石阶往下走，鞋底沾满潮泥，岸边的铺子一间接一间关了门。`,
  `她在第${chapter}根系缆桩旁停住，桩上的刻痕被新漆盖过，只剩下一道浅浅的凹线，指甲能摸得出来。`,
  `守塔人说那是第${chapter}次有人来问同一件事。他把灯芯剪短，手指上全是油，眼睛始终没有离开海面。`,
  '林岚把他的话写进本子，又把那一页撕下来折好，塞进外套里侧的口袋，没有再问。',
  '夜里潮水退得很远，礁石露出来，像一排没有合上的牙。她站了很久，听见钟声比规定的时辰早了一刻。',
].join('\n\n')
const TIGHT_CHAPTER = 9
const TIGHT_WINDOW = 9500
const TIGHT_THREADS = ['提前的钟声', '撕掉的名录页', '父亲失踪那晚'].map(title => ({ title, type: '伏笔', targetStartChapter: 3, targetEndChapter: 11,
  authorIntent: '这条线要慢慢收紧，本章只让林岚离答案近一步，不让任何人物把谜底说出来' }))
const TIGHT_EVENTS = '守塔人终于提起林岚的父亲也曾问过雾钟的事。'

const tightCell = (name, materials) => ({ model: true, setup: seed({ chapter: TIGHT_CHAPTER, keyEvents: TIGHT_EVENTS, materials, chapterText: tightText,
  prepare: async (projectPath, { page, invoke }, session) => {
    for (const thread of TIGHT_THREADS)
      assert.equal((await invoke(page, 'db:narrative-thread-plan-create', thread, projectPath, session)).success, true)
    await recordContinuity(projectPath, Array.from({ length: TIGHT_CHAPTER - 3 }, (_, index) => [index + 3, `守塔人说那是第${index + 3}次有人来问同一件事。`]))
    assert.equal((await invoke(page, 'llm:save-model', { ...FAKE_MODEL, ...smallWindow(TIGHT_WINDOW) })).success, true)
  } }), run: async context => {
  await captureSelections(context.app)
  const before = context.fake.chats.length
  await startWriting(context, TIGHT_CHAPTER)
  const measured = measure(await finishWriting(context, before), BELL[0])
  const selected = await selectionOf(context)
  await runSheet.openFromPalette(context.page)
  await context.shoot(name)
  assert.ok(measured.materialInPrompt, `创作资料进了提示词：${JSON.stringify(measured.passages)}`)
  assert.ok(selected.included.some(item => item.label === `创作资料 ${BELL[0]}`), `收据记着这一段：${JSON.stringify(selected)}`)
  assert.ok(selected.omitted.some(item => item.reason === 'budget'), '这档窗口装不下全部材料')
  return selected
} })

const BASEMENT = ['旧楼地下室.txt', '港务局旧楼的地下档案室从不上锁，门是被水压住的：涨潮时地下水顶住门板，谁也推不开，只有退潮后半个时辰能推动。门楣上钉着一块白铅牌，刻着「潮退方入」四个字，铅面被人用指甲划过三道。']
const REAL_TIGHT_EVIDENCE = [[4, '左臂撞上礁石'], [5, '那天下午就响了，早了整整两个钟头。'], [6, '最后一页被人撕掉了。'], [7, '把罗盘扔了出去。'], [8, '进港的海燕号避让不及'], [9, '夜间加巡。'], [10, '你父亲那晚来过塔下。'], [12, '十七，夜九时，旧楼后门。']]

const REAL_TIGHT_WINDOW = 10_700

const realTightCell = name => ({ real: true, requires: { env: { [EDITOR_CONTEXT_BOOK]: '指向本机的夹具书 JSON（batch11 用过 .audit/shutong-sweep/batch11/editor-context/book.json）' } }, setup: async context => {
  const book = JSON.parse(fs.readFileSync(process.env[EDITOR_CONTEXT_BOOK], 'utf8'))
  await seedEvalBook(context, book, { withDraft: false, beforeReload: async session => {
    await importMaterial(context, BASEMENT, session)
    for (const [material] of UNRELATED) await importMaterial(context, material, session)
    for (const [chapter, evidence] of REAL_TIGHT_EVIDENCE) assert.ok(book.chapters.find(item => item.n === chapter)?.text.includes(evidence), `第 ${chapter} 章有这句`)
    await recordContinuity(session.projectPath, REAL_TIGHT_EVIDENCE)
    await context.installRealModels(undefined, smallWindow(REAL_TIGHT_WINDOW))
  } })
}, run: async context => {
  await captureSelections(context.app)
  const written = await writeChapter(context, 13, [])
  const selected = await selectionOf(context)
  const { content } = await chapterView.savedDraft(context, await uiSession(context.app), 13)
  await context.shoot(name)
  return { ...written, selected, leaked: UNRELATED.flatMap(([, marks]) => marks).filter(mark => content.includes(mark)), content }
} })

export const KBUSE_SCENARIOS = {
  'kbuse-tight': tightCell('kbuse-tight', [BELL]),
  'kbuse-tight-whole': tightCell('kbuse-tight-whole', [BELL, ...UNRELATED.map(([material]) => material)]),
  'real-kbuse-tight': realTightCell('real-kbuse-tight'),
  'real-kbuse-whole': realCell('real-kbuse-whole', [BELL, ...UNRELATED.map(([material]) => material)]),
  'real-kbuse-origin': realCell('real-kbuse-origin', [BELL, ...UNRELATED.map(([material]) => material)], '守塔人带林岚登上钟楼看雾钟的钟舌，说出钟舌是用什么铸成的。'),
  'kbuse-a-short': cell('kbuse-a-short', { chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY, CULTIVATION] }),
  'kbuse-a-long': cell('kbuse-a-long', { chapter: 5, keyEvents: LONG_EVENTS, materials: [FERRY, CULTIVATION] }),
  'kbuse-c-short': cell('kbuse-c-short', { chapter: 9, keyEvents: SHORT_EVENTS, materials: [FERRY] }),
  'kbuse-c-long': cell('kbuse-c-long', { chapter: 9, keyEvents: LONG_EVENTS, materials: [FERRY] }),
  'kbuse-words-crowd': cell('kbuse-words-crowd', { chapter: 9, keyEvents: LONG_EVENTS, materials: [...STREETS, RULE] }, RULE[0]),
  'kbuse-whole': cell('kbuse-whole', { chapter: 5, keyEvents: '守塔人终于提起林岚的父亲也曾问过雾钟的事。', materials: [BELL, ...UNRELATED.map(([material]) => material)] }, BELL[0]),
  'kbuse-vector-crowd': cell('kbuse-vector-crowd', { chapter: 9, keyEvents: LONG_EVENTS, materials: [...STREETS, PASSWORD], embedding: true }, PASSWORD[0]),
  'kbuse-import-midway': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [FERRY] }), run: async context => {
    const { page, fake, shoot } = context
    const before = fake.chats.length
    fake.gate.hold()
    await startWriting(context, 5)
    try {
      await untilGateHolds(fake.gate, 60_000)
      await importMaterial(context, CULTIVATION, await uiSession(context.app))
    } finally { fake.gate.release() }
    const measured = measure(await finishWriting(context, before), FERRY[0])
    await runSheet.openFromPalette(page)
    await shoot('kbuse-import-midway')
    return measured
  } },
  'kbuse-unavailable': { model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, materials: [],
    prepare: projectPath => fs.writeFileSync(path.join(projectPath, '.ai-novel', 'vectors.json'), '[]') }), run: async context => {
    const { page, fake, shoot } = context
    const before = fake.chats.length
    await startWriting(context, 5)
    await finishWriting(context, before)
    const notes = {}
    for (const [locale, expected] of [['zh-CN', '这次没查成资料，照常继续'], ['en-US', 'Material lookup failed; continuing without it'], ['ja-JP', '資料を検索できませんでしたが、そのまま続けます']]) {
      if (locale !== 'zh-CN') await switchInterface(page, locale)
      else await runSheet.openFromPalette(page)
      notes[locale] = await runSheet.sheet(page).locator('.run-step-note').filter({ hasText: /\S/ }).innerText()
      assert.equal(notes[locale], expected)
      await shoot(`kbuse-unavailable-${locale}`)
    }
    return { notes }
  } },
}
