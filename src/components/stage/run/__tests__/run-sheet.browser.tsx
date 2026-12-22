/* eslint-disable react-refresh/only-export-components */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { page, userEvent } from 'vitest/browser'
import type { StoreApi } from 'zustand'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import { copyLocale } from '../../../../i18n/core'
import type { InterfaceLocale, Locale } from '../../../../i18n/types'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { RecoveryCandidate } from '../../../../shared/recovery-candidate'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore, type StageSheet } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore, type WorkflowRun } from '../../../../stores/workflow-store'
import RunSheet from '../RunSheet'
import { toast } from '../../../ui/Toast'
import { createProjectArchTabId } from '../../../editor/arch-file-refresh-policy'
import type { KnowledgeUse } from '../../../../shared/knowledge-use'
import { globalEventBus } from '../../../../shared/event-bus'
import { failureOf, note, type Failure } from '../../../../shared/failure'
import { catalogNote } from '../../../../i18n/app-errors'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session = { projectId: '灯塔', projectPath: 'C:/novels/lighthouse', leaseId: '本次打开' }
const CHAT_WORDS = /Agent|助手|聊天|对话|assistant|chat/i

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useProjectStore, useWorkflowStore, useStageStore, useLocaleStore, useLayoutStore, useEditorStore].map(store => snapshot(store as StoreApi<unknown>))

let root: Root | undefined
let host: HTMLDivElement | undefined
let candidates: RecoveryCandidate[]
let batches: unknown[]
let listeners: Map<string, (data: unknown) => void>
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

function run(id: string, status: WorkflowRun['status'], extra: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id, projectPath: session.projectPath, projectSession: session, status, title: `第 ${id} 章 · 写稿`, currentStepIndex: 0,
    uiLocale: 'zh-CN', writingLanguage: 'zh-CN', type: 'chapter_creation', createdAt: '2026-10-12T08:10:00.000Z',
    steps: [{ id: `${id}-write`, name: { key: 'chapter.draft' }, description: '', status: status === 'completed' ? 'completed' : 'running', progress: 40, logs: [],
      result: '林岚沿着旧港的石阶往下走。' }],
    ...extra,
  } as WorkflowRun
}

function candidate(): RecoveryCandidate {
  return { candidateId: '候选甲', runId: '旧运行', stepId: '写稿', projectId: session.projectId, chapterNumber: 3, chapterTitle: '雾钟',
    sourceHash: 'h', visibleText: '潮水退去，钟声早了一刻。', contentHash: 'c', failureCode: 'timeout', failureReason: '超时',
    status: 'pending', replacesCandidateId: null, sourceCurrent: true, createdAt: '2026-10-12T07:00:00.000Z', resolvedAt: null } as RecoveryCandidate
}

async function render(sheet: StageSheet = { kind: 'run', tab: 'active' }) {
  await act(async () => useStageStore.setState({ sheet }))
  await act(async () => root!.render(<Sheet />))
}

function Sheet() {
  const sheet = useStageStore(s => s.sheet)
  return sheet?.kind === 'run' ? <RunSheet sheet={sheet} /> : null
}

const button = (name: string | RegExp) => [...host!.querySelectorAll('button')]
  .find(candidate => typeof name === 'string' ? candidate.textContent === name || candidate.getAttribute('aria-label') === name : name.test(candidate.textContent ?? ''))
const click = async (name: string | RegExp) => {
  const target = button(name)
  expect(target, String(name)).toBeTruthy()
  await act(async () => target!.click())
}
const selectedTab = () => host!.querySelector('[role="tab"][aria-selected="true"]')?.textContent

beforeEach(() => {
  candidates = []
  batches = []
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'db:recovery-candidate-list') return candidates
    if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], drafts: [], batches, partial: false }
    if (channel === 'skills:list-user') return []
    if (channel === 'fs:check-exists') return false
    if (channel === 'db:recovery-candidate-resolve') return { success: true }
    if (channel === 'db:get-llm-stats') return { totalCalls: 3, successfulCalls: 2, failedCalls: 1, knownUsageCalls: 3, totalTokens: 21400, totalPromptTokens: 15200, totalCompletionTokens: 6200 }
    if (channel === 'db:get-llm-history') return [{ id: 1, modelName: '夹具模型', purpose: 'chapter-draft', promptTokens: 8420, completionTokens: 1236, totalTokens: 9656,
      durationMs: 41000, success: true, createdAt: '2026-10-12T08:31:00.000Z' }]
    throw new Error(`未配置调用：${channel}`)
  })
  listeners = new Map()
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: (channel: string, callback: (data: unknown) => void) => {
    listeners.set(channel, callback)
    return () => listeners.delete(channel)
  } } })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, name: '灯塔', novelConfig: {} } as unknown as ProjectData })
  setActiveProjectSessionContext(session)
  useWorkflowStore.setState({ activeRuns: [], history: [], waitingRuns: {}, globalLogs: [] })
  useLocaleStore.setState({ locale: 'zh-CN' })
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width: 640px; height: 800px; display: flex'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  vi.restoreAllMocks()
})

it.each<[InterfaceLocale, string]>([['zh-CN', '这次没查成资料，照常继续'], ['en-US', 'Material lookup failed; continuing without it'], ['ja-JP', '資料を検索できませんでしたが、そのまま続けます']])('没查成资料的步骤不用展开就有一句说明：%s', async (locale, expected) => {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
  const unavailable = run('5', 'completed')
  unavailable.steps[0]!.knowledgeUse = { kind: 'unavailable' }
  useWorkflowStore.setState({ history: [unavailable] })
  await render()
  expect(host!.querySelector('.run-step-note[role="status"]')?.textContent).toBe(expected)
  await act(async () => useWorkflowStore.setState({ history: [run('6', 'completed')] }))
  expect(host!.querySelector('.run-step-note')!.textContent).toBe('')
})

it.each(['cancelled', 'failed'] as const)('没查成资料的步骤停下后，不再说照常继续：%s', async status => {
  for (const [locale, expected] of [['zh-CN', '这次没查成资料'], ['en-US', 'Material lookup failed'], ['ja-JP', '資料を検索できませんでした']] as const) {
    useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
    const stopped = run('5', status)
    Object.assign(stopped.steps[0]!, { status, knowledgeUse: { kind: 'unavailable' } })
    useWorkflowStore.setState({ history: [stopped] })
    await render()
    expect(host!.querySelector('.run-step-note')!.textContent).toBe(expected)
  }
})

it('资料说明的位置一直在，只换文字；没有说明时不占高度', async () => {
  const running = run('5', 'completed')
  useWorkflowStore.setState({ history: [running] })
  await render()
  const note = host!.querySelector<HTMLElement>('.run-step-note[role="status"]')!
  const step = note.closest<HTMLElement>('.run-step')!
  const quiet = step.getBoundingClientRect().height
  expect(getComputedStyle(note).display).toBe('block')
  expect(quiet).toBe(step.querySelector('.run-step-row')!.getBoundingClientRect().height)
  await act(async () => useWorkflowStore.setState({ history: [{ ...running, steps: [{ ...running.steps[0]!, knowledgeUse: { kind: 'unavailable' } }, ...running.steps.slice(1)] }] }))
  expect(host!.querySelector('.run-step-note')).toBe(note)
  expect(note.textContent).toBe('这次没查成资料，照常继续')
  expect(step.getBoundingClientRect().height).toBeGreaterThan(quiet)
})

const FERRY_AND_BELL: KnowledgeUse = { kind: 'used', leftOut: 1, staleDocuments: 0, materials: [
  { name: '雾隐渡设定', openings: ['雾隐渡：石碑背面刻着暗号。', '渡口每逢初七不开船。'] }, { name: '雾钟来历', openings: ['雾钟的钟舌是用船钉熔铸的。'] }] }

it.each<[InterfaceLocale, string, string, string]>([
  ['zh-CN', '用了 3 段资料，另 1 段因篇幅不够没用上', '查看用到的创作资料', '用到的创作资料'],
  ['en-US', 'Used 3 passages of planning material; no room for 1 more', 'View the planning material used', 'Planning material used'],
  ['ja-JP', '創作資料を3か所使いました。ほかの1か所は分量の上限で使えませんでした', '使った創作資料を表示', '使った創作資料'],
])('用了几段资料写在步骤下面，点开列出哪几份和每段开头，清单不在状态区里：%s', async (locale, summary, toggleName, listName) => {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
  const written = run('5', 'completed')
  written.steps[0]!.knowledgeUse = FERRY_AND_BELL
  useWorkflowStore.setState({ history: [written] })
  await render()
  const note = host!.querySelector('.run-step-note[role="status"]')!
  expect(note.textContent).toBe(summary)
  const toggle = page.getByRole('button', { name: toggleName, exact: true })
  const list = page.getByRole('list', { name: listName, exact: true })
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(list.elements()).toHaveLength(0)
  await act(async () => { (toggle.element() as HTMLElement).focus(); await userEvent.keyboard('{Enter}') })
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'true')
  expect([...list.element().children].map(item => [...item.children].map(line => line.textContent))).toEqual([
    ['雾隐渡设定', '雾隐渡：石碑背面刻着暗号。', '渡口每逢初七不开船。'], ['雾钟来历', '雾钟的钟舌是用船钉熔铸的。']])
  expect(note.textContent).toBe(summary)
  expect(note.contains(list.element())).toBe(false)
  await act(async () => toggle.click())
  expect(list.elements()).toHaveLength(0)
})

it('没用上创作资料时只有一句说明，没有可点开的清单', async () => {
  const written = run('5', 'completed')
  written.steps[0]!.knowledgeUse = { kind: 'no-match' }
  useWorkflowStore.setState({ history: [written] })
  await render()
  expect(host!.querySelector('.run-step-note')!.textContent).toBe('创作资料里没找到相关内容')
  expect(page.getByRole('button', { name: '查看用到的创作资料' }).elements()).toHaveLength(0)
})

it('资料名很长、段数很多时，清单自己滚动，不撑宽侧页', async () => {
  const written = run('5', 'completed')
  written.steps[0]!.knowledgeUse = { kind: 'used', leftOut: 0, staleDocuments: 0, materials: Array.from({ length: 8 }, (_, index) => (
    { name: `${'很长的资料名'.repeat(12)}${index}`, openings: ['很长的段首'.repeat(16), 'UnbrokenOpening'.repeat(6)] })) }
  useWorkflowStore.setState({ history: [written] })
  await render()
  await act(async () => page.getByRole('button', { name: '查看用到的创作资料' }).click())
  const list = host!.querySelector<HTMLElement>('.run-step-materials')!
  const step = list.closest<HTMLElement>('.run-step')!
  expect(list.scrollWidth).toBe(list.clientWidth)
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
  expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(step.getBoundingClientRect().right)
})

it.each<[InterfaceLocale, string, string, string, string[]]>([
  ['zh-CN', 'AI 重写过这一段，已用重写后的文字', '查看被换掉的文字', '被换掉的文字', ['第 1 段', '第 2 段']],
  ['en-US', 'AI rewrote this passage; the rewritten text was used', 'View the replaced text', 'Replaced text', ['Passage 1', 'Passage 2']],
  ['ja-JP', 'AIがこの部分を書き直したため、書き直した文章を使いました', '置き換えられた文章を表示', '置き換えられた文章', ['1か所目', '2か所目']],
])('换成定稿后步骤下面留一句，点开分段列出被换掉的文字，可以选中：%s', async (locale, summary, toggleName, listName, names) => {
  useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
  const written = run('5', 'completed')
  Object.assign(written.steps[0]!, { knowledgeUse: FERRY_AND_BELL, replacedReplies: ['先写的一遍。\n\n字数不足，重写。', '先压的一遍。'] })
  useWorkflowStore.setState({ history: [written] })
  await render()
  expect([...host!.querySelector('.run-step')!.querySelectorAll('.run-step-note[role="status"]')].at(-1)!.textContent).toBe(summary)
  const toggle = page.getByRole('button', { name: toggleName, exact: true }), list = page.getByRole('list', { name: listName, exact: true })
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(list.elements()).toHaveLength(0)
  await act(async () => { (toggle.element() as HTMLElement).focus(); await userEvent.keyboard('{Enter}') })
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'true')
  expect([...list.element().children].map(item => [...item.children].map(line => line.textContent))).toEqual([
    [names[0], '先写的一遍。\n\n字数不足，重写。'], [names[1], '先压的一遍。']])
  getSelection()!.selectAllChildren(list.element())
  expect(getSelection()!.toString()).toContain('先写的一遍。\n\n字数不足，重写。')
  await act(async () => toggle.click())
  expect(list.elements()).toHaveLength(0)
})

