import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { switchInterface } from './err914-scenarios.mjs'
import { FAKE_MODEL } from './fake-model.mjs'
import { BELL, crowdText, CULTIVATION, FERRY, finishWriting, measure, seed, SHORT_EVENTS, startWriting, STREETS, UNRELATED } from './kbuse-scenarios.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const LOCALES = ['zh-CN', 'en-US', 'ja-JP']
const TOGGLE = /^(查看用到的创作资料|View the planning material used|使った創作資料を表示)$/
const stem = fileName => fileName.replace(/\.[^.]+$/, '')
const LORE = ['雾隐渡地方志·渡口沿革与守塔人口述合编（第三次修订稿，含附录与历年批注）.txt', [['石碑', '碑背刻着暗号'], ['渡船', '逢初七不开船'], ['钟声', '起雾时敲三下'],
  ['灯塔', '灯油由渡口供给'], ['船工', '林岚的父亲排第二班'], ['盐田', '退潮后才许下田']].map(([topic, rule]) =>
  `${topic}：雾隐渡的旧规矩，${rule}。${Array.from({ length: 12 }, (_, index) => `第${index + 1}条讲${topic}在第${index + 3}年的变动，由守夜人记进册子。`).join('')}`).join('\n\n')]

const smallWindow = contextWindowTokens => async (_projectPath, { page, invoke }) => {
  const saved = await invoke(page, 'llm:save-model', { ...FAKE_MODEL,
    capabilities: { contextWindowTokens, maxOutputTokens: FAKE_MODEL.maxTokens, reasoning: false, structuredOutput: true, usage: true },
    capabilitySources: { contextWindowTokens: 'manual', maxOutputTokens: 'manual', reasoning: 'preset', structuredOutput: 'preset', usage: 'preset' } })
  assert.equal(saved.success, true, JSON.stringify(saved))
}

export const leaveSearchBehind = fileName => async (projectPath, { page, invoke }, session) => {
  const document = (await invoke(page, 'kb:list-documents', projectPath, session)).find(item => item.fileName === fileName)
  assert.ok(document, `资料列表里没有 ${fileName}`)
  const file = path.join(projectPath, '.ai-novel', 'knowledge-copies', `${createHash('sha256').update(document.id, 'utf8').digest('hex')}.json`)
  const copy = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...copy, content: `${copy.content}\n\n补一句：渡口逢初七不开船。`, edited: true, indexDirty: true }))
}

export async function readNote(page) {
  const sheet = runSheet.sheet(page)
  const toggle = sheet.getByRole('button', { name: TOGGLE })
  const note = await sheet.locator('.run-step-note').filter({ hasText: /\S/ }).innerText()
  if (!await toggle.count()) return { note, materials: [] }
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  return { note, materials: await sheet.locator('.run-step-materials > li').evaluateAll(items => items.map(item => ({
    name: item.firstElementChild.textContent, openings: [...item.children].slice(1).map(line => line.textContent) }))) }
}

const cell = (name, options, expected) => ({ model: true, setup: seed({ chapter: 5, keyEvents: SHORT_EVENTS, ...options }), run: async context => {
  const { page, fake, shoot } = context
  const before = fake.chats.length
  await startWriting(context, 5)
  const prompt = await finishWriting(context, before)
  const measured = measure(prompt, '')
  await runSheet.openFromPalette(page)
  await shoot(`${name}-closed`)
  const notes = {}
  for (const [index, locale] of LOCALES.entries()) {
    if (index) await switchInterface(page, locale)
    const shown = await readNote(page)
    notes[locale] = shown.note
    const inPrompt = measured.passages.filter(line => !/\(第\d+章/u.test(line)).map(line => stem(/^\[\d+\] \((.*), 相关度/u.exec(line)[1]))
    assert.deepEqual(shown.materials.flatMap(item => item.openings.map(() => item.name)).sort(), inPrompt.sort(), '清单里的每一段都在提示词里，提示词里的也都在清单里')
    for (const opening of shown.materials.flatMap(item => item.openings)) {
      assert.ok(prompt.replace(/\s+/gu, ' ').includes(opening.replace(/…$/u, '')), `段首在提示词里：${opening}`)
    }
    if (measured.materials) assert.equal(Number(/\d+/u.exec(shown.note)[0]), measured.materials, '说明里的段数等于提示词里的段数')
    await shoot(`${name}-${locale}`)
  }
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    const overflow = await runSheet.sheet(page).evaluate(node => node.scrollWidth - node.clientWidth)
    assert.ok(overflow <= 0, `${width} 宽时侧页没有横向溢出`)
    await shoot(`${name}-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.match(notes['zh-CN'], expected)
  return { ...measured, notes }
} })

export const KBNOTE_SCENARIOS = {
  'kbnote-used': cell('kbnote-used', { materials: [FERRY, BELL] }, /^用了 2 段创作资料$/u),
  'kbnote-many': cell('kbnote-many', { materials: [BELL, LORE, ...UNRELATED.slice(0, 6).map(([material]) => material)] }, /^用了 \d+ 段创作资料$/u),
  'kbnote-partial': cell('kbnote-partial', { materials: [FERRY, LORE], prepare: smallWindow(10_500) }, /^用了 \d+ 段资料，另 \d+ 段因篇幅不够没用上$/u),
  'kbnote-left-out': cell('kbnote-left-out', { materials: [LORE], prepare: smallWindow(9_000) }, /^找到 \d+ 段创作资料，因篇幅不够没用上$/u),
  'kbnote-no-material': cell('kbnote-no-material', { materials: [] }, /^还没有创作资料，可到知识库页导入$/u),
  'kbnote-no-match': cell('kbnote-no-match', { materials: STREETS }, /^创作资料里没找到相关内容$/u),
  'kbnote-stale': cell('kbnote-stale', { materials: [FERRY], prepare: leaveSearchBehind(FERRY[0]) }, /^有 1 份创作资料还查不到，请到知识库页重试$/u),
  'kbnote-used-stale': cell('kbnote-used-stale', { materials: [FERRY, CULTIVATION], prepare: leaveSearchBehind(CULTIVATION[0]) }, /^用了 1 段创作资料；有 1 份还查不到，请到知识库页重试$/u),
  'kbnote-in-chapters': cell('kbnote-in-chapters', { materials: [['旧稿.txt', STAGE_SAMPLE.drafts[4]?.text ?? crowdText(4)]] }, /^找到的创作资料，前文里已经有了$/u),
}
