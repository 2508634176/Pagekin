/* eslint-disable react-refresh/only-export-components */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { CharacterProposalBatch } from '../../../shared/character-proposal'
import { createCharacterProposalChoices, type CharacterProposalChoices } from '../../../services/character-proposal-choices'
import { useLocaleStore } from '../../../stores/locale-store'
import { CharacterProposalSelectionPanel } from '../CharacterProposalSelectionPanel'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const architectureBatch: CharacterProposalBatch = {
  proposalBatchId: 'cpb:architecture', revision: 2, status: 'pending-approval',
  source: { kind: 'generation', inputKind: 'architecture', handle: { projectId: 'p', epoch: 'e', rootActionId: 'r', runId: 'run' }, artifacts: [{ artifactId: 'a', revision: 1, textHash: 'h' }] },
  items: [{ selectionKey: 'shen', sourceId: 'run:shen', fields: { name: '沈砚', role: 'supporting', background: '旧港的船医。' },
    relationships: [{ targetName: '林岚', relation: '旧识' }], resolution: { status: 'unresolved', candidateIds: [] } }],
}

let root: Root
let host: HTMLDivElement
let latest: CharacterProposalChoices
const identities = [{ characterId: 'heroine', name: '林岚', role: 'protagonist' }]
const originalLocale = useLocaleStore.getState()

function Host() {
  const [choices, setChoices] = useState(() => createCharacterProposalChoices(architectureBatch, identities))
  return <CharacterProposalSelectionPanel batch={architectureBatch}
    choices={choices} onChange={next => { latest = next; setChoices(next) }} />
}

const relationBox = () => [...host.querySelectorAll('label')].find(label => label.textContent?.includes('沈砚 → 林岚：旧识'))!.querySelector('input')!