it('只换了一段时不编号；文字很长时在框里滚动，不撑破侧页', async () => {
  const written = run('5', 'completed')
  written.steps[0]!.replacedReplies = [`${'她沿着走廊往里走，水没过鞋面。'.repeat(120)}\n\n${'UnbrokenPlanning'.repeat(60)}`]
  useWorkflowStore.setState({ history: [written] })
  await render()
  await act(async () => page.getByRole('button', { name: '查看被换掉的文字' }).click())
  const list = host!.querySelector<HTMLElement>('.run-step-materials')!, step = list.closest<HTMLElement>('.run-step')!
  expect(list.children[0]!.children).toHaveLength(1)
  expect(list.scrollWidth).toBe(list.clientWidth)
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
  expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(step.getBoundingClientRect().right)
})

it('没换过时，步骤和现在一样高，也没有多出来的按钮', async () => {
  const written = run('5', 'completed')
  written.steps[0]!.replacedReplies = []
  useWorkflowStore.setState({ history: [written] })
  await render()
  const step = host!.querySelector<HTMLElement>('.run-step')!
  expect(step.getBoundingClientRect().height).toBe(step.querySelector('.run-step-row')!.getBoundingClientRect().height)
  expect(page.getByRole('button', { name: '查看被换掉的文字' }).elements()).toHaveLength(0)
})

