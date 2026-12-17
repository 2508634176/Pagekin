import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'
import '../../../../index.css'

import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openChapterPlan } from '../../../../stores/navigation/stage-navigation'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import StageShell from '../../StageShell'
import { commandLabel, IS_MAC } from '../../shortcut-keys'
import { SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useDraftStore, useWorkflowStore].map(store => {
  const typed = store as StoreApi<unknown>
  const state = typed.getState()
  return () => typed.setState(state, true)
})

const FIRST = '林岚把潮汐表摊在石阶上，海鸥落在缆桩旁边。'
const BODY = [
  FIRST,
  '守塔人说昨夜林岚没有听错。',
  '海鸥又叫了两声，林岚把铅笔别在耳后。',
  ...Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 次涨潮时，雾钟没有响，窗外的航标灯一盏接一盏地亮起来，潮水在堤脚退了又涨。`),
  '守塔人提起灯，等着林岚。',
  '天亮以后，林岚收起潮汐表。',
].join('\n\n')

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  const answer = backend.invoke.getMockImplementation()!
  backend.invoke.mockImplementation(async (channel, ...args) => {
    try {
      return await answer(channel, ...args)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('unexpected IPC')) throw error
      return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
    }
  })
  backend.install()
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject(), recentProjects: [] })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
  useStageStore.setState({ work: null, spineFacts: null, chapterRequest: null, writeRequest: null, sheet: null, palette: null, focus: false })
  useLLMStore.setState({ models: [generationModel('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: vi.fn() as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  document.querySelectorAll('[data-test-layer]').forEach(node => node.remove())
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
})

async function open(status: 'draft' | 'finalized' = 'draft', content = BODY) {
  const draft = backend.addDraft({ status, content })
  host = document.createElement('div')
  host.style.cssText = 'width:1280px;height:900px;display:flex'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const listed = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draft.id)!
  await act(async () => { await openDraftTab(listed, '第 3 章 · 雨夜车站', SESSION) })
  await expect.poll(() => host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
  await expect.poll(() => host!.querySelector('.cm-line')?.textContent).toBe(content.split('\n')[0])
  return draft
}

const panel = () => host!.querySelector<HTMLElement>('.cm-search')
const field = (name: 'search' | 'replace') => panel()?.querySelector<HTMLInputElement>(`input[name="${name}"]`) ?? null
const tool = (name: string) => panel()!.querySelector<HTMLButtonElement>(`button[name="${name}"]`)!
const option = (name: string) => [...panel()!.querySelectorAll('label')].find(label => label.textContent === name)!
const status = () => panel()?.querySelector('[role="status"]')?.textContent
const body = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)!.content!
const count = (word: string) => body().split(word).length - 1
const MOD = IS_MAC ? 'Meta' : 'Control'
const FIND_KEY = commandLabel('f')
const ctrl = (key: string) => userEvent.keyboard(`{${MOD}>}${key}{/${MOD}}`)
const redo = () => IS_MAC ? userEvent.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}') : ctrl('y')
const press = (name: string) => userEvent.click(tool(name))

async function expectFindFocused() {
  await expect.poll(() => field('search') !== null && document.activeElement === field('search')).toBe(true)
}

async function find(word: string) {
  await userEvent.click(host!.querySelector('.cm-line')!, { position: { x: 1, y: 10 } })
  await ctrl('f')
  await expectFindFocused()
  await userEvent.fill(field('search')!, word)
}

const menuItems = async () => {
  await userEvent.click(page.getByRole('button', { name: '更多操作', exact: true }))
  return page.getByRole('menuitem').elements().map(item => item.textContent)
}

function selectLine(text: string) {
  const line = [...host!.querySelectorAll<HTMLElement>('.cm-line')].find(candidate => candidate.textContent === text)!
  return userEvent.tripleClick(line)
}

const hit = (element: Element) => {
  const rect = element.getBoundingClientRect()
  return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
}

describe('找得到查找入口', () => {
  it('草稿：「…」菜单有「查找和替换」并标快捷键，点了光标就在查找框里', async () => {
    await open()
    expect(await menuItems()).toContain(`查找和替换${FIND_KEY}`)
    await userEvent.click(page.getByRole('menuitem', { name: /查找和替换/ }))
    await expectFindFocused()
    expect(field('replace')).not.toBeNull()
  })

  it.each([['draft', '查找和替换'], ['finalized', '查找']] as const)('%s：命令面板搜得到「%s」，选了光标就在查找框里', async (draftStatus, label) => {
    await open(draftStatus)
    await ctrl('k')
    await userEvent.fill(page.getByRole('combobox'), '查找')
    const option = page.getByRole('option', { name: `${label} ${FIND_KEY}`, exact: true })
    await expect.element(option).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => document.querySelector('.stage-palette')).toBeNull()
    await expectFindFocused()
    await userEvent.keyboard('林岚')
    await expect.poll(status).toBe('共 5 处')
  })

  it('打开蓝图页后，命令面板里没有查找', async () => {
    await open()
    await act(async () => openChapterPlan(4, '下一章', SESSION))
    await ctrl('k')
    await userEvent.fill(page.getByRole('combobox'), '查找')
    await expect.element(page.getByText('没有找到匹配的内容')).toBeVisible()
  })
})

describe('Ctrl F 不用先点正文', () => {
  it('刚打开草稿就按：查找框打开，光标在里面', async () => {
    await open()
    expect(document.activeElement?.closest('.cm-editor') ?? null).toBeNull()
    await ctrl('f')
    await expectFindFocused()
  })

  it('定稿章：没点、点过正文都能打开，只有查找没有替换，逐处跳得到', async () => {
    await open('finalized')
    expect(await menuItems()).toContain(`查找${FIND_KEY}`)
    await userEvent.keyboard('{Escape}')
    await ctrl('f')
    await expectFindFocused()
    await userEvent.fill(field('search')!, '林岚')
    expect(field('replace')).toBeNull()
    expect(tool('replaceAll')).toBeNull()
    await userEvent.keyboard('{Enter}{Enter}')
    await expect.poll(status).toBe('第 2 处，共 5 处')
    expect(host!.querySelector('.cm-searchMatch-selected')?.textContent).toBe('林岚')
    await userEvent.keyboard('{Escape}')
    expect(panel()).toBeNull()
    await userEvent.click(host!.querySelectorAll('.cm-line')[2])
    await ctrl('f')
    await expectFindFocused()
  })

  it('在别的输入框、对话框里，或设置页、蓝图页上按，不打开', async () => {
    await open()
    const other = document.createElement('textarea')
    other.dataset.testLayer = ''
    document.body.append(other)
    other.focus()
    await ctrl('f')
    expect(panel()).toBeNull()
    other.remove()

    await menuItems()
    await userEvent.click(page.getByRole('menuitem', { name: '直接修稿…' }))
    await expect.element(page.getByRole('dialog', { name: '直接修稿' })).toBeVisible()
    page.getByRole('button', { name: '开始修稿' }).element().focus()
    await ctrl('f')
    expect(panel()).toBeNull()
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()

    await userEvent.click(page.getByRole('button', { name: '检查维度' }))
    await expect.element(page.getByRole('dialog', { name: '检查维度' })).toBeVisible()
    ;(document.querySelector('.pi-popover input, .pi-popover button') as HTMLElement).focus()
    await ctrl('f')
    expect(panel()).toBeNull()
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()

    await act(async () => useLayoutStore.setState({ settingsOpen: true, settingsSection: 'appearance' }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    await ctrl('f')
    expect(panel()).toBeNull()
    await act(async () => useLayoutStore.setState({ settingsOpen: false }))

    await act(async () => openChapterPlan(4, '下一章', SESSION))
    await ctrl('f')
    expect(panel()).toBeNull()
  })

  it('焦点在浮动条、批注栏的按钮上也能打开', async () => {
    await open()
    const opensFrom = async (name: string) => {
      const button = page.getByRole('button', { name, exact: true })
      await expect.element(button).toBeVisible()
      ;(button.element() as HTMLElement).focus()
      await ctrl('f')
      await expectFindFocused()
      await press('close')
    }
    await selectLine(FIRST)
    await opensFrom('润色')
    await userEvent.click(page.getByRole('button', { name: '添加批注' }))
    await userEvent.fill(page.getByRole('textbox', { name: '批注意见' }), '语气再冷一些')
    await userEvent.click(page.getByRole('button', { name: '添加批注' }))
    await opensFrom('定位批注 1')
  })

  it('勾选框不是输入文字的地方，焦点在上面也能打开', async () => {
    await open()
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.dataset.testLayer = ''
    document.body.append(box)
    box.focus()
    await ctrl('f')
    await expectFindFocused()
  })
})

describe('知道找到几处、换了几处', () => {
  it('写明共几处、现在第几处；没有时写没找到；选项改变时跟着变', async () => {
    await open('draft', 'Tide 潮起。\n\ntide 潮落。\n\ntides 潮平。')
    await find('tide')
    await expect.poll(status).toBe('共 3 处')
    await userEvent.keyboard('{Enter}')
    await expect.poll(status).toBe('第 1 处，共 3 处')
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
    await expect.poll(status).toBe('第 3 处，共 3 处')
    await userEvent.click(option('区分大小写'))
    await expect.poll(status).toBe('第 2 处，共 2 处')
    await userEvent.click(option('全词匹配'))
    await expect.poll(status).toBe('共 1 处')
    await userEvent.fill(field('search')!, '雾钟')
    await expect.poll(status).toBe('没找到')
    await userEvent.fill(field('search')!, '')
    await expect.poll(status).toBe('')
  })

  it('正则写错时说写错了，不说没找到', async () => {
    await open()
    await find('(')
    await expect.poll(status).toBe('没找到')
    await userEvent.click(option('正则表达式'))
    await expect.poll(status).toBe('正则写法有误')
  })

  it('省略号里的点找得到也数得出，全部替换只数真正换掉的', async () => {
    await open('draft', '他说……好。\n\n3.5 里。')
    await find('.')
    await expect.poll(status).toBe('共 3 处')
    await userEvent.keyboard('{Enter}')
    await expect.poll(status).toBe('第 1 处，共 3 处')
    await userEvent.fill(field('replace')!, '点')
    await press('replaceAll')
    await expect.poll(status).toBe('已替换 1 处')
    expect(body()).toBe('他说……好。\n\n3点5 里。')
  })

  it('找「か」也找到「が」；点「替换」遇到它只跳过，一处都没换成时写已替换 0 处', async () => {
    await open('draft', '「が」と「か」。')
    await find('か')
    await expect.poll(status).toBe('共 2 处')
    await userEvent.keyboard('{Enter}')
    await expect.poll(status).toBe('第 1 处，共 2 处')
    await userEvent.fill(field('replace')!, 'き')
    await press('replace')
    await expect.poll(status).toBe('第 2 处，共 2 处')
    expect(body()).toBe('「が」と「か」。')
    await press('replace')
    await expect.poll(status).toBe('第 1 处，共 1 处')
    await press('replaceAll')
    await expect.poll(status).toBe('已替换 0 处')
    expect(body()).toBe('「が」と「き」。')
  })

  it.each([['点「替换」', () => press('replace')], ['在「替换」框里按回车', () => userEvent.type(field('replace')!, '{Enter}')]] as const)('只剩换不了的「が」时%s，写已替换 0 处', async (_, replace) => {
    await open('draft', '「が」。')
    await find('か')
    await userEvent.fill(field('replace')!, 'き')
    await expect.poll(status).toBe('共 1 处')
    await replace()
    await expect.poll(status).toBe('已替换 0 处')
    expect(body()).toBe('「が」。')
  })

  it('换掉最后一处能换的，接着停在换不了的那处；再点「替换」才写已替换 0 处', async () => {
    await open('draft', '「か」と「が」。')
    await find('か')
    await userEvent.keyboard('{Enter}')
    await userEvent.fill(field('replace')!, 'き')
    await press('replace')
    await expect.poll(status).toBe('第 1 处，共 1 处')
    expect(body()).toBe('「き」と「が」。')
    await press('replace')
    await expect.poll(status).toBe('已替换 0 处')
  })

  it('选中「.…」里的「…」按 Ctrl F 再点「替换」，换成了就不写已替换 0 处', async () => {
    await open('draft', '.…')
    await userEvent.click(host!.querySelector('.cm-line')!)
    await userEvent.keyboard('{End}{Shift>}{ArrowLeft}{/Shift}')
    await ctrl('f')
    await expectFindFocused()
    expect(field('search')!.value).toBe('…')
    await userEvent.fill(field('replace')!, '。')
    await press('replace')
    expect(body()).toBe('.。')
    await expect.poll(status).toBe('没找到')
  })

  it('全部替换后改「替换」框里的字，已替换几处还在；点关闭后可以接着打字', async () => {
    await open()
    await find('林岚')
    await userEvent.fill(field('replace')!, '阿澜')
    await press('replaceAll')
    await userEvent.fill(field('replace')!, '阿岚')
    await expect.poll(status).toBe('已替换 5 处')
    await press('replaceAll')
    await expect.poll(status).toBe('没找到')
    await press('close')
    expect(panel()).toBeNull()
    expect(document.activeElement!.classList.contains('cm-content')).toBe(true)
  })

  it('查找框开着时改正文，处数跟着变', async () => {
    await open()
    await find('林岚')
    await expect.poll(status).toBe('共 5 处')
    await userEvent.click(host!.querySelectorAll('.cm-line')[2])
    await userEvent.keyboard('{End}林岚')
    await expect.poll(status).toBe('共 6 处')
  })

  it('全部替换写明换了几处，换上的词里还含原词也不算错；直接 Ctrl Z 就全部还原', async () => {
    await open()
    await find('林岚')
    await userEvent.fill(field('replace')!, '林岚岚')
    await press('replaceAll')
    await expect.poll(status).toBe('已替换 5 处')
    expect(count('林岚岚')).toBe(5)
    await ctrl('z')
    expect(body()).toBe(BODY)
    await expect.poll(status).toBe('共 5 处')
    expect(field('search')!.value).toBe('林岚')
    await redo()
    expect(count('林岚岚')).toBe(5)
  })

  it('点「替换」逐处换，换一处跳到下一处，Ctrl Z 还原刚才那一处', async () => {
    await open()
    await find('林岚')
    await userEvent.keyboard('{Enter}')
    await userEvent.fill(field('replace')!, '阿澜')
    await press('replace')
    expect(count('阿澜')).toBe(1)
    await expect.poll(status).toBe('第 1 处，共 4 处')
    await ctrl('z')
    expect(body()).toBe(BODY)
  })

  it('在查找框里按 Ctrl Z 撤销的是框里的字，不动正文', async () => {
    await open()
    await find('林岚')
    await userEvent.fill(field('replace')!, '阿澜')
    await press('replaceAll')
    await userEvent.click(field('search')!)
    await ctrl('z')
    expect(count('阿澜')).toBe(5)
  })
})

describe('定稿状态变化时查找框跟着变', () => {
  it('开着查找框定稿：替换那一行收起，查找词和处数还在，仍能逐处跳', async () => {
    const draft = await open()
    await find('林岚')
    Object.assign(draft, { status: 'finalized' })
    await act(async () => useEditorStore.setState(state => ({ tabs: state.tabs.map(tab => ({ ...tab, draftStatus: 'finalized' as const })) })))
    await expect.poll(() => field('replace')).toBeNull()
    expect(tool('replaceAll')).toBeNull()
    expect(field('search')!.value).toBe('林岚')
    await press('next')
    await expect.poll(status).toBe('第 1 处，共 5 处')
    expect(body()).toBe(BODY)
  })
})

describe('三种语言', () => {
  it.each([
    ['ja-JP', 'en-US', ['検索', '置換'], ['大文字と小文字を区別', '正規表現', '単語全体'], ['置換', 'すべて置換'], ['全5件', '5件中1件目', '5件を置換しました', '見つかりません']],
    ['en-US', 'en-US', ['Find', 'Replace'], ['Match case', 'Regex', 'Whole word'], ['Replace', 'Replace all'], ['5 matches', '1 of 5', 'Replaced 5', 'No matches']],
    ['zh-CN', 'zh-CN', ['查找', '替换'], ['区分大小写', '正则表达式', '全词匹配'], ['替换', '全部替换'], ['共 5 处', '第 1 处，共 5 处', '已替换 5 处', '没找到']],
  ] as const)('%s：查找框的字都是这种语言，开着时换语言也跟着换', async (interfaceLocale, locale, fields, options, buttons, statuses) => {
    await open()
    await find('林岚')
    await act(async () => useLocaleStore.setState({ interfaceLocale, locale }))
    expect([...panel()!.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])')].map(input => [input.placeholder, input.getAttribute('aria-label')])).toEqual(fields.map(label => [label, label]))
    expect([...panel()!.querySelectorAll('label')].map(label => label.textContent)).toEqual(options)
    expect([tool('replace').textContent, tool('replaceAll').textContent]).toEqual(buttons)
    await expect.poll(status).toBe(statuses[0])
    await userEvent.click(field('search')!)
    await userEvent.keyboard('{Enter}')
    await expect.poll(status).toBe(statuses[1])
    await userEvent.fill(field('replace')!, '阿澜')
    await press('replaceAll')
    await expect.poll(status).toBe(statuses[2])
    await userEvent.fill(field('search')!, '林岚')
    await userEvent.fill(field('search')!, '林岚岚')
    await expect.poll(status).toBe(statuses[3])
  })
})

describe('查找框开着，润色浮动条也点得到', () => {
  const toolbar = () => document.querySelector<HTMLElement>('[role="toolbar"]')
  async function expectBothReachable() {
    await expect.poll(() => toolbar() !== null && [...toolbar()!.querySelectorAll('button')].every(hit)).toBe(true)
    expect([...panel()!.querySelectorAll('button, label, .pi-input')].filter(element => !hit(element))).toEqual([])
  }

  it('选中紧贴查找框的第一行', async () => {
    await open()
    await find('海鸥')
    await selectLine(FIRST)
    await expectBothReachable()
    const line = [...host!.querySelectorAll('.cm-line')].find(candidate => candidate.textContent === FIRST)!.getBoundingClientRect()
    expect(toolbar()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(line.bottom - 4)
  })

  it('先选中第一行再打开查找框', async () => {
    await open()
    await selectLine(FIRST)
    await expect.poll(toolbar).not.toBeNull()
    await ctrl('f')
    await expectFindFocused()
    await expectBothReachable()
  })

  it('滚到中段，选中的行正好停在查找框下面', async () => {
    await open()
    await find('第 20 次涨潮')
    await userEvent.keyboard('{Enter}')
    const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    const selected = await vi.waitFor(() => {
      const match = host!.querySelector('.cm-searchMatch-selected')
      expect(match).not.toBeNull()
      return match!
    })
    await act(async () => {
      scroller.scrollTop += selected.getBoundingClientRect().top - host!.querySelector('.cm-panels-top')!.getBoundingClientRect().bottom - 6
    })
    await expectBothReachable()
  })

  it('全选整章时浮动条停在查找框下面', async () => {
    await open()
    await find('第 20 次涨潮')
    await userEvent.keyboard('{Enter}')
    await userEvent.click(host!.querySelector('.cm-searchMatch-selected')!)
    await ctrl('a')
    await expectBothReachable()
  })
})
