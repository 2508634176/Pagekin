import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { countUnits } from './stage-sample.mjs'

const FAR = '守塔人提起灯，等着林岚把最后一格潮汐画完。'
const FIRST = '清晨的旧港很静，雾钟只响了一声。'
const LONG = '林岚把铅笔别在耳后，数着浪头的间隔，又把昨夜那一格重新描了一遍，直到纸面起了毛，她才发现自己数错了整整一轮，而雾钟始终没有再响。'
const MISSING = '她把船票撕成了两半。'
const EARLIER = '守塔人昨夜已经离开旧港。'
const PASSED = '天亮以后，海鸥已经飞远了。'
const tide = (from, count) => Array.from({ length: count }, (_, i) => `第 ${from + i} 次涨潮时，窗外的航标灯一盏接一盏地亮起来，潮水在堤脚退了又涨。`)
const TEXT = [FIRST, ...tide(1, 15), `${LONG}风向变了。`, ...tide(16, 15), `雾从外海慢慢推进来。${FAR}堤上没有人说话。`, ...tide(31, 8), PASSED].join('\n\n')
const REPORT = JSON.stringify({
  summary: '节奏清楚，有几处要改。',
  items: [
    { category: '连续性', severity: 'error', description: '前文写灯已经送回灯室，这里又提在手里。', quote: FAR },
    { category: '措辞', severity: 'warning', description: '两处都在写雾钟，可以合并。', quote: `${FIRST}\n${LONG}` },
    { category: '动机', severity: 'warning', description: '撕船票的动机没有交代。', quote: MISSING },
    { category: '确定性一致性预检', severity: 'warning', description: '蓝图与前文的定稿冲突，请对照原文。', quote: EARLIER, stableFactKey: 'fact:keeper', sourceChapter: 2 },
    { category: '收尾', severity: 'pass', description: '收尾干净。', quote: PASSED },
  ],
})

const seed = context => seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
  const draft = await invoke(page, 'db:draft-create', { chapterNumber: 3, version: 2, source: 'write', content: TEXT, wordCount: countUnits(TEXT) }, path, session)
  assert.equal(draft.success, true, draft.failure?.code)
  assert.equal((await invoke(page, 'db:draft-update-status', draft.id, 'reviewed', undefined, path, session)).success, true)
  const review = await invoke(page, 'db:review-create', { baseDraftId: draft.id, content: REPORT,
    expectedSource: { id: draft.id, chapterNumber: 3, version: 2, status: 'reviewed', content: TEXT } }, path, session)
  assert.equal(review.success, true, review.failure?.code)
} })

const sheet = page => page.getByRole('complementary', { name: /^(审稿报告|Review report|レビューレポート)$/ })
const quote = (page, text) => sheet(page).getByRole('button', { name: text, exact: true })
const settle = page => page.waitForTimeout(400)
const checks = page => sheet(page).locator('input[type="checkbox"]').evaluateAll(boxes => boxes.map(box => box.checked))

const facts = (page, sentence) => chapterView.prose(page).evaluate((content, sentence) => {
  const line = [...content.querySelectorAll('.cm-line')].find(candidate => candidate.textContent.includes(sentence))
  if (!line) return { rendered: false }
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const start = line.textContent.indexOf(sentence)
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + node.length
    if (start >= offset && start < end) range.setStart(node, start - offset)
    if (start + sentence.length > offset && start + sentence.length <= end) range.setEnd(node, start + sentence.length - offset)
    offset = end
  }
  const box = range.getBoundingClientRect()
  const scroller = content.closest('.stage-ch-scroll')
  const frame = scroller.getBoundingClientRect()
  const bar = document.querySelector('.cm-selbar')?.getBoundingClientRect()
  return {
    rendered: true,
    offCenter: Math.round((box.top + box.bottom) / 2 - (frame.top + frame.bottom) / 2),
    marks: [...document.querySelectorAll('.cm-selectionBackground')].map(mark => mark.getBoundingClientRect())
      .filter(mark => mark.bottom > box.top && mark.top < box.bottom).length,
    selection: String(getSelection()),
    bar: bar ? { top: Math.round(bar.top), bottom: Math.round(bar.bottom), hidesSentence: [...range.getClientRects()].some(r => r.left < bar.right && bar.left < r.right && r.top < bar.bottom - 1 && bar.top < r.bottom - 1) } : null,
    scroll: Math.round(scroller.scrollTop),
  }
}, sentence)

