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
import { seedBook, writeChapter } from './real-scenarios.mjs'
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

export { BELL, CULTIVATION, crowdText, FERRY, finishWriting, measure, seed, SHORT_EVENTS, startWriting, STREETS, UNRELATED }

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

const seed = ({ chapter, keyEvents, materials, embedding = false, prepare }) => context => seedStageSample(context, { landOnChapter3: false, totalChapters: 12,
  beforeReload: async ({ page, invoke, path: projectPath, session }) => {
    await trackOpenedSession(context.app)
    const later = Array.from({ length: chapter - 3 }, (_, index) => index + 3)
    const finalized = await invoke(page, 'db:draft-import-finalized-batch', { operationId: randomUUID(), chapters: later.map(number => {
      const content = STAGE_SAMPLE.drafts[number]?.text ?? crowdText(number)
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

export const KBUSE_SCENARIOS = {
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
    for (const [locale, expected] of [['zh-CN', '这次没查成资料，正文照常写'], ['en-US', 'Material lookup failed; writing continues'], ['ja-JP', '資料を検索できませんでしたが、執筆は続けます']]) {
      if (locale !== 'zh-CN') await switchInterface(page, locale)
      else await runSheet.openFromPalette(page)
      notes[locale] = await runSheet.sheet(page).locator('.run-step-note').innerText()
      assert.equal(notes[locale], expected)
      await shoot(`kbuse-unavailable-${locale}`)
    }
    return { notes }
  } },
}
