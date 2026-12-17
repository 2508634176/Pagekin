import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'

import '../../../styles/paper-ink/index.css'
import type { ProjectData } from '../../../shared/ipc-channels'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import type { WorkflowRun } from '../../../stores/workflow-store'
import { announceFinalization } from '../finalization-toast'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PATH = 'C:\\novels\\toast'
const project = (id: string, path: string) => ({ id, sessionLease: id, name: id, path, novelConfig: {} }) as unknown as ProjectData
const original = useProjectStore.getState()

function finalized(chapterNumber: number, ok: boolean, error = 'FINALIZATION_GENERATION_CONTENT_FILTERED'): WorkflowRun {
  return { id: `run-${chapterNumber}-${ok}`, projectPath: PATH, status: 'completed', title: '定稿', steps: [], currentStepIndex: 0,
    finalizeOutcome: { chapterNumber, steps: { character_cards: { storedLabel: '角色', ok, ...(ok ? {} : { error }) } } } } as unknown as WorkflowRun
}
const titles = () => [...document.querySelectorAll('.pi-toast:not([data-exiting]) .pi-toast-title')].map(item => item.textContent)
const announce = async (run: WorkflowRun) => {
  let shown = false
  await act(async () => { shown = announceFinalization(run) })
  return shown
}

beforeEach(() => {
  Object.assign(window, { aiNovelAPI: { invoke: vi.fn(async () => []), on: () => () => {}, once: () => {} } })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: project('toast', PATH) })
})

afterEach(async () => {
  for (const chapterNumber of [1, 2]) await announce(finalized(chapterNumber, true))
  useStageStore.setState({ postProcessRequest: null })
  useProjectStore.setState(original, true)
  Reflect.deleteProperty(window, 'aiNovelAPI')
})

it('角色没更新时弹警告，写明原因和「去重试」；重试成功后撤掉，只撤这一章的', async () => {
  expect(await announce(finalized(1, false))).toBe(true)
  expect(await announce(finalized(2, false, 'FINALIZED_CHARACTER_UPDATES_INVALID'))).toBe(true)
  expect(titles()).toEqual(['第 1 章已定稿，角色没更新', '第 2 章已定稿，角色没更新'])
  const [card] = document.querySelectorAll<HTMLElement>('.pi-toast:not([data-exiting])')
  expect(card.dataset.tone).toBe('warn')
  expect(card.textContent).toContain('内容被模型服务拦截。请给「定稿后处理」换模型再重试。')

  expect(await announce(finalized(1, true))).toBe(false)
  expect(titles()).toEqual(['第 2 章已定稿，角色没更新'])
})

it('点「去重试」请求打开这一章的定稿后处理区', async () => {
  await announce(finalized(1, false))
  const retry = [...document.querySelectorAll<HTMLButtonElement>('.pi-toast:not([data-exiting]) button')].find(item => item.textContent === '去重试')!
  await act(async () => retry.click())
  expect(useStageStore.getState().postProcessRequest).toMatchObject({ chapterNumber: 1 })
  expect(titles()).toEqual([])
})

it('换到别的作品后撤掉，免得按钮去错作品', async () => {
  await announce(finalized(1, false))
  await act(async () => useProjectStore.setState({ currentProject: project('other', 'C:\\novels\\other') }))
  expect(titles()).toEqual([])
})

it('不是定稿的运行不处理', async () => {
  expect(await announce({ ...finalized(1, false), finalizeOutcome: undefined })).toBe(false)
  expect(titles()).toEqual([])
})