describe('运行侧页', () => {
  it.each([
    ['en-US', 'en-US', 'Continue plot outline'],
    ['ja-JP', 'en-US', 'プロットアウトラインの生成を続ける'],
    ['ja-JP', 'zh-CN', '继续生成情节大纲'],
  ] as const)('%s 界面、%s 运行的续写按钮与中断说明中的动作一致', async (interfaceLocale, runLocale, name) => {
    useLocaleStore.setState({ interfaceLocale, locale: 'en-US' })
    const outline = run('outline', 'failed', {
      type: 'architecture_generation', uiLocale: runLocale,
      failure: { recovery: 'resume-plot-outline', note: note('点「继续生成情节大纲」接着写第 1–3 章。', 'Click “Continue plot outline” to finish chapters 1-3; if the batch is too large, first choose a smaller per-batch range in “Generate story architecture”.', '「プロットアウトラインの生成を続ける」を押して、第1章から第3章までの続きを書いてください。') },
    })
    useWorkflowStore.setState({ history: [outline] })
    await render({ kind: 'run', tab: 'history', runId: outline.id })
    const reason = host!.querySelector('.pi-notice-text p')!.textContent!
    expect(reason).toContain(runLocale === 'en-US' && interfaceLocale === 'en-US' ? `“${name}”` : `「${name}」`)
    expect(page.getByRole('button', { name, exact: true }).elements()).toHaveLength(1)
  })

  it('日文界面里续写没开始，提示也用日文', async () => {
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    const shown = vi.spyOn(toast, 'error').mockImplementation(() => {})
    const outline = run('outline', 'failed', {
      type: 'architecture_generation', uiLocale: 'en-US',
      failure: { recovery: 'resume-plot-outline', note: note('点「继续生成情节大纲」。', 'Click “Continue plot outline”.', '「プロットアウトラインの生成を続ける」を押してください。') },
    })
    useWorkflowStore.setState({ history: [outline], startWorkflow: async () => { throw new Error('') } })
    await render({ kind: 'run', tab: 'history', runId: outline.id })
    await act(async () => button('プロットアウトラインの生成を続ける')!.click())
    await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce())
    expect(shown.mock.calls[0][0]).toMatch(/[ぁ-ん]/u)
    expect(shown.mock.calls[0][0]).not.toContain('Failed to start')
  })

  it('三个分页：进行中看运行，历史列出结束的运行并展开看步骤，诊断是宽版', async () => {
    useWorkflowStore.setState({ activeRuns: [run('4', 'running')], history: [run('3', 'completed', { completedAt: '2026-10-12T08:00:00.000Z' })] })
    await render()
    expect(selectedTab()).toBe('进行中')
    expect(host!.querySelector('article')?.textContent).toContain('第 4 章 · 写稿')
    expect(host!.querySelector('.run-output')?.textContent).toContain('林岚沿着旧港的石阶往下走。')

    await click('历史')
    expect(selectedTab()).toBe('历史')
    const row = button(/第 3 章 · 写稿/)!
    expect(row.getAttribute('aria-expanded')).toBe('false')
    await act(async () => row.click())
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(host!.querySelector('[aria-label="步骤"]')?.textContent).toContain('写稿')

    await click('诊断')
    expect(selectedTab()).toBe('诊断')
    expect(host!.querySelector('aside')!.classList.contains('pi-sheet--wide')).toBe(true)
    expect(host!.textContent).toContain('AI 调用记录')
    await vi.waitFor(() => expect(host!.querySelector('table')?.textContent).toContain('夹具模型'))
    expect(host!.querySelector('[aria-label="调用统计"]')?.textContent).toContain('1.5万')
    expect(button('复制安全诊断')).toBeTruthy()
    expect(host!.textContent).not.toMatch(/token/i)
  })

  it('定稿后角色没更新：历史和展开后都不写成完成，说明原因，「去重试」收起侧页并去到这一章', async () => {
    const finalized = run('4', 'completed', { title: '第 4 章 · 定稿', finalizeOutcome: { chapterNumber: 4, steps: {
      kb_import: { storedLabel: '导入知识库', ok: true },
      character_cards: { storedLabel: '角色状态更新', ok: false, error: 'FINALIZATION_GENERATION_CONTENT_FILTERED' } } } })
    useWorkflowStore.setState({ history: [finalized] })
    await render()
    expect(host!.querySelector('.run-card-meta')!.textContent).toMatch(/角色没更新$/u)
    expect(host!.textContent).not.toContain('已完成')
    const notice = host!.querySelector('.pi-notice')!
    expect(notice.getAttribute('data-tone')).toBe('warn')
    expect(notice.querySelector('.pi-notice-title')!.textContent).toBe('第 4 章已定稿，角色没更新')
    expect(notice.textContent).toContain('内容被模型服务拦截。请给「定稿后处理」换模型再重试。')
    expect(host!.querySelectorAll('.run-step-icon[data-tone="ok"]')).toHaveLength(0)

    await click('历史')
    const row = button(/第 4 章 · 定稿/)!
    expect(row.textContent).toContain('角色没更新')
    expect(row.textContent).not.toContain('1/1')
    expect(row.querySelector('.run-step-icon')!.getAttribute('data-tone')).toBe('warn')
    await act(async () => row.click())
    await click('去重试')
    expect(useStageStore.getState().sheet).toBeNull()
    expect(useStageStore.getState().postProcessRequest).toMatchObject({ chapterNumber: 4 })
  })

  it('定稿后没完成的步骤重试没用时，按钮写「去查看」；英文、日文界面用对应语言', async () => {
    const finalized = run('4', 'completed', { title: '第 4 章 · 定稿', finalizeOutcome: { chapterNumber: 4, steps: {
      chapter_notes: { storedLabel: '章节剧情要点', ok: false, error: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' } } } })
    useWorkflowStore.setState({ history: [finalized] })
    await render()
    expect(host!.querySelector('.pi-notice-title')!.textContent).toBe('第 4 章已定稿，有一步没完成')
    expect(button('去查看')).toBeTruthy()
    expect(button('去重试')).toBeFalsy()
    await act(async () => useLocaleStore.setState({ locale: 'en-US', interfaceLocale: 'en-US' }))
    expect(host!.querySelector('.pi-notice-title')!.textContent).toBe("Chapter 4 finalized, but 1 step didn't finish")
    await act(async () => useLocaleStore.setState({ locale: copyLocale('ja-JP'), interfaceLocale: 'ja-JP' }))
    expect(host!.querySelector('.pi-notice-title')!.textContent).toBe('第4章は定稿済みですが、1ステップが完了していません')
  })

  it('大纲保存被来源检查拒绝：失败卡说明原因并只给「打开架构页」，不露错误码', async () => {
    const reason = '设定或模型改过，没保存。写好的在恢复稿，请从第 6 章重来。'
    const failure: Failure = { code: 'GENERATION_SOURCE_CHANGED', note: note(reason, 'The source changed before saving.', '保存前に元のデータが変更されました。'), recovery: 'restart-plot-outline' }
    useWorkflowStore.setState({ activeRuns: [run('大纲', 'failed', { type: 'architecture_generation', title: '生成故事架构', failure,
      steps: [{ id: 'synopsis', name: { key: 'architecture.synopsis' }, status: 'failed', progress: 0, logs: [], failure }] })] })
    await render()
    const card = host!.querySelector('article')!
    expect(button('打开架构页')).toBeTruthy()
    expect(button('继续生成情节大纲')).toBeUndefined()
    expect(card.textContent).not.toMatch(/错误码|GENERATION_SOURCE_CHANGED/)
  })

  it.each<[Locale]>([['zh-CN'], ['en-US']])('步骤失败带着主进程的通用码：展开后按运行的语言显示说明，不露码（界面 %s）', async locale => {
    const failure = failureOf("Error invoking remote method 'kb:backfill-vectors': Error: IPC_HANDLER_FAILED")
    useWorkflowStore.setState({ activeRuns: [run('检索', 'failed', { title: '重建检索', failure,
      steps: [{ id: 'backfill', name: { key: 'chapter.draft' }, status: 'failed', progress: 0, logs: [], failure }] })] })
    useLocaleStore.setState({ locale })
    await render()
    const row = host!.querySelector<HTMLButtonElement>('.run-step-row')!
    if (row.getAttribute('aria-expanded') !== 'true') await act(async () => row.click())
    expect(host!.querySelector('.run-step-error')?.textContent).toBe('没有完成，出了意外问题。请再试，还不行请反馈给我们。')
    expect(host!.querySelector('article')!.textContent).not.toContain('IPC_HANDLER_FAILED')
  })

  it('写正文时代理连不上：失败带 NETWORK_ERROR 码，步骤报错和失败提示都保留代理说明', async () => {
    const failure: Failure = { code: 'NETWORK_ERROR', note: catalogNote('error.proxyUnreachable') }
    const error = '连不上代理，请打开代理软件，或到「设置 → 网络代理」关掉。'
    useWorkflowStore.setState({ activeRuns: [run('5', 'failed', { failure,
      steps: [{ id: '5-write', name: { key: 'chapter.draft' }, status: 'failed', progress: 0, logs: [], failure }] })] })
    await render()
    const row = host!.querySelector<HTMLButtonElement>('.run-step-row')!
    if (row.getAttribute('aria-expanded') !== 'true') await act(async () => row.click())
    expect(host!.querySelector('.run-step-error')?.textContent).toBe(error)
    expect(host!.querySelector('article .pi-notice')?.textContent).toContain(error)
  })

  it('要看的运行已结束时直接在历史里展开它', async () => {
    useWorkflowStore.setState({ history: [run('3', 'completed'), run('2', 'completed')] })
    await render({ kind: 'run', tab: 'active', runId: '3' })
    expect(selectedTab()).toBe('历史')
    expect(button(/第 3 章 · 写稿/)!.getAttribute('aria-expanded')).toBe('true')
    expect(button(/第 2 章 · 写稿/)!.getAttribute('aria-expanded')).toBe('false')
  })

  it('取消调用工作流的取消；正在取消时不再给取消按钮', async () => {
    const cancelWorkflow = vi.fn()
    useWorkflowStore.setState({ activeRuns: [run('4', 'running')], cancelWorkflow })
    await render()
    await click('取消「第 4 章 · 写稿」')
    expect(cancelWorkflow).toHaveBeenCalledWith('4')
    await act(async () => useWorkflowStore.setState({ activeRuns: [run('4', 'cancelling')] }))
    expect(button('取消「第 4 章 · 写稿」')).toBeUndefined()
    expect(host!.textContent).toContain('正在取消，等当前操作退出')
  })

  it.each([
    ['zh-CN', '已取消', /失败|未完成/],
    ['en-US', 'Cancelled', /Failed|did not finish|not complete/i],
  ] as const)('作者取消的运行标为已取消，不显示成失败（%s）', async (locale, label, failure) => {
    useLocaleStore.setState({ locale })
    const cancelled = run('4', 'cancelled', {
      type: 'batch_generate', title: '批量草稿待审 · 第 3 至 4 章', uiLocale: locale, failure: { note: note('工作流已取消', 'Workflow was cancelled.', 'ワークフローをキャンセルしました。') },
      completedAt: '2026-10-12T08:20:00.000Z',
      steps: [
        { id: 'c3', name: { key: 'batch.review-draft', params: { chapter: 3 } }, status: 'completed', logs: [], startedAt: '2026-10-12T08:10:00.000Z', completedAt: '2026-10-12T08:15:00.000Z' },
        { id: 'c4', name: { key: 'batch.review-draft', params: { chapter: 4 } }, status: 'pending', logs: [] },
      ],
    })
    useWorkflowStore.setState({ history: [cancelled] })
    await render()
    const card = host!.querySelector('article')!
    expect(card.querySelector('.run-card-meta')?.textContent).toContain(label)
    expect(card.textContent).not.toMatch(failure)

    await click(locale === 'en-US' ? 'History' : '历史')
    const row = button(/批量草稿待审/)!
    expect(row.textContent).toContain(label)
    expect(row.textContent).not.toMatch(failure)
    expect(row.querySelector('[data-tone="danger"]')).toBeNull()
  })

  it.each([
    ['zh-CN', '历史', '已取消', /失败|未完成/],
    ['en-US', 'History', 'Cancelled', /Failed|did not finish|not complete/i],
  ] as const)('取消时正在写的那一章：步骤行标已取消，展开历史也不出现红叉和失败（%s）', async (locale, historyTab, label, failure) => {
    useLocaleStore.setState({ locale })
    const cancelled = run('4', 'cancelled', {
      type: 'batch_generate', title: '批量草稿待审 · 第 3 至 4 章', uiLocale: locale, currentStepIndex: 1,
      failure: { note: note('工作流已取消', 'Workflow was cancelled.', 'ワークフローをキャンセルしました。') }, completedAt: '2026-10-12T08:20:00.000Z',
      steps: [
        { id: 'c3', name: { key: 'batch.review-draft', params: { chapter: 3 } }, status: 'completed', logs: [], startedAt: '2026-10-12T08:10:00.000Z', completedAt: '2026-10-12T08:15:00.000Z' },
        { id: 'c4', name: { key: 'batch.review-draft', params: { chapter: 4 } }, status: 'cancelled', logs: [], startedAt: '2026-10-12T08:15:00.000Z',
          completedAt: '2026-10-12T08:20:00.000Z', result: '林岚沿着旧港的石阶往下走。' },
      ],
    })
    const chapter4Row = () => [...host!.querySelectorAll('li.run-step')].find(step => step.textContent?.includes(locale === 'en-US' ? 'Chapter 4' : '第 4 章'))!
    const expectCancelledRow = () => {
      expect(chapter4Row().textContent).toContain(label)
      expect(chapter4Row().textContent).not.toMatch(failure)
      expect(chapter4Row().querySelector('[data-tone="danger"]')).toBeNull()
    }
    useWorkflowStore.setState({ history: [cancelled] })
    await render()
    expectCancelledRow()

    await click(historyTab)
    await click(/批量草稿待审/)
    expectCancelledRow()
    expect(host!.textContent).not.toMatch(failure)
  })

  it('批量创作：运行中可暂停，请求暂停后说明本章写完后暂停，暂停后可继续', async () => {
    const pauseWorkflow = vi.fn()
    const resumeWorkflow = vi.fn()
    const batch = (status: WorkflowRun['status'], pauseRequested = false) => run('5', status, { type: 'batch_generate', title: '批量草稿待审 · 第 5 至 6 章', pauseRequested })
    useWorkflowStore.setState({ activeRuns: [batch('running')], pauseWorkflow, resumeWorkflow })
    await render()
    await click('暂停批量创作')
    expect(pauseWorkflow).toHaveBeenCalledWith('5')
    await act(async () => useWorkflowStore.setState({ activeRuns: [batch('running', true)] }))
    expect(button('暂停批量创作')).toBeUndefined()
    expect(host!.textContent).toContain('本章写完后暂停')
    await act(async () => useWorkflowStore.setState({ activeRuns: [batch('paused')] }))
    await click('继续批量创作')
    expect(resumeWorkflow).toHaveBeenCalledWith('5')
  })

  it('批量暂停时这一批只在进行中的运行卡片里出现，运行结束后才列为可恢复', async () => {
    batches = [{ batchId: '批次', range: { startChapter: 3, endChapter: 5 }, completedChapters: [{ chapterNumber: 3 }], nextChapterNumber: 4,
      sourceCurrent: true, rootHandle: { projectId: session.projectId, epoch: session.leaseId, rootActionId: '根', runId: '批量' } }]
    const paused = run('5', 'paused', { type: 'batch_generate', resourceKeys: ['chapter:3', 'chapter:4', 'chapter:5'] })
    useWorkflowStore.setState({ activeRuns: [paused] })
    await render()
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'generation:list-recovery')).toBe(true))
    await act(async () => {})
    expect(button('继续批量创作')).toBeTruthy()
    expect(button('继续此批次')).toBeUndefined()
    expect(host!.querySelectorAll('article')).toHaveLength(1)

    await act(async () => useWorkflowStore.setState({ activeRuns: [], history: [{ ...paused, status: 'failed' }] }))
    await vi.waitFor(() => expect(button('继续此批次')).toBeTruthy())
    expect(host!.textContent).toContain('批量正文：已保存 1 章，下一章 4')
  })

  describe('批次停在末章的角色状态（#1356）', () => {
    const stoppedAtLast = (error = 'FINALIZATION_GENERATION_CONTENT_FILTERED', ok = false) => ({ chapterNumber: 4, steps: {
      chapter_notes: { storedLabel: '章节剧情要点', ok: true }, character_cards: { storedLabel: '角色状态更新', ok, ...(ok ? {} : { error }) } } })
    const batchRun = (patch: Partial<WorkflowRun> = {}) => run('4', 'failed', { type: 'batch_generate', title: '批量自动定稿 · 第 3 至 4 章', finalizeOutcome: stoppedAtLast(), ...patch })
    const notices = () => [...host!.querySelectorAll('.pi-notice')].map(node => node.getAttribute('data-tone'))

    it.each<[InterfaceLocale, string]>([['zh-CN', '去重试'], ['en-US', 'Go to retry'], ['ja-JP', '再試行へ']])('失败卡给出去处，点了打开那一章的后处理：%s', async (locale, name) => {
      useLocaleStore.setState({ interfaceLocale: locale, locale: copyLocale(locale) })
      useWorkflowStore.setState({ history: [batchRun({ uiLocale: copyLocale(locale) })] })
      await render()
      expect(notices()).toEqual(['danger'])
      expect(host!.querySelectorAll('.run-step-icon[data-tone="warn"]')).toHaveLength(0)
      await click(name)
      expect(useStageStore.getState().sheet).toBeNull()
      expect(useStageStore.getState().postProcessRequest).toMatchObject({ chapterNumber: 4 })
    })

    it('重试没用的写「去查看」；没有要补的、不是批次的失败都不给', async () => {
      useWorkflowStore.setState({ history: [batchRun({ finalizeOutcome: stoppedAtLast('GENERATION_CONTEXT_LENGTH_EXCEEDED') })] })
      await render()
      expect(button('去查看')).toBeTruthy()
      for (const other of [batchRun({ finalizeOutcome: undefined }), batchRun({ finalizeOutcome: stoppedAtLast('', true) }), batchRun({ type: 'chapter_creation' })]) {
        await act(async () => useWorkflowStore.setState({ history: [other] }))
        expect(host!.querySelectorAll('.pi-notice button')).toHaveLength(0)
      }
    })

    it('作者在那一章补好之后，旧的失败卡不再给「去重试」', async () => {
      useWorkflowStore.setState({ history: [batchRun()] })
      await render()
      expect(button('去重试')).toBeTruthy()
      await act(async () => { await useWorkflowStore.getState().startWorkflow({ type: 'post_process', projectPath: session.projectPath, projectSession: session, title: '第 4 章 · 修复后处理', onComplete: { mode: 'silent' },
        steps: [{ name: { key: 'chapter.rebuild-post-process' }, executor: async (_step, context) => { context.data.finalizePostProcess = stoppedAtLast('', true) } }] }) })
      await click('历史')
      await act(async () => button(/批量自动定稿/)!.click())
      expect(host!.querySelector('.pi-notice[data-tone="danger"]')).toBeTruthy()
      expect(button('去重试')).toBeFalsy()
    })

    it('失败的章不提没有创作资料，写完的章照旧说', async () => {
      const failed = batchRun()
      const step = { ...failed.steps[0]!, knowledgeUse: { kind: 'no-material' } as KnowledgeUse }
      useWorkflowStore.setState({ history: [{ ...failed, steps: [{ ...step, id: 'a', status: 'completed' }, { ...step, id: 'b', status: 'failed' }] }] })
      await render()
      expect([...host!.querySelectorAll('.run-step')].map(node => node.textContent!.includes('还没有创作资料'))).toEqual([true, false])
    })
  })

  describe('批次停下后换模型（#1356）', () => {
    const CHANGE_FIRST = '内容被模型服务拦截。请给「定稿后处理」换模型再继续。'
    const stopped = (cause: string) => [{ batchId: '批次', modelId: '甲', models: { drafting: '甲', finalization: '甲' }, mode: 'auto_finalize', targetUnits: 900,
      range: { startChapter: 3, endChapter: 5 }, completedChapters: [{ chapterNumber: 3 }], nextChapterNumber: 3, sourceCurrent: true,
      stalled: { stage: 'finalization', chapterNumber: 3, modelId: '甲', cause },
      rootHandle: { projectId: session.projectId, epoch: '旧会话', rootActionId: '根', runId: '批量' } }]
    const assign = (finalization: string) => useLLMStore.setState({ stageModelIds: { finalization } })
    const labels = () => [...host!.querySelectorAll('.run-recovery .run-card-buttons button')].map(node => node.textContent)
    const switches = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:switch-batch-model').map(call => call[1])
    const startWorkflow = vi.fn(async () => '')
    const before = useLLMStore.getState()
    beforeEach(() => {
      startWorkflow.mockClear()
      useWorkflowStore.setState({ startWorkflow })
      useLLMStore.setState({ defaultModelId: '甲', stageModelIds: {}, models: ['甲', '乙', '丙'].map(id => ({ id, name: `模型${id}`, purposes: ['generation'] })) as never })
      const fallback = invoke.getMockImplementation()!
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel === 'generation:switch-batch-model') return undefined
        if (channel === 'generation:read-batch') return batches[0]
        return fallback(channel, ...args)
      })
    })
    afterEach(() => useLLMStore.setState(before, true))

    it('被拦后设置没变：点继续不发请求，提示先换模型；换了之后按钮写明新模型', async () => {
      batches = stopped('content-blocked')
      await render()
      await vi.waitFor(() => expect(labels()).toEqual(['继续此批次']))
      await click('继续此批次')
      await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe(CHANGE_FIRST))
      expect(startWorkflow).not.toHaveBeenCalled()

      await act(async () => assign('乙'))
      expect(labels()).toEqual(['改用「模型乙」继续'])
      expect(host!.querySelector('[role="alert"]')).toBeNull()
      expect(switches()).toEqual([])
      await click('改用「模型乙」继续')
      await act(async () => assign('丙'))
      await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
      expect(switches()).toEqual([{ batchId: '批次', stage: 'finalization', modelId: '乙' }])
    })

    it('停在写稿被拦：提示给「写稿」换模型；换了之后按钮写明新模型，点下去换的是写稿', async () => {
      const [batch] = stopped('content-blocked')
      batches = [{ ...batch, completedChapters: [], stalled: { ...batch!.stalled, stage: 'drafting' } }]
      assign('乙')
      await render()
      await vi.waitFor(() => expect(labels()).toEqual(['继续此批次']))
      await click('继续此批次')
      await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('内容被模型服务拦截。请给「写稿」换模型再继续。'))
      await act(async () => useLLMStore.setState({ stageModelIds: { drafting: '乙' } }))
      expect(labels()).toEqual(['改用「模型乙」继续'])
      await click('改用「模型乙」继续')
      await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
      expect(switches()).toEqual([{ batchId: '批次', stage: 'drafting', modelId: '乙' }])
    })

    it.each(['finalization', 'drafting'] as const)('设置里选的模型已经删掉：不给写着空名字的按钮（%s）', async stage => {
      const [batch] = stopped('provider-failed')
      batches = [{ ...batch, stalled: { ...batch!.stalled, stage } }]
      useLLMStore.setState({ stageModelIds: { [stage]: '删掉的模型' } })
      await render()
      await vi.waitFor(() => expect(labels()).toEqual(['继续此批次']))
    })

    it.each(['provider-failed', 'other'])('%s：两个按钮并排，点「继续此批次」不换模型', async cause => {
      batches = stopped(cause)
      assign('乙')
      await render()
      await vi.waitFor(() => expect(labels()).toEqual(['继续此批次', '改用「模型乙」继续']))
      await click('继续此批次')
      await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
      expect(switches()).toEqual([])
    })

    it('模型没了又没有别的可用：提示去设置里添加', async () => {
      batches = stopped('model-missing')
      useLLMStore.setState({ models: [], defaultModelId: null })
      await render()
      await vi.waitFor(() => expect(labels()).toEqual(['继续此批次']))
      await click('继续此批次')
      await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toContain('设置 → AI 模型'))
      expect(startWorkflow).not.toHaveBeenCalled()
    })

    it('模型名很长时按钮换行，不超出卡片', async () => {
      batches = stopped('content-blocked')
      useLLMStore.setState({ models: [{ id: '乙', name: 'DeepSeek-V4.1-Flash-Preview-Long-Context-Edition-For-Finalization-Only', purposes: ['generation'] }] as never, stageModelIds: { finalization: '乙' } })
      host!.style.width = '360px'
      await render()
      await vi.waitFor(() => expect(labels()).toHaveLength(1))
      const switchButton = host!.querySelector<HTMLElement>('.run-recovery .run-card-buttons button')!
      expect(switchButton.getBoundingClientRect().right).toBeLessThanOrEqual(switchButton.parentElement!.getBoundingClientRect().right)
      expect(switchButton.scrollWidth).toBeLessThanOrEqual(switchButton.clientWidth)
    })

    it.each([['en-US', 'Continue with 模型乙'], ['ja-JP', '「模型乙」で続行']] as const)('按钮文字（%s）', async (interfaceLocale, label) => {
      useLocaleStore.setState({ interfaceLocale, locale: copyLocale(interfaceLocale) })
      batches = stopped('content-blocked')
      assign('乙')
      await render()
      await vi.waitFor(() => expect(labels()).toEqual([label]))
    })
  })

  it('等你确认：显示下一步，确认后工作流继续到完成', async () => {
    const second = vi.fn(async () => '已写入')
    const pending = useWorkflowStore.getState().startWorkflow({ type: 'post_process', title: '提取角色', projectPath: session.projectPath, projectSession: session, steps: [
      { name: { key: 'planning.generate-character-candidates' }, executor: async () => '候选' },
      { name: { key: 'planning.confirm-character-cards' }, requiresConfirmation: true, executor: second },
    ] })
    await render()
    await vi.waitFor(() => expect(button('确认继续')).toBeTruthy())
    expect(host!.querySelector('article')?.textContent).toContain('等你确认')
    expect(host!.textContent).toContain('下一步：确认并导入角色卡')
    expect(second).not.toHaveBeenCalled()
    await click('确认继续')
    await act(async () => { await pending })
    expect(second).toHaveBeenCalledOnce()
    expect(useWorkflowStore.getState().history[0]?.status).toBe('completed')
  })

  it('两次运行都等你确认时，侧页只有排在最前的那张卡给主按钮，它确认后主按钮交给下一张', async () => {
    const start = (title: string) => useWorkflowStore.getState().startWorkflow({ type: 'post_process', title, projectPath: session.projectPath, projectSession: session, steps: [
      { name: { key: 'chapter.draft' }, executor: async () => '候选' },
      { name: { key: 'chapter.draft' }, requiresConfirmation: true, executor: async () => '已写入' },
    ] })
    const first = start('提取角色甲')
    const second = start('提取角色乙')
    await render()
    await vi.waitFor(() => expect(host!.querySelectorAll('.run-confirm-button')).toHaveLength(2))
    const primaries = () => [...host!.querySelectorAll('.pi-btn--primary')].map(node => node.closest('article')?.querySelector('h3')?.textContent)
    expect(primaries()).toEqual(['提取角色甲'])
    await act(async () => (host!.querySelector('.pi-btn--primary') as HTMLButtonElement).click())
    await act(async () => { await first })
    await vi.waitFor(() => expect(primaries()).toEqual(['提取角色乙']))
    await act(async () => (host!.querySelector('.pi-btn--primary') as HTMLButtonElement).click())
    await act(async () => { await second })
  })

  it('恢复候选：复制；放弃要就地确认，保留不动磁盘，确认后候选消失', async () => {
    candidates = [candidate()]
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    await click('复制')
    expect(writeText).toHaveBeenCalledWith('潮水退去，钟声早了一刻。')

    await click('放弃…')
    const confirm = host!.querySelector('[role="group"]')!
    expect(confirm.textContent).toContain('放弃后这 10 字无法找回。')
    expect(document.activeElement?.textContent).toBe('保留')
    await click('保留')
    expect(host!.querySelector('[role="group"]')).toBeNull()
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:recovery-candidate-resolve')).toBe(false)

    const discarded = vi.fn()
    onTestFinished(globalEventBus.on('CHAPTER_RECOVERY_DISCARDED', discarded))
    await click('放弃…')
    await click('放弃')
    await vi.waitFor(() => expect(host!.textContent).not.toContain('恢复候选 · 第3章 雾钟'))
    expect(discarded).toHaveBeenCalledExactlyOnceWith({ projectSession: session })
    expect(invoke.mock.calls.find(([channel]) => channel === 'db:recovery-candidate-resolve')).toEqual(
      expect.arrayContaining(['db:recovery-candidate-resolve', '候选甲', 'discarded']))
  })

  it('恢复运行进行中：复制尾段仍可用且不清掉部分任务读取失败的提醒，恢复按钮不被锁住', async () => {
    const draft = { projectId: session.projectId, epoch: '旧会话', rootActionId: '单章根', runId: '单章' }
    batches = [{ batchId: '批次', range: { startChapter: 3, endChapter: 5 }, completedChapters: [{ chapterNumber: 3 }], nextChapterNumber: 4,
      sourceCurrent: true, rootHandle: { projectId: session.projectId, epoch: '旧会话', rootActionId: '批量根', runId: '批量' } }]
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], batches, partial: true, drafts: [{
        view: { handle: draft, status: 'failed', artifacts: [], unsavedTails: [{ attemptId: '尾请求', artifactId: '尾片', durableRevision: 0, text: '尚未保存的潮声', failureCode: 'STORAGE_FAILED' }] },
        recovery: { draftSave: { kind: 'absent' }, handle: draft, operation: 'chapter-draft', chapterNumber: 1, modelId: '原模型', authorInputs: [], attemptedPurposes: ['chapter-draft'] },
      }] }
      if (channel === 'generation:read-batch') return { batchId: '批次', nextChapterNumber: 4, modelId: '原模型', models: { drafting: '原模型', finalization: '原模型' }, mode: 'review', targetUnits: 900, range: { startChapter: 3, endChapter: 5 } }
      return fallback(channel, ...args)
    })
    const startWorkflow = vi.fn(() => new Promise<string>(() => {}))
    useWorkflowStore.setState({ startWorkflow })
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await render()
    await vi.waitFor(() => expect(button('继续此批次')).toBeTruthy())
    await vi.waitFor(() => expect(host!.textContent).toContain('部分任务暂时无法读取'))

    await click('复制')
    expect(writeText).toHaveBeenCalledWith('尚未保存的潮声')
    await act(async () => {})
    expect(host!.textContent).toContain('部分任务暂时无法读取')

    await click('继续此批次')
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    await click('复制')
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(button('继续此批次')?.disabled).toBe(false)
  })

  it('继续选区运行遇上下文超长：说明一直留到下一次操作，不被之后的刷新清掉', async () => {
    const editor = { projectId: session.projectId, epoch: '旧会话', rootActionId: '选区根', runId: '选区' }
    const recovery = { view: { handle: editor, status: 'running', artifacts: [], candidates: [], ledger: { physicalRequests: 0 } }, modelId: '原模型', sourceStatus: 'current',
      context: { action: 'refine', kind: 'author-draft', documentText: '原文', documentHash: 'a'.repeat(64), from: 0, to: 2, selectedText: '原文' } }
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: [], editors: [recovery], reviews: [], batches: [], drafts: [], partial: false }
      if (channel === 'editor-inline:execute') return { run: recovery.view, outcome: { status: 'incomplete', content: '', finishReason: 'error',
        receipt: { finishReason: 'error', failureCode: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' } } }
      return fallback(channel, ...args)
    })
    await render()
    const continueButton = await vi.waitFor(() => { const found = button('继续原选区任务'); expect(found).toBeTruthy(); return found! })
    await act(async () => continueButton.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('内容太长'))
    const lists = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery').length
    const before = lists()
    await act(async () => useWorkflowStore.setState({ history: [run('9', 'completed', { completedAt: '2026-10-12T09:00:00.000Z' })] }))
    await vi.waitFor(() => expect(lists()).toBeGreaterThan(before))
    await act(async () => {})
    expect(host!.textContent).toContain('内容太长')
  })

  it('继续选区运行遇 ROOT_BUDGET_EXHAUSTED：显示额度停止说明而不静默清空错误', async () => {
    const editor = { projectId: session.projectId, epoch: '旧会话', rootActionId: '选区预算根', runId: '选区预算' }
    const recovery = { view: { handle: editor, status: 'running', artifacts: [], candidates: [], ledger: { physicalRequests: 0 } }, modelId: '原模型', sourceStatus: 'current',
      context: { action: 'refine', kind: 'author-draft', documentText: '原文', documentHash: 'a'.repeat(64), from: 0, to: 2, selectedText: '原文' } }
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: [], editors: [recovery], reviews: [], batches: [], drafts: [], partial: false }
      if (channel === 'editor-inline:execute') return { run: recovery.view, outcome: { status: 'incomplete', content: '', finishReason: 'error',
        receipt: { finishReason: 'error', failureCode: 'ROOT_BUDGET_EXHAUSTED' } } }
      return fallback(channel, ...args)
    })
    await render()
    const continueButton = await vi.waitFor(() => { const found = button('继续原选区任务'); expect(found).toBeTruthy(); return found! })
    expect(continueButton.disabled).toBe(false)
    await act(async () => continueButton.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('这项生成已停止或用完额度'))
  })

  it('审稿候选：卡片显示审稿结论与要点而不是原始 JSON，复制拿到原文', async () => {
    const reviewRun = { projectId: session.projectId, epoch: '旧会话', rootActionId: '审稿根', runId: '审稿' }
    const report = JSON.stringify({ summary: '时间线需要核对。', items: [
      { category: '连续性', severity: 'warning', description: '核对钟声提前一刻与潮位的关系。', quote: '昨夜的钟声比往常早了一刻' },
    ], goalReviews: [] })
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: [], editors: [], drafts: [], batches: [], partial: false, reviews: [{
        view: { handle: reviewRun, status: 'completed', artifacts: [{ ...reviewRun, artifactId: '报告', attemptId: '报告-请求', text: report, status: 'completed' }] },
        recovery: { handle: reviewRun, modelId: '原模型', sourceStatus: 'current', canResume: true,
          saved: { success: true, kind: 'review', id: 1 }, attemptedPurposes: ['review-chapter'], context: { operation: 'review-chapter', source: { chapterNumber: 3 } } },
      }] }
      return fallback(channel, ...args)
    })
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await render()
    const card = await vi.waitFor(() => {
      const found = [...host!.querySelectorAll('article')].find(article => article.textContent?.includes('第3章审稿候选'))
      expect(found).toBeTruthy()
      return found!
    })
    expect(card.textContent).toContain('时间线需要核对。')
    expect(card.textContent).toContain('核对钟声提前一刻与潮位的关系。')
    expect(card.textContent).not.toContain('"summary"')
    expect(card.textContent).toMatch(/^已保存第3章审稿候选/)
    expect(card.textContent).not.toContain('可恢复')

    await click('复制')
    expect(writeText).toHaveBeenCalledWith(report)
  })

  it('打开侧页只向主进程要一次可恢复列表；工作流写作中的尝试快照不触发重读，运行结束才重读', async () => {
    const reads = () => invoke.mock.calls.filter(([channel]) => channel.startsWith('generation:'))
    useWorkflowStore.setState({ activeRuns: [run('5', 'running')] })
    await render()
    await vi.waitFor(() => expect(reads()).toEqual([['generation:list-recovery', session]]))
    await act(async () => {
      for (const status of ['completed', 'failed', 'cancelled']) listeners.get('generation:snapshot')?.({ projectId: session.projectId, epoch: session.leaseId, status })
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(reads()).toHaveLength(1)
    await act(async () => useWorkflowStore.setState({ activeRuns: [], history: [run('3', 'completed')] }))
    await vi.waitFor(() => expect(reads()).toHaveLength(2))
    expect(reads().map(([channel]) => channel)).toEqual(['generation:list-recovery', 'generation:list-recovery'])
  })

  it('没有工作流在写时（含暂停与等确认的），工作流之外的生成（选区建议）结束也会重读可恢复列表', async () => {
    const reads = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery')
    useWorkflowStore.setState({ activeRuns: [run('8', 'paused'), run('9', 'waiting')] })
    await render()
    await vi.waitFor(() => expect(reads()).toHaveLength(1))
    await act(async () => listeners.get('generation:snapshot')?.({ projectId: session.projectId, epoch: session.leaseId, status: 'running' }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(reads()).toHaveLength(1)
    await act(async () => listeners.get('generation:snapshot')?.({ projectId: session.projectId, epoch: session.leaseId, status: 'cancelled' }))
    await vi.waitFor(() => expect(reads()).toHaveLength(2))
  })

  it('历史已满 50 条时，又一个运行结束仍会重读可恢复列表', async () => {
    const ended = Array.from({ length: 50 }, (_, index) => run(`旧${index}`, 'completed', { completedAt: '2026-10-12T08:00:00.000Z' }))
    useWorkflowStore.setState({ history: ended })
    const reads = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery')
    await render()
    await vi.waitFor(() => expect(reads()).toHaveLength(1))
    await act(async () => useWorkflowStore.setState({ history: [run('新', 'failed', { completedAt: '2026-10-12T09:00:00.000Z' }), ...ended.slice(0, 49)] }))
    await vi.waitFor(() => expect(reads()).toHaveLength(2))
  })

  it('工作流正在写时结束的选区建议，等工作流暂停或等确认时补读一次', async () => {
    const reads = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery')
    useWorkflowStore.setState({ activeRuns: [run('8', 'running')] })
    await render()
    await vi.waitFor(() => expect(reads()).toHaveLength(1))
    await act(async () => listeners.get('generation:snapshot')?.({ projectId: session.projectId, epoch: session.leaseId, status: 'cancelled' }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(reads()).toHaveLength(1)
    await act(async () => useWorkflowStore.setState({ activeRuns: [run('8', 'paused')] }))
    await vi.waitFor(() => expect(reads()).toHaveLength(2))
    await act(async () => useWorkflowStore.setState({ activeRuns: [run('8', 'running')] }))
    await act(async () => useWorkflowStore.setState({ activeRuns: [run('8', 'waiting')] }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(reads()).toHaveLength(2)
  })

  describe('「不再恢复」（#686）', () => {
    const run = (runId: string) => ({ projectId: session.projectId, epoch: '上次打开', rootActionId: `${runId}根`, runId })
    const piece = (runId: string, text: string, status = 'cancelled') => ({ ...run(runId), artifactId: `${runId}片`, attemptId: `${runId}请求`, text, status })
    const draft = (runId: string, text: string) => ({ view: { handle: run(runId), status: 'cancelled', artifacts: [piece(runId, text)] },
      recovery: { draftSave: { kind: 'absent' }, handle: run(runId), operation: 'chapter-draft', chapterNumber: Number(runId), modelId: '原模型', authorInputs: [], attemptedPurposes: ['chapter-draft'] } })
    const everyKind = {
      planning: [{ handle: run('蓝图'), operation: 'chapter-blueprint-directory', blueprintRecovery: { writeState: 'ready', draft: '蓝图草稿' },
        planningDraft: { requestedRange: { from: 3, to: 4 }, createdAtMs: new Date(2026, 10, 7, 9, 32).getTime(), standing: 'open' },
        planningContinuation: { state: 'ready', remainingRange: { from: 4, to: 4 } } }],
      editors: [{ view: { handle: run('选区'), status: 'paused', artifacts: [piece('选区', '钟声停在半空', 'failed')], ledger: { physicalRequests: 1 } },
        modelId: '原模型', sourceStatus: 'current', context: { action: 'refine', selectedText: '钟声', documentText: '钟声响起' } }],
      reviews: [{ view: { handle: run('修稿'), status: 'cancelled', artifacts: [piece('修稿', '潮水退去的修改稿')] },
        recovery: { handle: run('修稿'), modelId: '原模型', sourceStatus: 'conflict', canResume: false, attemptedPurposes: ['refine-draft'],
          context: { operation: 'refine-draft', source: { chapterNumber: 6 } } } }],
      batches: [{ batchId: '批次', rootHandle: run('批次'), range: { startChapter: 3, endChapter: 5 }, completedChapters: [{ chapterNumber: 3 }], nextChapterNumber: 4, sourceCurrent: true }],
      drafts: [draft('7', '雾里的钟声'), draft('8', '退潮后的石阶')],
    }
    let abandoned: Set<string>
    const abandonCalls = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:set-recovery-abandoned')
      .map(([, ...args]) => { const request = args.find(arg => typeof arg === 'object' && arg !== null && 'handle' in arg) as { handle: { runId: string }; abandoned: boolean }; return [request.handle.runId, request.abandoned] })
    const titles = () => [...host!.querySelectorAll('.run-recovery > article h3')].map(title => title.textContent)
    const abandonIn = (title: string) => act(async () => {
      const card = [...host!.querySelectorAll('.run-recovery > article')].find(article => article.querySelector('h3')?.textContent === title)!
      card.querySelector<HTMLButtonElement>('.run-card-head button')!.click()
    })
    const reopen = async () => {
      const reads = invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery').length
      await act(async () => root!.unmount())
      root = createRoot(host!)
      await act(async () => useStageStore.setState({ sheet: null }))
      await render()
      await vi.waitFor(() => expect(invoke.mock.calls.filter(([channel]) => channel === 'generation:list-recovery')).toHaveLength(reads + 1))
      await act(async () => {})
    }
    afterEach(async () => {
      for (const close of document.querySelectorAll<HTMLButtonElement>('.pi-toast:not([data-exiting]) button[aria-label="关闭通知"]')) await act(async () => close.click())
    })
    beforeEach(() => {
      abandoned = new Set()
      const fallback = invoke.getMockImplementation()!
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        if (channel === 'generation:set-recovery-abandoned') {
          const request = args.find(arg => typeof arg === 'object' && arg !== null && 'handle' in arg) as { handle: { runId: string }; abandoned: boolean }
          if (request.abandoned) abandoned.add(request.handle.runId)
          else abandoned.delete(request.handle.runId)
          return undefined
        }
        if (channel === 'generation:list-recovery') {
          const kept = (handle: { runId: string }) => !abandoned.has(handle.runId)
          return { planning: everyKind.planning.filter(item => kept(item.handle)), editors: everyKind.editors.filter(item => kept(item.view.handle)),
            reviews: everyKind.reviews.filter(item => kept(item.view.handle)), batches: everyKind.batches.filter(item => kept(item.rootHandle)),
            drafts: everyKind.drafts.filter(item => kept(item.view.handle)), partial: false }
        }
        return fallback(channel, ...args)
      })
    })

    it('每类卡片右上角都有「不再恢复」；点了主进程记在这次运行上，卡片随重读消失，重开作品也不回来', async () => {
      await render()
      const all = ['蓝图恢复稿 · 第 3–4 章', '编辑器选区建议', '第6章修稿候选', '批量正文：已保存 1 章，下一章 4', '第7章候选', '第8章候选']
      await vi.waitFor(() => expect(titles()).toEqual(all))
      expect([...host!.querySelectorAll('.run-recovery > article')].map(card => card.querySelector('.run-card-head button')?.textContent)).toEqual(all.map(() => '不再恢复'))

      for (const title of all.slice(0, 5)) await abandonIn(title)
      await vi.waitFor(() => expect(titles()).toEqual(['第8章候选']))
      expect(abandonCalls()).toEqual([['蓝图', true], ['选区', true], ['修稿', true], ['批次', true], ['7', true]])
      await vi.waitFor(() => expect([...document.querySelectorAll('.pi-toast:not([data-exiting])')].map(toast => toast.textContent).filter(line => line?.includes('已不再恢复')))
        .toEqual([expect.stringContaining('已不再恢复 5 张卡片')]))

      await reopen()
      expect(titles()).toEqual(['第8章候选'])
    })

    it('提示条里点「撤销」，这张卡重新列出', async () => {
      await render()
      await vi.waitFor(() => expect(titles()).toContain('第6章修稿候选'))
      await abandonIn('第6章修稿候选')
      await vi.waitFor(() => expect(titles()).not.toContain('第6章修稿候选'))
      const toast = [...document.querySelectorAll('.pi-toast')].find(node => node.querySelector('.pi-toast-title')?.textContent === '已不再恢复「第6章修稿候选」')
      expect(toast?.textContent).toContain('已不再恢复')
      expect(toast?.textContent).not.toContain('生成记录')
      await act(async () => [...toast!.querySelectorAll('button')].find(item => item.textContent === '撤销')!.click())
      await vi.waitFor(() => expect(titles()).toContain('第6章修稿候选'))
      expect(abandonCalls()).toEqual([['修稿', true], ['修稿', false]])
    })

    it('提示条还在时又关一张（比如手滑点了两下）：并成一条，「撤销」两张都放回来', async () => {
      await render()
      await vi.waitFor(() => expect(titles()).toContain('第7章候选'))
      await abandonIn('第7章候选')
      await abandonIn('第8章候选')
      await vi.waitFor(() => expect(titles()).not.toContain('第8章候选'))
      const toast = () => [...document.querySelectorAll('.pi-toast:not([data-exiting])')].find(node => node.querySelector('.pi-toast-title')?.textContent === '已不再恢复 2 张卡片')
      await vi.waitFor(() => expect(toast()).toBeTruthy())
      await act(async () => [...toast()!.querySelectorAll('button')].find(item => item.textContent === '撤销')!.click())
      await vi.waitFor(() => expect(titles()).toEqual(expect.arrayContaining(['第7章候选', '第8章候选'])))
      expect(abandonCalls()).toEqual([['7', true], ['8', true], ['7', false], ['8', false]])
    })

    it('一起撤销时放回某张失败，其余几张照样放回，没放回的留在提示条里可以再撤销', async () => {
      let failing = true
      const fallback = invoke.getMockImplementation()!
      invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
        const request = args.find(arg => typeof arg === 'object' && arg !== null && 'handle' in arg) as { handle: { runId: string }; abandoned: boolean } | undefined
        if (channel === 'generation:set-recovery-abandoned' && request?.handle.runId === '7' && !request.abandoned && failing) throw new Error('写入失败')
        return fallback(channel, ...args)
      })
      await render()
      await vi.waitFor(() => expect(titles()).toContain('第7章候选'))
      await abandonIn('第7章候选')
      await abandonIn('第8章候选')
      const toast = () => [...document.querySelectorAll('.pi-toast:not([data-exiting])')].find(node => node.querySelector('.pi-toast-title')?.textContent === '已不再恢复 2 张卡片')
      await vi.waitFor(() => expect(toast()).toBeTruthy())
      await act(async () => [...toast()!.querySelectorAll('button')].find(item => item.textContent === '撤销')!.click())
      await vi.waitFor(() => expect(abandonCalls()).toEqual([['7', true], ['8', true], ['7', false], ['8', false]]))
      await vi.waitFor(() => expect(titles()).toContain('第8章候选'))
      expect(titles()).not.toContain('第7章候选')

      const retry = () => [...document.querySelectorAll('.pi-toast:not([data-exiting])')].find(node => node.querySelector('.pi-toast-title')?.textContent === '已不再恢复「第7章候选」')
      await vi.waitFor(() => expect(retry()).toBeTruthy())
      failing = false
      await act(async () => [...retry()!.querySelectorAll('button')].find(item => item.textContent === '撤销')!.click())
      await vi.waitFor(() => expect(titles()).toContain('第7章候选'))
    })
  })

  it('恢复候选：继续编辑或放弃的调用失败时显示这一处的说明，主进程原文不进提示', async () => {
    candidates = [candidate()]
    let opened = false
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:recovery-candidate-list' && opened) throw new Error('候选读取失败')
      if (channel === 'db:recovery-candidate-resolve') throw new Error('候选放弃失败')
      return fallback(channel, ...args)
    })
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    opened = true
    await click('继续编辑')
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('恢复候选操作失败：出了意外问题，暂时说不清原因。请再试一次。'))
    await click('放弃…')
    await click('放弃')
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('恢复候选操作失败：出了意外问题，暂时说不清原因。请再试一次。'))
    expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟')
  })

  it('恢复候选：放弃的结果回来前切到英文，失败提示用英文', async () => {
    candidates = [candidate()]
    let finish!: (value: unknown) => void
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:recovery-candidate-resolve'
      ? new Promise(resolve => { finish = resolve })
      : fallback(channel, ...args))
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    await click('放弃…')
    await click('放弃')
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    await act(async () => finish({ success: false }))
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('Recovery candidate action failed. Something unexpected went wrong. Try again.'))
  })

  it('恢复候选：放弃时作品库没写进去，提示用目录说明', async () => {
    candidates = [candidate()]
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:recovery-candidate-resolve'
      ? { success: false, failure: { code: 'RECOVERY_CANDIDATE_WRITE_FAILED', note: { key: 'error.recoveryCandidateWriteFailed' } } }
      : fallback(channel, ...args))
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    await click('放弃…')
    await click('放弃')
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toBe('原来的内容没有改动。恢复候选没能写进作品，请再试一次。'))
  })

  it.each([
    ['读作品库失败，复制卡片里的文字', async () => { throw new Error('候选读取失败') }, '潮水退去，钟声早了一刻。', null, '已复制卡片上的文字，可能不是最新的。'],
    ['作品库里有更新的文字，复制库里的', async () => [{ ...candidate(), visibleText: '改过的潮声。' }], '改过的潮声。', null, null],
    ['已不在待处理里，不复制并说明', async () => [], null, '这份恢复候选已经处理过（已采用或已丢弃），请刷新后再看。', null],
  ] as const)('恢复候选：复制时%s', async (_label, read, copied, alert, notice) => {
    candidates = [candidate()]
    let opened = false
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) =>
      channel === 'db:recovery-candidate-list' && opened ? read() : fallback(channel, ...args))
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    const warned = vi.spyOn(toast, 'warning').mockImplementation(() => {})
    await render()
    await vi.waitFor(() => expect(button('复制')).toBeTruthy())
    opened = true
    await click('复制')
    if (copied) await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(copied))
    if (notice) await vi.waitFor(() => expect(warned).toHaveBeenCalledExactlyOnceWith(notice))
    else expect(warned).not.toHaveBeenCalled()
    if (alert) await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toContain(alert))
    else expect(host!.querySelector('[role="alert"]')).toBeNull()
    if (!copied) expect(writeText).not.toHaveBeenCalled()
  })

  it('恢复候选：继续编辑时来源已变，不打开并说明', async () => {
    candidates = [candidate()]
    const openFile = vi.fn()
    useEditorStore.setState({ openFile })
    await render()
    await vi.waitFor(() => expect(button('继续编辑')).toBeTruthy())
    candidates = [{ ...candidate(), sourceCurrent: false }]
    await click('继续编辑')
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')?.textContent).toContain('恢复候选用不了，蓝图或草稿改过。请重新生成这一章。'))
    expect(openFile).not.toHaveBeenCalled()
  })

  it('恢复候选：点过继续编辑后再到运行侧页，没放弃的候选还在', async () => {
    candidates = [candidate()]
    useEditorStore.setState({ openFile: vi.fn() })
    await render()
    await vi.waitFor(() => expect(button('继续编辑')).toBeTruthy())
    await click('继续编辑')
    await vi.waitFor(() => expect(button('继续编辑')).toBeUndefined())
    await act(async () => useStageStore.setState({ sheet: { kind: 'run', tab: 'active' } }))
    await vi.waitFor(() => expect(button('放弃…')).toBeTruthy())
  })

  it('恢复候选：继续编辑的结果回来前切到英文，打开的标签用英文标题', async () => {
    candidates = [candidate()]
    let finish!: (value: unknown) => void
    let opened = false
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== 'db:recovery-candidate-list' || !opened) return fallback(channel, ...args)
      opened = false
      return new Promise(resolve => { finish = resolve })
    })
    const openFile = vi.fn()
    useEditorStore.setState({ openFile })
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    opened = true
    await click('继续编辑')
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    await act(async () => finish([candidate()]))
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ name: 'Recovery candidate · Chapter 3 雾钟' }))
  })

  it('恢复候选：继续编辑的结果回来前换了作品，不在新作品里打开旧候选', async () => {
    candidates = [candidate()]
    let finish!: (value: unknown) => void
    let opened = false
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== 'db:recovery-candidate-list' || !opened) return fallback(channel, ...args)
      opened = false
      return new Promise(resolve => { finish = resolve })
    })
    const openFile = vi.fn()
    useEditorStore.setState({ openFile })
    await render()
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复候选 · 第3章 雾钟'))
    opened = true
    await click('继续编辑')
    const other = { projectId: '另一部', projectPath: 'C:/novels/other', leaseId: '另一次打开' }
    await act(async () => {
      useProjectStore.setState({ currentProject: { id: other.projectId, path: other.projectPath, sessionLease: other.leaseId, name: '另一部', novelConfig: {} } as unknown as ProjectData })
      setActiveProjectSessionContext(other)
    })
    await act(async () => finish([candidate()]))
    expect(openFile).not.toHaveBeenCalled()
  })

  it('诊断：一条调用记录的时间无法解析时显示短横，其余记录照常显示', async () => {
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:get-llm-history'
      ? [{ id: 1, modelName: '夹具模型', purpose: 'chapter-draft', promptTokens: 8420, completionTokens: 1236, totalTokens: 9656, durationMs: 41000, success: true, createdAt: '2026-10-12T08:31:00.000Z' },
        { id: 2, modelName: '坏时间模型', purpose: 'chapter-draft', promptTokens: 10, completionTokens: 5, totalTokens: 15, durationMs: 1000, success: false, createdAt: '不是时间' }]
      : fallback(channel, ...args))
    await render({ kind: 'run', tab: 'diagnostics' })
    await vi.waitFor(() => expect(host!.querySelectorAll('tbody tr')).toHaveLength(2))
    const [good, bad] = [...host!.querySelectorAll('tbody tr')].map(row => row.querySelector('td')!.textContent)
    expect(good).toMatch(/^\d{2}:\d{2}$/)
    expect(bad).toBe('—')
    expect(host!.querySelector('table')!.textContent).toContain('坏时间模型')
  })

  it('日志满 500 行之后新来的一行仍然自动滚到底', async () => {
    useWorkflowStore.setState({ globalLogs: Array.from({ length: 500 }, (_, index) => ({ time: '08:10:00', level: 'info' as const, message: `第 ${index + 1} 行` })) })
    await render({ kind: 'run', tab: 'diagnostics' })
    const log = host!.querySelector<HTMLOListElement>('.run-log')!
    await vi.waitFor(() => expect(log.scrollTop + log.clientHeight).toBeGreaterThanOrEqual(log.scrollHeight - 1))
    log.scrollTop = 0
    await act(async () => useWorkflowStore.getState().addLog('info', '第 501 行'))
    expect(useWorkflowStore.getState().globalLogs).toHaveLength(500)
    expect(log.scrollTop + log.clientHeight).toBeGreaterThanOrEqual(log.scrollHeight - 1)
  })

  it('清空日志要就地确认，写明行数', async () => {
    useWorkflowStore.setState({ globalLogs: [
      { time: '08:10:00', level: 'info', message: '开始' },
      { time: '08:10:05', level: 'error', message: '超时' },
    ] })
    await render({ kind: 'run', tab: 'diagnostics' })
    await click('清空日志…')
    expect(host!.querySelector('[role="group"]')?.textContent).toContain('清空后这 2 行日志无法找回。')
    await click('清空')
    expect(useWorkflowStore.getState().globalLogs).toEqual([])
  })

  it('清空日志选「保留」或按 Esc 后，焦点回到「清空日志…」按钮', async () => {
    useWorkflowStore.setState({ globalLogs: [{ time: '08:10:00', level: 'info', message: '开始' }] })
    await render({ kind: 'run', tab: 'diagnostics' })
    const trigger = page.getByRole('button', { name: '清空日志…' })
    const open = async () => {
      trigger.element().focus()
      await userEvent.keyboard('{Enter}')
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('保留'))
    }
    await open()
    await userEvent.keyboard('{Escape}')
    expect(document.activeElement).toBe(trigger.element())
    await open()
    await userEvent.click(page.getByRole('button', { name: '保留' }))
    expect(document.activeElement).toBe(trigger.element())
  })

  it('恢复候选「放弃…」的确认条选「保留」或按 Esc 后，焦点回到重新出现的「放弃…」按钮', async () => {
    candidates = [candidate()]
    await render()
    const discard = page.getByRole('button', { name: '放弃…' })
    await expect.element(discard).toBeVisible()
    await userEvent.click(discard)
    await userEvent.click(page.getByRole('button', { name: '保留' }))
    expect(document.activeElement?.textContent).toBe('放弃…')
    await userEvent.click(discard)
    await userEvent.keyboard('{Escape}')
    expect(document.activeElement?.textContent).toBe('放弃…')
  })
})

