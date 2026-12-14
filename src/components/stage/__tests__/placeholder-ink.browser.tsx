import { afterEach, describe, expect, it } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { NovelConfig, ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import { useProjectStore } from '../../../stores/project-store'
import CodeMirrorEditor from '../../editor/CodeMirrorEditor'
import { composite, contrast } from '../../ui/__tests__/color-contrast'
import BlueprintCard from '../blueprint/BlueprintCard'
import RetitleDialog from '../chapter/RetitleDialog'
import CharacterRoster from '../characters/CharacterRoster'
import StageSetup from '../setup/StageSetup'
import StagePalette from '../StagePalette'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PATH = 'C:\\novels\\island'
const noop = () => undefined
const originalProject = useProjectStore.getState()

const BLANK_CHAPTER: ChapterBlueprint = {
  chapterNumber: 1, title: '', role: '', purpose: '', keyEvents: '', characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
}
const BLANK_CONFIG: Partial<NovelConfig> = {
  coreOutline: '', genre: '', subGenre: '', targetAudience: '', totalChapters: 24, wordsPerChapter: 3000, worldSetting: '', goldenFinger: '',
  protagonistProfile: '', globalGuidance: '', writingStyle: '', referenceWorks: '', narrativePOV: 'third_limited', plotStructure: 'three_act', writingLanguage: 'zh-CN',
}

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, theme: 'light' | 'dark') {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.dataset.theme = theme
  host.style.cssText = 'width: 1200px; height: 900px; background: var(--surface);'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

function color(value: string) {
  const probe = document.createElement('span')
  probe.style.color = value
  host!.append(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  return computed
}

function backdrop(element: Element) {
  const layers: string[] = []
  for (let node: Element | null = element; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor)
  return layers.reverse().reduce((under, over) => composite(over, under), 'rgb(255, 255, 255)')
}

function hints() {
  return [
    ...[...document.querySelectorAll<HTMLElement>('input[placeholder], textarea[placeholder]')].map(field => ({ field, ink: getComputedStyle(field, '::placeholder').color })),
    ...[...document.querySelectorAll<HTMLElement>('select[data-placeholder]')].map(field => ({ field, ink: getComputedStyle(field).color })),
    ...[...document.querySelectorAll<HTMLElement>('.cm-placeholder')].map(hint => ({ field: hint.parentElement!, ink: getComputedStyle(hint).color })),
  ]
}

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  useProjectStore.setState(originalProject, true)
  setActiveProjectSessionContext(null)
})

const retitle = (choice: 'current' | 'own') => <RetitleDialog state={{ kind: 'choosing', currentTitle: '雾钟', suggestions: { kind: 'none' }, choice, own: '', notice: null, saving: false }}
  chapterNumber={3} onClose={noop} onSuggest={noop} onChoose={noop} onWrite={noop} onApply={noop} onLeave={noop} />

const SURFACES: ReadonlyArray<[name: string, node: () => ReactNode, count: number, ink?: string, apart?: number]> = [
  ['设定', () => <StageSetup projectKey={PATH} />, 10],
  ['蓝图', () => <BlueprintCard blueprint={BLANK_CHAPTER} previous={undefined} row={undefined} saving={false} onField={noop} onSave={noop} onDelete={noop} />, 6],
  ['命令面板', () => <StagePalette mode="commands" items={[]} container={host!} onClose={noop} />, 1],
  ['改章名', () => retitle('current'), 1],
  ['改章名，选中自拟', () => retitle('own'), 1, 'var(--ink-2)', 1.95],
  ['角色搜索', () => <CharacterRoster projectKey={PATH} />, 1],
  ['架构编辑器', () => <CodeMirrorEditor content="" mode="document" placeholder="还没有内容" />, 1],
  ['没套样式的输入框', () => <input placeholder="搜索人物" style={{ background: 'none' }} />, 1],
]

describe.each(['light', 'dark'] as const)('%s 主题的占位提示', theme => {
  it.each(SURFACES)('%s：用说明文字的墨色，对比度不低于 4.5:1，和已填的内容分得开', async (_name, node, count, expected = 'var(--ink-3)', apart = 2) => {
    setActiveProjectSessionContext({ projectId: 'island', leaseId: 'lease-1', projectPath: PATH })
    useProjectStore.setState({ currentProject: { id: 'island', sessionLease: 'lease-1', name: '雾岛', path: PATH, novelConfig: BLANK_CONFIG } as unknown as ProjectData })
    await mount(null, theme)
    await act(async () => root!.render(node()))
    const found = hints()
    expect(found.length).toBeGreaterThanOrEqual(count)
    for (const { field, ink } of found) {
      const under = backdrop(field)
      expect(contrast(ink, under)).toBeGreaterThanOrEqual(4.5)
      expect({ field: field.className, ink }).toEqual({ field: field.className, ink: color(expected) })
      expect(contrast(color('var(--ink)'), under) / contrast(ink, under)).toBeGreaterThanOrEqual(apart)
    }
  })
})
