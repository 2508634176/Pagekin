import { beforeEach, describe, expect, it, vi } from 'vitest'

import { isChapterViewTab, isProseDocumentTab } from '../../components/stage/chapter/chapter-tab-routing'
import { translate } from '../../i18n/core'
import type { ProjectData } from '../../shared/ipc-channels'
import { buildUnsavedEdits, type LedgerEntry, type UnsavedEdits } from '../../shared/unsaved-edits'
import { saveDirtyEditorChangesForExit, useEditorStore } from '../editor-store'
import { useLocaleStore } from '../locale-store'
import { readUnsavedEditsToRestore, restoreUnsavedEdits } from '../unsaved-edits-restore'

const { answer } = vi.hoisted(() => ({ answer: vi.fn() }))
vi.mock('../../services/ipc-client', () => ({
  ipc: { invoke: answer, invokeWithProjectSession: (_session: unknown, channel: string, ...args: unknown[]) => answer(channel, ...args) },
}))

const SESSION = { projectId: 'book', projectPath: 'C:\\novels\\灯塔', leaseId: 'lease' }
const CONFIG = { genre: '悬疑', narrativePOV: 'first_person', coreOutline: '旧大纲' }
const PROJECT = { path: SESSION.projectPath, novelConfig: CONFIG } as unknown as ProjectData
let saved: Record<string, unknown>

async function restore(edits: Partial<UnsavedEdits>) {
  saved['unsaved-edits:read'] = { version: 1, tabs: [], ledgers: [], ...edits }
  const pending = await readUnsavedEditsToRestore(PROJECT, SESSION)
  const restored = restoreUnsavedEdits(pending)
  restored.openTabs()
  return restored
}
const ledger = (key: string) => JSON.parse(useEditorStore.getState().draftLedgers[key]).projects as LedgerEntry[]

beforeEach(() => {
  saved = { 'db:draft-get-full': null, 'db:project-core-get': { premise: '旧前提' } }
  answer.mockReset()
  answer.mockImplementation(async (channel: string) => {
    if (!(channel in saved)) throw new Error(`unexpected ${channel}`)
    return saved[channel]
  })
  useLocaleStore.setState({ locale: 'zh-CN', text: translate.bind(null, 'zh-CN') as never })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
})