async function jump(page, sentence) {
  await quote(page, sentence).click()
  await settle(page)
  return facts(page, sentence)
}

function landed(result, label) {
  assert.ok(result.rendered && result.marks > 0, `${label}：那一句已标出`)
  assert.ok(Math.abs(result.offCenter) < 120, `${label}：那一句在中间附近，实际偏 ${result.offCenter}`)
  assert.equal(result.bar?.hidesSentence ?? false, false, `${label}：浮动条不挡那一句`)
}

const openReport = async page => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await chapterView.open(page, 3)
  await sheet(page).waitFor({ state: 'visible' })
  await settle(page)
}

export const QUOTEJUMP_SCENARIOS = {
  'quotejump-draft': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await openReport(page)
    const before = await checks(page)
    await shoot('quotejump-before')
    const far = await jump(page, FAR)
    landed(far, '远处一句')
    assert.equal(far.selection, FAR)
    await page.mouse.move(700, 880)
    await shoot('quotejump-after')
    const long = await jump(page, LONG)
    landed(long, '跨行长句')
    await shoot('quotejump-long')
    await quote(page, MISSING).click()
    await page.getByText('正文里没找到这句，可能已经改过。').waitFor({ state: 'visible' })
    const missing = await facts(page, LONG)
    assert.deepEqual([missing.selection, missing.scroll], [LONG, long.scroll], '没找到时选区和位置不变')
    await shoot('quotejump-missing')
    await quote(page, EARLIER).click()
    await page.getByText('本章正文里没有这句，可能出自前文或设定。').waitFor({ state: 'visible' })
    await shoot('quotejump-earlier')
    const first = await jump(page, FIRST)
    assert.equal(first.selection, FIRST)
    assert.equal(first.bar?.hidesSentence ?? false, false, '章首一句：浮动条不挡那一句')
    await shoot('quotejump-first')
    assert.deepEqual(await checks(page), before, '勾选没有变')
    await jump(page, FAR)
    await page.keyboard.type('灯灭了。')
    const body = await stage.proseBody(chapterView.prose(page))
    assert.ok(body.includes('雾从外海慢慢推进来。灯灭了。堤上没有人说话。'), '直接打字改掉了选中的那一句')
    return { far, long, missing, first, checks: before }
  } },

  'quotejump-keyboard': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await openReport(page)
    await sheet(page).getByRole('checkbox').first().focus()
    await page.keyboard.press('Tab')
    const focused = await page.evaluate(() => document.activeElement.textContent)
    assert.equal(focused, FAR)
    await shoot('quotejump-focus')
    await page.keyboard.press('Enter')
    await settle(page)
    const result = await facts(page, FAR)
    landed(result, '键盘')
    return result
  } },

  'quotejump-final': { model: true, setup: seed, run: async ({ page, shoot }) => {
    await openReport(page)
    await chapterView.finalize(page, 3)
    if (!await sheet(page).isVisible()) await chapterView.more(page, '审稿报告')
    await sheet(page).waitFor({ state: 'visible' })
    await settle(page)
    const far = await jump(page, FAR)
    landed(far, '定稿章')
    assert.equal(far.bar, null, '定稿章没有润色浮动条')
    await page.mouse.move(700, 880)
    await shoot('quotejump-final')
    const body = await stage.proseBody(chapterView.prose(page))
    await page.keyboard.type('x')
    await settle(page)
    assert.equal(await stage.proseBody(chapterView.prose(page)), body, '定稿正文不变')
    return far
  } },
}
