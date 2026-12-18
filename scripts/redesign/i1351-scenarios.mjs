import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { idle, mergeAll } from './followup-scenarios.mjs'
import { countUnits, STAGE_SAMPLE } from './stage-sample.mjs'

const TEXT = [
  '雾钟又早响了一刻。林岚放下铅笔，问守塔人：“你昨夜上过灯室吗？”',
  '守塔人摇头：“没有。钥匙一直在你父亲那里。”',
  '她推开灯室的门，钟绳末端系着一张纸条，上面写着：别在涨潮时敲钟。',
].join('\n\n')
const EVENTS = ['守塔人说出钥匙在父亲那里', '林岚找到钟绳上的纸条', '林岚决定当夜留下']
const EARLIER = '海风把她的围巾吹向内陆，像是有人在身后轻轻拽了一下。'

const seed = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  assert.ok(STAGE_SAMPLE.finalized[2].includes(EARLIER) && !TEXT.includes(EARLIER), '引的那句只在第 2 章定稿里')
  const draft = await invoke(page, 'db:draft-create', { chapterNumber: 3, version: 2, source: 'write', content: TEXT, wordCount: countUnits(TEXT) }, path, session)
  assert.equal(draft.success, true, draft.failure?.code)
  const blueprint = await invoke(page, 'db:blueprint-get', 3, path, session)
  assert.equal((await invoke(page, 'db:blueprint-upsert', { ...blueprint, keyEvents: EVENTS.join('\n') }, path, session)).success, true)
} })

const goalReviews = [
  { status: 'completed', description: '守塔人说了钥匙的下落。', evidence: [{ quote: '守塔人摇头："没有。钥匙一直在你父亲那里。"' }] },
  { status: 'completed', description: '林岚看到了纸条。', evidence: [{ quote: '钟绳末端系着一张纸条，上面写着：别在涨潮时敲钟。' }, { quote: '她拆开纸条读了两遍。' }] },
  { status: 'completed', description: '林岚留了下来。', evidence: [{ quote: '林岚决定今夜不走了。' }] },
]

const notes = [
  { category: '措辞', severity: 'warning', description: '“像是有人”写得太虚，改成具体动作。', quote: EARLIER },
  { category: '节奏', severity: 'warning', description: '开头一句可以再短些。', quote: '雾钟又早响了一刻。' },
]
const reportFor = (prompt, judgments) => {
  const ids = [...new Set(prompt.match(/ch3:keyEvents:\d+/gu) ?? [])]
  assert.equal(ids.length, EVENTS.length, `三件事各有一个目标（实际 ${ids.join('、')}）`)
  return JSON.stringify({ summary: '线索清楚。', items: notes, goalReviews: ids.map((id, index) => ({ id, ...judgments[index] })) })
}
const STAYS_UNMET = { status: 'unmet', description: '正文没写她留下。', evidence: [{ quote: '她推开灯室的门' }, { quote: '她转身下了楼。' }] }

const seedDeadCast = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  const draft = await invoke(page, 'db:draft-create', { chapterNumber: 3, version: 2, source: 'write', content: TEXT, wordCount: countUnits(TEXT) }, path, session)
  assert.equal(draft.success, true, draft.failure?.code)
  const roster = await invoke(page, 'db:character-roster-read', path, session)
  const committed = await invoke(page, 'db:character-roster-commit', { operationId: randomUUID(), expectedRevision: roster.revision,
    expectedIdentityRevision: roster.identityRevision, schemaVersion: 1, intent: 'manual_edit', entries: [...roster.entries, { characterId: `draft:${randomUUID()}`,
      name: '守塔人', role: 'supporting', gender: '', age: '', appearance: '', personality: '', background: '', abilities: '', motivation: '', relationships: [], arc: '', notes: '',
      currentState: { location: '', powerLevel: '', physicalState: '已死', mentalState: '', keyItems: '', recentEvents: '', updatedAtChapter: 2 } }] }, path, session)
  assert.equal(committed.success, true, JSON.stringify(committed.failure))
  const blueprint = await invoke(page, 'db:blueprint-get', 3, path, session)
  assert.equal((await invoke(page, 'db:blueprint-upsert', { ...blueprint, keyEvents: EVENTS.slice(0, 2).join('\n'), characters: ['守塔人'] }, path, session)).success, true)
} })

const translated = (locale, { open, spine, chapter, report, folded, note }) => ({ model: true, setup: seed, run: async ({ page, invoke, reload, fake, shoot }) => {
  fake.replyReview(prompt => prompt.includes('goalReviews') ? reportFor(prompt, goalReviews) : null)
  await chapterView.open(page, 3)
  await chapterView.review(page)
  await idle(page)
  assert.equal((await invoke(page, 'config:set', { locale })).success, true)
  await reload()
  await open(page, STAGE_SAMPLE.name)
  await page.getByRole('navigation', { name: spine }).getByRole('button', { name: chapter }).click()
  const details = page.getByRole('complementary', { name: report }).locator('details').filter({ hasText: folded })
  await details.locator('summary').click()
  await details.getByText(note).waitFor({ state: 'visible' })
  await details.scrollIntoViewIfNeeded()
  await shoot(`i1351-folded-${locale.slice(0, 2)}`)
  return { summary: await details.locator('summary').innerText() }
} })