describe('把留存放回编辑器', () => {
  it('架构接回可编辑的标签，删掉的稿子给只读副本，显示第一个', async () => {
    await restore({ tabs: [
      { kind: 'resource', uri: 'ai-novel://core/premise', name: '故事前提', content: '新前提', savedContent: '旧前提' },
      { kind: 'resource', uri: 'ai-novel://draft/9', name: '第 9 章', content: '删掉的稿子', savedContent: '旧' },
    ] })
    const { tabs, activeTabId } = useEditorStore.getState()
    expect(tabs).toEqual([
      expect.objectContaining({ type: 'arch-file', filePath: 'ai-novel://core/premise', content: '新前提', savedContent: '旧前提', dirty: true }),
      expect.objectContaining({ type: 'chapter', name: '第 9 章 · 未保存副本', content: '删掉的稿子', dirty: true, unsavedCopy: true }),
    ])
    expect(activeTabId).toBe(tabs[0].id)
    expect(isProseDocumentTab(tabs[1]) && !isChapterViewTab(tabs[1])).toBe(true)
  })

  it('副本留着不管，再次崩溃后还在，名字不会越加越长', async () => {
    await restore({ tabs: [{ kind: 'copy', name: '资料', content: '没存的资料' }] })
    const again = buildUnsavedEdits({ projectKeys: new Set([SESSION.projectPath]), tabs: useEditorStore.getState().tabs, ledgers: {}, rosterRevisions: new Map() })
    useEditorStore.setState({ tabs: [], activeTabId: null })
    await restore(again!)
    expect(useEditorStore.getState().tabs).toEqual([expect.objectContaining({ name: '资料 · 未保存副本', content: '没存的资料', dirty: true })])
  })

  it('有副本时不能保存并退出，说清要先复制再关闭', async () => {
    await restore({ tabs: [{ kind: 'copy', name: '资料', content: '没存的资料' }] })
    await expect(saveDirtyEditorChangesForExit(SESSION.projectPath)).rejects.toMatchObject({
      message: expect.stringContaining('是未保存副本，不能保存'),
    })
  })

  it.each([
    ['config', '设定', { baseValue: CONFIG, draftValue: { ...CONFIG, genre: '奇幻' } }],
    ['character-editor-drafts', '角色名单', { baseValue: [], draftValue: [{ name: '林岚' }] }],
    ['chapter-card-editor', '蓝图', { blueprints: [{ chapterNumber: 2, title: '新增的章' }], dirtyChapterNumbers: [2] }],
  ] as const)('接回后还没打开那一页就保存并退出，说清去哪一页保存：%s', async (key, name, entry) => {
    const revisions = { rosterRevision: 7, identityRevision: 2 }
    saved['db:character-roster-read'] = { revision: 7, identityRevision: 2, status: 'ready', entries: [] }
    saved['db:blueprint-get-all'] = []
    await restore({ ledgers: [{ key, entry, revisions } as never] })
    await expect(saveDirtyEditorChangesForExit(SESSION.projectPath)).rejects.toMatchObject({ message: expect.stringContaining(`打开${name}保存`) })
  })

  it('设定和角色接回账本，不动别的作品，修订号一并带回', async () => {
    const other = { projectKey: 'D:\\别的', baseValue: 1, draftValue: 2 }
    useEditorStore.setState({ draftLedgers: { config: JSON.stringify({ version: 1, projects: [other] }) } })
    saved['db:character-roster-read'] = { revision: 7, identityRevision: 2, status: 'ready', entries: [] }
    const config = { baseValue: CONFIG, draftValue: { ...CONFIG, genre: '奇幻' } }
    const roster = { baseValue: [], draftValue: [{ name: '林岚' }] }
    const revisions = { rosterRevision: 7, identityRevision: 2 }
    const restored = await restore({ ledgers: [{ key: 'config', entry: config }, { key: 'character-editor-drafts', entry: roster, revisions }] })
    expect(ledger('config')).toEqual([other, { ...config, projectKey: SESSION.projectPath }])
    expect(ledger('character-editor-drafts')).toEqual([{ ...roster, projectKey: SESSION.projectPath }])
    expect(restored).toMatchObject({ config: { genre: '奇幻' }, rosterRevisions: revisions })
    expect(useEditorStore.getState().tabs).toEqual([])
  })

  it('原值变了的设定、角色、蓝图各给一份只列改动的副本', async () => {
    const card = { characterId: 'a', name: '林岚', role: 'protagonist', age: '20', relationships: '', currentState: { location: '旧港' } }
    saved['db:character-roster-read'] = { revision: 9, identityRevision: 2, status: 'ready', entries: [] }
    saved['db:blueprint-get-all'] = [{ chapterNumber: 2, title: '别处改的' }]
    await restore({ ledgers: [
      { key: 'config', entry: { baseValue: { ...CONFIG, genre: '武侠' }, draftValue: { ...CONFIG, genre: '奇幻', narrativePOV: 'multi_pov', creativeStrategy: 'deep-planning', coreOutline: 'auto' } } },
      { key: 'character-editor-drafts', entry: { baseValue: [card, { characterId: 'b', name: '沈砺' }], draftValue: [{ ...card, age: '21', relationships: JSON.stringify([{ target: '沈砺', targetCharacterId: 'b', relation: '关系类型：朋友；手写细节' }]), currentState: { location: '灯室' } }, { name: '新来的', age: '9', relationships: '{"师父":"沈砺"}' }] }, revisions: { rosterRevision: 7, identityRevision: 2 } },
      { key: 'chapter-card-editor', entry: {
        blueprints: [{ chapterNumber: 1, title: '没动过' }, { chapterNumber: 2, title: '我的题', characters: ['林岚', '沈砺'], startState: '门外' }], dirtyChapterNumbers: [2],
        savedBlueprints: [{ chapterNumber: 2, title: '旧题', characters: ['林岚'] }],
      } },
    ] })
    expect(useEditorStore.getState().draftLedgers).toEqual({})
    expect(useEditorStore.getState().tabs.map(({ name, content }) => [name, content])).toEqual([
      ['设定 · 未保存副本', '类型：奇幻\n叙事视角：多视角轮换\n核心大纲：auto\n创作策略：深度规划'],
      ['角色名单 · 未保存副本', '林岚\n年龄：21\n关系网：沈砺：关系类型：朋友；手写细节\n位置：灯室\n\n新来的\n姓名：新来的\n年龄：9\n关系网：{"师父":"沈砺"}\n\n沈砺\n已删除'],
      ['蓝图 · 未保存副本', '第 2 章\n章节标题：我的题\n出场人物：林岚、沈砺\n本章起点：门外'],
    ])
  })

  it('一处读不出来只有那一处给副本，其他照常接回', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    delete saved['db:draft-get-full']
    await restore({
      tabs: [
        { kind: 'resource', uri: 'ai-novel://draft/3', name: '第 3 章', content: '没存的', savedContent: '旧' },
        { kind: 'resource', uri: 'ai-novel://core/premise', name: '故事前提', content: '新前提', savedContent: '旧前提' },
      ],
      ledgers: [
        { key: 'config', entry: { baseValue: CONFIG, draftValue: { ...CONFIG, genre: '奇幻' } } },
        { key: 'character-editor-drafts', entry: { baseValue: [], draftValue: [{ name: '林岚' }] }, revisions: { rosterRevision: 7, identityRevision: 2 } },
        { key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 2, title: '新增的章' }], dirtyChapterNumbers: [2] } },
      ],
    })
    expect(useEditorStore.getState().tabs.map(({ name, unsavedCopy }) => [name, unsavedCopy === true])).toEqual([
      ['第 3 章 · 未保存副本', true], ['故事前提', false], ['角色名单 · 未保存副本', true], ['蓝图 · 未保存副本', true],
    ])
    expect(ledger('config')).toHaveLength(1)
    expect(logged).toHaveBeenCalledTimes(3)
    logged.mockRestore()
  })

  it('稿子已经定稿，留存给副本，不接回可编辑的标签', async () => {
    saved['db:draft-get-full'] = { id: 3, chapterNumber: 3, status: 'finalized', content: '旧' }
    await restore({ tabs: [{ kind: 'resource', uri: 'ai-novel://draft/3', name: '第 3 章', content: '没存的', savedContent: '旧' }] })
    expect(useEditorStore.getState().tabs).toEqual([expect.objectContaining({ unsavedCopy: true, content: '没存的' })])
  })

  it('已经开着的同一篇不会被盖掉，留存给副本', async () => {
    saved['db:draft-get-full'] = { id: 3, chapterNumber: 3, status: 'draft', content: '旧' }
    const uri = 'ai-novel://draft/3'
    useEditorStore.getState().openFile({ id: uri, name: '第 3 章', type: 'chapter', filePath: uri, content: '正在写的', savedContent: '旧', dirty: true, projectKey: SESSION.projectPath })
    await restore({ tabs: [{ kind: 'resource', uri, name: '第 3 章', content: '上次没存的', savedContent: '旧' }] })
    expect(useEditorStore.getState().tabs.map(tab => tab.content)).toEqual(['正在写的', '上次没存的'])
  })
})
