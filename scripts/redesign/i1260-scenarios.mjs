import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { FIXTURE_RETITLES } from './fake-model.mjs'
import { characterStateReply, openChapter } from './f491-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedBook } from './real-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const COPY = {
  'zh-CN': { more: '更多操作', item: '按正文重拟章名…', dialog: '重拟章名', use: '用这个章名', retry: '重试', finalizeItem: '定稿…' },
  'en-US': { more: 'More actions', item: 'Retitle from the text…', dialog: 'Retitle chapter', finalizeItem: 'Finalize…', finalizeDialog: 'Finalize chapter 4?', openBook: stage.openFromLibraryEn },
  'ja-JP': { more: 'その他の操作', item: '本文から章タイトルを付け直す…', dialog: '章タイトルの付け直し', finalizeItem: '定稿…', finalizeDialog: '第4章を定稿しますか？', openBook: stage.openFromLibraryJa },
}
const ZH = COPY['zh-CN']

const setup = async context => {
  await trackOpenedSession(context.app)
  await seedStageSample(context)
}
const dialog = (page, copy = ZH) => page.getByRole('dialog', { name: copy.dialog })
const option = (page, title) => dialog(page).getByRole('radio', { name: title })
const press = (page, name) => dialog(page).getByRole('button', { name, exact: true }).click()
const choose = (page, title) => dialog(page).getByText(title, { exact: true }).click()
const retitleRequests = fake => fake.chats.filter(chat => chat.kind === 'retitle')
const manuscripts = (projectPath, chapterNumber) => fs.readdirSync(projectPath).filter(name => name.startsWith(`第${chapterNumber}章`))

async function titleInLibrary({ app, page, invoke }, chapterNumber) {
  const session = await uiSession(app)
  return (await invoke(page, 'db:blueprint-get', chapterNumber, session.projectPath, session)).title
}

async function menuItems(page, copy = ZH) {
  await chapterView.view(page).getByRole('button', { name: copy.more }).click()
  await page.getByRole('menuitem').first().waitFor({ state: 'visible' })
  return (await page.getByRole('menuitem').allInnerTexts()).map(item => item.split('\n')[0])
}

const translated = locale => ({ model: true, setup, run: async context => {
  const { page, invoke, reload, shoot } = context
  const copy = COPY[locale]
  assert.equal((await invoke(page, 'config:set', { locale })).success, true)
  await reload()
  await copy.openBook(page, STAGE_SAMPLE.name)
  await chapterView.view(page).waitFor({ state: 'visible' })
  await menuItems(page, copy)
  await page.getByRole('menuitem', { name: copy.item }).click()
  await dialog(page, copy).getByRole('radio').nth(3).waitFor({ state: 'visible' })
  await shoot(`i1260-choose-${locale}`)
  await page.keyboard.press('Escape')
  await menuItems(page, copy)
  await page.getByRole('menuitem', { name: copy.finalizeItem }).click()
  await page.getByRole('dialog', { name: copy.finalizeDialog }).waitFor({ state: 'visible' })
  return { locale }
} })

