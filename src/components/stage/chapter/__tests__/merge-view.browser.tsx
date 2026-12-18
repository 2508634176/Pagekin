import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import type { MergeData } from '../../../editor/use-draft-actions'
import MergeView from '../MergeView'
import { ORIGINAL, REVISED } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let completed: string[]

const data: MergeData = { originalContent: ORIGINAL, modifiedContent: REVISED, revisionPath: 'ai-novel://revision/9', choicesKey: 'project-1:9', targetSnapshot: { content: ORIGINAL, contentRevision: 0 }, staleReason: null }

async function mount(onLater = vi.fn(), contents: Partial<typeof data> = {}) {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(
    <MergeView data={{ ...data, ...contents }} versionLabel="草稿 v1" recheck onComplete={async text => { completed.push(text); return true }} onLater={onLater} />,
  ))
}

const click = (name: string) => act(async () => page.getByRole('button', { name, exact: true }).click())
const choose = (paragraph: number, option: '用原稿' | '用修稿' | '手动编辑') =>
  act(async () => page.getByRole('group', { name: `第 ${paragraph} 段用哪一版` }).getByRole('button', { name: option }).click())

beforeEach(() => {
  completed = []
  useLocaleStore.setState({ locale: 'zh-CN' })
  useStageStore.setState({ mergeChoices: {} })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
})

