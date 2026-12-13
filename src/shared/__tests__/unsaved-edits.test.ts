import { describe, expect, it } from 'vitest'

import { buildUnsavedEdits, LEDGER_KEYS, ledgerEntries, type EditorTabSource } from '../unsaved-edits'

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