describe('运行侧页的说明文字', () => {
  it.each(['light', 'dark'] as const)('%s 主题步骤用时、待执行与跳过的步骤、日志时间都用 --ink-3，不用 --ink-4', async (theme) => {
    host!.dataset.theme = theme
    const ink = (name: string) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${name})`
      host!.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }
    useWorkflowStore.setState({
      activeRuns: [run('4', 'running', { steps: [
        { id: 'a', name: { key: 'blueprints.read-architecture' }, status: 'completed', progress: 100, logs: [], startedAt: '2026-10-12T08:10:00.000Z', completedAt: '2026-10-12T08:10:41.000Z' },
        { id: 'b', name: { key: 'chapter.draft' }, status: 'running', progress: 40, logs: [] },
        { id: 'c', name: { key: 'chapter.review' }, status: 'pending', progress: 0, logs: [] },
        { id: 'd', name: { key: 'chapter.revise' }, status: 'skipped', progress: 0, logs: [] },
      ] } as Partial<WorkflowRun>)],
      globalLogs: [{ time: '08:10:00', level: 'info', message: '开始' }],
    })
    await render()
    const step = (status: string) => host!.querySelector<HTMLElement>(`.run-step[data-status="${status}"]`)!
    const color = (element: Element) => getComputedStyle(element).color
    expect(ink('--ink-3')).not.toBe(ink('--ink-4'))
    expect(color(step('completed').querySelector('.run-step-meta')!)).toBe(ink('--ink-3'))
    for (const status of ['pending', 'skipped']) {
      expect(color(step(status).querySelector('.run-step-row')!)).toBe(ink('--ink-3'))
      expect(color(step(status).querySelector('.run-step-meta')!)).toBe(ink('--ink-3'))
    }
    expect(color(step('pending').querySelector('.run-step-icon')!)).toBe(ink('--ink-3'))
    await click('诊断')
    expect(color(host!.querySelector('.run-log-time')!)).toBe(ink('--ink-3'))
  })
})

describe('聊天入口不可见', () => {
  it.each<Locale>(['zh-CN', 'en-US'])('%s：运行侧页三个分页都没有聊天', async locale => {
    useLocaleStore.setState({ locale })
    useWorkflowStore.setState({ activeRuns: [run('4', 'running')], history: [run('3', 'completed')] })

    for (const tab of ['active', 'history', 'diagnostics'] as const) {
      await render({ kind: 'run', tab })
      expect(host!.textContent).not.toMatch(CHAT_WORDS)
      expect([...host!.querySelectorAll('[aria-label],[title]')].map(node => `${node.getAttribute('aria-label')} ${node.getAttribute('title')}`).join(' ')).not.toMatch(CHAT_WORDS)
    }
    expect(selectedTab()).toBe(locale === 'en-US' ? 'Diagnostics' : '诊断')
  })
})

describe('作者原稿反推的建议', () => {
  function importRun(): WorkflowRun {
    return run('导入运行', 'completed', { type: 'novel_import', title: '导入作者原稿（3 章）' })
  }

  function arrange(core: Record<string, unknown>, receipts: Record<string, unknown>) {
    const updates: unknown[] = []
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:import-run-effect-receipt-get') {
        const effectReceipt = receipts[args[1] as string]
        return effectReceipt ? { state: 'committed', effectReceipt } : null
      }
      if (channel === 'db:project-core-get') return { ...core }
      if (channel === 'db:project-core-update') {
        updates.push(args[0])
        Object.assign(core, args[0] as object)
        return { success: true }
      }
      if (channel === 'fs:list-tree' || channel === 'fs:read-dir') return []
      if (channel === 'db:recovery-candidate-list') return []
      if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], drafts: [], batches: [], partial: false }
      return null
    })
    return updates
  }

  it('列出与现有设定不同的反推结果，采用一条就写进设定并从列表消失，全部采用写进其余的', async () => {
    const core = { genre: '武侠', coreOutline: '作者自己的大纲', writingStyle: '长句', narrativePov: 'first_person' }
    const updates = arrange(core, {
      global: { mode: 'fill-empty', suggestions: [
        { field: 'genre', current: '武侠', inferred: '悬疑' },
        { field: 'coreOutline', current: '作者自己的大纲', inferred: '侦探追查旧案' },
        { field: 'narrativePov', current: 'third_limited', inferred: 'first_person' },
      ] },
      style: { mode: 'fill-empty', writingStyle: '长句', suggestions: [{ field: 'writingStyle', current: '长句', inferred: '短句，白描' }] },
    })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    const list = () => host!.querySelector('[aria-label="反推建议"]')
    await vi.waitFor(() => expect(list()?.textContent).toContain('类型'))
    expect(list()!.textContent).toContain('核心大纲')
    expect(list()!.textContent).toContain('文风')
    expect(list()!.textContent).not.toContain('叙事视角')

    await click('采用「类型」的反推结果')
    expect(updates).toEqual([{ genre: '悬疑' }])
    await vi.waitFor(() => expect(list()!.textContent).not.toContain('悬疑'))
    expect(useProjectStore.getState().currentProject?.novelConfig.genre).toBe('悬疑')

    await click('全部采用')
    expect(updates.at(-1)).toEqual({ coreOutline: '侦探追查旧案', writingStyle: '短句，白描' })
    await vi.waitFor(() => expect(list()).toBeNull())
  })

  it('采用一条建议只改那一项；设定页里还没保存的其他改动保留', async () => {
    const core = { genre: '武侠', coreOutline: '作者自己的大纲' }
    const updates = arrange(core, {
      global: { mode: 'fill-empty', suggestions: [{ field: 'genre', current: '武侠', inferred: '悬疑' }] },
    })
    useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, novelConfig: { genre: '武侠', coreOutline: '作者自己的大纲' } as never } }))
    useProjectStore.getState().updateNovelConfig({ coreOutline: '还没保存的新大纲' })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(button('采用「类型」的反推结果')).toBeTruthy())
    await click('采用「类型」的反推结果')
    expect(updates).toEqual([{ genre: '悬疑' }])
    await vi.waitFor(() => expect(useProjectStore.getState().currentProject?.novelConfig.genre).toBe('悬疑'))
    expect(useProjectStore.getState().currentProject?.novelConfig.coreOutline).toBe('还没保存的新大纲')
  })

  it('采用写库期间作者又改了同一项：保留作者的新改动且仍未保存，其他采用项按采用值保存', async () => {
    const core = { genre: '武侠', coreOutline: '作者自己的大纲' }
    const updates = arrange(core, {
      global: { mode: 'fill-empty', suggestions: [
        { field: 'genre', current: '武侠', inferred: '悬疑' },
        { field: 'coreOutline', current: '作者自己的大纲', inferred: '侦探追查旧案' },
      ] },
    })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:project-core-update') useProjectStore.getState().updateNovelConfig({ genre: '作者等待时改的类型' })
      return base(channel, ...args)
    })
    useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, novelConfig: { genre: '武侠', coreOutline: '作者自己的大纲' } as never } }))
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(button('全部采用')).toBeTruthy())
    await click('全部采用')
    expect(updates).toEqual([{ genre: '悬疑', coreOutline: '侦探追查旧案' }])
    await vi.waitFor(() => expect(useProjectStore.getState().currentProject?.novelConfig.coreOutline).toBe('侦探追查旧案'))
    expect(useProjectStore.getState().currentProject?.novelConfig.genre).toBe('作者等待时改的类型')

    useProjectStore.getState().discardNovelConfigDraft(session.projectPath, session)
    expect(useProjectStore.getState().currentProject?.novelConfig).toMatchObject({ genre: '悬疑', coreOutline: '侦探追查旧案' })
  })

  it('采用写库期间作者把同一项改回原先保存的值：保留作者的值且仍未保存', async () => {
    const core = { genre: '武侠' }
    arrange(core, { global: { mode: 'fill-empty', suggestions: [{ field: 'genre', current: '武侠', inferred: '悬疑' }] } })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:project-core-update') useProjectStore.getState().updateNovelConfig({ genre: '武侠' })
      return base(channel, ...args)
    })
    useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, novelConfig: { genre: '武侠' } as never } }))
    useProjectStore.getState().updateNovelConfig({ genre: '作者点采用前写的类型' })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(button('采用「类型」的反推结果')).toBeTruthy())
    await click('采用「类型」的反推结果')
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('db:project-core-get', session.projectPath, session))
    await vi.waitFor(() => expect(button('采用「类型」的反推结果')).toBeFalsy())
    expect(useProjectStore.getState().currentProject?.novelConfig.genre).toBe('武侠')
    useProjectStore.getState().discardNovelConfigDraft(session.projectPath, session)
    expect(useProjectStore.getState().currentProject?.novelConfig.genre).toBe('悬疑')
  })

  it('采用架构建议后通知架构页与流程脊重读', async () => {
    arrange({ premise: '作者的前提' }, {
      global: { mode: 'fill-empty', suggestions: [{ field: 'premise', current: '作者的前提', inferred: '反推的前提' }] },
    })
    const updated = vi.fn()
    const off = globalEventBus.on('ARCH_FILE_UPDATED', updated)
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(button('采用「故事前提」的反推结果')).toBeTruthy())
    await click('采用「故事前提」的反推结果')
    await vi.waitFor(() => expect(updated).toHaveBeenCalledWith(expect.objectContaining({ projectSession: session, runId: '导入运行' })))
    off()
  })

  it('采用架构建议后，已打开且没改过的文档标签显示新内容；有未保存改动的标签保留作者草稿', async () => {
    arrange({ premise: '作者的前提', worldbuilding: '作者的世界观' }, {
      global: { mode: 'fill-empty', suggestions: [
        { field: 'premise', current: '作者的前提', inferred: '反推的前提' },
        { field: 'worldbuilding', current: '作者的世界观', inferred: '反推的世界观' },
      ] },
    })
    const tabId = (field: string) => createProjectArchTabId(session.projectPath, `ai-novel://core/${field}`)
    const open = (field: string, content: string) => useEditorStore.getState().openFile({
      id: tabId(field), name: field, type: 'arch-file', filePath: `ai-novel://core/${field}`, content, savedContent: content, projectKey: session.projectPath,
    })
    open('worldbuilding', '作者的世界观')
    open('premise', '作者的前提')
    useEditorStore.getState().updateTabContent(tabId('premise'), '作者没保存的前提')
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(button('全部采用')).toBeTruthy())
    await click('全部采用')
    const tab = (field: string) => useEditorStore.getState().tabs.find(item => item.id === tabId(field))!
    await vi.waitFor(() => expect(tab('worldbuilding').content).toBe('反推的世界观'))
    expect(tab('worldbuilding').dirty).toBeFalsy()
    expect(tab('premise')).toMatchObject({ content: '作者没保存的前提', dirty: true })
  })

  it('换开别的作品再回来（新的会话）后，同一作品的历史运行仍然列出未采用的建议', async () => {
    arrange({ genre: '武侠' }, {
      global: { mode: 'fill-empty', suggestions: [{ field: 'genre', current: '武侠', inferred: '悬疑' }] },
    })
    useWorkflowStore.setState({ history: [{ ...importRun(), projectSession: { ...session, leaseId: '上次打开' } }] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(host!.querySelector('[aria-label="反推建议"]')?.textContent).toContain('类型'))
    expect(invoke).toHaveBeenCalledWith('db:import-run-effect-receipt-get', '导入运行', 'global', 'done', session.projectPath, session)
  })

  it('建议读取失败时说出来，不当作没有建议', async () => {
    arrange({ genre: '武侠' }, {})
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:import-run-effect-receipt-get'
      ? Promise.reject(new Error('PROJECT_SESSION_STALE')) : base(channel, ...args))
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    await vi.waitFor(() => expect(host!.querySelector('[aria-label="反推建议"] [role="alert"]')?.textContent).toBeTruthy())
    expect(host!.querySelector('[aria-label="反推建议"] [role="alert"]')!.textContent).not.toContain('PROJECT_SESSION_STALE')
  })

  it('读取失败后再次读取成功时，不再留着旧的失败提示', async () => {
    arrange({ genre: '武侠' }, {
      global: { mode: 'fill-empty', suggestions: [{ field: 'genre', current: '武侠', inferred: '悬疑' }] },
    })
    const base = invoke.getMockImplementation()!
    let failOnce = true
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:import-run-effect-receipt-get' && failOnce) {
        failOnce = false
        throw new Error('PROJECT_SESSION_STALE')
      }
      return base(channel, ...args)
    })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })
    await vi.waitFor(() => expect(host!.querySelector('[aria-label="反推建议"] [role="alert"]')).toBeTruthy())

    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
    await vi.waitFor(() => expect(host!.querySelector('[aria-label="Inferred suggestions"]')?.textContent).toContain('Genre'))
    expect(host!.querySelector('[aria-label="Inferred suggestions"] [role="alert"]')).toBeNull()
  })

  it('会话换了以后，新会话读完之前不再显示旧会话的建议', async () => {
    arrange({ genre: '武侠' }, {
      global: { mode: 'fill-empty', suggestions: [{ field: 'genre', current: '武侠', inferred: '悬疑' }] },
    })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })
    await vi.waitFor(() => expect(button('采用「类型」的反推结果')).toBeTruthy())

    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => channel === 'db:import-run-effect-receipt-get'
      ? new Promise(() => {}) : base(channel, ...args))
    const next = { ...session, leaseId: '重新打开' }
    setActiveProjectSessionContext(next)
    await act(async () => useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, sessionLease: next.leaseId } })))

    expect(button('采用「类型」的反推结果')).toBeUndefined()
    expect(host!.querySelector('[aria-label="反推建议"]')).toBeNull()
  })

  it('被截断的长值可以展开看全文再收起，没被截断的短值不给展开控件', async () => {
    const outline = ['第一幕：旧港来信', '第二幕：雾钟早鸣', '第三幕：灯塔失火', '第四幕：账册下落', '第五幕：潮退真相', '第六幕：林岚离港'].join('\n')
    arrange({ genre: '武侠', coreOutline: '作者自己的大纲' }, {
      global: { mode: 'fill-empty', suggestions: [
        { field: 'genre', current: '武侠', inferred: '悬疑' },
        { field: 'coreOutline', current: '作者自己的大纲', inferred: outline },
      ] },
    })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })

    const card = (name: string) => [...host!.querySelectorAll('.run-suggestion')]
      .find(item => item.querySelector('.run-suggestion-name')?.textContent === name) as HTMLElement | undefined
    await vi.waitFor(() => expect(card('核心大纲')?.querySelector('[aria-expanded]')).toBeTruthy())
    expect(card('类型')!.querySelector('[aria-expanded]')).toBeNull()

    const inferred = () => [...card('核心大纲')!.querySelectorAll('dd')].at(-1)!
    const toggle = () => card('核心大纲')!.querySelector<HTMLButtonElement>('[aria-expanded]')!
    expect(inferred().scrollHeight).toBeGreaterThan(inferred().clientHeight)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')

    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(inferred().scrollHeight).toBe(inferred().clientHeight)
    expect(inferred().textContent).toBe(outline)

    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(inferred().scrollHeight).toBeGreaterThan(inferred().clientHeight)
  })

  it('没有建议时不出现这一块', async () => {
    arrange({ genre: '悬疑' }, { global: { mode: 'fill-empty', suggestions: [] } })
    useWorkflowStore.setState({ history: [importRun()] })
    await render({ kind: 'run', tab: 'history', runId: '导入运行' })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('db:import-run-effect-receipt-get', '导入运行', 'style', 'done', session.projectPath, session))
    expect(host!.querySelector('[aria-label="反推建议"]')).toBeNull()
  })
})

