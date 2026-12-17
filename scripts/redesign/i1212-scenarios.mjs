import assert from 'node:assert/strict'

import * as arch from './pages/architecture.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { countUnits } from './stage-sample.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'

const FIRST = '林岚把潮汐表摊在石阶上，海鸥落在缆桩旁边。'
const TEXT = [
  FIRST,
  '守塔人站在远处看着她，说昨夜林岚没有听错。',
  '海鸥又叫了两声，林岚把铅笔别在耳后。',
  ...Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 次涨潮时，雾钟没有响，窗外的航标灯一盏接一盏地亮起来，潮水在堤脚退了又涨。`),
  '守塔人提起灯，等着林岚。',
  '天亮以后，林岚收起潮汐表。',
].join('\n\n')

const seed = async context => {
  await trackOpenedSession(context.app)
  return seedStageSample(context, { landOnChapter3: false, beforeReload: async ({ page, invoke, path, session }) => {
    const draft = await invoke(page, 'db:draft-create', { chapterNumber: 5, version: 1, source: 'write', content: TEXT, wordCount: countUnits(TEXT) }, path, session)
    assert.equal(draft.success, true, draft.failure?.code)
  } })
}

const settle = page => page.waitForTimeout(350)
const panel = page => stage.proseSearch(page)
const bubble = page => page.locator('.cm-selbar')
const field = (page, name) => panel(page).locator(`input[name="${name}"]`)
const tool = (page, name) => panel(page).locator(`button[name="${name}"]`)
const status = page => panel(page).getByRole('status').innerText()
const body = page => stage.proseBody(chapterView.prose(page))
const count = (text, word) => text.split(word).length - 1
const line = (page, text) => chapterView.prose(page).locator('.cm-line').filter({ hasText: text })
const focusedField = page => page.evaluate(() => document.activeElement?.getAttribute('name'))

async function open(page, chapter = 5) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stage.openChapter(page, chapter)
  await settle(page)
}

async function openFind(page) {
  await page.keyboard.press('ControlOrMeta+F')
  await panel(page).waitFor({ state: 'visible' })
  assert.equal(await focusedField(page), 'search')
}

async function find(page, search, replace) {
  await field(page, 'search').fill(search)
  if (replace !== undefined) await field(page, 'replace').fill(replace)
  await settle(page)
}

const blocked = locator => locator.evaluateAll(all => all.filter(element => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return !element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
}).map(element => element.textContent || element.getAttribute('aria-label')))

async function assertBothReachable(page) {
  await bubble(page).waitFor({ state: 'visible' })
  assert.deepEqual(await blocked(bubble(page).getByRole('button')), [])
  assert.deepEqual(await blocked(panel(page).locator('button, label, .pi-input')), [])
}

async function switchLocale(page, label, value) {
  await stage.root(page).getByRole('button', { name: /^(设置|設定|Settings)$/ }).first().click()
  await page.getByRole('navigation', { name: /^(设置分组|設定グループ|Settings sections)$/ }).getByRole('button', { name: /^(外观|外観|Appearance)$/ }).click()
  await page.getByLabel(label).selectOption(value)
  await settle(page)
  await page.keyboard.press('Escape')
  await settle(page)
}

async function annotate(page, text, note) {
  await line(page, text).click({ clickCount: 3 })
  await bubble(page).getByRole('button', { name: '添加批注' }).click()
  await page.getByRole('textbox', { name: '批注意见' }).fill(note)
  await bubble(page).getByRole('button', { name: '添加批注' }).click()
  await settle(page)
}

export const I1212_SCENARIOS = {
  'i1212-entry': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await open(page)
    await chapterView.view(page).getByRole('button', { name: '更多操作' }).click()
    const entry = page.getByRole('menuitem', { name: /查找和替换/ })
    await entry.waitFor({ state: 'visible' })
    await shoot('i1212-menu')
    await entry.click()
    await panel(page).waitFor({ state: 'visible' })
    assert.equal(await focusedField(page), 'search')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+K')
    await stage.paletteInput(page).fill('替换')
    await settle(page)
    await shoot('i1212-palette')
    await page.keyboard.press('Enter')
    await panel(page).waitFor({ state: 'visible' })
    await settle(page)
    assert.equal(await focusedField(page), 'search')
    const shown = {}
    for (const [key, label, value] of [['zh'], ['en', '界面语言', 'en-US'], ['ja', 'Interface language', 'ja-JP']]) {
      if (value) await switchLocale(page, label, value)
      if (!await panel(page).count()) await openFind(page)
      await find(page, '林岚')
      await field(page, 'search').press('Enter')
      await field(page, 'search').press('Enter')
      await settle(page)
      shown[key] = (await panel(page).innerText()).split(/\n+/)
      await shoot(`i1212-${key}`)
    }
    return shown
  } },

  'i1212-replace': { model: false, setup: seed, run: async context => {
    const { page, shoot } = context
    await open(page)
    const session = await uiSession(context.app)
    await annotate(page, '昨夜林岚没有听错', '语气再冷一些')
    await openFind(page)
    await find(page, '林岚', '林澜')
    const before = await status(page)
    await tool(page, 'replaceAll').click()
    await settle(page)
    const replaced = await status(page)
    assert.equal(replaced, '已替换 5 处')
    assert.ok(count(await body(page), '林澜') > 0)
    await shoot('i1212-replaced')
    await page.keyboard.press('ControlOrMeta+Z')
    await settle(page)
    const undone = await status(page)
    assert.equal(undone, '共 5 处')
    assert.equal(count(await body(page), '林澜'), 0)
    await shoot('i1212-undone')
    await tool(page, 'replaceAll').click()
    await settle(page)
    const notes = await page.locator('.cm-annotation p').allTextContents()
    assert.deepEqual(notes, ['语气再冷一些'])
    assert.match(await chapterView.prose(page).locator('.cm-editor-annotation').first().textContent(), /林澜/)
    await page.keyboard.press('ControlOrMeta+S')
    await stage.saveStatus(page).filter({ hasText: /^已保存$/ }).waitFor({ state: 'visible' })
    const saved = await chapterView.savedDraft(context, session, 5)
    assert.equal(saved.content, TEXT.replaceAll('林岚', '林澜'))
    return { before, replaced, undone, notes }
  } },

  'i1212-final': { model: true, setup: seed, run: async ({ page, shoot }) => {
    await open(page)
    await openFind(page)
    await find(page, '林岚')
    await chapterView.finalize(page, 5)
    await settle(page)
    assert.equal(await field(page, 'replace').count(), 0)
    assert.equal(await tool(page, 'replaceAll').count(), 0)
    await tool(page, 'next').click()
    await settle(page)
    const afterFinalize = await status(page)
    await shoot('i1212-finalized-open')
    await open(page, 1)
    await openFind(page)
    await find(page, '旧港')
    await field(page, 'search').press('Enter')
    await settle(page)
    const finalChapter = await status(page)
    assert.match(finalChapter, /^第 1 处，共 \d+ 处$/)
    await shoot('i1212-final-chapter')
    await page.keyboard.press('Escape')
    await chapterView.view(page).getByRole('button', { name: '更多操作' }).click()
    const menu = await page.getByRole('menuitem').allInnerTexts()
    await shoot('i1212-final-menu')
    return { afterFinalize, finalChapter, menu }
  } },

  'i1212-bubble': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await open(page)
    await openFind(page)
    await line(page, FIRST).click({ clickCount: 3 })
    await settle(page)
    await assertBothReachable(page)
    await shoot('i1212-first-line')
    const visited = []
    await find(page, '林岚')
    for (let i = 0; i < 5; i++) {
      await tool(page, 'next').click()
      await settle(page)
      await assertBothReachable(page)
      visited.push(await status(page))
    }
    await shoot('i1212-last-match')
    return { visited }
  } },

  'i1212-buttons': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await open(page)
    const opensFrom = async button => {
      await button.focus()
      assert.equal(await button.evaluate(element => element === document.activeElement), true)
      await openFind(page)
      await settle(page)
      assert.equal(await focusedField(page), 'search')
    }
    await line(page, FIRST).click({ clickCount: 3 })
    await opensFrom(bubble(page).getByRole('button', { name: '润色' }))
    await shoot('i1212-from-bubble')
    await tool(page, 'close').click()
    await annotate(page, '昨夜林岚没有听错', '语气再冷一些')
    await opensFrom(page.getByRole('button', { name: '定位批注 1' }))
    await shoot('i1212-from-annotation')
  } },

  'i1212-unreplaceable': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await open(page)
    await line(page, FIRST).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('「が」')
    await openFind(page)
    await find(page, 'か', 'き')
    assert.equal(await status(page), '共 1 处')
    await tool(page, 'replace').click()
    await settle(page)
    const replaced = await status(page)
    await shoot('i1212-unreplaceable')
    assert.equal(replaced, '已替换 0 处')
    assert.ok((await body(page)).includes('「が」'))
    return { replaced }
  } },

  'i1212-architecture': { model: false, setup: seed, run: async ({ page, shoot }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await arch.open(page)
    await arch.section(page, 'worldbuilding').getByRole('button', { name: '编辑', exact: true }).click()
    await stage.root(page).locator('.stage-content .cm-content').click()
    await openFind(page)
    await find(page, '雾')
    await field(page, 'search').press('Enter')
    await settle(page)
    const shown = await status(page)
    assert.match(shown, /^第 \d+ 处，共 \d+ 处$/)
    await shoot('i1212-architecture-find')
    return { shown }
  } },
}
