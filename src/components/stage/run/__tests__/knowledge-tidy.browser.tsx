import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import { copyLocale } from '../../../../i18n/core'
import type { KnowledgeTidyUpdate, ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { followKnowledgeTidy, useKnowledgeTidyStore } from '../../../../stores/knowledge-tidy-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import RunSheet from '../RunSheet'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session = { projectId: '灯塔', projectPath: 'C:/novels/lighthouse', leaseId: '本次打开' }
const restores = [useProjectStore, useWorkflowStore, useLocaleStore, useKnowledgeTidyStore].map(store => {
  const typed = store as StoreApi<unknown>
  const state = typed.getState()
  return () => typed.setState(state, true)
})

let root: Root
let host: HTMLDivElement
let report: (update: KnowledgeTidyUpdate) => void
let stopped: unknown[]
let unfollow: () => void

beforeEach(async () => {
  stopped = []
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: {
    on: (channel: string, listener: typeof report) => { if (channel === 'kb:tidy-progress') report = listener; return () => {} },
    invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
      if (channel === 'kb:tidy-stop') { stopped.push(args[0]); return { success: true } }
      if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], drafts: [], batches: [], partial: false }
      return []
    }),
  } })
  setActiveProjectSessionContext(session)
  useProjectStore.setState({ currentProject: { id: session.projectId, sessionLease: session.leaseId, name: '灯塔', path: session.projectPath, novelConfig: {} } as unknown as ProjectData })
  useWorkflowStore.setState({ activeRuns: [], history: [] })
  unfollow = followKnowledgeTidy()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  unfollow()
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
})

it.each([
  ['zh-CN', '正在整理知识库，可以照常写第 2 步，共 5 步停止', '做完这一步就停'],
  ['en-US', 'Tidying the knowledge base. You can keep writingStep 2 of 5Stop', 'Stops after this step'],
  ['ja-JP', 'ナレッジベースを整理しています。執筆は続けられます全5手順中の2番目停止', 'この手順が終わると停止'],
] as const)('没有运行时侧页也列出整理，点停止后说明做完这一步就停（%s）', async (interfaceLocale, running, stopping) => {
  useLocaleStore.setState({ interfaceLocale, locale: copyLocale(interfaceLocale) })
  const progress = { projectPath: session.projectPath, step: 2, total: 5 }
  await act(async () => root.render(<RunSheet sheet={{ kind: 'run', tab: 'active' }} />))
  await act(async () => report({ ...progress, stopping: false }))
  const card = () => host.querySelector('.run-card')
  expect(card()?.textContent).toBe(running)

  await act(async () => card()!.querySelector('button')!.click())
  expect(stopped).toEqual([session.projectPath])

  await act(async () => report({ ...progress, stopping: true }))
  expect(card()?.textContent).toContain(stopping)
  expect(card()?.querySelector('button')).toBeNull()

  await act(async () => report({ projectPath: session.projectPath, ended: true }))
  expect(card()).toBeNull()
})

it.each([
  ['zh-CN', '资料已存好，正在整理知识库第 1 步，共 5 步停止'],
  ['en-US', 'Your material is saved. Tidying the knowledge baseStep 1 of 5Stop'],
  ['ja-JP', '資料は保存済みです。ナレッジベースを整理しています全5手順中の1番目停止'],
] as const)('第一步还占着那次保存，先说资料已经存好（%s）', async (interfaceLocale, words) => {
  useLocaleStore.setState({ interfaceLocale, locale: copyLocale(interfaceLocale) })
  await act(async () => root.render(<RunSheet sheet={{ kind: 'run', tab: 'active' }} />))
  await act(async () => report({ projectPath: session.projectPath, step: 1, total: 5, stopping: false }))
  expect(host.querySelector('.run-card')?.textContent).toBe(words)
})

it('读屏只在文字变了时播报，重复收到同一条进度不再报', async () => {
  const progress = { projectPath: session.projectPath, step: 2, total: 5 }
  await act(async () => root.render(<RunSheet sheet={{ kind: 'run', tab: 'active' }} />))
  await act(async () => report({ ...progress, stopping: false }))
  const status = host.querySelector('.run-card [role="status"]')!
  const spoken: Array<string | null> = []
  const observer = new MutationObserver(() => { spoken.push(status.textContent) })
  observer.observe(status, { childList: true, characterData: true, subtree: true })

  await act(async () => report({ ...progress, stopping: false }))
  await act(async () => report({ ...progress, stopping: true }))
  await act(async () => report({ ...progress, stopping: true }))
  observer.disconnect()
  expect(spoken).toEqual(['做完这一步就停，以后会再整理'])
})
