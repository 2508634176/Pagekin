import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { PendingFinalizedCharacterStateCandidateSummary, PendingFinalizedRelationCandidate } from '../../../../shared/finalized-continuity'
import type { ProjectSessionContext } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { EMPTY_CARD, useCharacterStore } from '../../../../stores/character-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import CharacterSuggestions from '../CharacterSuggestions'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session: ProjectSessionContext = { projectId: 'lighthouse', projectPath: 'C:/novels/lighthouse', leaseId: 'lease-1' }
const candidate: PendingFinalizedRelationCandidate = {
  candidateKey: 'fcs-relation:1', source: { draftId: 7, finalizationId: 'f-7', chapterNumber: 8, contentHash: 'h' },
  sourceId: 'lin', sourceName: '林岚', targetId: 'shen', targetName: '沈砚', value: '恩断义绝',
  evidence: { start: 3, end: 22, text: '林岚当众折断师门信物，与沈砚恩断义绝。' }, authorRelations: ['师徒'],
}

let root: Root
let host: HTMLDivElement
let pending: PendingFinalizedRelationCandidate[]
let stateSummaries: PendingFinalizedCharacterStateCandidateSummary[]
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
const originalLocale = useLocaleStore.getState()
const originalProject = useProjectStore.getState()

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === name)
const click = async (name: string) => { await act(async () => { button(name)!.click() }); await settle() }
const decisions = () => invoke.mock.calls.filter(([channel]) => channel === 'finalized-character:decide-relation-candidate').map(call => call[1] as { decision: string })

beforeEach(async () => {
  pending = [candidate]
  stateSummaries = []
  useLocaleStore.setState({ locale: 'zh-CN' })
  setActiveProjectSessionContext(session)
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId } as never })
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'finalized-character:list-relation-candidates') return pending
    if (channel === 'finalized-character:decide-relation-candidate') { pending = []; return { decision: (args[0] as { decision: string }).decision } }
    if (channel === 'finalized-character:list-state-candidates') return stateSummaries
    if (channel === 'db:character-roster-read') return { revision: 3, identityRevision: 1, entries: [] }
    return []
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {} } })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<CharacterSuggestions />))
  await settle()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setActiveProjectSessionContext(null)
  useLocaleStore.setState(originalLocale, true)
  useProjectStore.setState(originalProject, true)
})

it('列表里写明是哪两个人、第几章，计入待处理数', () => {
  expect(host.textContent).toContain('1 项待处理的角色建议')
  expect(host.querySelector('[data-kind="relation"]')?.textContent).toContain('林岚 → 沈砚 · 第 8 章')
})

it('打开后同时放作者设定、正文里的新关系和那句原文', async () => {
  await click('检查')
  const card = host.querySelector('[data-kind="relation"]')!
  expect(card.textContent).toContain('师徒')
  expect(card.textContent).toContain('恩断义绝')
  expect(card.querySelector('blockquote')?.textContent).toBe('林岚当众折断师门信物，与沈砚恩断义绝。')
})

it('采用走 accept，列表随后清空', async () => {
  await click('检查')
  await click('采用')
  expect(decisions()).toMatchObject([{ decision: 'accept', expectedAuthorRelations: ['师徒'] }])
  expect(host.querySelector('[data-kind="relation"]')).toBeNull()
})

it('保留原设定走 decline', async () => {
  await click('检查')
  await click('保留原设定')
  expect(decisions()).toMatchObject([{ decision: 'decline' }])
})

it('角色页开着且建议区为空，定稿后角色仓库重载：新建议和状态建议自动出现', async () => {
  await click('检查')
  await click('保留原设定')
  expect(host.textContent).not.toContain('林岚 → 沈砚')

  pending = [{ ...candidate, candidateKey: 'fcs-relation:2', value: '不共戴天' }]
  stateSummaries = [{ draftId: 7, candidateKey: 'state-1', finalizationId: 'f-7', characterId: 'lin', characterName: '林岚', field: 'location' }]
  await act(async () => { await useCharacterStore.getState().load(session.projectPath, session) })
  await settle()

  expect(host.querySelector('[data-kind="relation"]')?.textContent).toContain('林岚 → 沈砚 · 第 8 章')
  expect(host.textContent).toContain('2 项待处理的角色建议')
})

it('以后再说不发任何决定，建议还在列表', async () => {
  await click('检查')
  await click('以后再说')
  expect(decisions()).toEqual([])
  expect(host.querySelector('[data-kind="relation"]')?.textContent).toContain('林岚 → 沈砚')
  expect(button('采用')).toBeUndefined()
})

it.each([['这一位', 'lin'], ['对方', 'shen']])('%s的关系网有没保存的修改时不给采用，说明先保存；放弃修改后可以采用', async (_label, edited) => {
  const cards = [{ ...EMPTY_CARD, characterId: 'lin', name: '林岚', role: 'protagonist' as const, relationships: [{ target: '沈砚', targetCharacterId: 'shen', relation: '师徒' }] },
    { ...EMPTY_CARD, characterId: 'shen', name: '沈砚', relationships: [] }]
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'finalized-character:list-relation-candidates') return pending
    if (channel === 'finalized-character:decide-relation-candidate') { pending = []; return { decision: 'accept' } }
    if (channel === 'db:character-roster-read') return { revision: 3, identityRevision: 1, entries: cards }
    return []
  })
  await act(async () => { await useCharacterStore.getState().load(session.projectPath, session) })
  await settle()
  await click('检查')
  await act(async () => useCharacterStore.getState().updateField(edited, 'relationships', '没保存的关系'))
  expect(button('采用')).toBeUndefined()
  expect(host.querySelector('[data-kind="relation"]')?.textContent).toContain('先保存角色，再采用')
  expect(button('保留原设定')!.disabled).toBe(false)

  await act(async () => useCharacterStore.getState().updateField(edited, 'background', '没保存的背景'))
  await act(async () => useCharacterStore.getState().discardDraft(session.projectPath, session))
  await click('采用')
  expect(decisions()).toMatchObject([{ decision: 'accept' }])
})

it('保存角色之后重新读状态建议，已经不能采用的不留在列表里', async () => {
  stateSummaries = [{ draftId: 7, candidateKey: 'state-1', finalizationId: 'f-7', characterId: 'lin', characterName: '林岚', field: 'location' }]
  await act(async () => { await useCharacterStore.getState().load(session.projectPath, session) })
  await settle()
  expect(host.querySelector('[data-kind="state"]')).not.toBeNull()
  stateSummaries = []
  await act(async () => useCharacterStore.setState(state => ({ rosterRevision: (state.rosterRevision ?? 0) + 1 })))
  await settle()
  expect(host.querySelector('[data-kind="state"]')).toBeNull()
})
