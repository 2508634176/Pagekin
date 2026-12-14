import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const LOSING_KEYS = {
  重新载入: 'CommandOrControl+R',
  强制重新载入: 'CommandOrControl+Shift+R',
  F5: 'F5',
  开发者工具: process.platform === 'darwin' ? 'Command+Alt+I' : 'CommandOrControl+Shift+I',
}
const EDIT_KEYS = { copy: 'CommandOrControl+C', cut: 'CommandOrControl+X', paste: 'CommandOrControl+V', selectall: 'CommandOrControl+A' }
const WRITTEN = '潮水退下去的时候，她还没有写完。'
const EXTRA = '灯又亮了。'

const menuItem = (app, accelerator, { click = false } = {}) => app.evaluate(({ BrowserWindow, Menu }, { accelerator, click }) => {
  const command = process.platform === 'darwin' ? 'command' : 'control'
  const keys = text => text.toLowerCase().replace(/commandorcontrol|cmdorctrl/, command).replace(/\bcmd\b/, 'command').replace(/\bctrl\b/, 'control').split('+').sort().join('+')
  const items = menu => menu.items.flatMap(item => [item, ...(item.submenu ? items(item.submenu) : [])])
  const item = items(Menu.getApplicationMenu()).find(candidate => candidate.accelerator && keys(candidate.accelerator) === keys(accelerator))
  const [win] = BrowserWindow.getAllWindows()
  if (click) item?.click({}, win, win.webContents)
  return item ? item.role ?? item.label : null
}, { accelerator, click })

const watchLosses = app => app.evaluate(({ BrowserWindow }) => {
  const losses = globalThis.__driveLosses = []
  const { webContents } = BrowserWindow.getAllWindows()[0]
  webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) losses.push('页面重载') })
  webContents.on('devtools-opened', () => losses.push('开发者工具打开'))
})
const readLosses = app => app.evaluate(() => globalThis.__driveLosses)

async function until(check, label, limit = 10_000) {
  for (const started = Date.now(); !await check(); await new Promise(resolve => setTimeout(resolve, 50))) {
    assert.ok(Date.now() - started < limit, `等不到：${label}`)
  }
}

async function write(page, text) {
  await stage.prose(page).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(text)
}

const proseText = async page => (await stage.prose(page).allInnerTexts()).join('')
const keptUnsaved = async page => (await proseText(page)).split(WRITTEN).length === 2
  && await stage.saveStatus(page).filter({ hasText: /^未保存$/ }).count() > 0

async function pressLosingKey({ app, page }, accelerator) {
  await page.keyboard.press(accelerator.replace('CommandOrControl', 'ControlOrMeta').replace('Command', 'Meta'))
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve)))
  const item = await menuItem(app, accelerator, { click: true })
  if (item) await until(async () => (await readLosses(app)).length > 0, `菜单项 ${item} 生效`)
  return { menuItem: item, losses: await readLosses(app) }
}

async function undoFromMenu({ app, page }) {
  const before = await proseText(page)
  await write(page, EXTRA)
  await until(async () => await proseText(page) === before.replace(WRITTEN, WRITTEN + EXTRA), '再写的一句进了正文')
  assert.equal(await menuItem(app, 'CommandOrControl+Z', { click: true }), 'undo')
  await until(async () => await proseText(page) === before, '从菜单撤销后正文回到再写之前')
}

export const RELOAD_KEYS_SCENARIOS = {
  'reload-keys-unsaved': { model: false, setup: seedStageSample, run: async context => {
    const { app, page, shoot } = context
    await stage.openChapter(page, 4)
    await write(page, WRITTEN)
    await until(() => keptUnsaved(page), '写的一句标着未保存')
    await watchLosses(app)
    const pressed = {}
    for (const [index, [label, accelerator]] of Object.entries(LOSING_KEYS).entries()) {
      pressed[label] = await pressLosingKey(context, accelerator)
      assert.deepEqual(pressed[label], { menuItem: null, losses: [] }, `按「${label}」：${JSON.stringify(pressed[label])}`)
      assert.ok(await keptUnsaved(page), `按「${label}」后未保存的正文还在`)
      await shoot(`reload-keys-${index + 1}`)
    }
    await undoFromMenu(context)
    const editMenu = Object.fromEntries(await Promise.all(Object.entries(EDIT_KEYS).map(async ([role, accelerator]) => [role, await menuItem(app, accelerator)])))
    assert.deepEqual(editMenu, { copy: 'copy', cut: 'cut', paste: 'paste', selectall: 'selectall' }, '复制、剪切、粘贴、全选的快捷键仍在菜单里')
    return { pressed, editMenu }
  }, after: async ({ page }) => {
    await stage.saveProse(page)
  } },
}
