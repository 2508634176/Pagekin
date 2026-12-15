import { describe, expect, it } from 'vitest'

import { buildUnsavedEdits, LEDGER_KEYS, ledgerEntries, planRestore, type EditorTabSource, type SavedWork, type UnsavedEdits, type UnsavedLedger, type UnsavedTab } from '../unsaved-edits'

const BOOK = 'C:\\novels\\灯塔'
const prose: EditorTabSource = {
  name: '第 3 章', type: 'chapter', projectKey: BOOK, filePath: 'ai-novel://draft/3', content: '改过的正文', savedContent: '原文', dirty: true,
}
const ledger = (...projects: object[]) => JSON.stringify({ version: 1, projects })

function build({ tabs = [], draftLedgers = {}, keys = [BOOK], rosterRevisions = new Map() }: {
  tabs?: EditorTabSource[]
  draftLedgers?: Record<string, string>
  keys?: string[]
  rosterRevisions?: Parameters<typeof buildUnsavedEdits>[0]['rosterRevisions']
}) {
  const ledgers = Object.fromEntries(LEDGER_KEYS.map(key => [key, draftLedgers[key] ? ledgerEntries(key, draftLedgers[key]) : []]))
  return buildUnsavedEdits({ projectKeys: new Set(keys), tabs, ledgers, rosterRevisions })
}

describe('未保存内容的留存范围', () => {
  it('正文和架构文件的修改连同已保存的原文一起留', () => {
    const architecture = { ...prose, name: '核心设定', type: 'arch-file', filePath: 'ai-novel://core/premise' }
    expect(build({ tabs: [prose, architecture] })?.tabs).toEqual([
      { kind: 'resource', uri: 'ai-novel://draft/3', name: '第 3 章', content: '改过的正文', savedContent: '原文' },
      { kind: 'resource', uri: 'ai-novel://core/premise', name: '核心设定', content: '改过的正文', savedContent: '原文' },
    ])
  })

  it('知识库副本和恢复候选的修改只留内容', () => {
    expect(build({ tabs: [
      { name: '知识库', type: 'knowledge', projectKey: BOOK, dirty: true, knowledgeDraft: { content: '改过的资料' } },
      { ...prose, name: '恢复候选', filePath: 'ai-novel://recovery/abc' },
    ] })?.tabs).toEqual([
      { kind: 'copy', name: '知识库', content: '改过的资料' },
      { kind: 'copy', name: '恢复候选', content: '改过的正文' },
    ])
  })

  it.each([
    ['没有改过的标签', { ...prose, dirty: false }],
    ['别的作品的标签', { ...prose, projectKey: 'C:\\novels\\别的书' }],
    ['规划恢复稿', { ...prose, type: 'arch-file', planningRecovery: {} }],
    ['内容记在账本里的角色页', { name: '角色', type: 'character', projectKey: BOOK, dirty: true, content: '' }],
  ] satisfies Array<[string, EditorTabSource]>)('%s不留', (_name, tab) => {
    expect(build({ tabs: [tab] })).toBeNull()
  })

  it('三种账本只留这本作品的那一项，不带作品路径', () => {
    const edits = build({
      draftLedgers: {
        'character-editor-drafts': ledger({ projectKey: BOOK, baseValue: [{ name: '林岚' }], draftValue: [{ name: '林岚', age: '29' }] }),
        config: ledger({ projectKey: 'C:\\novels\\别的书', baseValue: { genre: '悬疑' }, draftValue: { genre: '科幻' } }, { projectKey: BOOK, baseValue: { genre: '悬疑' }, draftValue: { genre: '奇幻' } }),
        'chapter-card-editor': ledger({ projectKey: BOOK, blueprints: [{ chapterNumber: 5 }], dirtyChapterNumbers: [5] }),
      },
      rosterRevisions: new Map([[BOOK, { rosterRevision: 7, identityRevision: 2 }]]),
    })
    expect(edits?.ledgers).toEqual([
      { key: 'character-editor-drafts', entry: { baseValue: [{ name: '林岚' }], draftValue: [{ name: '林岚', age: '29' }] }, revisions: { rosterRevision: 7, identityRevision: 2 } },
      { key: 'config', entry: { baseValue: { genre: '悬疑' }, draftValue: { genre: '奇幻' } } },
      { key: 'chapter-card-editor', entry: { blueprints: [{ chapterNumber: 5 }], dirtyChapterNumbers: [5] } },
    ])
    expect(JSON.stringify(edits)).not.toContain('novels')
  })

  it('只换了头像时角色账本里的占位项不留', () => {
    const cards = [{ name: '林岚' }]
    expect(build({ draftLedgers: { 'character-editor-drafts': ledger({ projectKey: BOOK, baseValue: cards, draftValue: cards }) } })).toBeNull()
  })

  it('同一部作品的两份目录都有未保存内容时两边都留', () => {
    const copy = 'D:\\备份\\灯塔'
    const edits = build({
      keys: [BOOK, copy],
      tabs: [prose, { ...prose, projectKey: copy, content: '副本里改的正文' }],
      draftLedgers: { config: ledger({ projectKey: BOOK, baseValue: 1, draftValue: 2 }, { projectKey: copy, baseValue: 1, draftValue: 3 }) },
    })
    expect(edits?.tabs.map(tab => tab.content)).toEqual(['改过的正文', '副本里改的正文'])
    expect(edits?.ledgers.map(({ entry }) => entry.draftValue)).toEqual([2, 3])
  })
})

