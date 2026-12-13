import assert from 'node:assert/strict'

import * as blueprint from './pages/blueprint.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { seedBook } from './real-scenarios.mjs'

const OUTLINE_TITLES = { 9: '占位甲', 10: '占位乙', 11: '占位丙' }
const synopsis = ['# 情节大纲',
  ...[1, 2, 3, 4, 5, 6, 7, 8].map(number => `## 第${number}章：旧事${number}\n林岚沿着潮汐刻痕追查第 ${number} 处线索。`),
  `## 第9章：${OUTLINE_TITLES[9]}\n守塔人约林岚退潮时上灯塔，灯室里却只有一盏还温着的灯和父亲的旧怀表。`,
  `## 第10章：${OUTLINE_TITLES[10]}\n港务所要收回灯塔钥匙，林岚必须在天亮前决定把怀表交给谁。`,
  `## 第11章：${OUTLINE_TITLES[11]}\n沉船名录少了一页，林岚发现撕页的人一直替她保管信件。`].join('\n\n')

export const I1216_SCENARIOS = {
  'real-1216-blueprint-titles': { real: true, setup: context => seedBook(context, { core: { totalChapters: 11, synopsis } }), run: async context => {
    const { app, page, invoke, shoot } = context
    const session = await app.evaluate(() => globalThis.__driveOpened)
    const titlesInLibrary = async () => Object.fromEntries((await invoke(page, 'db:blueprint-get-all', session.projectPath, session)).map(item => [item.chapterNumber, item.title]))
    const before = await titlesInLibrary()
    await blueprint.open(page)
    await blueprint.generateRange(page, 9, 11)
    await runSheet.waitUntilOpen(page)
    await runSheet.waitForRunDone(page, 600_000)
    const after = await titlesInLibrary()
    for (const [chapterNumber, title] of Object.entries(before)) assert.equal(after[chapterNumber], title, `第 ${chapterNumber} 章原有章名不变`)
    for (const [chapterNumber, placeholder] of Object.entries(OUTLINE_TITLES)) {
      const title = after[chapterNumber]
      assert.ok(title && !title.includes(placeholder), `第 ${chapterNumber} 章没有照抄大纲章名：${title}`)
      assert.ok([...title].length <= 15 && !/^第[0-9零〇一二两三四五六七八九十百]+章/u.test(title), `第 ${chapterNumber} 章章名不超过 15 个字、不带章号：${title}`)
      await blueprint.planItem(page, chapterNumber).getByText(title, { exact: true }).waitFor({ state: 'visible' })
    }
    await shoot('real-1216-blueprint-titles')
    return { before, after }
  } },
}