describe('运行侧页的规划恢复稿（#608）', () => {
  const at = (hour: number) => new Date(2026, 10, 7, hour, 32).getTime()
  const planning = (runId: string, from: number, to: number, hour: number) => ({
    handle: { projectId: session.projectId, epoch: session.leaseId, rootActionId: `根${runId}`, runId }, operation: 'chapter-blueprint-directory',
    blueprintRecovery: { writeState: 'ready', draft: '蓝图草稿' }, planningDraft: { requestedRange: { from, to }, createdAtMs: at(hour), standing: 'open' },
    planningContinuation: { state: 'ready', remainingRange: { from: to, to } },
  })
  const dismissed = () => invoke.mock.calls.filter(([channel]) => channel === 'generation:set-recovery-abandoned')
    .map(([, ...args]) => (args.find(arg => typeof arg === 'object' && arg !== null && 'handle' in arg) as { handle: { runId: string } }).handle.runId)
  let listed: ReturnType<typeof planning>[]
  beforeEach(() => {
    listed = [planning('最早', 15, 16, 9), planning('另一段', 13, 14, 8), planning('最新', 15, 16, 11)]
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:list-recovery') return { planning: listed, editors: [], reviews: [], drafts: [], batches: [], partial: false }
      if (channel === 'generation:set-recovery-abandoned') {
        const runId = (args.find(arg => typeof arg === 'object' && arg !== null && 'handle' in arg) as { handle: { runId: string } }).handle.runId
        listed = listed.filter(item => item.handle.runId !== runId)
        return undefined
      }
      return fallback(channel, ...args)
    })
  })
  const cards = () => [...host!.querySelectorAll('.run-recovery > .run-card')]
    .map(card => [card.querySelector('.run-card-title')?.textContent, card.querySelector('.run-card-heading .run-card-meta')?.textContent])

  it('每张卡写明生成范围、缺的章与生成时间；同一范围只突出最新一份，更早的折叠为「更早的 N 份」', async () => {
    await render()
    await vi.waitFor(() => expect(cards()).toEqual([
      ['蓝图恢复稿 · 第 15–16 章', '缺第 16 章 · 11月7日 11:32 生成'],
      ['蓝图恢复稿 · 第 13–14 章', '缺第 14 章 · 11月7日 08:32 生成'],
    ]))
    const earlier = host!.querySelector<HTMLDetailsElement>('.run-earlier')!
    expect(earlier.open).toBe(false)
    expect(earlier.querySelector('summary')?.textContent).toBe('更早的 1 份')
    expect(earlier.querySelector('.run-card-meta')?.textContent).toBe('缺第 16 章 · 11月7日 09:32 生成')
  })

  it('点「不再恢复」不用确认：这份不再列出，同一范围更早的一份顶上来', async () => {
    await render()
    await vi.waitFor(() => expect(cards()).toHaveLength(2))
    await act(async () => host!.querySelector<HTMLButtonElement>('.run-recovery > .run-card .run-card-head button')!.click())
    await vi.waitFor(() => expect(cards()).toEqual([
      ['蓝图恢复稿 · 第 15–16 章', '缺第 16 章 · 11月7日 09:32 生成'],
      ['蓝图恢复稿 · 第 13–14 章', '缺第 14 章 · 11月7日 08:32 生成'],
    ]))
    expect(dismissed()).toEqual(['最新'])
    expect(host!.querySelector('.run-earlier')).toBeNull()
  })

  it('有生成正在进行时卡片不给放弃', async () => {
    listed = [{ ...planning('进行中', 1, 2, 9), planningContinuation: { state: 'in-flight', remainingRange: { from: 2, to: 2 } } }]
    await render()
    await vi.waitFor(() => expect(cards()).toHaveLength(1))
    expect(button('编辑恢复稿')).toBeTruthy()
    expect(button('不再恢复')).toBeUndefined()
  })

  it('另一张卡正在打开恢复稿时「不再恢复」不可点，打开结束后可以点', async () => {
    let opened: (() => void) | undefined
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:read-context') {
        await new Promise<void>(resolve => { opened = resolve })
        return listed[1]
      }
      return fallback(channel, ...args)
    })
    await render()
    await vi.waitFor(() => expect(cards()).toHaveLength(2))
    const card = (index: number) => host!.querySelectorAll('.run-recovery > .run-card')[index]!
    const abandon = () => card(0).querySelector<HTMLButtonElement>('.run-card-head button')!
    await act(async () => [...card(1).querySelectorAll<HTMLButtonElement>('.run-card-buttons button')].find(item => item.textContent === '编辑恢复稿')!.click())
    expect(abandon().disabled).toBe(true)
    await act(async () => opened!())
    await vi.waitFor(() => expect(abandon().disabled).toBe(false))
    await act(async () => abandon().click())
    await vi.waitFor(() => expect(dismissed()).toEqual(['最新']))
  })
})

