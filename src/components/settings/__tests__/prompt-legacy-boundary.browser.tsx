import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { BUILTIN_PROMPTS, renderPrompt, type PromptTemplate } from '../../../services/prompt-templates'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import PromptSettings from '../PromptSettings'

const originalLocaleState = useLocaleStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  useLocaleStore.setState(originalLocaleState)
  useProjectStore.setState({ currentProject: null })
})

function mountSettings(invoke: ReturnType<typeof vi.fn>) {
  (window as unknown as { aiNovelAPI: { invoke: typeof invoke } }).aiNovelAPI = { invoke }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  return act(async () => {
    root?.render(<PromptSettings />)
  })
}

describe('PromptSettings legacy content-only override and placeholder guards (#1412)', () => {
  it('preserves legacy content-only structure on global save without double-interpolating draft_content', async () => {
    const builtin = BUILTIN_PROMPTS.find((template) => template.key === 'refine_chapter')!
    const legacyContent = '我的旧版润色全文：请保留对话节奏，并修订以下草稿：\n{{draft_content}}'
    const editedLegacyContent = '我的更新后旧版润色全文：保持动作感，修订草稿：\n{{draft_content}}'
    let savedTemplate: PromptTemplate | undefined

    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === 'prompt:load-global') {
        return {
          templates: [{
            key: builtin.key,
            writingLanguage: 'zh-CN',
            name: builtin.name,
            description: builtin.description,
            systemRole: '旧版自定义角色',
            content: legacyContent,
            variables: builtin.variables,
          }],
          diagnostics: [],
        }
      }
      if (channel === 'prompt:save-global') {
        savedTemplate = payload as PromptTemplate
        return { success: true }
      }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })

    useLocaleStore.setState({ locale: 'zh-CN' })
    await mountSettings(invoke)

    await act(async () => {
      await page.getByRole('button', { name: new RegExp(builtin.name) }).click()
    })
    const guidanceBox = page.getByRole('textbox', { name: '补充创作指导' })
    await expect.element(guidanceBox).toHaveValue(legacyContent)
    await expect.element(page.getByText(/当前正在编辑旧版完整提示词正文/)).toBeVisible()

    await act(async () => {
      await guidanceBox.fill(editedLegacyContent)
      await page.getByRole('button', { name: '保存到全局' }).click()
    })

    await expect.element(page.getByText('已保存到全局配置')).toBeVisible()
    expect(savedTemplate).toBeDefined()
    expect(savedTemplate?.taskGuidance).toBeUndefined()
    expect(savedTemplate?.systemSuffix).toBeUndefined()
    expect(savedTemplate?.content).toBe(editedLegacyContent)

    const uniqueDraft = 'UNIQUE_DRAFT_BODY_SENTINEL_1412'
    const rendered = renderPrompt(savedTemplate!, { draft_content: uniqueDraft, user_refine_prompt: '' }, 'zh-CN')
    expect(rendered.split(uniqueDraft)).toHaveLength(2)
  })

  it('preserves legacy content-only structure on project save without writing taskGuidance', async () => {
    const builtin = BUILTIN_PROMPTS.find((template) => template.key === 'consistency_check')!
    const projectRoot = 'C:/novels/legacy-project-1412'
    const promptPath = `${projectRoot}/.ai-novel/prompts/consistency_check.zh-CN.json`
    const legacyContent = '旧版项目审稿全文：请检查以下章节：\n{{chapter_content}}'
    const editedLegacyContent = '更新后旧版项目审稿全文：重点核对时间线：\n{{chapter_content}}'
    let savedJson = ''

    const invoke = vi.fn(async (channel: string, target?: string, content?: string) => {
      if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
      if (channel === 'fs:check-exists') return true
      if (channel === 'fs:list-dir') return [{ name: 'consistency_check.zh-CN.json', path: promptPath, isDir: false }]
      if (channel === 'fs:read-file') {
        return {
          success: true,
          content: JSON.stringify({
            key: builtin.key,
            writingLanguage: 'zh-CN',
            name: builtin.name,
            description: builtin.description,
            systemRole: '旧版审稿编辑',
            content: legacyContent,
            variables: builtin.variables,
          }),
        }
      }
      if (channel === 'fs:write-file' && target === promptPath) {
        savedJson = content ?? ''
        return { success: true }
      }
      if (channel === 'fs:retire-legacy-prompt') return { success: true }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })

    useLocaleStore.setState({ locale: 'zh-CN' })
    useProjectStore.setState({
      currentProject: {
        id: 'legacy-project-1412',
        name: 'Legacy Project',
        path: projectRoot,
        sessionLease: 'lease-legacy-1412',
        novelConfig: { writingLanguage: 'zh-CN' },
      } as never,
    })
    await mountSettings(invoke)

    await act(async () => {
      await page.getByRole('button', { name: new RegExp(builtin.name) }).click()
    })
    const guidanceBox = page.getByRole('textbox', { name: '补充创作指导' })
    await expect.element(guidanceBox).toHaveValue(legacyContent)
    await expect.element(page.getByText(/当前正在编辑旧版完整提示词正文/)).toBeVisible()

    await act(async () => {
      await guidanceBox.fill(editedLegacyContent)
      await page.getByRole('button', { name: '保存到项目' }).click()
    })

    await expect.element(page.getByText('已保存到当前项目')).toBeVisible()
    const saved = JSON.parse(savedJson) as PromptTemplate
    expect(saved.taskGuidance).toBeUndefined()
    expect(saved.systemSuffix).toBeUndefined()
    expect(saved.content).toBe(editedLegacyContent)

    const sentinel = 'UNIQUE_CHAPTER_SENTINEL_1412'
    const rendered = renderPrompt(saved, {
      chapter_content: sentinel,
      character_states: '角色状态',
      global_summary: '摘要',
      world_building: '世界观',
      review_focus: '',
    }, 'zh-CN')
    expect(rendered.split(sentinel)).toHaveLength(2)
  })

  it('blocks saving empty or whitespace-only legacy content-only overrides while allowing restore default', async () => {
    const builtin = BUILTIN_PROMPTS.find((template) => template.key === 'refine_from_review')!
    const projectRoot = 'C:/novels/legacy-empty-1412'
    const promptPath = `${projectRoot}/.ai-novel/prompts/refine_from_review.zh-CN.json`
    const legacyContent = '旧版完整提示词正文：{{draft_content}}'
    let projectContent = JSON.stringify({
      key: builtin.key,
      writingLanguage: 'zh-CN',
      name: builtin.name,
      description: builtin.description,
      systemRole: '旧版编辑',
      content: legacyContent,
      variables: builtin.variables,
    })

    const invoke = vi.fn(async (channel: string, target?: string, content?: string) => {
      if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
      if (channel === 'fs:check-exists') {
        return target?.endsWith('/prompts') || (target === promptPath && projectContent !== '')
      }
      if (channel === 'fs:list-dir') {
        return projectContent ? [{ name: 'refine_from_review.zh-CN.json', path: promptPath, isDir: false }] : []
      }
      if (channel === 'fs:read-file' && target === promptPath) {
        return { success: true, content: projectContent }
      }
      if (channel === 'fs:write-file' && target === promptPath) {
        projectContent = content ?? ''
        return { success: true }
      }
      if (channel === 'fs:retire-legacy-prompt') return { success: true }
      if (channel === 'prompt:save-global') return { success: true }
      if (channel === 'prompt:delete-global') return { success: true }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })

    useLocaleStore.setState({ locale: 'zh-CN' })
    useProjectStore.setState({
      currentProject: {
        id: 'legacy-empty-1412',
        name: 'Legacy Empty',
        path: projectRoot,
        sessionLease: 'lease-legacy-empty-1412',
        novelConfig: { writingLanguage: 'zh-CN' },
      } as never,
    })
    await mountSettings(invoke)

    await act(async () => {
      await page.getByRole('button', { name: new RegExp(builtin.name) }).click()
    })

    const guidanceBox = page.getByRole('textbox', { name: '补充创作指导' })
    await expect.element(guidanceBox).toHaveValue(legacyContent)
    await expect.element(page.getByText(/当前正在编辑旧版完整提示词正文/)).toBeVisible()

    await act(async () => {
      await guidanceBox.fill('')
      await page.getByRole('button', { name: '保存到全局' }).click()
    })
    await expect.element(page.getByText(/旧版完整提示词正文不能为空.*恢复默认/)).toBeVisible()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'prompt:save-global')).toHaveLength(0)

    await act(async () => {
      await guidanceBox.fill('   \n\t  ')
      await page.getByRole('button', { name: '保存到项目' }).click()
    })
    await expect.element(page.getByText(/旧版完整提示词正文不能为空.*恢复默认/)).toBeVisible()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'fs:write-file')).toHaveLength(0)

    await act(async () => {
      await page.getByRole('button', { name: '恢复默认' }).click()
    })
    await expect.element(page.getByText('已恢复为内置默认')).toBeVisible()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'prompt:delete-global')).toHaveLength(1)
  })

  it('shows non-blocking inline warnings for unknown placeholders and systemRole braces without blocking save', async () => {
    let savedTemplate: PromptTemplate | undefined
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
      if (channel === 'prompt:save-global') {
        savedTemplate = payload as PromptTemplate
        return { success: true }
      }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })

    useLocaleStore.setState({ locale: 'zh-CN' })
    await mountSettings(invoke)

    await act(async () => {
      await page.getByRole('button', { name: /故事前提/ }).click()
    })

    const guidanceBox = page.getByRole('textbox', { name: '补充创作指导' })
    const roleBox = page.getByRole('textbox', { name: '创作角色定位' })

    await act(async () => {
      await guidanceBox.fill('请参考 {{nonexistent_var}} 与面板示例 {{HP}} 构思，并保留 {{宿主已绑定}}')
    })
    const warningBanner = page.getByRole('status')
    await expect.element(warningBanner).toBeVisible()
    await expect.element(page.getByText(/未识别占位符.*\{\{nonexistent_var\}\}.*\{\{HP\}\}/)).toBeVisible()

    await act(async () => {
      await roleBox.fill('你是策划编辑 {{draft_content}}')
    })
    await expect.element(page.getByText(/创作角色定位不支持变量替换.*\{\{draft_content\}\}/)).toBeVisible()

    await act(async () => {
      await page.getByRole('button', { name: '保存到全局' }).click()
    })
    await expect.element(page.getByText('已保存到全局配置')).toBeVisible()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'prompt:save-global')).toHaveLength(1)
    expect(savedTemplate?.taskGuidance).toBe('请参考 {{nonexistent_var}} 与面板示例 {{HP}} 构思，并保留 {{宿主已绑定}}')
    expect(savedTemplate?.systemRole).toBe('你是策划编辑 {{draft_content}}')

    await act(async () => {
      await roleBox.fill('你是一位严谨的故事策划编辑。')
      await guidanceBox.fill('请聚焦 {{topic}}，系统消息可采用 {{宿主已绑定}} 样式')
    })
    await expect.element(warningBanner).not.toBeInTheDocument()
  })
})
