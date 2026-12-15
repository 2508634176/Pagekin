import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import * as blueprint from './pages/blueprint.mjs'
import * as chapterView from './pages/chapter-view.mjs'
import * as stage from './pages/stage.mjs'
import { FAKE_MODEL, FIXTURE_RETITLES } from './fake-model.mjs'
import { characterStateReply, finalizeChapter, openChapter } from './f491-scenarios.mjs'
import { trackOpenedSession, uiSession } from './opened-session.mjs'
import { seedBook } from './real-scenarios.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const COPY = {
  'zh-CN': { item: '改章名…', dialog: '改章名', use: '用这个章名', retry: '重试', finalizeItem: '定稿…' },
  'en-US': { more: 'More actions', item: 'Rename chapter…', dialog: 'Rename chapter', own: 'Your own title', sample: 'The Third Bell', modelGone: 'The chosen AI model is unavailable. Choose another.', finalizeItem: 'Finalize…', finalizeDialog: 'Finalize chapter 4?', openBook: stage.openFromLibraryEn },
  'ja-JP': { more: 'その他の操作', item: '章タイトルを変更…', dialog: '章タイトルを変更', own: '自分で付ける章タイトル', sample: '三度目の鐘', modelGone: '選んだAIモデルは使えません。選び直してください。', finalizeItem: '定稿…', finalizeDialog: '第4章を定稿しますか？', openBook: stage.openFromLibraryJa },
}
const ZH = COPY['zh-CN']
const NO_MODEL = '没有可用模型，请到「设置 → AI 模型」添加或设为默认。'

const setup = async context => {
  await trackOpenedSession(context.app)
  await seedStageSample(context)
}
const ownTitle = page => dialog(page).getByRole('textbox', { name: '自拟章名' })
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

async function leaveForSettings(page, { newModel }) {
  assert.equal(await dialog(page).getByRole('button', { name: ZH.retry, exact: true }).count(), 0, '重试没有用时不放重试')
  await press(page, '去设置')
  await stage.settingsNav(page).waitFor({ state: 'visible' })
  assert.match(await stage.currentSettingsPage(page), /^AI 模型/u)
  assert.equal(await stage.root(page).getByRole('heading', { name: '新建模型配置', exact: true }).count(), newModel ? 1 : 0)
  assert.equal(await page.locator('[role="dialog"], .pi-scrim').count(), 0, '离开后没有留下窗口或遮罩')
  await stage.closeSettings(page)
  await chapterView.view(page).waitFor({ state: 'visible' })
  assert.equal(await page.locator('[role="dialog"]').count(), 0, '返回后不自己弹窗')
}

const translated = locale => ({ model: true, setup, run: async context => {
  const { page, invoke, reload, shoot } = context
  const copy = COPY[locale]
  assert.equal((await invoke(page, 'config:set', { locale })).success, true)
  await reload()
  await copy.openBook(page, STAGE_SAMPLE.name)
  await chapterView.view(page).waitFor({ state: 'visible' })
  await chapterView.menuItems(page, copy.more)
  await page.getByRole('menuitem', { name: copy.item }).click()
  await dialog(page, copy).getByRole('radio').nth(4).waitFor({ state: 'visible' })
  await shoot(`i1260-choose-${locale}`)
  await dialog(page, copy).getByRole('textbox', { name: copy.own }).fill(copy.sample)
  await shoot(`i1260-own-${locale}`)
  await page.keyboard.press('Escape')
  assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
  await chapterView.menuItems(page, copy.more)
  await page.getByRole('menuitem', { name: copy.item }).click()
  await dialog(page, copy).getByText(copy.modelGone).waitFor({ state: 'visible', timeout: 60_000 })
  await shoot(`i1260-model-gone-${locale}`)
  await page.keyboard.press('Escape')
  await chapterView.menuItems(page, copy.more)
  await page.getByRole('menuitem', { name: copy.finalizeItem }).click()
  await page.getByRole('dialog', { name: copy.finalizeDialog }).waitFor({ state: 'visible' })
  return { locale }
} })

