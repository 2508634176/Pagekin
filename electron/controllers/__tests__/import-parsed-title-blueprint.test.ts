import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>
const mocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>(), showOpenDialog: vi.fn() }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'zh-CN' },
  dialog: { showOpenDialog: mocks.showOpenDialog },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => mocks.handlers.set(channel, handler)) },
}))

import { closeProjectDatabase } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { nodeTestSecureFileSystem } from '../../../test/helpers/node-test-secure-file-system'
import { projectAccess } from '../../services/project-access'
import { ExternalFileGrantService } from '../../services/external-file-grant-service'
import { ImportInspectionStore } from '../../services/import-inspection-store'
import { registerImportController } from '../import-controller'
import type { BlueprintRangeCommitReceipt, BlueprintRangeCommitRequest } from '../../repositories/blueprint-repository'
import { InferBlueprintsPerChapterCommand } from '../../../src/services/workflows/commands/import-novel.command'
import { useFakeModelStream, workflowRuntimeDependencies } from '../../../src/services/workflows/commands/__tests__/workflow-generation-runtime.fixture'
import { importedTitlesRepeat } from '../../../src/services/chapter-retitle-rules'
import { storedZip } from '../../services/__tests__/epub-test-fixture'
import { useLLMStore } from '../../../src/stores/llm-store'
import { useProjectStore } from '../../../src/stores/project-store'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

const secret = Buffer.alloc(32, 44)
const originalStream = useFakeModelStream.getState().generateStream
const originalModelId = useLLMStore.getState().defaultModelId
let parent = ''
let session: { projectId: string; leaseId: string; projectPath: string }

beforeEach(() => {
  mocks.handlers.clear()
  mocks.showOpenDialog.mockReset()
  parent = fs.mkdtempSync(path.join(os.tmpdir(), 'an-'))
  const lease = projectAccess.beginSession(projectAccess.createProject(parent, 'novel'))
  session = { projectId: lease.projectId, leaseId: lease.leaseId, projectPath: lease.rootPath }
  initProjectDatabase(lease.rootPath, secret)
  useLLMStore.setState({ defaultModelId: 'model-a' })
  useProjectStore.setState({ currentProject: {
    id: lease.projectId, name: '导入项目', path: lease.rootPath, sessionLease: lease.leaseId, characterStates: '',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    novelConfig: {
      genre: '悬疑', subGenre: '', targetAudience: '通用', totalChapters: 5, wordsPerChapter: 3000, plotStructure: 'three_act', narrativePOV: 'third_limited',
      coreOutline: '', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
    },
  } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useFakeModelStream.setState({ generateStream: originalStream })
  useLLMStore.setState({ defaultModelId: originalModelId })
  closeProjectDatabase()
  projectAccess.invalidateCurrentSession()
  fs.rmSync(parent, { recursive: true, force: true })
})

const globalEnvironmentKeys = ['AI_NOVEL_APP_DATA_HOME', 'AI_NOVEL_LEGACY_SOURCE_HOME', 'AI_NOVEL_VELA_HOME'] as const
let globalFixtureRoot = ''
const previousGlobalEnvironment = new Map<string, string | undefined>()
beforeAll(async () => {
  for (const key of globalEnvironmentKeys) previousGlobalEnvironment.set(key, process.env[key])
  const cache = path.resolve('.runtime/.cache')
  fs.mkdirSync(cache, { recursive: true })
  globalFixtureRoot = fs.mkdtempSync(path.join(cache, 'controller-global-import-parsed-title-'))
  process.env.AI_NOVEL_LEGACY_SOURCE_HOME = path.join(globalFixtureRoot, 'legacy')
  await (await import('../../services/__tests__/global-data-fixture')).prepareGlobalDataFixture(globalFixtureRoot)
})
afterAll(() => {
  for (const key of globalEnvironmentKeys) {
    const previous = previousGlobalEnvironment.get(key)
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
  vi.resetModules()
  if (globalFixtureRoot) fs.rmSync(globalFixtureRoot, { recursive: true, force: true })
})

function blueprintTitles(headings: readonly string[]) {
  return importedTitles('原稿.txt', headings.map((heading, index) => `${heading}\n第${index + 1}段正文。`).join('\n'), headings.length)
}

function epubTitles(pageTitles: readonly string[]) {
  return importedTitles('原稿.epub', storedZip({
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    'book.opf': `<package><manifest>${pageTitles.map((_, index) => `<item id="c${index}" href="c${index}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${pageTitles.map((_, index) => `<itemref idref="c${index}"/>`).join('')}</spine></package>`,
    ...Object.fromEntries(pageTitles.map((title, index) => [`c${index}.xhtml`, `<html><head><title>${title}</title></head><body><p>第${index + 1}段正文。</p></body></html>`])),
  }), pageTitles.length)
}

async function importedTitles(fileName: string, contents: string | Buffer, chapterCount: number) {
  const source = path.join(parent, fileName)
  fs.writeFileSync(source, contents)
  mocks.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] })
  const inspections = new ImportInspectionStore()
  registerImportController(
    nodeTestSecureFileSystem,
    filePath => ({ canonicalLocation: filePath, fileIdentity: `file:${path.basename(filePath)}` }),
    {}, new ExternalFileGrantService(), inspections, secret,
  )
  const selected = await mocks.handlers.get('dialog:select-novel-files')!(
    { sender: { id: 1, once: vi.fn() } },
    { runId: 'parsed-titles', purpose: 'author-manuscript', locale: 'zh-CN', expectedProjectPath: session.projectPath },
    session,
  ) as { inspection: { inspectionId: string } }
  const { chapters } = inspections.consume(selected.inspection.inspectionId, 1)
  expect(chapters).toHaveLength(chapterCount)

  vi.stubGlobal('window', { aiNovelAPI: { invoke: async (channel: string) => channel === 'prompt:load-global' ? { templates: [], diagnostics: [] } : false } })
  const prompts: string[] = []
  useFakeModelStream.setState({ generateStream: async (messages, stream) => {
    prompts.push(messages.map(message => message.content).join('\n'))
    stream.onDone?.(JSON.stringify({ blueprints: chapters.map(({ number }) => ({
      chapterNumber: number, title: `AI 拟名${number}`, role: '发展', purpose: '推进', keyEvents: '事件', characters: ['主角'], relationships: [], suspenseHook: '门外有人',
    })) }), undefined, 'stop')
    return 'parsed-titles'
  } })
  const commit = vi.fn<(request: BlueprintRangeCommitRequest) => Promise<BlueprintRangeCommitReceipt>>().mockRejectedValue(new Error('captured-commit'))
  await expect(new InferBlueprintsPerChapterCommand(workflowRuntimeDependencies, commit).execute({
    step: {},
    context: {
      runId: 'parsed-titles', projectPath: session.projectPath, projectSession: session,
      writingLanguage: 'zh-CN', uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), cancelled: false,
      data: { novelConfigSummary: '类型: 悬疑', importRunPurpose: 'author-manuscript', importTitlesRepeat: await importedTitlesRepeat(async after => chapters.filter(({ number }) => number > after)), chapters: chapters.map(({ number, title, content }) => ({ number, title, content, wordCount: 5 })) },
    },
    callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
  })).rejects.toThrow('captured-commit')
  return { titles: commit.mock.calls[0]![0].blueprints.map(blueprint => blueprint.title), prompt: prompts[0]! }
}

