import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import '../../../../index.css'

import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import StageWorkspace from '../../StageWorkspace'
import { BLUEPRINT, SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(), project: useProjectStore.getState(), drafts: useDraftStore.getState(),
  stage: useStageStore.getState(), llm: useLLMStore.getState(), workflow: useWorkflowStore.getState(),
}

const FAR = '他想起母亲说过，这座车站在三十年前就该拆了。'
const NEAR = '雨从傍晚开始就没有停过。'
const REPEATED = '站台上的灯又灭了一盏。'
const PASSED = '老周把伞收了起来。'
const INDENT = '\u3000\u3000'
const SHORT = '别回头。'
const WRAPPED = '他没有\n回头。'
const CRLF_WRAPPED = '她笑了\n一下。'
const ONE_LINE = '风停了\u2028雨没停。'
const ELSEWHERE = '母亲在他出生前就离开了。'
const filler = (from: number, count: number) => Array.from({ length: count }, (_, i) => `第 ${from + i} 节车厢空着，窗外的雨把站名冲得一片模糊，他数着脚步往前走。`)
const BODY = [NEAR, ...filler(1, 20), REPEATED, `信上写着：${SHORT}`, ...filler(21, 20), PASSED, FAR, '他没有离开。', '她笑了很久。', ...filler(41, 20), WRAPPED, CRLF_WRAPPED, ONE_LINE, REPEATED, `${INDENT}${SHORT}`].join('\n\n')
const MISSING = '这一句早就删掉了。'
const REPORT = JSON.stringify({
  summary: '有一处前后矛盾。',
  items: [
    { category: '前后矛盾', severity: 'error', description: '第 2 章写明母亲在他出生前离开。', quote: FAR },
    { category: '重复', severity: 'warning', description: '两处写法重复。', quote: `  ${NEAR} \n\n${REPEATED}\n${INDENT}${SHORT}` },
    { category: '措辞', severity: 'warning', description: '这句不通顺。', quote: MISSING },
    { category: '节奏', severity: 'warning', description: '这里断得太碎。', quote: `${WRAPPED} ` },
    { category: '节奏', severity: 'warning', description: '换行写法不同。', quote: CRLF_WRAPPED.replaceAll('\n', '\r\n') },
    { category: '节奏', severity: 'warning', description: '行分隔符不是换行。', quote: ONE_LINE },
    { category: '确定性一致性预检', severity: 'warning', description: '蓝图与既成事实冲突。', quote: ELSEWHERE, stableFactKey: 'fact:mother', sourceChapter: 2 },
    { category: '动作', severity: 'pass', description: '动作自然。', quote: PASSED },
  ],
})
const NOT_FOUND = '正文里没找到这句，可能已经改过。'
const NOT_HERE = '本章正文里没有这句，可能出自前文或设定。'

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  backend.install()
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ work: { session: SESSION, architecture: {}, blueprints: [{ chapterNumber: 3, title: BLUEPRINT.title }] }, spineFacts: SESSION, chapterRequest: null, writeRequest: null, sheet: null })
  useLLMStore.setState({ models: [generationModel('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: vi.fn() as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(original.editor, true)
  useProjectStore.setState(original.project, true)
  useDraftStore.setState(original.drafts, true)
  useStageStore.setState(original.stage, true)
  useLLMStore.setState(original.llm, true)
  useWorkflowStore.setState(original.workflow, true)
})

async function openReviewed({ status = 'draft', restoredHistory = false, pendingRevision = false, report = REPORT }: { status?: 'draft' | 'finalized'; restoredHistory?: boolean; pendingRevision?: boolean; report?: string } = {}) {
  const draft = backend.addDraft({ status, content: BODY })
  const review = backend.addReview(draft, report)
  if (restoredHistory) backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, restoredHistory: true })
  if (pendingRevision) backend.addRevision(draft)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1028px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const listed = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draft.id)!
  await act(async () => { await openDraftTab(listed, '第 3 章 · 雨夜车站', SESSION) })
  await expect.poll(() => host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
  await act(async () => useStageStore.setState({ sheet: { kind: 'review', filePath: activeTab().filePath! } }))
  await expect.element(sheet()).toBeVisible()
}

