import { describe, expect, it, vi } from 'vitest'

import { getBuiltinPromptTemplate, renderPrompt, type PromptTemplate } from '../../prompt-templates'
import { extractTemplatePlaceholderKeys, substituteTemplateVariables } from '../../../shared/render-prompt'
import { ChapterPromptBuilder, ReviewPromptBuilder } from '../prompt-builder'
import { isValidPromptTemplate } from '../../../shared/prompt-template-validity'
import { planPromptNormalization } from '../../../shared/prompt-file-normalization'
import { PromptCatalog, ipcPromptPersistence, type PromptPersistence } from '../../prompt-catalog'
import { ipc } from '../../ipc-client'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'

describe('prompt template boundary contracts (#1412)', () => {
  describe('single-pass safe interpolation on raw template segments only', () => {
    it('substitutes declared placeholders in one pass, normalizes undefined to empty, and keeps prose braces intact', () => {
      const rendered = substituteTemplateVariables(
        'A={{a}} B={{b}} C={{c}} D={{missing}}',
        {
          a: '{{b}} {{宿主已绑定}} {{HP: 100}}',
          b: 'VALUE_B',
          c: undefined,
        },
      )

      expect(rendered).toBe('A={{b}} {{宿主已绑定}} {{HP: 100}} B=VALUE_B C= D={{missing}}')
    })

    it('extracts deduplicated ASCII placeholder keys deterministically without mutating shared regex state', () => {
      const sample = '{{topic}} {{HP}} {{topic}} {{宿主已绑定}} {{HP: 100}} {{word_number}}'
      expect(extractTemplatePlaceholderKeys(sample)).toEqual(['topic', 'HP', 'word_number'])
      expect(extractTemplatePlaceholderKeys(sample)).toEqual(['topic', 'HP', 'word_number'])
    })

    it('preserves author prose braces and emits no residual-variable warning on system-lit prose', () => {
      const template = getBuiltinPromptTemplate('refine_chapter', 'zh-CN')!
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const authorProse = '林墨睁开眼，光幕浮现：{{宿主已绑定}}，当前状态 {{HP: 100}}，目标字数 {{word_number}}。'
      const variables = {
        draft_content: authorProse,
        user_refine_prompt: '保持原有人设与系统提示格式',
        word_number: '3000',
      }

      try {
        const viaRender = renderPrompt(template, variables, 'zh-CN')
        const viaBuilder = new ChapterPromptBuilder(template, 'zh-CN')
          .withDraftContent(authorProse)
          .withUserRefinePrompt(variables.user_refine_prompt)
          .withWordNumber(variables.word_number)
          .build()

        expect(viaRender).toContain('{{宿主已绑定}}')
        expect(viaRender).toContain('{{HP: 100}}')
        expect(viaRender).toContain('目标字数 {{word_number}}')
        expect(viaBuilder).toBe(viaRender)
        expect(warn).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('matches renderPrompt and BasePromptBuilder byte-for-byte when variable values contain other placeholders', () => {
      const template = getBuiltinPromptTemplate('first_chapter_draft', 'zh-CN')!
      const variables = {
        architecture: '设定笔记引用了 {{global_guidance}} 和 {{word_number}} 字面文本',
        novel_config: '{"note":"{{writing_style}}"}',
        chapter_info: '{"title":"第一章","hint":"{{architecture}}"}',
        future_blueprints: '后续蓝图包含 {{chapter_info}}',
        writing_style: '冷峻白描',
        global_guidance: '禁止跳过冲突',
        word_number: '2800',
        user_guidance: '',
      }

      const viaRender = renderPrompt(template, variables, 'zh-CN')
      const viaBuilder = new ChapterPromptBuilder(template, 'zh-CN')
        .withArchitecture(variables.architecture)
        .withNovelConfig(variables.novel_config)
        .withChapterInfo(variables.chapter_info)
        .withFutureBlueprints(variables.future_blueprints)
        .withWritingStyle(variables.writing_style)
        .withGlobalGuidance(variables.global_guidance)
        .withWordNumber(variables.word_number)
        .withUserGuidance(variables.user_guidance)
        .build()

      expect(viaBuilder).toBe(viaRender)
      expect(viaBuilder).toContain('设定笔记引用了 {{global_guidance}} 和 {{word_number}} 字面文本')
      expect(viaBuilder).toContain('{"note":"{{writing_style}}"}')
    })

    it('normalizes declared undefined variable values to empty string instead of rendering literal undefined', () => {
      const base = getBuiltinPromptTemplate('consistency_check', 'zh-CN')!
      const custom: PromptTemplate = {
        ...base,
        content: '正文：{{chapter_content}}\n重点：{{review_focus}}',
        taskGuidance: '补充：{{world_building}}',
      }
      const variables = {
        chapter_content: '系统播报：{{任务开启}}',
        review_focus: undefined as unknown as string,
        world_building: undefined as unknown as string,
        character_states: '状态正常',
        global_summary: '摘要正常',
      }

      const viaRender = renderPrompt(custom, variables, 'zh-CN')
      const viaBuilder = new ReviewPromptBuilder(custom, 'zh-CN')
        .withChapterContent(variables.chapter_content)
        .withReviewFocus(variables.review_focus)
        .withWorldBuilding(variables.world_building)
        .withCharacterStates(variables.character_states)
        .withGlobalSummary(variables.global_summary)
        .build()

      expect(viaRender).not.toContain('undefined')
      expect(viaRender).toContain('系统播报：{{任务开启}}')
      expect(viaBuilder).toBe(viaRender)
    })
  })

  describe('optional field runtime type validation', () => {
    const validBase = {
      key: 'refine_chapter',
      writingLanguage: 'zh-CN' as const,
      content: '请润色：{{draft_content}}',
    }

    it('accepts minimal and fully-typed valid prompt templates', () => {
      expect(isValidPromptTemplate(validBase)).toBe(true)
      expect(isValidPromptTemplate({
        ...validBase,
        systemRole: '小说编辑',
        systemSuffix: '输出纯正文',
        taskGuidance: '保持人物口吻',
        requiredContextVariables: ['draft_content'],
        variables: { draft_content: '章节草稿' },
      })).toBe(true)
    })

    it.each([
      ['systemRole is number', { ...validBase, systemRole: 123 }],
      ['systemRole is null', { ...validBase, systemRole: null }],
      ['systemSuffix is object', { ...validBase, systemSuffix: {} }],
      ['taskGuidance is number', { ...validBase, taskGuidance: 456 }],
      ['taskGuidance is array', { ...validBase, taskGuidance: ['a'] }],
      ['requiredContextVariables is string', { ...validBase, requiredContextVariables: 'draft_content' }],
      ['requiredContextVariables contains non-string', { ...validBase, requiredContextVariables: ['draft_content', 1] }],
      ['variables is null', { ...validBase, variables: null }],
      ['variables is array', { ...validBase, variables: ['draft_content'] }],
      ['variables has non-string value', { ...validBase, variables: { draft_content: 123 } }],
    ])('rejects malformed optional field: %s', (_label, candidate) => {
      expect(isValidPromptTemplate(candidate)).toBe(false)
    })

    it('leaves legacy files with malformed optional fields unconvertible during normalization', () => {
      const brokenLegacy = {
        name: 'refine_chapter.json',
        content: JSON.stringify({
          key: 'refine_chapter',
          content: '旧正文 {{draft_content}}',
          taskGuidance: 123,
        }),
      }
      const brokenVariables = {
        name: 'premise.json',
        content: JSON.stringify({
          key: 'premise',
          content: '前提',
          variables: { topic: 99 },
        }),
      }

      expect(planPromptNormalization([brokenLegacy])).toEqual([])
      expect(planPromptNormalization([brokenVariables])).toEqual([])
    })

    it('fails closed per key when loading a project override with bad taskGuidance type', async () => {
      const builtin = getBuiltinPromptTemplate('refine_chapter', 'zh-CN')!
      const session: ProjectSessionContext = {
        projectId: 'novel-bad-prompt',
        leaseId: 'lease-1',
        projectPath: 'C:/novels/bad-prompt',
      }
      const badJson = JSON.stringify({
        key: 'refine_chapter',
        writingLanguage: 'zh-CN',
        content: '正文',
        taskGuidance: 123,
      })
      const spy = vi.spyOn(ipc, 'invokeWithProjectSession').mockImplementation((async (_s: unknown, channel: string) => {
        if (channel === 'fs:check-exists') return true
        if (channel === 'fs:list-dir') {
          return [{ name: 'refine_chapter.zh-CN.json', path: `${session.projectPath}/.ai-novel/prompts/refine_chapter.zh-CN.json`, isDir: false }]
        }
        if (channel === 'fs:read-file') return { success: true, content: badJson }
        throw new Error(`unexpected ${channel}`)
      }) as never)
      const adapter: PromptPersistence = {
        loadGlobal: vi.fn(async () => ({ templates: [], diagnostics: [] })),
        loadProject: ipcPromptPersistence.loadProject,
        saveGlobal: vi.fn(async () => {}),
        saveProject: vi.fn(async () => {}),
        deleteGlobal: vi.fn(async () => {}),
        deleteProject: vi.fn(async () => {}),
      }
      try {
        const catalog = new PromptCatalog([builtin], adapter, () => session)
        await expect(catalog.resolve('refine_chapter', session, 'zh-CN')).rejects.toThrow('refine_chapter.zh-CN.json')
      } finally {
        spy.mockRestore()
      }
    })
  })
})