it('标题行只有章号，带不带句点、句号、顿号都用 AI 拟的章名', async () => {
  const { titles, prompt } = await blueprintTitles(['第1章', '第2章。', 'Chapter 3.', '第4章、', '第5章。。'])

  expect(titles).toEqual(['AI 拟名1', 'AI 拟名2', 'AI 拟名3', 'AI 拟名4', 'AI 拟名5'])
  for (const heading of ['【第1章】', '【第2章】', '【第3章】', '【第4章】', '【第5章】']) expect(prompt).toContain(heading)
})

it('标题行带章名时，蓝图写作者的章名，不带章号后面的分隔符', async () => {
  const { titles } = await blueprintTitles(['第1章 匿名信', '第二章茶馆', 'Chapter 3. The Teahouse', '第4章、河对岸', '第5章 ……雨停了'])

  expect(titles).toEqual(['匿名信', '茶馆', 'The Teahouse', '河对岸', '……雨停了'])
})

it('整个章名只有标点：全是分隔符算没有章名，问号、省略号照作者写的保留', async () => {
  const { titles } = await blueprintTitles(['第1章 ？', 'Chapter 2..', '第3章 ……', '第4章 ！！！'])

  expect(titles).toEqual(['？', 'AI 拟名2', '……', '！！！'])
})

it('章名只是本章章号时用 AI 拟的，别的数字是作者的章名', async () => {
  expect((await blueprintTitles(['第1章 1', '第2章 002', '第3章 1984', 'Chapter 4 - 5'])).titles).toEqual(['AI 拟名1', 'AI 拟名2', '1984', '5'])
})

it.each([['001.txt', 'AI 拟名1'], ['101.txt', '101'], ['雨城.txt', '雨城']])('单章文件 %s 的章名是 %s', async (fileName, expected) => {
  expect((await importedTitles(fileName, '没有标题行的正文。', 1)).titles).toEqual([expected])
})

it('句点后没空格也去掉句点，句点后是数字的照旧', async () => {
  expect((await blueprintTitles(['Chapter 1.The Teahouse', '第2章.茶馆', '第3章 .38'])).titles).toEqual(['The Teahouse', '茶馆', '.38'])
})

it('电子书每页标题都是书名时用 AI 拟的，提示词也不带书名', async () => {
  const { titles, prompt } = await epubTitles(['雨城旧事', '雨城旧事', '雨城旧事'])

  expect(titles).toEqual(['AI 拟名1', 'AI 拟名2', 'AI 拟名3'])
  expect(prompt).not.toContain('雨城旧事')
})

it('每页标题都是同一个数字，也算全部同名', async () => {
  expect((await epubTitles(['1', '1'])).titles).toEqual(['AI 拟名1', 'AI 拟名2'])
})

it.each([[['雨城旧事']], [['归途', '归途', '河对岸']]])('只有一章，或只有部分章重名（%j），章名照旧保留', async pageTitles => {
  expect((await epubTitles(pageTitles)).titles).toEqual(pageTitles)
})

it('章名放得进文件名就保留，超过上限用 AI 拟的，提示词也不带原章名', async () => {
  const longest = '长'.repeat(60)
  const { titles, prompt } = await blueprintTitles([`第1章 ${longest}`, `第2章 ${longest}久`])

  expect(titles).toEqual([longest, 'AI 拟名2'])
  expect(prompt).toContain(`【第1章 ${longest}】`)
  expect(prompt).toContain('【第2章】')
  expect(prompt).not.toContain(`${longest}久`)
})
