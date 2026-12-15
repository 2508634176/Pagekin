import assert from 'node:assert/strict'

import * as chapterView from './pages/chapter-view.mjs'
import * as refs from './pages/refs.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { inferenceReply, manuscript } from './import-infer-scenarios.mjs'
import { importMaterials, seedRefs } from './refs-scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const REFERENCE_CHAPTERS = [[1, '匿名信'], [2, '茶馆']]
const WORDS = {
  'zh-CN': { shelves: '资料书架', labels: ['创作资料 2', '定稿章节 1', '拆书参考 2'],
    uses: ['写作时会查这里', '定稿后自动收进来，写后面的章时会查', '拆书得来的参考，写作时不会引用'] },
  'ja-JP': { shelves: '資料の本棚', labels: ['創作資料 2件', '定稿済みの章 1件', '分析した小説 2件'],
    uses: ['執筆時に参照します', '定稿時に自動で追加され、後の章の執筆時に参照します', '小説の分析で得た資料で、執筆時には使いません'] },
  'en-US': { shelves: 'Material shelves', labels: ['Planning material 2', 'Final chapters 1', 'Analyzed novels 2'],
    uses: ['Looked up while drafting', 'Added when finalized, looked up for later chapters', 'From novel breakdowns, never used while drafting'] },
}

async function switchInterface(page, locale) {
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: /^(搜索与跳转|Search and jump|検索と移動)$/ }).getByRole('combobox')
  await palette.waitFor({ state: 'visible' })
  await palette.fill({ 'zh-CN': '设置', 'en-US': 'Settings' }[await page.evaluate(() => document.documentElement.lang)])
  await page.keyboard.press('Enter')
  const nav = stage.root(page).getByRole('navigation', { name: /^(设置分组|Settings sections|設定グループ)$/ })
  await nav.waitFor({ state: 'visible' })
  await nav.getByRole('button', { name: /^(外观|Appearance|外観)$/ }).click()
  await page.getByLabel(/^(界面语言|Interface language|表示言語)$/).selectOption(locale)
  await page.waitForFunction(expected => document.documentElement.lang === expected, locale)
  await page.keyboard.press('Escape')
  await nav.waitFor({ state: 'detached' })
}

const shelvesIn = (page, locale) => page.getByRole('group', { name: WORDS[locale].shelves })
const listed = page => page.locator('.stage-kb-doc').allInnerTexts()

async function importReferenceNovel({ app, page, roots, fake }) {
  fake.replyReview(inferenceReply)
  const file = manuscript(roots, REFERENCE_CHAPTERS)
  await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }) }, file)
  await stage.openWorkMenuItem(page, STAGE_SAMPLE.name, '小说拆解与仿写…')
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId('import-purpose-reference').click()
  await dialog.getByTestId('import-target-current').click()
  await dialog.getByTestId('import-source-choose').click()
  await dialog.getByRole('button', { name: `导入当前项目（${REFERENCE_CHAPTERS.length} 章）`, exact: true, disabled: false }).click()
  await dialog.waitFor({ state: 'hidden' })
  await runSheet.waitUntilOpen(page)
  await runSheet.waitForRunDone(page, 120_000)
}

async function checkShelves(page, locale) {
  const { labels, uses } = WORDS[locale]
  const buttons = shelvesIn(page, locale).getByRole('button')
  await buttons.filter({ hasText: labels[2] }).waitFor({ state: 'visible', timeout: 30_000 })
  assert.deepEqual(await buttons.allInnerTexts(), labels)
  const contents = []
  for (const [index, use] of uses.entries()) {
    await buttons.nth(index).click()
    await refs.knowledgeHelp(page).filter({ hasText: use }).waitFor({ state: 'visible' })
    contents.push(await listed(page))
  }
  assert.ok((await buttons.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth))), `${locale} 书架名没有被截断`)
  return contents
}

export const KBSHELF_SCENARIOS = {
  'kbshelf-three-shelves': { model: true, setup: seedRefs, run: async context => {
    const { page, shoot } = context
    await refs.open(page, 'knowledge')
    await page.getByRole('heading', { name: '知识库里还没有资料' }).waitFor({ state: 'visible' })
    assert.deepEqual(await shelvesIn(page, 'zh-CN').getByRole('button').allInnerTexts(), ['创作资料 0', '定稿章节 0'], '没有拆书参考时不出现这个书架')
    await shoot('kbshelf-empty')

    await stage.openChapter(page, 3)
    await chapterView.finalize(page, 3, { untilReadOnly: false })
    await runSheet.waitForRunDone(page)
    await importMaterials(context)
    await importReferenceNovel(context)
    await refs.open(page, 'knowledge')

    const measured = { 'zh-CN': await checkShelves(page, 'zh-CN') }
    const [materials, chapters, references] = measured['zh-CN']
    assert.deepEqual([...materials].sort(), ['守塔人小传', '沉船名录'])
    assert.equal(chapters.length, 1)
    assert.match(chapters[0], /第\s*3\s*章/u)
    assert.equal(references.length, REFERENCE_CHAPTERS.length)
    await page.locator('.stage-kb-doc').first().click()
    await page.getByText('完整原文不可用').waitFor({ state: 'visible' })
    await shoot('kbshelf-references-zh')

    await shelvesIn(page, 'zh-CN').getByRole('button', { name: WORDS['zh-CN'].labels[1] }).click()
    await page.locator('.stage-kb-doc').first().click()
    await page.getByText('这一章由定稿自动收入').waitFor({ state: 'visible' })
    await shoot('kbshelf-chapters-zh')

    await shelvesIn(page, 'zh-CN').getByRole('button', { name: WORDS['zh-CN'].labels[0] }).click()
    await refs.materialButton(page, '守塔人小传').click()
    await refs.copyEditor(page).waitFor({ state: 'visible' })
    await shoot('kbshelf-materials-zh')

    for (const locale of ['en-US', 'ja-JP']) {
      await switchInterface(page, locale)
      measured[locale] = await checkShelves(page, locale)
      await shoot(`kbshelf-references-${locale}`)
      await page.setViewportSize({ width: 1280, height: 800 })
      await checkShelves(page, locale)
      await shoot(`kbshelf-narrow-${locale}`)
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    return measured
  } },
}