describe('重新打开时怎么处理留存', () => {
  const uri = 'ai-novel://draft/3'
  const tab: UnsavedTab = { kind: 'resource', uri, name: '第 3 章', content: '新', savedContent: '旧' }
  const copy: UnsavedTab = { kind: 'copy', name: '第 3 章', content: '新' }
  const saved = (changes: Partial<SavedWork> = {}): SavedWork => ({ resources: new Map(), openLedgers: new Set(), ...changes })
  const resource = (content: string, editable = true) => saved({ resources: new Map([[uri, { content, editable }]]) })
  const edits = (changes: Partial<UnsavedEdits>): UnsavedEdits => ({ version: 1, tabs: [], ledgers: [], ...changes })

  it.each([
    ['原文没变就接回', resource('旧'), [tab]],
    ['已经存进去了就丢掉', resource('新'), []],
    ['已经存进去又变成只读也丢掉', resource('新', false), []],
    ['原文变了给副本', resource('别的'), [copy]],
    ['稿子变成只读给副本', resource('旧', false), [copy]],
    ['稿子被删了给副本', saved(), [copy]],
  ])('%s', (_name, work, tabs) => {
    expect(planRestore(edits({ tabs: [tab] }), work).tabs).toEqual(tabs)
  })

  it('同一篇有两份未保存内容时，第二份给副本，顺序不变', () => {
    const second: UnsavedTab = { ...tab, content: '另一份' }
    const old: UnsavedTab = { kind: 'copy', name: '旧副本', content: '留着' }
    expect(planRestore(edits({ tabs: [old, tab, second] }), resource('旧')).tabs)
      .toEqual([old, tab, { kind: 'copy', name: '第 3 章', content: '另一份' }])
  })

  const config: UnsavedLedger = { key: 'config', entry: { baseValue: { genre: '悬疑', subGenre: '' }, draftValue: { genre: '奇幻', subGenre: '' } } }
  const roster: UnsavedLedger = { key: 'character-editor-drafts', entry: { baseValue: [], draftValue: [{ name: '林岚' }] }, revisions: { rosterRevision: 7, identityRevision: 2 } }
  const cards = (title: string, withSaved = true): UnsavedLedger => ({ key: 'chapter-card-editor', entry: {
    blueprints: [{ chapterNumber: 1, title: '没动' }, { chapterNumber: 2, title }], dirtyChapterNumbers: [2],
    ...(withSaved ? { savedBlueprints: [{ title: '旧题', chapterNumber: 2, startState: '' }] } : {}),
  } })
  const rosterAt = (rosterRevision: number, list: unknown = []) => saved({ roster: { cards: list, revisions: { rosterRevision, identityRevision: 2 } } })

  it.each([
    ['设定：基线没变，字段顺序和空字段不算变', config, saved({ config: { genre: '悬疑' } }), 'reconnect'],
    ['设定：已经存进去了', config, saved({ config: { genre: '奇幻' } }), 'drop'],
    ['设定：别处改过', config, saved({ config: { genre: '武侠' } }), 'copy'],
    ['设定：本次已有未保存的设定', config, saved({ config: { genre: '悬疑' }, openLedgers: new Set(['config']) }), 'copy'],
    ['角色：修订号没变', roster, rosterAt(7), 'reconnect'],
    ['角色：修订号变了', roster, rosterAt(8), 'copy'],
    ['角色：修订号相同但名单不是原来那份', roster, rosterAt(7, [{ name: '沈砺' }]), 'copy'],
    ['角色：名单读不出来', roster, saved(), 'copy'],
    ['角色：留存里没有修订号', { ...roster, revisions: { rosterRevision: null, identityRevision: null } }, rosterAt(7), 'copy'],
    ['角色：已经存进去了', roster, rosterAt(8, [{ name: '林岚' }]), 'drop'],
    ['蓝图：只看改过的章，别的章变了不影响', cards('新题'), saved({ blueprints: [{ chapterNumber: 1, title: '后台改过' }, { chapterNumber: 2, title: '旧题' }] as never }), 'reconnect'],
    ['蓝图：改过的章在别处变了', cards('新题'), saved({ blueprints: [{ chapterNumber: 2, title: '又一题' }] as never }), 'copy'],
    ['蓝图：已经存进去了', cards('新题'), saved({ blueprints: [{ chapterNumber: 2, title: '新题' }] as never }), 'drop'],
    ['蓝图：新增的章现在仍没有', cards('新题', false), saved({ blueprints: [] }), 'reconnect'],
    ['蓝图：读不出来', cards('新题', false), saved(), 'copy'],
    ['蓝图：新增的章后来有了', cards('新题', false), saved({ blueprints: [{ chapterNumber: 2, title: '别处写的' }] as never }), 'copy'],
  ] as [string, UnsavedLedger, SavedWork, string][])('%s', (_name, ledger, work, outcome) => {
    const plan = planRestore(edits({ ledgers: [ledger] }), work)
    expect(plan.ledgers).toEqual(outcome === 'reconnect' ? [ledger] : [])
    expect(plan.changedLedgers).toEqual(outcome === 'copy' ? [ledger] : [])
  })
})
