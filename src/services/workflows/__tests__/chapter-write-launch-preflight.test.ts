import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLLMStore } from '../../../stores/llm-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { chapterWriteFormFromPrefill, launchChapterWrite } from '../../chapter-write-launch'

vi.mock('../../authoritative-chapter-sequence', () => ({ readWritableChapters: async () => ({ writable: [2] }) }))
vi.mock('../../workflow-guards', () => ({ guardChapterWriting: async () => ({ ok: true }) }))
const created = vi.hoisted(() => [] as unknown[])
vi.mock('../chapter-workflow', () => ({ createChapterWorkflow: (info: unknown) => { created.push(info); return { id: 'w', title: 'w', steps: [] } } }))

const session = { projectId: 'novel', leaseId: 'lease', projectPath: 'C:/novel' }
const invoke = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', { aiNovelAPI: { invoke } })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId } as never })
  useLLMStore.setState({ models: [{ id: 'writer', purposes: ['generation'] } as never] })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useLLMStore.setState({ models: [] })
})

it('写前一致性预检拿去和回执比对的蓝图带着已保存的衔接字段', async () => {
  const bridge = { startState: '林舟刚逃出地牢', mustAvoid: '不要揭示苏晚的身份' }
  const persisted = { chapterNumber: 2, title: '雨夜', role: '发展', purpose: '', keyEvents: '', characters: ['林舟'], suspenseHook: '', userGuidance: '', notes: '', ...bridge }
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'db:blueprint-get') return persisted
    if (channel === 'db:blueprint-relationship-hints') useProjectStore.setState({ currentProject: null })
    return []
  })
  const outcome = await launchChapterWrite({
    session, form: chapterWriteFormFromPrefill({ ...persisted, characters: '林舟' }, 2000), generationModelId: 'writer',
    wordsPerChapter: 2000, ignoreFindingsOnce: false, locale: 'zh-CN',
  })
  expect(outcome).toEqual({ kind: 'stale' })
  const hints = invoke.mock.calls.find(([channel]) => channel === 'db:blueprint-relationship-hints')
  expect(hints).toContainEqual([expect.objectContaining(bridge)])
})

it('从写章弹层开写时，衔接字段随章节信息进入写章工作流', async () => {
  created.length = 0
  const bridge = { startState: '林舟刚逃出地牢', endState: '两人在渡口会合', mustAvoid: '不要揭示苏晚的身份', povCharacter: '林舟' }
  invoke.mockImplementation(async () => [])
  const startWorkflow = vi.fn(async () => 'run')
  useWorkflowStore.setState({ startWorkflow })
  const form = chapterWriteFormFromPrefill({ chapterNumber: 2, title: '雨夜', characters: '林舟', ...bridge }, 2000)
  const launch = { session, generationModelId: 'writer', wordsPerChapter: 2000, ignoreFindingsOnce: true, locale: 'zh-CN' as const }
  await launchChapterWrite({ ...launch, form })
  await launchChapterWrite({ ...launch, form: chapterWriteFormFromPrefill({ chapterNumber: 2, title: '雨夜', characters: '林舟' }, 2000) })
  expect(created[0]).toMatchObject(bridge)
  for (const key of Object.keys(bridge)) expect(created[1]).not.toHaveProperty(key)
  expect(startWorkflow).toHaveBeenCalledTimes(2)
})

it('人物状态读不出来时，定稿事实的死亡提醒照常拦一次，并在日志里说明', async () => {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'db:character-continuity-preflight-nodes') throw new Error('IPC_HANDLER_FAILED')
    if (channel === 'db:continuity-list-before') return [{ draftId: 1, chapterNumber: 1, chapterTitle: '', chapterNotes: '', sourceStatus: 'current',
      facts: [{ category: 'character-state', entities: ['林舟'], statement: '林舟已经死亡。', sourceChapter: 1, evidence: '林舟倒下了。' }] }]
    return []
  })
  const addLog = vi.fn()
  useWorkflowStore.setState({ addLog })
  const outcome = await launchChapterWrite({ session, form: chapterWriteFormFromPrefill({ chapterNumber: 2, title: '雨夜', characters: '林舟' }, 2000), generationModelId: 'writer',
    wordsPerChapter: 2000, ignoreFindingsOnce: false, locale: 'zh-CN' })
  expect(outcome).toMatchObject({ kind: 'preflight', preflight: { findings: [{ chapterNumber: 2, sourceChapter: 1 }] } })
  expect(addLog).toHaveBeenCalledWith('info', '一致性证据暂时不可用；本次创作仍会继续。')
})
