import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { chooseProjectDirectoryGrant } from '../project-directory-grant.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE, stageChapterTitle } from './stage-sample.mjs'

const BOOK = STAGE_SAMPLE.name
const OTHER_BOOK = '雾港来信'
const WRITTEN = '\u3000\u3000灯塔外起了雾。'

const editsDirectories = roots => fs.readdirSync(roots.root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name === 'unsaved-edits').map(entry => path.join(entry.parentPath, entry.name))
const storedFiles = (roots, suffix) => editsDirectories(roots).flatMap(directory => fs.readdirSync(directory)
  .filter(name => name.endsWith(suffix)).map(name => path.join(directory, name)))
const stored = roots => storedFiles(roots, '.json').map(file => JSON.parse(fs.readFileSync(file, 'utf8')))
export const storedText = roots => JSON.stringify(stored(roots))

async function until(check, label, limit = 8_000) {
  for (const started = Date.now(); !await check(); await new Promise(resolve => setTimeout(resolve, 50))) {
    assert.ok(Date.now() - started < limit, `等不到：${label}`)
  }
}
const waitStored = (roots, text) => until(() => storedText(roots).includes(JSON.stringify(text).slice(1, -1)), `留存里出现「${text}」`)
const unsaved = page => stage.saveStatus(page).filter({ hasText: /^未保存$/ })
const proseText = page => stage.prose(page).evaluate(element => [...element.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n'))
const reopen = (page, name = BOOK) => stage.openAfterRestart(page, name)

async function typeAtEnd(page, text) {
  await stage.prose(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(text)
}

async function exitDiscarding(context) {
  const { page } = context
  const restarting = context.restart()
  await stage.exitDialog(page).getByRole('button', { name: '放弃并退出' }).evaluate(button => { setTimeout(() => button.click(), 50) })
  await restarting
}

async function openInMain(context, name) {
  const { page, invoke, roots } = context
  const recent = (await invoke(page, 'project:recent-list')).find(project => project.name === name)
  const opened = await invoke(page, 'project:open', recent?.path ?? path.join(roots.projects, name), randomUUID(), null)
  assert.equal(opened.success, true, opened.error)
  return { path: opened.project.path, session: { projectId: opened.project.id, projectPath: opened.project.path, leaseId: opened.project.sessionLease } }
}

async function createOtherBook({ app, page, invoke, roots, reload }) {
  const { grantId } = await chooseProjectDirectoryGrant(app, page, roots.projects)
  const created = await invoke(page, 'project:create', { parentGrantId: grantId, name: OTHER_BOOK, genre: '悬疑', targetAudience: '成年读者', writingLanguage: 'zh-CN' }, randomUUID(), null)
  assert.equal(created.success, true, created.error)
  assert.equal((await invoke(page, 'project:open', created.projectPath, randomUUID(), null)).success, true)
  await reload()
}

async function editCharacterAge(page, age) {
  await stage.stageButton(page, '架构').click()
  await stage.root(page).getByRole('button', { name: '打开角色名单' }).click()
  const input = stage.root(page).getByRole('textbox', { name: '年龄' })
  await input.fill(age)
  return input
}

async function reopenWithNotice(context, text, shot) {
  await stage.cover(context.page, BOOK).click()
  await stage.overview(context.page, BOOK).getByRole('button', { name: `打开《${BOOK}》` }).click()
  const notice = context.page.getByText(text)
  await notice.waitFor({ state: 'visible' })
  await context.shoot(shot)
  await context.page.keyboard.press('Escape')
  await notice.waitFor({ state: 'detached' })
}

export const AUTOSAVE_SCENARIOS = {
  'autosave-reopen': { model: false, setup: seedStageSample, run: async context => {
    const { roots } = context
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, `\n\n\n${WRITTEN}`)
    const typed = await proseText(context.page)
    await waitStored(roots, WRITTEN)
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.equal(await proseText(context.page), typed)
    await context.shoot('autosave-reopen-restored')
    await stage.saveProse(context.page)
    await until(() => stored(roots).length === 0, '保存后留存删除')
    await context.restart()
    await reopen(context.page)
    await stage.openChapter(context.page, 4)
    assert.equal(await proseText(context.page), typed)
    assert.equal(await unsaved(context.page).count(), 0)
    assert.deepEqual(stored(roots), [])
  } },
  'autosave-killed-between-writes': { model: false, setup: seedStageSample, run: async context => {
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '第一句。')
    await waitStored(context.roots, '第一句。')
    await typeAtEnd(context.page, '第二句。')
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    const text = await proseText(context.page)
    assert.match(text, /第一句。(第二句。)?$/)
    return { keptSecond: text.endsWith('第二句。') }
  } },
  'autosave-composition': { model: false, setup: seedStageSample, run: async context => {
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '她说')
    const before = await proseText(context.page)
    const cdp = await context.page.context().newCDPSession(context.page)
    await cdp.send('Input.imeSetComposition', { text: 'deng ta', selectionStart: 7, selectionEnd: 7 })
    await waitStored(context.roots, '她说deng ta')
    await context.page.waitForTimeout(4_000)
    assert.equal(await proseText(context.page), `${before}deng ta`)
    await cdp.send('Input.imeSetComposition', { text: '灯塔', selectionStart: 2, selectionEnd: 2 })
    await cdp.send('Input.insertText', { text: '灯塔' })
    assert.equal(await proseText(context.page), `${before}灯塔`)
    await cdp.send('Input.imeSetComposition', { text: 'wu', selectionStart: 2, selectionEnd: 2 })
    await waitStored(context.roots, '灯塔wu')
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.equal(await proseText(context.page), `${before}灯塔wu`)
  } },
  'autosave-two-books': { model: false, setup: async context => {
    await createOtherBook(context)
    await seedStageSample(context)
  }, run: async context => {
    const { roots } = context
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '灯塔没存的。')
    await waitStored(roots, '灯塔没存的。')
    await context.restart({ killed: true })
    await reopen(context.page, OTHER_BOOK)
    await stage.stageButton(context.page, '设定').click()
    assert.equal(await unsaved(context.page).count(), 0)
    await stage.dirtySetup(context.page, '雾港没存的。')
    await waitStored(roots, '雾港没存的。')
    assert.ok(storedText(roots).includes('灯塔没存的。'))
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.ok((await proseText(context.page)).endsWith('灯塔没存的。'))
    await context.restart({ killed: true })
    await reopen(context.page, OTHER_BOOK)
    await stage.stageButton(context.page, '设定').click()
    assert.equal(await stage.setupOutline(context.page).inputValue(), '雾港没存的。')
    await unsaved(context.page).waitFor({ state: 'visible' })
  } },
  'autosave-discarded-tab': { model: false, setup: seedStageSample, run: async context => {
    const { page, roots } = context
    await stage.openChapter(page, 4)
    await typeAtEnd(page, '不要的一句。')
    await waitStored(roots, '不要的一句。')
    await stage.stageButton(page, '设定').click()
    await stage.closeTabButton(page, `第 4 章 · ${stageChapterTitle(4)}`).click()
    await page.getByRole('dialog', { name: '放弃未保存的修改？' }).getByRole('button', { name: /放弃/ }).click()
    await until(() => stored(roots).length === 0, '放弃后留存删除')
    await context.restart({ killed: true })
    await reopen(context.page)
    await stage.openChapter(context.page, 4)
    assert.ok(!(await proseText(context.page)).includes('不要的一句。'))
    assert.equal(await unsaved(context.page).count(), 0)
  } },
  'autosave-discarded-exit': { model: false, setup: seedStageSample, run: async context => {
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '先写一句。')
    await waitStored(context.roots, '先写一句。')
    await typeAtEnd(context.page, '马上又写一句。')
    await exitDiscarding(context)
    assert.deepEqual(stored(context.roots), [])
    await reopen(context.page)
    await stage.openChapter(context.page, 4)
    assert.ok(!(await proseText(context.page)).includes('写一句。'))
    assert.equal(await unsaved(context.page).count(), 0)
  } },
  'autosave-reload-then-exit': { model: false, setup: seedStageSample, run: async context => {
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '重载前写的。')
    await waitStored(context.roots, '重载前写的。')
    await context.reload()
    await context.restart()
    assert.ok(storedText(context.roots).includes('重载前写的。'))
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.ok((await proseText(context.page)).endsWith('重载前写的。'))
  } },
  'autosave-changed-elsewhere': { model: false, setup: seedStageSample, run: async context => {
    const { roots, invoke } = context
    const character = await editCharacterAge(context.page, '二十七')
    assert.equal(await character.inputValue(), '二十七')
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '断电前写的一句。')
    await waitStored(roots, '断电前写的一句。')
    await waitStored(roots, '二十七')
    await context.restart({ killed: true })
    const { path: projectPath, session } = await openInMain(context, BOOK)
    const draft = await invoke(context.page, 'db:draft-get-latest', 4, projectPath, session)
    const changed = '另一台电脑上改过的正文。'
    assert.equal((await invoke(context.page, 'db:draft-update-content', draft.id, changed, changed.length, projectPath, session)).success, true)
    const roster = await invoke(context.page, 'db:character-roster-read', projectPath, session)
    const committed = await invoke(context.page, 'db:character-roster-commit', { operationId: randomUUID(), expectedRevision: roster.revision, expectedIdentityRevision: roster.identityRevision,
      schemaVersion: 1, intent: 'manual_edit', entries: roster.entries.map(entry => ({ ...entry, age: '三十' })) }, projectPath, session)
    assert.equal(committed.success, true, JSON.stringify(committed.failure ?? committed.error))
    await context.reload()
    await reopen(context.page)
    const notice = stage.root(context.page).getByText('未保存副本：接不回原处，只能复制')
    await notice.waitFor({ state: 'visible' })
    assert.ok((await proseText(context.page)).endsWith('断电前写的一句。'))
    await context.shoot('autosave-changed-elsewhere-copy')
    await stage.tab(context.page, /角色名单 · 未保存副本/).click()
    await stage.waitForProse(context.page, '年龄：二十七')
    await context.shoot('autosave-changed-elsewhere-cast')
    await stage.openChapter(context.page, 4)
    assert.equal(await proseText(context.page), changed)
    const closing = context.page.getByRole('dialog', { name: '放弃未保存的修改？' })
    await typeAtEnd(context.page, '还没存的一句。')
    await context.page.getByRole('button', { name: '标签操作' }).click()
    await context.page.getByRole('menuitem', { name: '关闭全部标签' }).click()
    await closing.getByText(/副本先复制，其他的按/).waitFor({ state: 'visible' })
    await context.shoot('autosave-changed-elsewhere-close-all')
    await closing.getByRole('button', { name: '继续编辑' }).click()
    await waitStored(roots, '还没存的一句。')
    await stage.prose(context.page).click()
    await context.page.keyboard.press('ControlOrMeta+S')
    await until(() => !storedText(roots).includes('还没存的一句。'), '存进去后留存不再有它')
    for (const name of ['第 4 章 · 守塔人 · 未保存副本', '角色名单 · 未保存副本']) {
      await stage.closeTabButton(context.page, name).click()
      await closing.getByText(/副本不能保存，想保留就先复制/).waitFor({ state: 'visible' })
      if (name.startsWith('第 4 章')) await context.shoot('autosave-changed-elsewhere-close')
      await closing.getByRole('button', { name: /放弃/ }).click()
      await stage.tab(context.page, name).waitFor({ state: 'detached' })
    }
    await until(() => stored(roots).length === 0, '关掉副本后留存删除')
    await context.restart({ killed: true })
    await reopen(context.page)
    await stage.openChapter(context.page, 4)
    assert.equal(await unsaved(context.page).count(), 0)
  } },
  'autosave-newer': { model: false, setup: seedStageSample, run: async context => {
    const { roots } = context
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '断电前写的一句。')
    await waitStored(roots, '断电前写的一句。')
    await context.restart({ killed: true })
    const [file] = storedFiles(roots, '.json')
    const newer = JSON.stringify({ version: 2, 内容: '断电前写的一句。' })
    fs.writeFileSync(file, newer)
    await reopenWithNotice(context, '上次没保存的内容来自新版书童。请随时保存，更新后再打开。', 'autosave-newer-notice')
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '重开后写的。')
    await context.page.waitForTimeout(4_000)
    assert.equal(fs.readFileSync(file, 'utf8'), newer)
    await stage.saveProse(context.page)
    assert.equal(fs.readFileSync(file, 'utf8'), newer)
  } },
  'autosave-unreadable': { model: false, setup: seedStageSample, run: async context => {
    const { roots } = context
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '断电前写的一句。')
    const typed = await proseText(context.page)
    await waitStored(roots, '断电前写的一句。')
    await context.restart({ killed: true })
    const [file] = storedFiles(roots, '.json')
    const kept = fs.readFileSync(file)
    fs.rmSync(file)
    fs.mkdirSync(file)
    await reopenWithNotice(context, '上次没保存的内容暂时取不回。请随时保存，重新打开会再试。', 'autosave-unreadable-notice')
    await stage.openChapter(context.page, 4)
    assert.ok(!(await proseText(context.page)).includes('断电前写的一句。'))
    await context.restart({ killed: true })
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
    fs.rmdirSync(file)
    fs.writeFileSync(file, kept)
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.equal(await proseText(context.page), typed)
  } },
  'autosave-damaged': { model: false, setup: seedStageSample, run: async context => {
    const { roots } = context
    await stage.openChapter(context.page, 4)
    await typeAtEnd(context.page, '损坏前写的一句。')
    await waitStored(roots, '损坏前写的一句。')
    await context.restart({ killed: true })
    const [file] = storedFiles(roots, '.json')
    const damaged = fs.readFileSync(file, 'utf8').slice(0, -40)
    fs.writeFileSync(file, damaged)
    await reopenWithNotice(context, '上次没保存的内容已损坏，没能恢复。之后的修改会照常留底。', 'autosave-damaged-notice')
    const setAside = () => storedFiles(roots, '.bad').map(name => fs.readFileSync(name, 'utf8'))
    assert.deepEqual(setAside(), [damaged])
    await stage.openChapter(context.page, 4)
    assert.ok(!(await proseText(context.page)).includes('损坏前写的一句。'))
    await typeAtEnd(context.page, '损坏后写的一句。')
    await waitStored(roots, '损坏后写的一句。')
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.ok((await proseText(context.page)).endsWith('损坏后写的一句。'))
    await stage.openSettings(context.page)
    await stage.showSettingsPage(context.page, '项目备份')
    await stage.settingsBody(context.page).locator('fieldset:enabled').waitFor({ state: 'attached' })
    assert.equal(await context.page.getByText('上次没保存的内容已损坏').count(), 0)
    await stage.closeSettings(context.page)
    assert.deepEqual(setAside(), [damaged])
  } },
  'autosave-every-page': { model: false, setup: seedStageSample, run: async context => {
    const { roots } = context
    const { page } = context
    const saveAll = async () => {
      await page.keyboard.press('ControlOrMeta+S')
      await unsaved(page).waitFor({ state: 'detached' })
    }
    const age = await editCharacterAge(page, '二十六')
    await saveAll()
    await age.fill('二十七')
    await stage.stageButton(page, '蓝图').click()
    const heading = page.getByRole('textbox', { name: '章节标题' })
    const keyEvents = page.getByRole('textbox', { name: /^冲突与转折/ })
    await heading.fill('先存一次的章名')
    await waitStored(roots, '先存一次的章名')
    await page.getByRole('button', { name: '保存此章' }).click()
    await until(() => !storedText(roots).includes('先存一次的章名'), '蓝图存进去后留存不再有它')
    await heading.fill('改过的章名')
    await keyEvents.fill('')
    await stage.stageButton(page, '设定').click()
    await stage.dirtySetup(page, '设定里先存的。')
    await waitStored(roots, '设定里先存的。')
    await page.keyboard.press('ControlOrMeta+S')
    await until(() => !storedText(roots).includes('设定里先存的。'), '设定存进去后留存不再有它')
    await stage.dirtySetup(page, '设定里没存的。')
    await stage.stageButton(page, '架构').click()
    await stage.root(page).getByRole('button', { name: '编辑', exact: true }).first().click()
    await stage.prose(page).waitFor({ state: 'visible' })
    await typeAtEnd(page, '架构里没存的。')
    for (const text of ['二十七', '改过的章名', '设定里没存的。', '架构里没存的。']) await waitStored(roots, text)
    await context.restart({ killed: true })
    await reopen(context.page)
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.ok((await proseText(context.page)).endsWith('架构里没存的。'))
    await stage.stageButton(context.page, '设定').click()
    assert.ok((await stage.setupOutline(context.page).inputValue()).endsWith('设定里没存的。'))
    await stage.stageButton(context.page, '蓝图').click()
    const title = context.page.getByRole('textbox', { name: '章节标题' })
    const row = stage.root(context.page).getByRole('complementary', { name: '章节规划' }).getByRole('button', { name: /改过的章名/ })
    await row.click()
    assert.equal(await title.inputValue(), '改过的章名')
    await stage.stageButton(context.page, '架构').click()
    await stage.root(context.page).getByRole('button', { name: '打开角色名单' }).click()
    const restoredAge = stage.root(context.page).getByRole('textbox', { name: '年龄' })
    await until(async () => await restoredAge.inputValue() === '二十七', '角色年龄接回')
    await unsaved(context.page).waitFor({ state: 'visible' })
    assert.equal(await stage.tab(context.page, /未保存副本/).count(), 0)
  } },
  'autosave-write-cost': { model: false, setup: seedStageSample, run: async context => {
    const { app, page, roots } = context
    await stage.openChapter(page, 4)
    await typeAtEnd(page, '灯塔外起了雾，潮声一阵紧过一阵。'.repeat(1_250))
    await stage.saveProse(page)
    await app.evaluate(() => {
      const files = process.getBuiltinModule('fs')
      const { openSync, renameSync } = files
      const costs = globalThis.__unsavedWriteCosts = []
      let started = 0
      files.openSync = (file, ...rest) => {
        if (String(file).includes('unsaved-edits')) started = performance.now()
        return openSync(file, ...rest)
      }
      files.renameSync = (from, to) => {
        renameSync(from, to)
        if (String(to).includes('unsaved-edits')) costs.push(performance.now() - started)
      }
    })
    for (const until30s = Date.now() + 30_000; Date.now() < until30s;) {
      await page.keyboard.type('她听见钟声。')
      await page.waitForTimeout(100)
    }
    const costs = (await app.evaluate(() => globalThis.__unsavedWriteCosts)).sort((left, right) => left - right)
    assert.ok(costs.length >= 5, `只量到 ${costs.length} 次写入`)
    return { writes: costs.length, medianMs: costs[Math.floor(costs.length / 2)], maxMs: costs.at(-1), fileBytes: Buffer.byteLength(storedText(roots)) }
  } },
}
