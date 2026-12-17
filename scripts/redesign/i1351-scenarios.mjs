import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import { seedStageSample } from './scenarios.mjs'
import { countUnits, STAGE_SAMPLE } from './stage-sample.mjs'

const TEXT = [
  '雾钟又早响了一刻。林岚放下铅笔，问守塔人：“你昨夜上过灯室吗？”',
  '守塔人摇头：“没有。钥匙一直在你父亲那里。”',
  '她推开灯室的门，钟绳末端系着一张纸条，上面写着：别在涨潮时敲钟。',
].join('\n\n')
const EVENTS = ['守塔人说出钥匙在父亲那里', '林岚找到钟绳上的纸条', '林岚决定当夜留下']
const EARLIER = '海风把她的围巾吹向内陆，像是有人在身后轻轻拽了一下。'
assert.ok(STAGE_SAMPLE.finalized[2].includes(EARLIER) && !TEXT.includes(EARLIER))

const seed = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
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

export const I1351_SCENARIOS = {
  'i1351-review': { model: true, setup: seed, run: async ({ page, fake, shoot }) => {
    const prompts = []
    fake.replyReview(prompt => {
      if (!prompt.includes('goalReviews')) return null
      prompts.push(prompt)
      const ids = [...new Set(prompt.match(/ch3:keyEvents:\d+/gu) ?? [])]
      assert.equal(ids.length, EVENTS.length, `三件事各有一个目标（实际 ${ids.join('、')}）`)
      return JSON.stringify({ summary: '线索清楚。', items: [
        { category: '措辞', severity: 'warning', description: '“像是有人”写得太虚，改成具体动作。', quote: EARLIER },
        { category: '节奏', severity: 'warning', description: '开头一句可以再短些。', quote: '雾钟又早响了一刻。' },
      ], goalReviews: ids.map((id, index) => ({ id, ...goalReviews[index] })) })
    })
    await chapterView.open(page, 3)
    await chapterView.review(page)
    const sheet = chapterView.reviewSheet(page)
    const folded = sheet.locator('details').filter({ hasText: '引自上一章 1 条' })
    await folded.waitFor({ state: 'visible', timeout: 60_000 })
    const stats = (await sheet.getByLabel('审稿统计').innerText()).split(/\s+/u)
    const notes = await sheet.locator('.stage-ch-issues .stage-ch-issue-tag').allInnerTexts()
    assert.deepEqual(stats, ['严重', '0', '建议', '1', '待核实', '1'])
    assert.deepEqual(notes, ['改进建议 · 节奏', '待核实 · 本章目标'])
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].indexOf(EARLIER) < prompts[0].indexOf('【待审正文开始】') || prompts[0].indexOf(EARLIER) > prompts[0].indexOf('【待审正文结束】'), '上一章的句子在待审正文的范围外')
    await shoot('i1351-report')
    await folded.locator('summary').click()
    await folded.getByText('引用的句子只在上一章，本章正文没有，不计入条数。').waitFor({ state: 'visible' })
    await sheet.locator('summary').filter({ hasText: /^检查通过 2 项$/u }).click()
    await folded.scrollIntoViewIfNeeded()
    await shoot('i1351-folded')
    return { stats, notes }
  } },
}
