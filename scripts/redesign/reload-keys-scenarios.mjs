import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { STAGE_SAMPLE } from './stage-sample.mjs'

const COMMAND = process.platform === 'darwin' ? 'meta' : 'control'
const LOSING_KEYS = [
  ['重新载入', 'R', [COMMAND]],
  ['强制重新载入', 'R', [COMMAND, 'shift']],
  ['F5', 'F5', []],
  ['开发者工具', 'I', process.platform === 'darwin' ? ['meta', 'alt'] : ['control', 'shift']],
]
const WRITTEN = '潮水退下去的时候，她还没有写完。'

const releaseFocus = app => app.evaluate(({ BrowserWindow }) => {
  const [win] = BrowserWindow.getAllWindows()
  win.blur()
  win.setFocusable(false)
})

async function pressNative(app, keyCode, modifiers) {
  try {
    const focused = await app.evaluate(async ({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows()
      win.setFocusable(true)
      win.focus()
      win.webContents.focus()
      for (let tries = 0; tries < 20 && !win.isFocused(); tries += 1) await new Promise(resolve => setTimeout(resolve, 50))
      return win.isFocused()
    })
    assert.equal(focused, true, '屏外窗口没有拿到系统焦点，菜单快捷键不会触发')
    await app.evaluate(async ({ BrowserWindow }, key) => {
      const [win] = BrowserWindow.getAllWindows()
      for (const type of ['rawKeyDown', 'keyUp']) win.webContents.sendInputEvent({ type, ...key })
      await new Promise(resolve => setTimeout(resolve, 200))
    }, { keyCode, modifiers })
  } finally {
    await releaseFocus(app)
  }
}

async function writeUnsaved(page) {
  const prose = await stage.openChapter(page, 4)
  await prose.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(WRITTEN)
  await stage.saveStatus(page).filter({ hasText: /^未保存$/ }).waitFor({ state: 'visible' })
}

const writtenCount = async page => (await stage.prose(page).allInnerTexts()).join('').split(WRITTEN).length - 1
const keptUnsaved = async page => await writtenCount(page) === 1
  && await stage.saveStatus(page).filter({ hasText: /^未保存$/ }).count() > 0

async function pressLosingKeys({ app, page, shoot }) {
  const pressed = {}
  for (const [index, [label, keyCode, modifiers]] of LOSING_KEYS.entries()) {
    if (!await stage.spine(page).isVisible()) await stage.openFromLibrary(page, STAGE_SAMPLE.name)
    if (!await keptUnsaved(page)) await writeUnsaved(page)
    await page.evaluate(() => { window.__beforeKey = true })
    await pressNative(app, keyCode, modifiers)
    await page.waitForTimeout(3000)
    pressed[label] = {
      reloaded: await page.evaluate(() => window.__beforeKey !== true),
      kept: await keptUnsaved(page),
      devTools: await app.evaluate(({ BrowserWindow }) => {
        const { webContents } = BrowserWindow.getAllWindows()[0]
        const opened = webContents.isDevToolsOpened()
        webContents.closeDevTools()
        return opened
      }),
    }
    await shoot(`reload-keys-${index + 1}`)
  }
  return pressed
}

async function menuKeyReached(app, page) {
  await page.evaluate(() => document.activeElement?.blur())
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__driveMinimized = false
    BrowserWindow.getAllWindows()[0].once('minimize', () => { globalThis.__driveMinimized = true })
  })
  await pressNative(app, 'M', [COMMAND])
  return app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].restore()
    return globalThis.__driveMinimized
  })
}

async function editKeys(app, page) {
  const held = await app.evaluate(async ({ clipboard }) => {
    const items = await clipboard.read()
    const saved = {}
    for (const item of items) for (const type of item.types) {
      if (['text/plain', 'text/html', 'image/png'].includes(type)) saved[type] = await item.getType(type)
    }
    globalThis.__driveClipboard = saved
    return items.every(item => item.types.length === 0) || Object.keys(saved).length > 0
  })
  assert.equal(held, true, '系统剪贴板里的内容（如文件）场景用完还原不了；清空剪贴板再跑')
  const counts = {}
  try {
    await stage.prose(page).getByText(WRITTEN).first().click()
    await page.keyboard.press('End')
    for (let step = 0; step < WRITTEN.length; step += 1) await page.keyboard.press('Shift+ArrowLeft')
    const selected = await page.evaluate(() => getSelection().toString())
    await pressNative(app, 'C', [COMMAND])
    counts.copied = await app.evaluate(({ clipboard }) => clipboard.readText()) === selected
    await page.keyboard.press('ArrowRight')
    await pressNative(app, 'V', [COMMAND])
    counts.afterPaste = (await stage.prose(page).allInnerTexts()).join('').length
    await pressNative(app, 'Z', [COMMAND])
    counts.afterUndo = (await stage.prose(page).allInnerTexts()).join('').length
    counts.selected = selected.length
  } finally {
    await app.evaluate(async ({ clipboard, ClipboardItem }) => {
      const saved = globalThis.__driveClipboard
      delete globalThis.__driveClipboard
      clipboard.clear()
      if (Object.keys(saved).length > 0) await clipboard.write([new ClipboardItem(saved)])
    })
  }
  return counts
}

export const RELOAD_KEYS_SCENARIOS = {
  'reload-keys-unsaved': { model: false, setup: seedStageSample, run: async context => {
    const { app, page } = context
    const pressed = await pressLosingKeys(context)
    const menuReached = await menuKeyReached(app, page)
    const edit = await editKeys(app, page)
    const measured = { pressed, menuReached, edit }
    console.error(JSON.stringify(measured))
    assert.equal(menuReached, true, `对照键没有送到菜单，结果不可信：${JSON.stringify(measured)}`)
    for (const [label, result] of Object.entries(pressed)) assert.deepEqual(result, { reloaded: false, kept: true, devTools: false }, `按「${label}」后未保存的正文：${JSON.stringify(measured)}`)
    assert.ok(edit.selected > 0 && edit.copied, `复制没有进剪贴板：${JSON.stringify(edit)}`)
    assert.equal(edit.afterPaste - edit.afterUndo, edit.selected, `粘贴后撤销，应当正好退回粘贴的字数：${JSON.stringify(edit)}`)
    return measured
  } },
}
