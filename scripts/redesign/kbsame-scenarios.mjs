import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import * as chapterView from './pages/chapter-view.mjs'
import * as refs from './pages/refs.mjs'
import * as runSheet from './pages/run-sheet.mjs'
import * as stage from './pages/stage.mjs'
import { switchInterface } from './err914-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const HARBOR = '守塔人姓周，在灯塔守了三十年。'
const CITY = '茶馆老板娘姓沈，替人保管旧信。'
const EDITED = `${HARBOR}他从不让人上灯室。`
const CONFLICT = '知识库里已有同名资料'
const EXTRACT = '把资料发给模型提取角色卡？'
const DIALOG_WORDS = {
  'zh-CN': { start: '导入创作资料', title: CONFLICT, buttons: ['取消', '替换旧的', '两份都留'], edited: '改过' },
  'en-US': { start: 'Import planning material', title: 'Material with this name already exists', buttons: ['Cancel', 'Replace the old', 'Keep both'], edited: 'Edited' },
  'ja-JP': { start: '創作資料をインポート', title: '同じ名前の資料があります', buttons: ['キャンセル', '古い資料を置き換え', '両方残す'], edited: '編集済み' },
}

const seed = context => seedStageSample(context, { beforeReload: () => trackOpenedSession(context.app) })

function sourceFile(context, folder, name, content) {
  const directory = path.join(context.roots.temp, folder)
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, name)
  fs.writeFileSync(file, content)
  return file
}

async function chooseToImport({ app, page }, files) {
  await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }) }, files)
  await refs.open(page, 'knowledge')
  await refs.materials(page).getByRole('button', { name: '导入创作资料' }).click()
}

const dialogTitled = (page, name) => refs.dialog(page).filter({ has: page.getByRole('heading', { name }) })

async function finishImport(page) {
  const conflict = dialogTitled(page, CONFLICT)
  const extract = dialogTitled(page, EXTRACT)
  await conflict.or(extract).waitFor({ state: 'visible', timeout: 30_000 })
  const asked = await conflict.isVisible()
  if (asked) await conflict.getByRole('button', { name: '两份都留', exact: true }).click()
  await extract.getByRole('button', { name: '取消', exact: true }).click()
  await extract.waitFor({ state: 'detached' })
  return asked
}

async function importFiles(context, files) {
  await chooseToImport(context, files)
  return finishImport(context.page)
}

async function library({ app, page, invoke }) {
  const session = await uiSession(app)
  const documents = await invoke(page, 'kb:list-documents', session.projectPath, session)
  const contents = []
  for (const { id, role, fileName } of documents) {
    const copy = await invoke(page, 'kb:read-document-copy', id, session.projectPath, session)
    contents.push({ role, fileName, content: copy.content })
  }
  return contents
}

const authorTexts = documents => documents.filter(document => document.role === 'author-material').map(document => document.content).sort()

async function editCopy(page, name, content) {
  await refs.materialButton(page, name).click()
  await refs.copyEditor(page).fill(content)
  await page.getByRole('button', { name: '保存副本' }).click()
  await page.getByText('有未保存的修改').waitFor({ state: 'detached' })
}

