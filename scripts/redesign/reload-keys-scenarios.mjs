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
  const previous = await app.evaluate(async ({ clipboard }) => ({
    formats: (await clipboard.read()).flatMap(item => item.types),
    text: await clipboard.readText(),
  }))
  if (previous.formats.some(format => format !== 'text/plain') || previous.formats.length > 1) {
    return { skipped: `系统剪贴板里有还原不了的内容（${previous.formats.join('、')}），没有验证复制、粘贴、撤销` }
  }
  const prose = async () => (await stage.prose(page).allInnerTexts()).join('')
  try {
    await stage.prose(page).click()
    const selected = await stage.prose(page).evaluate((content, written) => {
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const start = walker.currentNode.data.indexOf(written)
        if (start >= 0) getSelection().setBaseAndExtent(walker.currentNode, start, walker.currentNode, start + written.length)
      }
      return getSelection().toString()
    }, WRITTEN)
    assert.equal(selected, WRITTEN, '没有正好选中刚写的那句，不按复制键')
    const before = await prose()
    await pressNative(app, 'C', [COMMAND])
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText()) === WRITTEN
    await page.keyboard.press('ArrowRight')
    await pressNative(app, 'V', [COMMAND])
    const pasted = await prose() === before.replace(WRITTEN, WRITTEN + WRITTEN)
    await pressNative(app, 'Z', [COMMAND])
    return { copied, pasted, undone: await prose() === before }
  } finally {
    await app.evaluate(async ({ clipboard }, { text, written }) => {
      if (await clipboard.readText() !== written) return
      if (text) await clipboard.writeText(text)
      else clipboard.clear()
    }, { text: previous.text, written: WRITTEN })
  }
}

export const RELOAD_KEYS_SCENARIOS = {
  'reload-keys-unsaved': { model: false, setup: seedStageSample, run: async context => {
    const { app, page } = context
    const pressed = await pressLosingKeys(context)
    const menuReached = await menuKeyReached(app, page)
    const edit = await editKeys(app, page)
    const measured = { pressed, menuReached, edit }
    assert.equal(menuReached, true, `对照键没有送到菜单，结果不可信：${JSON.stringify(measured)}`)
    for (const [label, result] of Object.entries(pressed)) assert.deepEqual(result, { reloaded: false, kept: true, devTools: false }, `按「${label}」后未保存的正文：${JSON.stringify(measured)}`)
    if (!edit.skipped) assert.deepEqual(edit, { copied: true, pasted: true, undone: true }, '复制、粘贴、撤销后的正文全文')
    return measured
  }, after: async ({ page }) => {
    await stage.saveProse(page)
  } },
}