const activeTab = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)!
const sheet = () => page.getByRole('complementary', { name: /审稿/ })
const quote = (text: string) => sheet().getByRole('button', { name: text, exact: true })
const jump = (text: string) => act(async () => quote(text).click())
const scroller = () => host!.querySelector<HTMLElement>('.stage-ch-scroll')!
const checks = () => [...sheet().element().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map(box => box.checked)
const selected = () => String(window.getSelection())

function quoteTextInset() {
  const quoted = sheet().element().querySelector('.stage-ch-issue-quote')!
  const range = document.createRange()
  range.selectNodeContents(document.createTreeWalker(quoted, NodeFilter.SHOW_TEXT).nextNode()!)
  return Math.round(range.getBoundingClientRect().left - quoted.getBoundingClientRect().left)
}

function sentenceBox(text: string) {
  const line = [...host!.querySelectorAll<HTMLElement>('.stage-ch-prose .cm-line')].find(candidate => candidate.textContent === text)
  return line?.getBoundingClientRect()
}

async function expectCentered(text: string) {
  const frame = scroller().getBoundingClientRect()
  await expect.poll(() => {
    const box = sentenceBox(text)
    return box ? Math.abs((box.top + box.bottom) / 2 - (frame.top + frame.bottom) / 2) : Infinity
  }).toBeLessThan(80)
}

async function expectHighlighted(text: string) {
  await expect.poll(() => {
    const box = sentenceBox(text)
    return box ? [...host!.querySelectorAll('.cm-selectionBackground')].map(mark => mark.getBoundingClientRect())
      .some(mark => mark.width > 100 && mark.top >= box.top - 4 && mark.bottom <= box.bottom + 4) : false
  }).toBe(true)
}

describe('点审稿引用跳到正文', () => {
  it('滚到那一句并选中，直接打字就改掉它，意见的勾选不变', async () => {
    await openReviewed()
    const before = checks()
    expect(quote(FAR).element().closest('label')).toBeNull()
    await jump(FAR)
    await expectCentered(FAR)
    expect(selected()).toBe(FAR)
    expect(checks()).toEqual(before)
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(FAR, 'X'))
  })

  it('多句引用各自能点，正文里出现多次时跳到第一处', async () => {
    await openReviewed()
    await jump(REPEATED)
    await expectCentered(REPEATED)
    expect(selected()).toBe(REPEATED)
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(REPEATED, 'X'))
    await jump(NEAR)
    expect(selected()).toBe(NEAR)
  })

  it('在还没保存的正文里找：刚写进去的句子能跳到，刚改掉的句子提示没找到', async () => {
    await openReviewed()
    await jump(FAR)
    await act(async () => userEvent.keyboard(MISSING))
    await jump(MISSING)
    expect(selected()).toBe(MISSING)
    expect(page.getByText(NOT_FOUND).elements()).toEqual([])
    await jump(FAR)
    await expect.element(page.getByText(NOT_FOUND).first()).toBeVisible()
  })

  it('找不到时只提示一句，作者原来的选区和滚动位置都留着', async () => {
    await openReviewed()
    await jump(FAR)
    await expectCentered(FAR)
    const top = scroller().scrollTop
    await jump(MISSING)
    await expect.element(page.getByText(NOT_FOUND).first()).toBeVisible()
    await expectHighlighted(FAR)
    expect(scroller().scrollTop).toBe(top)
  })

  it('用键盘也能跳，检查通过的意见同样能点', async () => {
    await openReviewed()
    await act(async () => page.getByText('检查通过 1 项').click())
    await act(async () => { quote(PASSED).element().focus(); await userEvent.keyboard('{Enter}') })
    await expectCentered(PASSED)
    expect(selected()).toBe(PASSED)
  })

  it('引用带段首缩进时跳到带缩进的那一处，不跳到前文里相同的字，缩进不算进选区', async () => {
    await openReviewed()
    await jump(SHORT)
    expect(selected()).toBe(SHORT)
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(`${INDENT}${SHORT}`, `${INDENT}X`))
  })

  it('引用是带换行的一段原文时，每行都落在那一段里，不跳到前文里相同的字', async () => {
    await openReviewed()
    await jump('他没有')
    expect(selected()).toBe('他没有')
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(WRAPPED, 'X\n回头。'))
  })

  it('引用的换行是 CRLF 时，仍落在那一段里', async () => {
    await openReviewed()
    await jump('她笑了')
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(CRLF_WRAPPED, 'X\n一下。'))
  })

  it('引用里的 U+2028 不是换行，整句是一个按钮，选中整句', async () => {
    await openReviewed()
    const card = [...sheet().element().querySelectorAll<HTMLElement>('.stage-ch-issue')].find(issue => issue.textContent!.includes('行分隔符不是换行。'))!
    expect(card.querySelectorAll('.stage-ch-issue-jump')).toHaveLength(1)
    await act(async () => page.elementLocator(card.querySelector('.stage-ch-issue-jump')!).click())
    await act(async () => userEvent.keyboard('X'))
    expect(activeTab().content).toBe(BODY.replace(ONE_LINE, 'X'))
  })

  it('预检意见的引用出自前文时说明不在本章；作者改成本章原文后能跳', async () => {
    await openReviewed()
    await jump(ELSEWHERE)
    await expect.element(page.getByText(NOT_HERE)).toBeVisible()
    const card = [...sheet().element().querySelectorAll<HTMLElement>('.stage-ch-issue')].find(issue => issue.textContent!.includes('确定性一致性预检'))!
    await act(async () => page.elementLocator(card).getByRole('button', { name: '编辑', exact: true }).click())
    await act(async () => page.elementLocator(card).getByRole('textbox', { name: '相关原文（可选）' }).fill(PASSED))
    await act(async () => page.elementLocator(card).getByRole('button', { name: '收起', exact: true }).click())
    await act(async () => page.elementLocator(card).getByRole('button', { name: PASSED, exact: true }).click())
    expect(selected()).toBe(PASSED)
  })

  it('引自上一章的意见单独折叠、写明原因，不算条数也不算检查通过', async () => {
    const report = JSON.parse(REPORT) as { items: object[] }
    report.items.push({ category: '措辞', severity: 'pass', description: '“就该”用词生硬。', quote: ELSEWHERE, sourceChapter: 2 })
    await openReviewed({ report: JSON.stringify(report) })
    await expect.element(sheet().getByText('7 / 7')).toBeVisible()
    await expect.element(sheet().getByText('检查通过 1 项')).toBeVisible()
    const folded = sheet().getByText('引自上一章 1 条').element().closest('details')!
    expect(folded.open).toBe(false)
    await act(async () => sheet().getByText('引自上一章 1 条').click())
    await expect.element(sheet().getByText('引用的句子只在上一章，本章正文没有，不计入条数。')).toBeVisible()
    expect(folded.querySelector('.stage-ch-issue')!.textContent).toBe(`措辞“就该”用词生硬。来源：第2章${ELSEWHERE}`)
    expect(folded.querySelector('input')).toBeNull()
    await act(async () => page.elementLocator(folded).getByRole('button', { name: ELSEWHERE, exact: true }).click())
    await expect.element(page.getByText(NOT_HERE)).toBeVisible()
  })

  it.each([
    ['定稿章', { status: 'finalized' }],
    ['恢复的历史报告', { restoredHistory: true }],
  ] as const)('%s：能跳转并标出那一句，正文不变', async (_name, options) => {
    await openReviewed(options)
    await jump(FAR)
    await expectCentered(FAR)
    await expectHighlighted(FAR)
    expect(activeTab().content).toBe(BODY)
  })

  it('正文被修稿合并视图盖住时，引用只显示；稍后再合并后又能点，文字位置不变', async () => {
    await openReviewed({ pendingRevision: true })
    await expect.element(page.getByRole('region', { name: '修稿合并' })).toBeVisible()
    await expect.element(sheet().getByText(FAR, { exact: true })).toBeVisible()
    expect(quote(FAR).elements()).toEqual([])
    const covered = quoteTextInset()
    await act(async () => page.getByRole('button', { name: '稍后再合并' }).click())
    await expect.element(quote(FAR)).toBeVisible()
    expect(quoteTextInset()).toBe(covered)
  })
})