export const KBSAME_SCENARIOS = {
  'kbsame-folders': { model: true, setup: seed, run: async context => {
    await importFiles(context, [sourceFile(context, '港口', '人物.txt', HARBOR)])
    const asked = await importFiles(context, [sourceFile(context, '旧城', '人物.txt', CITY)])
    const documents = await library(context)
    assert.deepEqual(authorTexts(documents), [HARBOR, CITY].sort(), `两个文件夹的同名资料都在：${JSON.stringify(documents)}`)
    assert.equal(asked, true, '内容不同，导入前问过')
    assert.deepEqual(documents.map(document => document.fileName).sort(), ['人物 (2).txt', '人物.txt'])
    await refs.materialButton(context.page, '人物 (2)').click()
    await refs.copyEditor(context.page).waitFor({ state: 'visible' })
    await context.shoot('kbsame-both')
    return { asked, documents }
  } },
  'kbsame-edited': { model: true, setup: seed, run: async context => {
    const original = sourceFile(context, '港口', '人物.txt', HARBOR)
    await importFiles(context, [original])
    await editCopy(context.page, '人物', EDITED)
    const asked = await importFiles(context, [original])
    const documents = await library(context)
    assert.deepEqual(authorTexts(documents), [HARBOR, EDITED].sort(), `页内改过的副本还在：${JSON.stringify(documents)}`)
    assert.equal(asked, true, '副本改过，导入前问过')
    return { asked, documents }
  } },
  'kbsame-dialog': { model: true, setup: seed, run: async context => {
    const { page, shoot } = context
    await importFiles(context, [sourceFile(context, '港口', '人物.txt', HARBOR)])
    await editCopy(page, '人物', EDITED)
    const before = await library(context)
    await context.app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }) }, [sourceFile(context, '旧城', '人物.txt', CITY)])
    for (const locale of Object.keys(DIALOG_WORDS)) {
      const { start, title, buttons, edited } = DIALOG_WORDS[locale]
      if (locale !== 'zh-CN') await switchInterface(page, locale)
      await page.getByRole('button', { name: start, exact: true }).click()
      const conflict = dialogTitled(page, title)
      await conflict.waitFor({ state: 'visible' })
      assert.deepEqual((await conflict.getByRole('button').allInnerTexts()).slice(-3), buttons)
      assert.match(await conflict.getByRole('listitem').innerText(), new RegExp(edited, 'u'))
      await shoot(`kbsame-dialog-${locale}`)
      await page.keyboard.press('Escape')
      await conflict.waitFor({ state: 'detached' })
      assert.deepEqual(await library(context), before, `${locale} 关掉确认框，资料没有变`)
    }
    const { start, title, buttons: [cancel, replace] } = DIALOG_WORDS['ja-JP']
    await page.getByRole('button', { name: start, exact: true }).click()
    await dialogTitled(page, title).getByRole('button', { name: replace, exact: true }).click()
    await refs.dialog(page).filter({ hasNot: page.getByRole('heading', { name: title }) }).getByRole('button', { name: cancel, exact: true }).click()
    const documents = await library(context)
    assert.deepEqual(documents.map(document => [document.fileName, document.content]), [['人物.txt', CITY]], '替换后只剩新的一份，沿用原名')
    return { before, documents }
  } },
  'kbsame-batch': { model: true, setup: seed, run: async context => {
    const files = [sourceFile(context, '港口', '人物.txt', HARBOR), sourceFile(context, '旧城', '人物.txt', CITY)]
    const asked = await importFiles(context, files)
    const documents = await library(context)
    assert.deepEqual(authorTexts(documents), [HARBOR, CITY].sort(), `一次选的两份同名资料都在：${JSON.stringify(documents)}`)
    assert.equal(asked, false, '一次选的几份互不算冲突，不问')
    return { asked, documents }
  } },
  'kbsame-chapter': { model: true, setup: seed, run: async context => {
    const { page } = context
    const name = `第3章 ${STAGE_SAMPLE.titles[2]}.txt`
    await importFiles(context, [sourceFile(context, '提纲', name, HARBOR)])
    await stage.openChapter(page, 3)
    await chapterView.finalize(page, 3, { untilReadOnly: false })
    await runSheet.waitForRunDone(page)
    const afterFinalize = await library(context)
    const asked = await importFiles(context, [sourceFile(context, '提纲', name, HARBOR)])
    const afterImport = await library(context)
    for (const documents of [afterFinalize, afterImport]) {
      assert.deepEqual(documents.map(document => [document.role, document.fileName]).sort(), [['author-material', name], ['finalized-chapter', name]], `资料与定稿同名时都在：${JSON.stringify({ afterFinalize, afterImport }, (key, value) => key === 'content' ? value?.slice(0, 20) : value)}`)
      assert.deepEqual(authorTexts(documents), [HARBOR])
    }
    assert.equal(asked, false, '内容相同不问')
    return { asked }
  } },
}