describe('按审稿意见修稿实时视图不展示原始 JSON 补丁（#1351）', () => {
  it('运行中隐藏原始 JSON 输出与假百分比，保留思考过程与等待状态；完成后展示最终文本', async () => {
    const refining = run('12', 'running', { title: '第 12 章 · 按审稿意见修稿' })
    Object.assign(refining.steps[0]!, {
      status: 'running',
      progress: 40,
      activityText: '正在按审稿意见修稿',
      generationActivity: { operation: 'refine-from-review', phase: 'waiting-model' },
      result: '<think>先检查第 3 段的时间线</think>{"edits":[{"p":3,"op":"replace","text":"改后第 3 段。","for":[1]}]}',
    })
    useWorkflowStore.setState({ activeRuns: [refining] })
    await render({ kind: 'run', tab: 'active' })

    expect(host!.querySelector('.run-step-meta')?.textContent).toBe('')
    expect(host!.querySelector('.run-output')).toBeNull()
    expect(host!.querySelector('.run-thinking-text')?.textContent).toContain('先检查第 3 段的时间线')
    expect(host!.querySelector('.run-step-wait')?.textContent).toContain('正在按审稿意见修稿')

    const finished = run('12', 'completed', { title: '第 12 章 · 按审稿意见修稿' })
    Object.assign(finished.steps[0]!, {
      status: 'completed',
      generationActivity: { operation: 'refine-from-review', phase: 'completed' },
      result: '未改动正文（审稿意见均已跳过）\n- #1 设定：原文已符合设定',
    })
    await act(async () => useWorkflowStore.setState({ activeRuns: [], history: [finished] }))
    await render({ kind: 'run', tab: 'active' })
    await act(async () => host!.querySelector<HTMLButtonElement>('.run-step-row')?.click())
    expect(host!.querySelector('.run-output')?.textContent).toContain('未改动正文（审稿意见均已跳过）')
  })
})
