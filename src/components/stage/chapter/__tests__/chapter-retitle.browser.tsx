import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import * as chapterWorkflow from '../../../../services/workflows/chapter-workflow'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { note } from '../../../../shared/failure'
import { authorError } from '../../../../i18n/app-errors'
import { RetitleChapterCommand, type ChapterTitleCandidates, type RetitleChapterParams } from '../../../../services/workflows/commands/retitle-chapter.command'
import { CHAPTER_CARD_TAB_ID } from '../../../editor/chapter-card-draft-ledger'
import { toast } from '../../../ui/Toast'
import StageWorkspace from '../../StageWorkspace'
import { BLUEPRINT, ORIGINAL, SESSION, chapterProject, createChapterBackend, generationModel, reopenOf } from './chapter-fixture'

vi.mock('../../../../services/workflows/chapter-workflow', { spy: true })
vi.mock('../../../../services/workflows/commands/retitle-chapter.command', () => ({ RetitleChapterCommand: vi.fn() }))

const TITLES = ['末班车不停', '晚点十七分钟', '第三次展开信纸']
type Reply = (params: RetitleChapterParams) => Promise<ChapterTitleCandidates>

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(), project: useProjectStore.getState(), drafts: useDraftStore.getState(),
  stage: useStageStore.getState(), llm: useLLMStore.getState(), workflow: useWorkflowStore.getState(),
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

async function mount() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1028px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, `第 3 章 · ${BLUEPRINT.title}`, SESSION) })
}

const button = (name: string) => page.getByRole('button', { name, exact: true })
const click = (name: string) => act(async () => button(name).click())
async function chooseMore(name: string) {
  await click('更多操作')
  await act(async () => page.getByRole('menuitem', { name, exact: true }).click())
}
const renameElsewhere = (title: string) => act(async () => {
  backend.state.blueprint = { ...backend.state.blueprint!, title }
  globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'], projectPath: SESSION.projectPath, projectSession: SESSION })
})