beforeEach(async () => {
  latest = createCharacterProposalChoices(architectureBatch, identities)
  useLocaleStore.setState({ locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Host />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useLocaleStore.setState(originalLocale, true)
})

it('运行侧页的架构提议同样能采用指向已有角色的关系，带上目标角色', async () => {
  expect(relationBox().disabled).toBe(false)
  expect(relationBox().checked).toBe(true)
  expect(latest.relationships).toEqual([{ sourceSelectionKey: 'shen', targetCharacterId: 'heroine', relation: '旧识' }])
  await act(async () => { relationBox().click() })
  expect(latest.relationships).toEqual([])
})

it('源角色改成暂不采用时，指向已有角色的关系一并去掉', async () => {
  const select = host.querySelector('select')!
  await act(async () => {
    select.value = 'keep-unresolved'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(latest.relationships).toEqual([])
  expect(relationBox().disabled).toBe(true)
})

it('架构提议有 40 位候选时，每位都有采用方式，指向下一位的关系都能采用', async () => {
  const items = Array.from({ length: 40 }, (_, index) => ({ selectionKey: `slot-${index}`, sourceId: `run:slot-${index}`,
    fields: { name: `人物${index + 1}`, role: index === 0 ? 'protagonist' as const : 'supporting' as const, background: `第 ${index + 1} 位的来历。` },
    relationships: [{ targetSelectionKey: `slot-${(index + 1) % 40}`, relation: '牵连' }], resolution: { status: 'unresolved' as const, candidateIds: [] } }))
  const batch: CharacterProposalBatch = { ...architectureBatch, proposalBatchId: 'cpb:forty', items }
  await act(async () => root.render(<CharacterProposalSelectionPanel batch={batch}
    choices={createCharacterProposalChoices(batch, [])} onChange={() => {}} />))
  expect(host.querySelectorAll('select')).toHaveLength(40)
  expect(host.querySelector('[aria-label="采用方式：人物40 · slot-39"]')).not.toBeNull()
  const relations = [...host.querySelectorAll('label')].filter(label => label.textContent?.includes('：牵连'))
  expect(relations).toHaveLength(40)
  expect(relations.every(label => label.querySelector('input')!.disabled === false)).toBe(true)
  expect(relations.some(label => label.textContent === '人物40 → 人物1：牵连')).toBe(true)
})

it('日文界面下规划资料提议保留规范角色值并展示一致的日文标签与编辑无障碍名', async () => {
  const planningBatch: CharacterProposalBatch = {
    ...architectureBatch,
    proposalBatchId: 'cpb:planning',
    source: {
      kind: 'generation',
      inputKind: 'planning-material',
      handle: { projectId: 'p', epoch: 'e', rootActionId: 'r', runId: 'run' },
      artifacts: [{ artifactId: 'a', revision: 1, textHash: 'h' }],
    },
    items: [
      {
        selectionKey: 'cand-1',
        sourceId: 'material:1',
        fields: { name: '林舟', role: 'protagonist', background: '旧港の調査員。' },
        relationships: [{ targetName: '沈硯', relation: '協力者' }],
        resolution: { status: 'unresolved', candidateIds: [] },
      },
      {
        selectionKey: 'cand-2',
        sourceId: 'material:1',
        fields: { name: '黒幕', role: 'antagonist' },
        relationships: [],
        resolution: { status: 'unresolved', candidateIds: [] },
      },
      {
        selectionKey: 'cand-3',
        sourceId: 'material:1',
        fields: { name: '通行人', role: 'minor' },
        relationships: [],
        resolution: { status: 'unresolved', candidateIds: [] },
      },
    ],
  }
  const jaIdentities = [{ characterId: 'heroine', name: '林嵐', role: 'supporting' }]
  await act(async () => {
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    root.render(<CharacterProposalSelectionPanel batch={planningBatch}
      choices={createCharacterProposalChoices(planningBatch, jaIdentities)} onChange={() => {}} />)
  })

  expect(host.querySelector('section[aria-label="キャラクター候補の採用方法を一括で選択"]')).not.toBeNull()
  expect(host.textContent).toContain('林舟 · 主人公')
  expect(host.textContent).toContain('黒幕 · 敵対者')
  expect(host.textContent).toContain('通行人 · 端役')
  expect(host.textContent).toContain('林嵐 · 脇役')
  expect(host.textContent).toContain('（相手が未確定のため、関係は保留）')

  const roleSelect = host.querySelector<HTMLSelectElement>('select[aria-label="候補の役割を編集：cand-1"]')!
  expect(roleSelect).not.toBeNull()
  expect([...roleSelect.options].map(option => [option.value, option.textContent])).toEqual([
    ['protagonist', '主人公'],
    ['antagonist', '敵対者'],
    ['supporting', '脇役'],
    ['minor', '端役'],
  ])
  expect(host.querySelector('input[aria-label="候補の名前を編集：cand-1"]')).not.toBeNull()
})

it('定稿提议默认暂不采用并展示来源章号、状态摘要与过滤占位符的导入状态', async () => {
  const finalizedBatch: CharacterProposalBatch = {
    proposalBatchId: 'cpb:finalized-state',
    revision: 5,
    status: 'pending-approval',
    source: {
      kind: 'finalized-generation',
      handle: { projectId: 'p', epoch: 'e', rootActionId: 'r', runId: 'run' },
      artifact: { artifactId: 'a', revision: 1, textHash: 'h' },
    },
    items: [{
      selectionKey: 'update:0',
      sourceId: 'import-abc:artifact-1:update:0',
      fields: { name: '林岚' },
      relationships: [],
      rawValue: {
        selectionKey: 'update:0',
        displayName: '林岚',
        originalText: '林岚',
        candidateIds: ['heroine'],
        currentState: { location: '灯塔顶层', recentEvents: '点燃雾灯' },
        evidence: { start: 0, end: 11, text: '林岚在灯塔顶层点燃雾灯' },
        rawValue: {},
        reason: 'name-only',
      },
      resolution: { status: 'unresolved', candidateIds: ['heroine'] },
    }],
  }
  await act(async () => {
    root.render(<CharacterProposalSelectionPanel batch={finalizedBatch}
      choices={createCharacterProposalChoices(finalizedBatch, identities)}
      sourceChapter={3} onChange={() => {}} />)
  })

  const select = host.querySelector<HTMLSelectElement>('select[aria-label="采用方式：林岚 · update:0"]')!
  expect(select.value).toBe('keep-unresolved')
  expect(host.textContent).toContain('第 3 章')
  expect(host.textContent).toContain('位置：灯塔顶层')
  expect(host.textContent).toContain('近期事件：点燃雾灯')
  expect(host.textContent).not.toContain('import-abc:artifact-1')

  const importBatch: CharacterProposalBatch = {
    proposalBatchId: 'cpb:import-state',
    revision: 6,
    status: 'pending-approval',
    source: { kind: 'import', operationId: 'import-op' },
    items: [{
      selectionKey: 'import:0',
      sourceId: 'import-op:0',
      fields: { name: '沈砚', role: 'supporting', background: '旧港船医' },
      relationships: [],
      rawValue: {
        name: '沈砚',
        currentState: {
          location: '旧港诊所',
          powerLevel: '（待确认）',
          physicalState: '疲惫',
          mentalState: '(unknown)',
          keyItems: '',
          recentEvents: '',
          updatedAtChapter: 999,
        },
      },
      resolution: { status: 'unresolved', candidateIds: [] },
    }],
  }
  await act(async () => {
    root.render(<CharacterProposalSelectionPanel batch={importBatch}
      choices={createCharacterProposalChoices(importBatch, identities)}
      onChange={() => {}} />)
  })
  expect(host.textContent).toContain('位置：旧港诊所')
  expect(host.textContent).toContain('身体状态：疲惫')
  expect(host.textContent).not.toContain('（待确认）')
  expect(host.textContent).not.toContain('(unknown)')
  expect(host.textContent).not.toContain('第 999 章')
})

it('导入角色提议在三种界面语言下同时展示别名与当前状态，无别名时不渲染别名区', async () => {
  const importBatch: CharacterProposalBatch = {
    proposalBatchId: 'cpb:import-aliases',
    revision: 8,
    status: 'pending-approval',
    source: { kind: 'import', operationId: 'import-op-aliases' },
    items: [
      {
        selectionKey: 'import:0',
        sourceId: 'import-op-aliases:0',
        fields: { name: '陈九', role: 'supporting', background: '旧港当铺掌柜' },
        relationships: [],
        rawValue: {
          name: '陈九',
          aliases: ['陈九爷', '老陈', '陈九'],
          currentState: {
            location: '旧港当铺',
            powerLevel: '（待确认）',
            physicalState: '右肩带伤',
            mentalState: '警觉',
            keyItems: '青铜账簿',
            recentEvents: '与林岚秘密接头',
            updatedAtChapter: 0,
          },
        },
        resolution: { status: 'unresolved', candidateIds: [] },
      },
      {
        selectionKey: 'import:1',
        sourceId: 'import-op-aliases:1',
        fields: { name: '林岚', role: 'protagonist', background: '旧港调查员' },
        relationships: [],
        rawValue: { name: '林岚' },
        resolution: { status: 'unresolved', candidateIds: ['heroine'] },
      },
    ],
  }

  await act(async () => {
    useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
    root.render(<CharacterProposalSelectionPanel batch={importBatch}
      choices={createCharacterProposalChoices(importBatch, identities)} onChange={() => {}} />)
  })
  const cards = [...host.querySelectorAll('div.block.space-y-2')]
  expect(cards).toHaveLength(2)
  const [chenCard, linCard] = cards
  expect(chenCard!.textContent).toContain('别名：')
  expect(chenCard!.textContent).toContain('陈九爷')
  expect(chenCard!.textContent).toContain('老陈')
  const aliasPills = [...chenCard!.querySelectorAll('span.rounded-\\[var\\(--radius-sm\\)\\]')].map(node => node.textContent)
  expect(aliasPills).toEqual(['陈九爷', '老陈'])
  expect(chenCard!.textContent).toContain('位置：旧港当铺')
  expect(chenCard!.textContent).toContain('关键物品：青铜账簿')
  expect(linCard!.textContent).not.toContain('别名：')
  expect(linCard!.textContent).toContain('已有匹配角色：林岚')

  await act(async () => {
    useLocaleStore.setState({ locale: 'en-US', interfaceLocale: 'en-US' })
    root.render(<CharacterProposalSelectionPanel batch={importBatch}
      choices={createCharacterProposalChoices(importBatch, identities)} onChange={() => {}} />)
  })
  const enCards = [...host.querySelectorAll('div.block.space-y-2')]
  expect(enCards[0]!.textContent).toContain('Aliases: ')
  expect(enCards[0]!.textContent).toContain('Location: 旧港当铺')
  expect(enCards[1]!.textContent).not.toContain('Aliases: ')
  expect(enCards[1]!.textContent).toContain('Existing match: 林岚')

  await act(async () => {
    useLocaleStore.setState({ locale: 'en-US', interfaceLocale: 'ja-JP' })
    root.render(<CharacterProposalSelectionPanel batch={importBatch}
      choices={createCharacterProposalChoices(importBatch, identities)} onChange={() => {}} />)
  })
  const jaCards = [...host.querySelectorAll('div.block.space-y-2')]
  expect(jaCards[0]!.textContent).toContain('別名：')
  expect(jaCards[0]!.textContent).toContain('現在地：旧港当铺')
  expect(jaCards[1]!.textContent).not.toContain('別名：')
  expect(jaCards[1]!.textContent).toContain('既存の候補：林岚')
})
