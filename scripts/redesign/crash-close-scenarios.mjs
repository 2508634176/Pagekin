import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const WRITTEN = '崩溃前写的一句。'
const keptFiles = roots => fs.readdirSync(roots.root, { recursive: true, withFileTypes: true })
  .filter(entry => path.basename(entry.parentPath) === 'unsaved-edits' && entry.name.endsWith('.json'))
  .map(entry => path.join(entry.parentPath, entry.name))
const kept = roots => keptFiles(roots).some(file => fs.readFileSync(file, 'utf8').includes(WRITTEN))

async function until(check, label, limit = 10_000) {
  for (const started = Date.now(); !await check(); await new Promise(resolve => setTimeout(resolve, 50))) {
    assert.ok(Date.now() - started < limit, `等不到：${label}`)
  }
}

async function writeUnsaved(context) {
  const { app, page, roots } = context
  await stage.openChapter(page, 4)
  await stage.prose(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(WRITTEN)
  await until(() => kept(roots), '留存写进本机')
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__bookWindow = BrowserWindow.getAllWindows()[0]
    globalThis.__keepsAppRunning = new BrowserWindow({ show: false })
  })
}

const pressClose = app => app.evaluate(() => { globalThis.__bookWindow.close() })
const windowClosed = app => app.evaluate(() => globalThis.__bookWindow.isDestroyed())
const crash = app => app.evaluate(() => new Promise(resolve => {
  const { webContents } = globalThis.__bookWindow
  webContents.once('render-process-gone', (_event, { reason }) => resolve({
    reason, isCrashed: webContents.isCrashed(), isDestroyed: webContents.isDestroyed(), isLoadingMainFrame: webContents.isLoadingMainFrame(),
  }))
  webContents.forcefullyCrashRenderer()
}))
const reload = app => app.evaluate(() => new Promise(resolve => {
  const { webContents } = globalThis.__bookWindow
  webContents.once('did-finish-load', () => resolve(webContents.isCrashed()))
  webContents.reload()
}))
const shelfReady = app => app.evaluate((_, name) => globalThis.__bookWindow.webContents.executeJavaScript(`document.body.innerText.includes(${JSON.stringify(name)})`), STAGE_SAMPLE.name)

async function reopenKept(context) {
  assert.ok(kept(context.roots), '关窗后留存还在')
  await context.restart()
  await stage.openAfterRestart(context.page, STAGE_SAMPLE.name)
  await stage.saveStatus(context.page).filter({ hasText: /^未保存$/ }).waitFor({ state: 'visible' })
  assert.ok((await stage.prose(context.page).innerText()).includes(WRITTEN), '重新打开后内容接回')
}

export const CRASH_CLOSE_SCENARIOS = {
  'crash-close-window': { model: false, setup: seedStageSample, run: async context => {
    const { app } = context
    await writeUnsaved(context)
    const crashed = await crash(app)
    await pressClose(app)
    await until(() => windowClosed(app), '页面崩溃后窗口关掉', 5_000)
    await reopenKept(context)
    return crashed
  } },
  'crash-close-quit': { model: false, setup: seedStageSample, run: async context => {
    await writeUnsaved(context)
    await crash(context.app)
    await reopenKept(context)
  } },
  'crash-close-while-asking': { model: false, setup: seedStageSample, run: async context => {
    const { app, page } = context
    await writeUnsaved(context)
    await pressClose(app)
    await stage.exitDialog(page).waitFor({ state: 'visible' })
    await crash(app)
    await pressClose(app)
    await until(() => windowClosed(app), '询问途中页面崩溃后窗口关掉', 5_000)
    await reopenKept(context)
  } },
  'crash-close-after-reload': { model: false, setup: seedStageSample, run: async context => {
    const { app } = context
    await writeUnsaved(context)
    await crash(app)
    const isCrashed = await reload(app)
    await until(() => shelfReady(app), '崩溃后重载出书架')
    await pressClose(app)
    await until(() => windowClosed(app), '崩溃后重载的页面答复关窗', 5_000)
    await reopenKept(context)
    return { isCrashedAfterReload: isCrashed }
  } },
  'reload-while-asking': { model: false, setup: seedStageSample, run: async context => {
    const { app, page } = context
    await writeUnsaved(context)
    await pressClose(app)
    await stage.exitDialog(page).waitFor({ state: 'visible' })
    await reload(app)
    await until(() => shelfReady(app), '重载出书架')
    await pressClose(app)
    await until(() => windowClosed(app), '询问途中重载后再关窗', 5_000)
    await reopenKept(context)
  } },
}