function modelReplies(reply: Reply = async () => ({ currentTitle: backend.state.blueprint!.title, titles: TITLES })) {
  vi.mocked(RetitleChapterCommand).mockImplementation(function (params: RetitleChapterParams) {
    return { execute: () => reply(params) }
  } as never)
}
const asked = () => vi.mocked(RetitleChapterCommand).mock.calls.map(([params]) => params)
const dialog = () => page.getByRole('dialog', { name: '重拟章名' })
const option = (title: string) => dialog().getByRole('radio', { name: title })
const inDialog = (name: string) => dialog().getByRole('button', { name, exact: true })
const press = (name: string) => act(async () => inDialog(name).click())
const titleInLibrary = () => backend.state.blueprint?.title
async function openRetitle(fields: Parameters<typeof backend.addDraft>[0] = { status: 'draft' }) {
  const draft = backend.addDraft(fields)
  await mount()
  await openDraft(draft.id)
  await chooseMore(RETITLE)
  return draft
}
async function moreItems() {
  await click('更多操作')
  return [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
}
const RETITLE = '按正文重拟章名…'

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  backend.install()
  vi.mocked(RetitleChapterCommand).mockReset()
  vi.mocked(chapterWorkflow.createFinalizeWorkflow).mockClear()
  modelReplies()
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ work: { session: SESSION, architecture: {}, blueprints: [{ chapterNumber: 3, title: BLUEPRINT.title }] }, spineFacts: SESSION, chapterRequest: null, writeRequest: null, sheet: null })
  useLLMStore.setState({ models: [generationModel('glm')], defaultModelId: 'glm', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: vi.fn(async () => 'chapter-run') as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  vi.restoreAllMocks()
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

describe('定稿用的章名', () => {
  it('正文页开着时蓝图改了章名，定稿定下来的是新章名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await renameElsewhere('末班车不停')
    await chooseMore('定稿…')
    await act(async () => page.getByRole('dialog').getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    const [params] = vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0]
    expect({ chapter: params.chapterTitle, receipt: params.snapshot?.chapterTitle }).toEqual({ chapter: '末班车不停', receipt: '末班车不停' })
  })
})

describe('按正文重拟章名', () => {
  it('读本章已保存的正文出候选，默认保持现名；选一个才改名，章头、章节列表和标签都换成新名', async () => {
    const success = vi.spyOn(toast, 'success')
    const draft = await openRetitle()
    await expect.element(option(BLUEPRINT.title)).toBeChecked()
    await expect.element(inDialog('用这个章名')).toBeDisabled()
    expect(asked()).toEqual([{ chapterNumber: 3, draftId: draft.id, body: ORIGINAL, globalGuidance: '' }])
    expect(backend.writes('db:blueprint-set-title')).toEqual([])

    await act(async () => dialog().getByText('末班车不停').click())
    await press('用这个章名')
    await expect.element(dialog()).not.toBeInTheDocument()
    expect(backend.writes('db:blueprint-set-title')).toEqual([[{ chapterNumber: 3, expectedTitle: BLUEPRINT.title, title: '末班车不停' }, SESSION.projectPath, SESSION]])
    await expect.element(page.getByRole('heading', { name: '末班车不停' })).toBeVisible()
    expect(useEditorStore.getState().tabs.map(tab => tab.name)).toEqual(['第 3 章 · 末班车不停'])
    expect(success).toHaveBeenCalledWith('章名已改为《末班车不停》')
    expect(backend.writes('db:blueprint-upsert')).toEqual([])
  })

  it('正文有未保存的修改时先保存，再按改过的正文起名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await act(async () => { const tab = useEditorStore.getState().tabs[0]; useEditorStore.getState().updateTabContent(tab.id, '改过的正文。') })
    await chooseMore(RETITLE)
    await expect.element(option(BLUEPRINT.title)).toBeVisible()
    expect(backend.state.drafts[0].content).toBe('改过的正文。')
    expect(asked()[0].body).toBe('改过的正文。')
  })

  it('蓝图里这一章有没保存的修改时只提示，不调模型', async () => {
    useEditorStore.setState({ draftLedgers: { [CHAPTER_CARD_TAB_ID]: JSON.stringify({ version: 1, projects: [{ projectKey: SESSION.projectPath, blueprints: [BLUEPRINT], dirtyChapterNumbers: [3] }] }) } })
    await openRetitle()
    await expect.element(dialog().getByText('蓝图里这一章有没保存的修改，先保存或放弃。')).toBeVisible()
    await expect.element(inDialog('去蓝图页')).toBeVisible()
    expect(asked()).toEqual([])
  })

  it('等候选时章名在别处改过：不替换，说明原因，现名刷新后可以再选一次', async () => {
    await openRetitle()
    await act(async () => dialog().getByText('末班车不停').click())
    await renameElsewhere('晚点十七分钟')
    await press('用这个章名')
    await expect.element(dialog().getByText('章名刚才改过了，没有替换。')).toBeVisible()
    expect(titleInLibrary()).toBe('晚点十七分钟')
    await expect.element(option('晚点十七分钟')).toBeChecked()
    expect([...document.querySelectorAll('.stage-ch-titleoption > span')].map(node => node.textContent)).toEqual(['晚点十七分钟', '末班车不停', '第三次展开信纸'])

    await act(async () => dialog().getByText('末班车不停').click())
    await press('用这个章名')
    await vi.waitFor(() => expect(titleInLibrary()).toBe('末班车不停'))
  })

  it('本章在没写完的批量里时不改名，说明原因', async () => {
    backend.state.batchChapters.add(3)
    await openRetitle()
    await act(async () => dialog().getByText('末班车不停').click())
    await press('用这个章名')
    await expect.element(dialog().getByText('这一章还在批量写作里，写完再改。')).toBeVisible()
    expect(titleInLibrary()).toBe(BLUEPRINT.title)
  })

  it('失败时说明原因和章名没动，重试能拿到候选', async () => {
    modelReplies(async () => { throw authorError(shown('zh-CN'), { note: note('模型没有回应。', 'No reply.', '応答がありません。') }) })
    await openRetitle()
    await expect.element(dialog().getByText('章名没动。')).toBeVisible()
    modelReplies()
    await press('重试')
    await expect.element(option('末班车不停')).toBeVisible()
  })

  it('错误说明已经写了作品没变时，不再重复说章名没动', async () => {
    modelReplies(async () => { throw authorError(shown('zh-CN'), { code: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' }) })
    await openRetitle()
    await expect.element(dialog().getByText(/^作品内容没有变动。提示词超出了模型能接受的长度/u)).toBeVisible()
    expect(dialog().getByText('章名没动。').query()).toBeNull()
  })

  it('没有能用的候选时说明章名没动', async () => {
    modelReplies(async () => ({ currentTitle: BLUEPRINT.title, titles: [] }))
    await openRetitle()
    await expect.element(dialog().getByText('这次没拟出能用的章名，章名没动。')).toBeVisible()
  })

  it('生成中取消：对话框关闭，晚到的候选不再弹出', async () => {
    let answer!: (candidates: ChapterTitleCandidates) => void
    modelReplies(() => new Promise(resolve => { answer = resolve }))
    await openRetitle()
    await expect.element(dialog().getByText('正在读本章正文…')).toBeVisible()
    await press('取消')
    await act(async () => answer({ currentTitle: BLUEPRINT.title, titles: TITLES }))
    expect(dialog().query()).toBeNull()
    expect(titleInLibrary()).toBe(BLUEPRINT.title)
  })

  it.each([
    ['已定稿', () => { backend.addDraft({ status: 'finalized' }) }],
    ['有恢复候选', () => { backend.addDraft({ status: 'draft' }); backend.state.recoveryCandidates = [{ chapterNumber: 3 }] }],
    ['没有蓝图', () => { backend.addDraft({ status: 'draft' }); backend.state.blueprint = null }],
  ])('%s的章没有这一项', async (_label, seed) => {
    seed()
    await mount()
    await openDraft(backend.state.drafts[0].id)
    const items = await moreItems()
    expect(items).toContain('复制本章正文')
    expect(items).not.toContain(RETITLE)
  })

  it('正文为空时这一项置灰', async () => {
    const draft = backend.addDraft({ status: 'draft', content: ' ' })
    await mount()
    await openDraft(draft.id)
    await click('更多操作')
    await expect.element(page.getByRole('menuitem', { name: RETITLE })).toBeDisabled()
  })
})

describe('定稿确认框里的章名', () => {
  it('写出将定下来的章名，从这里重拟后回到确认框，显示新章名', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await chooseMore('定稿…')
    const confirm = page.getByRole('dialog', { name: '定稿第 3 章？' })
    await expect.element(confirm.getByText(`章名：《${BLUEPRINT.title}》`)).toBeVisible()
    await act(async () => confirm.getByRole('button', { name: '按正文重拟', exact: true }).click())
    await act(async () => dialog().getByText('末班车不停').click())
    await press('用这个章名')
    await expect.element(confirm.getByText('章名：《末班车不停》')).toBeVisible()
    await act(async () => confirm.getByRole('button', { name: '确认定稿', exact: true }).click())
    await vi.waitFor(() => expect(chapterWorkflow.createFinalizeWorkflow).toHaveBeenCalledOnce())
    expect(vi.mocked(chapterWorkflow.createFinalizeWorkflow).mock.calls[0][0].snapshot?.chapterTitle).toBe('末班车不停')
  })

  it('放弃重开稿时，蓝图章名和原定稿不同就说清楚', async () => {
    const final = backend.addDraft({ status: 'finalized', chapterTitle: BLUEPRINT.title })
    const reopened = backend.addDraft({ status: 'draft', version: 2, ...reopenOf(final) })
    backend.state.blueprint = { ...BLUEPRINT, title: '末班车不停' }
    await mount()
    await openDraft(reopened.id)
    await chooseMore('放弃修改…')
    await expect.element(page.getByText(`章名保持《末班车不停》，已定稿的文件里仍是《${BLUEPRINT.title}》。`)).toBeVisible()
  })
})