export const I1351_SCENARIOS = {
  'i1351-en': translated('en-US', { open: stage.openFromLibraryEn, spine: 'Writing flow', chapter: /^3\D/, report: 'Review report',
    folded: '1 note from the previous chapter', note: 'Quoted only from the previous chapter, so not counted.' }),
  'i1351-ja': translated('ja-JP', { open: stage.openFromLibraryJa, spine: '執筆工程', chapter: /^3\D/, report: 'レビューレポート',
    folded: '前の章からの引用 1件', note: '引用文は前の章にしかないため、件数に含めていません。' }),

  'i1351-review': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    fake.replyReview(prompt => prompt.includes('goalReviews') ? reportFor(prompt, goalReviews) : null)
    await chapterView.open(page, 3)
    await chapterView.review(page)
    const sheet = chapterView.reviewSheet(page)
    const folded = sheet.locator('details').filter({ hasText: '引自上一章 1 条' })
    await folded.waitFor({ state: 'visible', timeout: 60_000 })
    const stats = (await sheet.getByLabel('审稿统计').innerText()).split(/\s+/u)
    const tags = await sheet.locator('.stage-ch-issues .stage-ch-issue-tag').allInnerTexts()
    assert.deepEqual(stats, ['严重', '0', '建议', '1', '待核实', '1'])
    assert.deepEqual(tags, ['改进建议 · 节奏', '待核实 · 本章目标'])
    await shoot('i1351-report')
    await folded.locator('summary').click()
    await folded.getByText('引用的句子只在上一章，本章正文没有，不计入条数。').waitFor({ state: 'visible' })
    await sheet.locator('summary').filter({ hasText: /^检查通过 2 项$/u }).click()
    await folded.scrollIntoViewIfNeeded()
    await shoot('i1351-folded')
    return { stats, tags }
  } },

  'i1351-preflight': { model: true, setup: seedDeadCast, run: async ({ page, fake, shoot }) => {
    fake.replyReview(prompt => {
      const ids = [...new Set(prompt.match(/ch3:keyEvents:\d+/gu) ?? [])]
      return prompt.includes('goalReviews') ? JSON.stringify({ summary: '有一处措辞要改。', items: [notes[0]], goalReviews: ids.map((id, index) => ({ id, ...goalReviews[index] })) }) : null
    })
    await chapterView.open(page, 3)
    await chapterView.review(page)
    const sheet = chapterView.reviewSheet(page)
    await sheet.locator('summary').filter({ hasText: /^引自上一章 1 条$/u }).waitFor({ state: 'visible', timeout: 60_000 })
    const issues = await sheet.locator('.stage-ch-issues .stage-ch-issue-tag').allInnerTexts()
    await shoot('i1351-preflight')
    assert.deepEqual(issues, ['改进建议 · 确定性一致性预检'])
    await sheet.getByText('有一致性提醒要核对。引自上一章的意见已折叠。', { exact: true }).waitFor({ state: 'visible' })
    return { issues }
  } },

  'i1351-followup': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    const asked = []
    fake.replyReview(prompt => prompt.includes('goalReviews') && !prompt.includes('【已确认纳入本次修稿的审稿项】') ? reportFor(prompt, [goalReviews[0], goalReviews[1], STAYS_UNMET]) : null)
    fake.replyRevision(() => JSON.stringify({
      edits: [
        { p: 1, op: 'replace', text: '雾钟又早响了一刻。林岚停下笔，问守塔人：“你昨夜上过灯室吗？”', for: [1] },
        { p: 2, op: 'replace', text: '守塔人低声摇头：“没有。钥匙一直在你父亲那里。”', linked: true },
        { p: 3, op: 'replace', text: '她轻手推开灯室的门，钟绳末端系着一张泛黄纸条，上面写着：别在涨潮时敲钟。林岚决定当夜留下。', linked: true },
      ],
    }))
    fake.replyFollowUp((_prompt, { notes: previous }) => { asked.push(...previous.map(note => note['类别'])); return null })
    await chapterView.open(page, 3)
    await chapterView.review(page)
    await idle(page)
    await chapterView.reviseButton(page).click()
    await chapterView.merge(page).waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    await mergeAll(page)
    const sheet = chapterView.followUpSheet(page)
    await sheet.waitFor({ state: 'visible', timeout: 90_000 })
    await idle(page)
    const measured = { hint: await chapterView.hint(page).innerText(), asked, summary: await sheet.locator('.stage-ch-sheet-summary').innerText(),
      folded: await sheet.locator('summary').filter({ hasText: /^引自上一章/u }).count() }
    await shoot('i1351-followed-up')
    assert.deepEqual(measured, { hint: '没有未解决的严重问题，可以定稿', asked: ['节奏', '本章目标', '本章目标', '本章目标'], summary: '上次勾选 1 条：已改好 1，没改好 0，说不准 0', folded: 0 }, JSON.stringify(measured))
    return measured
  } },

  'i1351-parafix-merge': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    const parafixItems = [
      { category: '节奏', severity: 'warning', description: '开头一句可以补足动作细节，直接落到林岚问话。', quote: '雾钟又早响了一刻。' },
      { category: '设定', severity: 'warning', description: '确认守塔人钥匙交接与前文是否一致。', quote: '守塔人摇头：“没有。钥匙一直在你父亲那里。”' },
      { category: '连续性', severity: 'warning', description: '核对纸条上的涨潮时间是否与潮位表冲突。', quote: '别在涨潮时敲钟。' },
    ]
    fake.replyReview(prompt => {
      if (!prompt.includes('goalReviews') || prompt.includes('【已确认纳入本次修稿的审稿项】')) return null
      const ids = [...new Set(prompt.match(/ch3:keyEvents:\d+/gu) ?? [])]
      return JSON.stringify({
        summary: '有三处待核对意见。',
        items: parafixItems,
        goalReviews: ids.map((id, index) => ({ id, ...goalReviews[index] })),
      })
    })
    fake.replyRevision(() => JSON.stringify({
      edits: [{ p: 1, op: 'replace', text: '雾钟又早响了一刻。林岚停下手中铅笔，抬头问守塔人：“你昨夜上过灯室吗？”', for: [1] }],
      skipped: [
        { id: 2, reason: '核对前文设定，钥匙确实一直由林岚父亲保管，无需改动。' },
        { id: 3, reason: '前文潮位表未限定涨潮敲钟禁令，纸条内容无矛盾。' },
      ],
    }))
    await chapterView.open(page, 3)
    await chapterView.review(page)
    await idle(page)
    const sheet = chapterView.reviewSheet(page)
    for (const box of await sheet.getByRole('checkbox').all()) await box.setChecked(true)
    await chapterView.reviseButton(page).click()
    const merge = chapterView.merge(page)
    await merge.waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    const skipped = merge.locator('.stage-ch-merge-skipped')
    await skipped.waitFor({ state: 'visible', timeout: 15_000 })
    const summaryText = await skipped.locator('summary').innerText()
    const isOpen = await skipped.evaluate(el => el.hasAttribute('open'))
    const bodyText = await skipped.innerText()
    assert.equal(isOpen, true, '1-2 条未改动意见默认展开')
    assert.match(summaryText, /有 2 条意见这次没改/u)
    assert.match(bodyText, /核对前文设定，钥匙确实一直由林岚父亲保管/u)
    await shoot('i1351-parafix-merge')
    return { summaryText, isOpen }
  } },

  'i1351-parafix-narrow': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const parafixItems = [
      { category: '节奏', severity: 'warning', description: '开头一句可以补足动作细节，直接落到林岚问话。', quote: '雾钟又早响了一刻。' },
      { category: '设定', severity: 'warning', description: '确认守塔人钥匙交接与前文是否一致。', quote: '守塔人摇头：“没有。钥匙一直在你父亲那里。”' },
    ]
    fake.replyReview(prompt => {
      if (!prompt.includes('goalReviews') || prompt.includes('【已确认纳入本次修稿的审稿项】')) return null
      const ids = [...new Set(prompt.match(/ch3:keyEvents:\d+/gu) ?? [])]
      return JSON.stringify({
        summary: '有两处待核对意见。',
        items: parafixItems,
        goalReviews: ids.map((id, index) => ({ id, ...goalReviews[index] })),
      })
    })
    fake.replyRevision(() => JSON.stringify({
      edits: [{ p: 1, op: 'replace', text: '雾钟又早响了一刻。林岚停下手中铅笔，抬头问守塔人：“你昨夜上过灯室吗？”', for: [1] }],
      skipped: [{ id: 2, reason: '核对前文设定，钥匙确实一直由林岚父亲保管，无需改动。' }],
    }))
    await chapterView.open(page, 3)
    await chapterView.review(page)
    await idle(page)
    const sheet = chapterView.reviewSheet(page)
    for (const box of await sheet.getByRole('checkbox').all()) await box.setChecked(true)
    await chapterView.reviseButton(page).click()
    const merge = chapterView.merge(page)
    await merge.waitFor({ state: 'visible', timeout: 60_000 })
    await idle(page)
    const skipped = merge.locator('.stage-ch-merge-skipped')
    await skipped.waitFor({ state: 'visible', timeout: 15_000 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    assert.equal(overflow, false, '窄屏 1280px 下合并页与未改动说明无横向溢出')
    await shoot('i1351-parafix-narrow')
    return { overflow }
  } },
}