export const I1260_SCENARIOS = {
  'i1260-retitle': { model: true, setup, run: async context => {
    const { page, fake, shoot } = context
    assert.ok((await chapterView.menuItems(page)).includes(ZH.item))
    await shoot('i1260-menu')
    fake.gate.hold()
    await page.getByRole('menuitem', { name: ZH.item }).click()
    await dialog(page).getByText('正在按正文拟章名…').waitFor({ state: 'visible' })
    await shoot('i1260-reading')
    fake.gate.release()
    await option(page, FIXTURE_RETITLES[0]).waitFor({ state: 'visible' })
    assert.equal(await option(page, stageChapterTitle(3)).isChecked(), true, '默认保持现名')
    assert.equal(await dialog(page).getByRole('button', { name: ZH.use }).isDisabled(), true, '没换章名时不能提交')

    const request = retitleRequests(fake)[0].messages.map(message => message.content).join('\n')
    for (const paragraph of STAGE_SAMPLE.drafts[3].text.split('\n\n')) assert.ok(request.includes(paragraph), `请求里有正文：${paragraph.slice(0, 12)}`)
    assert.ok(request.includes(`【现在的章名】\n${stageChapterTitle(3)}`), '请求里有现名')
    assert.ok(request.includes(`\n- ${stageChapterTitle(4)}`), '请求里有相邻章名')
    for (const planned of ['推进灯塔与沉船的线索', '林岚在灯塔里找到新的线索']) assert.ok(!request.includes(planned), `请求里没有蓝图计划：${planned}`)

    await choose(page, FIXTURE_RETITLES[0])
    await shoot('i1260-choose')
    await ownTitle(page).fill('作者自己写的章名')
    await shoot('i1260-own')
    await page.setViewportSize({ width: 1024, height: 640 })
    await shoot('i1260-own-1024x640')
    await page.setViewportSize({ width: 1440, height: 900 })
    await choose(page, FIXTURE_RETITLES[0])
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
    await dialog(page).getByText('蓝图有没保存的修改，先保存或放弃。').waitFor({ state: 'visible' })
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
    await dialog(page).getByText('正文超出模型上限，请到「设置 → AI 模型」换一个。').waitFor({ state: 'visible', timeout: 60_000 })
    await context.shoot('i1260-failed-notice')
    assert.equal(await titleInLibrary(context, 3), stageChapterTitle(3))
    await ownTitle(page).fill('作者自己写的章名')
    await context.shoot('i1260-failed-own')
    fake.rejectContextLength(false)
    await ownTitle(page).press('Enter')
    await dialog(page).waitFor({ state: 'hidden' })
    assert.equal(await titleInLibrary(context, 3), '作者自己写的章名')
    return {}
  } },
  'i1260-retry': { model: true, setup, run: async context => {
    const { page, fake } = context
    for (const [name, message, settingsPage, answer] of [
      ['unreachable', '连不上 AI 模型，请检查网络或「设置 → 网络代理」。', /^网络代理/u, request => request.socket.destroy()],
      ['server-error', 'AI 模型报错（HTTP 500），请过几分钟重试。', null, (_request, response) => response.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":{"message":"busy"}}')],
    ]) {
      fake.setScenarioRequestHandler((request, response) => {
        if (request.url !== '/v1/chat/completions') return false
        answer(request, response)
        return true
      })
      await chapterView.more(page, ZH.item)
      await dialog(page).getByText(message, { exact: true }).waitFor({ state: 'visible', timeout: 120_000 })
      await context.shoot(`i1260-${name}`)
      if (settingsPage) {
        await press(page, '去设置')
        await stage.settingsNav(page).waitFor({ state: 'visible' })
        assert.match(await stage.currentSettingsPage(page), settingsPage)
        await context.shoot(`i1260-${name}-settings`)
        await stage.closeSettings(page)
        await chapterView.more(page, ZH.item)
        await dialog(page).getByText(message, { exact: true }).waitFor({ state: 'visible', timeout: 120_000 })
      } else assert.equal(await dialog(page).getByRole('button', { name: '去设置', exact: true }).count(), 0)
      await ownTitle(page).fill('作者自己写的章名')
      fake.setScenarioRequestHandler(null)
      await press(page, ZH.retry)
      await option(page, FIXTURE_RETITLES[0]).waitFor({ state: 'visible', timeout: 60_000 })
      assert.equal(await ownTitle(page).inputValue(), '作者自己写的章名', '重试不清掉作者写的字')
      await press(page, '关闭')
    }
    assert.equal(await titleInLibrary(context, 3), stageChapterTitle(3))
    return {}
  } },
  'i1260-model-gone': { model: true, setup, run: async context => {
    const { page, invoke, reload } = context
    const models = await invoke(page, 'llm:list-models')
    assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText('所选 AI 模型不能用了，请重新选择。').waitFor({ state: 'visible', timeout: 60_000 })
    await context.shoot('i1260-model-deleted')
    await leaveForSettings(page, { newModel: false })
    assert.equal((await invoke(page, 'llm:save-model', models.find(item => item.id === FAKE_MODEL.id))).success, true)
    assert.equal((await invoke(page, 'llm:set-default-model', null)).success, true)
    await reload()
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await openChapter(page, 3)
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText(NO_MODEL).waitFor({ state: 'visible' })
    await context.shoot('i1260-no-default')
    await leaveForSettings(page, { newModel: false })
    return {}
  } },
  'i1260-key-rejected': { model: true, setup, run: async context => {
    const { page, invoke } = context
    const model = (await invoke(page, 'llm:list-models')).find(item => item.id === FAKE_MODEL.id)
    const save = async apiKey => assert.equal((await invoke(page, 'llm:save-model', { ...model, apiKey })).success, true)
    await save('sk-wrong')
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText('API Key 无效或没余额，请查「设置 → AI 模型」。').waitFor({ state: 'visible', timeout: 60_000 })
    await context.shoot('i1260-key-rejected-dialog')
    await leaveForSettings(page, { newModel: false })
    await save(FAKE_MODEL.apiKey)
    await chapterView.more(page, ZH.item)
    await option(page, FIXTURE_RETITLES[0]).waitFor({ state: 'visible', timeout: 60_000 })
    assert.equal(await titleInLibrary(context, 3), stageChapterTitle(3))
    return {}
  } },
  'i1260-finalized-no-entry': { model: true, setup, run: async context => {
    const { page } = context
    await openChapter(page, 1)
    const items = await chapterView.menuItems(page)
    assert.ok(items.length > 0 && !items.includes(ZH.item), `已定稿的章不能改章名：${JSON.stringify(items)}`)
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
    await confirm.getByRole('button', { name: '改章名', exact: true }).click()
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
  'i1260-own-finalize': { setup, run: async context => {
    const { page, invoke, reload } = context
    assert.equal((await invoke(page, 'llm:delete-model', FAKE_MODEL.id)).success, true)
    await reload()
    await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    await openChapter(page, 3)
    await chapterView.more(page, ZH.finalizeItem)
    const confirm = chapterView.finalizeDialog(page, 3)
    await confirm.getByRole('button', { name: '改章名', exact: true }).click()
    await dialog(page).getByText(NO_MODEL).waitFor({ state: 'visible' })
    await context.shoot('i1260-no-model')
    await leaveForSettings(page, { newModel: true })
    await chapterView.more(page, ZH.item)
    await dialog(page).getByText(NO_MODEL).waitFor({ state: 'visible' })
    await leaveForSettings(page, { newModel: true })
    await chapterView.more(page, ZH.finalizeItem)
    await confirm.getByRole('button', { name: '改章名', exact: true }).click()
    await dialog(page).getByText(NO_MODEL).waitFor({ state: 'visible' })
    await ownTitle(page).fill('作者自己写的章名')
    await ownTitle(page).press('Enter')
    await confirm.getByText('章名：《作者自己写的章名》').waitFor({ state: 'visible' })
    assert.equal(await titleInLibrary(context, 3), '作者自己写的章名')
    return {}
  } },
  'i1260-batch-keeps-titles': { model: true, setup: context => seedStageSample(context), run: async context => {
    const { page, fake } = context
    fake.replyCharacterState(characterStateReply)
    await finalizeChapter(page, 3)
    await finalizeChapter(page, 4)
    const prose = [
      '潮汐表钉在值班室的门后。林岚用指甲刮开第二层纸，底下露出另一年的日期，铅笔字写得很轻，像怕被谁看见。',
      '她把那张纸折好，塞进袖口。走廊尽头有人咳嗽了一声，脚步却没有过来。她数到十，推门出去，海风把灯吹得直晃。',
      '第二盏灯亮起来的时候，北堤上一个人也没有。守塔人把油壶搁在台阶上，说他今晚只点了一盏，另一盏不是他点的。',
      '两个人都没再说话。林岚沿着堤往前走，走到第二盏灯底下，灯座还是热的，旁边放着半截没抽完的烟。',
    ]
    fake.replyReview(prompt => /【本章写作方向与核心任务】|【本章已写正文全文】/u.test(prompt) && !prompt.includes('只写短细纲') ? prose.shift() ?? null : null)
    await page.evaluate(() => {
      window.__dialogs = []
      new MutationObserver(() => {
        for (const title of document.querySelectorAll('[role="dialog"] .pi-dialog-title')) window.__dialogs.push(title.textContent)
      }).observe(document.body, { childList: true, subtree: true })
    })
    await blueprint.open(page)
    await page.getByRole('button', { name: '批量创作' }).click()
    const batch = blueprint.batchDialog(page)
    await batch.getByLabel(/写几章/).fill('2')
    await batch.getByRole('radio', { name: /^自动定稿/ }).check()
    await batch.getByRole('button', { name: '继续确认自动定稿' }).click()
    await batch.getByRole('button', { name: '确认自动定稿并开始' }).click()
    const failed = page.getByText('工作流未完成')
    await stage.stageButton(page, '正文').filter({ hasText: '6 / 12 定稿' }).or(failed).first().waitFor({ state: 'visible', timeout: 120_000 })
    assert.equal(await failed.count(), 0, '批量自动定稿写完两章')
    const dialogs = await page.evaluate(() => [...new Set(window.__dialogs)])
    assert.ok(!dialogs.includes(ZH.dialog), `批量写作没有弹出改章名：${JSON.stringify(dialogs)}`)
    assert.equal(retitleRequests(fake).length, 0, '批量写作没有请求拟章名')
    for (const chapterNumber of [5, 6]) assert.ok(manuscripts(context.samplePath, chapterNumber)[0].includes(stageChapterTitle(chapterNumber)), '定稿文件用蓝图章名')
    return { dialogs, chats: fake.chats.map(chat => chat.kind) }
  } },
  'i1260-en': translated('en-US'),
  'i1260-ja': translated('ja-JP'),
  'real-1260-retitle': { real: true, setup: context => seedBook(context, { finalized: [1, 2], drafts: { 3: STAGE_SAMPLE.drafts[3].text } }), run: async context => {
    const { page } = context
    await openChapter(page, 3)
    await chapterView.more(page, ZH.item)
    await dialog(page).locator('.stage-ch-titleoption > span').nth(1).waitFor({ state: 'visible', timeout: 300_000 })
    const titles = await dialog(page).locator('.stage-ch-titleoption > span').allInnerTexts()
    assert.ok(titles.length > 1, '至少一个候选')
    for (const title of titles.slice(1)) assert.ok([...title].length <= 15, `候选不超过 15 个字：${title}`)
    await choose(page, titles[1])
    await press(page, ZH.use)
    await dialog(page).waitFor({ state: 'hidden' })
    assert.equal(await titleInLibrary(context, 3), titles[1])
    return { titles }
  } },
}
