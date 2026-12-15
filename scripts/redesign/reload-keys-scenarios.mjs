import assert from 'node:assert/strict'

import { documentEndKey } from './keys.mjs'
import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'

const LOSING_KEYS = {
  重新载入: 'CommandOrControl+R',
  强制重新载入: 'CommandOrControl+Shift+R',
  F5: 'F5',
  开发者工具: process.platform === 'darwin' ? 'Command+Alt+I' : 'CommandOrControl+Shift+I',
}
const EDIT_KEYS = { undo: 'CommandOrControl+Z', copy: 'CommandOrControl+C', cut: 'CommandOrControl+X', paste: 'CommandOrControl+V', selectall: 'CommandOrControl+A' }
const WRITTEN = '潮水退下去的时候，她还没有写完。'
const EXTRA = '灯又亮了。'

const menuItems = (app, accelerators) => app.evaluate(({ Menu }, accelerators) => {
  const command = process.platform === 'darwin' ? 'command' : 'control'
  const keys = text => text.toLowerCase().replace(/commandorcontrol|cmdorctrl/, command).replace(/\bcmd\b/, 'command').replace(/\bctrl\b/, 'control').split('+').sort().join('+')
  const items = menu => menu.items.flatMap(item => [item, ...(item.submenu ? items(item.submenu) : [])])
  return Object.fromEntries(Object.entries(accelerators).map(([name, accelerator]) => {
    const item = items(Menu.getApplicationMenu()).find(candidate => candidate.accelerator && keys(candidate.accelerator) === keys(accelerator))
    return [name, item ? item.role ?? item.label : null]
  }))
}, accelerators)

const countReloads = app => app.evaluate(({ BrowserWindow }) => {
  globalThis.__driveReloads = 0
  BrowserWindow.getAllWindows()[0].webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) globalThis.__driveReloads++ })
})

async function assertNothingLost({ app, page }, when) {
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve)))
  const seen = await app.evaluate(({ BrowserWindow }) => ({ reloads: globalThis.__driveReloads, devTools: BrowserWindow.getAllWindows()[0].webContents.isDevToolsOpened() }))
  assert.deepEqual(seen, { reloads: 0, devTools: false }, when)
}

async function until(check, label, limit = 10_000) {
  for (const started = Date.now(); !await check(); await new Promise(resolve => setTimeout(resolve, 50))) {
    assert.ok(Date.now() - started < limit, `等不到：${label}`)
  }
}

async function write(page, text) {
  await stage.prose(page).click()
  await page.keyboard.press(documentEndKey())
  await page.keyboard.insertText(text)
}

const proseText = async page => (await stage.prose(page).allInnerTexts()).join('')
const keptUnsaved = async page => (await proseText(page)).split(WRITTEN).length === 2
  && await stage.saveStatus(page).filter({ hasText: /^未保存$/ }).count() > 0

async function undoExtra(page) {
  const before = await proseText(page)
  await write(page, EXTRA)
  await until(async () => await proseText(page) === before + EXTRA, '再写的一句进了正文')
  await page.keyboard.press('ControlOrMeta+Z')
  await until(async () => await proseText(page) === before, '撤销后正文回到再写之前')
}

export const RELOAD_KEYS_SCENARIOS = {
  'reload-keys-unsaved': { model: false, setup: seedStageSample, run: async context => {
    const { app, page, shoot } = context
    await stage.openChapter(page, 4)
    await write(page, WRITTEN)
    await until(() => keptUnsaved(page), '写的一句标着未保存')
    const menu = await menuItems(app, { ...LOSING_KEYS, ...EDIT_KEYS })
    assert.deepEqual(menu, { 重新载入: null, 强制重新载入: null, F5: null, 开发者工具: null, undo: 'undo', copy: 'copy', cut: 'cut', paste: 'paste', selectall: 'selectall' }, '快捷键对应的菜单项')
    await countReloads(app)
    for (const [index, [label, accelerator]] of Object.entries(LOSING_KEYS).entries()) {
      await page.keyboard.press(accelerator.replace('CommandOrControl', 'ControlOrMeta').replace('Command', 'Meta'))
      await assertNothingLost(context, `按「${label}」之后`)
      assert.ok(await keptUnsaved(page), `按「${label}」后未保存的正文还在`)
      await shoot(`reload-keys-${index + 1}`)
    }
    await undoExtra(page)
    return { menu }
  }, after: async context => {
    await stage.saveProse(context.page)
    await assertNothingLost(context, '截图和保存之后')
  } },
}
