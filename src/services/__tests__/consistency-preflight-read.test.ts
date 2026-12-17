import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../ipc-client', () => ({ ipc: { invokeWithProjectSession: invoke } }))

import { readConsistencyPreflight } from '../consistency-preflight'

const session = { projectId: 'project-A', leaseId: 'lease-A', projectPath: 'C:/projects/A' }
const BLUEPRINT = {
  chapterNumber: 2, title: '新的清晨', role: '发展', purpose: '主角拜访证人', keyEvents: '主角前往车站。',
  characters: ['林岚', '顾舟'], suspenseHook: '证人突然失踪。', userGuidance: '', notes: '',
}
const PROJECTION = [{
  draftId: 7, chapterNumber: 1, chapterTitle: '午夜怀表', chapterNotes: '银色怀表仍待调查。', sourceStatus: 'current',
  facts: [{ category: 'character-state', entities: ['顾舟'], statement: '顾舟已经死亡。', sourceChapter: 1, evidence: '表盖内侧刻着一组陌生坐标。' }],
}]

const REJECTIONS = [
  ['master 的原文', new Error("Error invoking remote method 'db:x': SqliteError: database disk image is malformed")],
  ['迁移后的通用码', new Error('IPC_HANDLER_FAILED')],
] as const

function answer(failing: string | undefined, rejection: Error) {
  invoke.mockImplementation(async (_session: unknown, channel: string) => {
    if (channel === failing) throw rejection
    if (channel === 'db:consistency-exemption-list') return []
    if (channel === 'db:blueprint-relationship-hints') return hints
    if (channel === 'db:character-continuity-preflight-nodes') return nodes
    if (channel === 'finalized-character:list-relation-candidates') return []
    if (channel === 'db:continuity-list-before') return PROJECTION
    throw new Error(`unexpected ${channel}`)
  })
}

let nodes: unknown[] = [], hints: Record<number, unknown> = {}
beforeEach(() => { invoke.mockReset(); nodes = []; hints = { 2: [{ characterId: 'c-1' }] } })

describe('一致性预检的判定不变', () => {
  it('读得到数据时按数据给出结论', async () => {
    answer(undefined, new Error('unused'))
    const result = await readConsistencyPreflight(session, [BLUEPRINT])
    expect(result.findings).toEqual([expect.objectContaining({ chapterNumber: 2, sourceChapter: 1, severity: 'warning' })])
  })

  it('蓝图没有关系提示时也读人物状态，死亡提醒带上人物编号供「去看这个角色」使用', async () => {
    hints = {}
    nodes = [{ eventId: 'e1', subjectId: 'lin', subjectName: '林岚', aspect: 'physicalState', value: '已死', effectiveChapter: 1, seq: 1, draftId: 1, quote: null,
      provenance: { kind: 'derived', source: { draftId: 1, finalizationId: 'f1', chapterNumber: 1, contentHash: 'a'.repeat(64) } } }]
    answer(undefined, new Error('unused'))
    const { findings } = await readConsistencyPreflight(session, [BLUEPRINT])
    expect(findings).toContainEqual(expect.objectContaining({ stableFactKey: 'death:1:lin', chapterNumber: 2, characterId: 'lin', evidence: '已死' }))
  })

  it.each(REJECTIONS)('关系提示与待定关系读不出来时只少这一类提示（%s）', async (_name, rejection) => {
    answer(undefined, rejection)
    const expected = await readConsistencyPreflight(session, [BLUEPRINT])
    for (const failing of ['db:blueprint-relationship-hints', 'finalized-character:list-relation-candidates']) {
      answer(failing, rejection)
      expect(await readConsistencyPreflight(session, [BLUEPRINT]), failing).toEqual(expected)
    }
  })

  it.each(REJECTIONS)('人物状态读不出来时仍按定稿事实提醒，并标明状态没读到（%s）', async (_name, rejection) => {
    answer('db:character-continuity-preflight-nodes', rejection)
    const result = await readConsistencyPreflight(session, [BLUEPRINT])
    expect(result.findings).toEqual([expect.objectContaining({ chapterNumber: 2, sourceChapter: 1 })])
    expect(result.statesUnread).toBe(true)
  })

  it.each(REJECTIONS)('豁免与连续性记录读不出来时预检照实失败（%s）', async (_name, rejection) => {
    for (const failing of ['db:consistency-exemption-list', 'db:continuity-list-before']) {
      answer(failing, rejection)
      await expect(readConsistencyPreflight(session, [BLUEPRINT]), failing).rejects.toBe(rejection)
    }
  })
})