describe('修稿合并视图', () => {
  it('只列出改动的段落，未改动的段落一行带过', async () => {
    await mount()
    expect([...host!.querySelectorAll('.stage-ch-hunk b, .stage-ch-same')].map(node => node.textContent))
      .toEqual(['第 1 段未改动', '第 2 段', '第 3 段未改动', '第 4 段'])
  })

  it('逐段选择：合并结果与每段的选择逐字一致', async () => {
    await mount()
    await choose(2, '用修稿')
    await choose(4, '手动编辑')
    await act(async () => page.getByRole('textbox', { name: '第 4 段的合并文字' }).fill('他想起旧报纸上那则很短的消息。'))
    await expect.element(page.getByText('2 处改动：已选 1 处用修稿，1 处手动编辑')).toBeVisible()
    await click('完成合并')
    expect(completed).toEqual([[
      '雨从傍晚开始就没有停过。',
      '最后一班列车晚点了十七分钟，广播里的道歉一遍遍落进空站台。',
      '他第三次展开信纸。',
      '他想起旧报纸上那则很短的消息。',
    ].join('\n\n')])
  })

  it('全部用修稿得到修稿全文，全部用原稿回到原稿全文；手动改过的段落也被覆盖', async () => {
    await mount()
    await choose(4, '手动编辑')
    await act(async () => page.getByRole('textbox', { name: '第 4 段的合并文字' }).fill('临时改写'))
    await click('全部用修稿')
    await click('完成合并')
    await click('全部用原稿')
    await click('完成合并')
    expect(completed).toEqual([REVISED, ORIGINAL])
  })

  it('每段的选择只占一个 Tab 停靠点，方向键换选', async () => {
    await mount()
    const group = page.getByRole('group', { name: '第 2 段用哪一版' })
    await act(async () => group.getByRole('button', { name: '用原稿' }).element().focus())
    await act(async () => userEvent.keyboard('{ArrowRight}'))
    await expect.element(group.getByRole('button', { name: '用修稿' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.activeElement?.textContent).toBe('用修稿')
    await act(async () => userEvent.keyboard('{End}'))
    await expect.element(page.getByRole('textbox', { name: '第 2 段的合并文字' })).toBeVisible()
    await act(async () => userEvent.keyboard('{Home}'))
    await expect.element(group.getByRole('button', { name: '用原稿' })).toHaveAttribute('aria-pressed', 'true')
    expect([...group.element().querySelectorAll('button')].map(button => button.tabIndex)).toEqual([0, -1, -1])
  })

  it('稍后再合并只收起视图，不提交', async () => {
    const onLater = vi.fn()
    await mount(onLater)
    await click('稍后再合并')
    expect([onLater.mock.calls.length, completed]).toEqual([1, []])
  })
})

const RAIN = '雨从傍晚开始就没有停过。'
const TRAIN = '最后一班列车晚点了十七分钟。'
const LETTER = '他第三次展开信纸。'
const MOTHER = '母亲说这座站早该拆了？'
const paragraphs = (...list: string[]) => list.join('\n\n')

describe('合并后的段落之间只有一个空行', () => {
  const removed = '（修稿删去了这一段）'
  const added = '（修稿新增的段落）'
  const placeholders = (label: string) => page.getByText(label, { exact: true }).elements().length

  it.each([
    ['开头', [TRAIN, LETTER], 1],
    ['中间', [RAIN, LETTER], 1],
    ['末尾', [RAIN, TRAIN], 1],
    ['连续两处', [RAIN], 2],
  ])('采用修稿，修稿删了%s的段落', async (_, kept, count) => {
    await mount(undefined, { originalContent: paragraphs(RAIN, TRAIN, LETTER), modifiedContent: paragraphs(...kept) })
    expect(placeholders(removed)).toBe(count)
    await click('全部用修稿')
    await click('完成合并')
    expect(completed).toEqual([paragraphs(...kept)])
  })

  it.each([
    ['开头', [TRAIN, LETTER], 1],
    ['中间', [RAIN, LETTER], 1],
    ['末尾', [RAIN, TRAIN], 1],
    ['连续两处', [RAIN], 2],
  ])('全部保留原稿，修稿在%s多出的段落不留空行', async (_, kept, count) => {
    await mount(undefined, { originalContent: paragraphs(...kept), modifiedContent: paragraphs(RAIN, TRAIN, LETTER) })
    expect(placeholders(added)).toBe(count)
    await click('完成合并')
    expect(completed).toEqual([paragraphs(...kept)])
  })

  it.each([['清空', ''], ['只剩空行', '\n\n']])('手动把一段%s，不留空行', async (_, value) => {
    await mount()
    await choose(2, '手动编辑')
    await act(async () => page.getByRole('textbox', { name: '第 2 段的合并文字' }).fill(value))
    await click('完成合并')
    const [first, , third, fourth] = ORIGINAL.split('\n\n')
    expect(completed).toEqual([paragraphs(first, third, fourth)])
  })

  it('手动编辑时写在文字前后和中间的空行原样保留', async () => {
    await mount()
    await choose(2, '手动编辑')
    await act(async () => page.getByRole('textbox', { name: '第 2 段的合并文字' }).fill(`\n${TRAIN}\n\n\n${MOTHER}\n`))
    await click('完成合并')
    const [first, , third, fourth] = ORIGINAL.split('\n\n')
    expect(completed).toEqual([`${first}\n\n\n${TRAIN}\n\n\n${MOTHER}\n\n\n${third}\n\n${fourth}`])
  })

  it('选了删段后离开再回来，选择还在，合并仍不留空行', async () => {
    const contents = { originalContent: paragraphs(RAIN, TRAIN, LETTER), modifiedContent: paragraphs(RAIN, LETTER) }
    await mount(undefined, contents)
    await choose(2, '用修稿')
    await act(async () => root?.unmount())
    host?.remove()
    await mount(undefined, contents)
    await expect.element(page.getByRole('group', { name: '第 2 段用哪一版' }).getByRole('button', { name: '用修稿' })).toHaveAttribute('aria-pressed', 'true')
    await click('完成合并')
    expect(completed).toEqual([paragraphs(RAIN, LETTER)])
  })
})

describe('按段修稿未改意见展示（#1351）', () => {
  const skipped = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    itemIndex: index,
    category: `分类${index + 1}`,
    description: `意见说明${index + 1}`,
    reason: `核对设定后的不改理由${index + 1}`,
  }))

  it('无未改意见时不渲染折叠块', async () => {
    await mount()
    expect(host!.querySelector('.stage-ch-merge-skipped')).toBeNull()
  })

  it('1 至 2 条未改意见默认展开，并展示分类、原意见与理由', async () => {
    await mount(undefined, { skippedNotes: skipped(2) })
    const disclosure = host!.querySelector<HTMLDetailsElement>('.stage-ch-merge-skipped')!
    expect(disclosure).not.toBeNull()
    expect(disclosure.open).toBe(true)
    expect(disclosure.querySelector('summary')?.textContent).toContain('有 2 条意见这次没改')
    expect(disclosure.textContent).toContain('【分类1】意见说明1')
    expect(disclosure.textContent).toContain('理由：核对设定后的不改理由2')
  })

  it('3 条及以上未改意见默认折叠，英文界面显示英文文案', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    await mount(undefined, { skippedNotes: skipped(3) })
    const disclosure = host!.querySelector<HTMLDetailsElement>('.stage-ch-merge-skipped')!
    expect(disclosure.open).toBe(false)
    expect(disclosure.querySelector('summary')?.textContent).toContain('3 notes not revised')
    expect(disclosure.textContent).toContain('Reason: 核对设定后的不改理由3')
  })
})