export const I1260_SCENARIOS = {
  'i1260-retitle': { model: true, setup, run: async context => {
    const { page, fake, shoot } = context
    assert.ok((await menuItems(page)).includes(ZH.item))
    await shoot('i1260-menu')
    fake.gate.hold()
    await page.getByRole('menuitem', { name: ZH.item }).click()
    await dialog(page).getByText('正在读本章正文…').waitFor({ state: 'visible' })
    await shoot('i1260-reading')
    fake.gate.release()
    await option(page, FIXTURE_RETITLES[0]).waitFor({ state: 'visible' })
    assert.equal(await option(page, stageChapterTitle(3)).isChecked(), true, '默认保持现名')
    assert.equal(await dialog(page).getByRole('button', { name: ZH.use }).isDisabled(), true, '没换章名时不能提交')

    const request = retitleRequests(fake)[0].messages.map(message => message.content).join('\n')
    for (const paragraph of STAGE_SAMPLE.drafts[3].text.split('\n\n')) assert.ok(request.includes(paragraph), `请求里有正文：${paragraph.slice(0, 12)}`)
    assert.ok(request.includes(stageChapterTitle(3)) && request.includes(stageChapterTitle(4)), '请求里有现名和相邻章名')
    for (const planned of ['推进灯塔与沉船的线索', '林岚在灯塔里找到新的线索']) assert.ok(!request.includes(planned), `请求里没有蓝图计划：${planned}`)

    await choose(page, FIXTURE_RETITLES[0])
    await shoot('i1260-choose')
    await page.setViewportSize({ width: 1024, height: 640 })
    await shoot('i1260-choose-1024x640')
    await page.setViewportSize({ width: 1440, height: 900 })
    await press(page, ZH.use)
    await dialog(page).waitFor({ state: 'hidden' })
    assert.equal(await titleInLibrary(context, 3), FIXTURE_RETITLES[0])
    await page.waitForFunction(title => document.querySelector('.stage-ch h1')?.textContent?.includes(title), FIXTURE_RETITLES[0])
    await stage.chapterButton(page, 3).getByText(FIXTURE_RETITLES[0]).waitFor({ state: 'visible' })
    await shoot('i1260-retitled')
    await openChapter(page, 4)
    await stage.tab(page, `第 3 章 · ${FIXTURE_RETITLES[0]}`).waitFor({ state: 'visible' })
    return { request }
  } },
  'i1260-blueprint-unsaved': { model: true, setup, run: async context => {
    const { page, fake } = context
    await blueprint.open(page)
    await blueprint.planItem(page, 3).click()
    await blueprint.titleInput(page).fill('还没保存的章名')
    await openChapter(page, 3)
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText('蓝图里这一章有没保存的修改，先保存或放弃。').waitFor({ state: 'visible' })
    assert.equal(retitleRequests(fake).length, 0, '没有调用模型')
    await context.shoot('i1260-unsaved-notice')
    await press(page, '去蓝图页')
    await blueprint.planItem(page, 3).click()
    assert.equal(await blueprint.titleInput(page).inputValue(), '还没保存的章名')
    return {}
  } },
  'i1260-failed': { model: true, setup, run: async context => {
    const { page, fake } = context
    fake.rejectContextLength()
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText('作品内容没有变动。').waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(await dialog(page).getByText('章名没动。').count(), 0, '说明里已经写了作品没变，不重复说章名没动')
    await context.shoot('i1260-failed-notice')
    assert.equal(await titleInLibrary(context, 3), stageChapterTitle(3))
    fake.rejectContextLength(false)
    await press(page, ZH.retry)
    await option(page, FIXTURE_RETITLES[0]).waitFor({ state: 'visible', timeout: 60_000 })
    return {}
  } },
  'i1260-finalized-no-entry': { model: true, setup, run: async context => {
    const { page } = context
    await openChapter(page, 1)
    const items = await menuItems(page)
    assert.ok(items.length > 0 && !items.includes(ZH.item), `已定稿的章没有重拟：${JSON.stringify(items)}`)
    return { items }
  } },
  'i1260-finalize-new-title': { model: true, setup, run: async context => {
    const { page, fake } = context
    const projectPath = context.samplePath
    fake.replyCharacterState(characterStateReply)
    await chapterView.more(page, ZH.finalizeItem)
    const confirm = chapterView.finalizeDialog(page, 3)
    await confirm.getByText(`章名：《${stageChapterTitle(3)}》`).waitFor({ state: 'visible' })
    await context.shoot('i1260-finalize-dialog')
    await confirm.getByRole('button', { name: '按正文重拟', exact: true }).click()
    await choose(page, FIXTURE_RETITLES[0])
    await press(page, ZH.use)
    await confirm.getByText(`章名：《${FIXTURE_RETITLES[0]}》`).waitFor({ state: 'visible' })
    await confirm.getByRole('button', { name: '确认定稿', exact: true }).click()
    await chapterView.view(page).getByText('已定稿，只读', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    const files = manuscripts(projectPath, 3)
    assert.equal(files.length, 1)
    assert.ok(files[0].includes(FIXTURE_RETITLES[0]), `定稿文件用新章名：${files[0]}`)
    assert.ok(fs.readFileSync(path.join(projectPath, files[0]), 'utf8').includes(FIXTURE_RETITLES[0]), '文件正文的标题用新章名')
    return { files }
  } },
  'i1260-rename-on-blueprint-then-finalize': { model: true, setup, run: async context => {
    const { page, fake } = context
    fake.replyCharacterState(characterStateReply)
    await blueprint.open(page)
    await blueprint.planItem(page, 3).click()
    await blueprint.titleInput(page).fill('蓝图页改的章名')
    await page.getByRole('button', { name: '保存此章' }).click()
    const deadline = Date.now() + 30_000
    while (await titleInLibrary(context, 3) !== '蓝图页改的章名') {
      assert.ok(Date.now() < deadline, '30 秒内蓝图没有存下新章名')
      await page.waitForTimeout(100)
    }
    await openChapter(page, 3)
    await chapterView.finalize(page, 3)
    const files = manuscripts(context.samplePath, 3)
    assert.equal(files.length, 1)
    assert.ok(files[0].includes('蓝图页改的章名'), `定稿文件用蓝图里的新章名：${files[0]}`)
    return { files }
  } },
  'i1260-en': translated('en-US'),
  'i1260-ja': translated('ja-JP'),
  'real-1260-retitle': { real: true, setup: context => seedBook(context, { finalized: [1, 2], drafts: { 3: STAGE_SAMPLE.drafts[3].text } }), run: async context => {
    const { page } = context
    await openChapter(page, 3)
    await chapterView.more(page, ZH.item)
    await dialog(page).getByRole('radio').nth(1).waitFor({ state: 'visible', timeout: 300_000 })
    const titles = await dialog(page).locator('.stage-ch-titleoption > span').allInnerTexts()
    for (const title of titles.slice(1)) assert.ok([...title].length <= 15, `候选不超过 15 个字：${title}`)
    await choose(page, titles[1])
    await press(page, ZH.use)
    await dialog(page).waitFor({ state: 'hidden' })
    assert.equal(await titleInLibrary(context, 3), titles[1])
    return { titles }
  } },
}
