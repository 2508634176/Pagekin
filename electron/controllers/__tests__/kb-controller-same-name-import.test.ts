import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type IpcHandler = (...args: unknown[]) => Promise<unknown>
interface ListedDocument { id: string; fileName: string; role: string }

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  projectPath: '',
  chapters: new Map<string, number>(),
}))

vi.mock('electron', () => ({
  app: { getLocale: vi.fn(() => 'zh-CN') },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, handler: IpcHandler) => { mocks.handlers.set(channel, handler) }) },
}))
vi.mock('../../database', async importOriginal => ({
  ...await importOriginal<typeof import('../../database')>(),
  getCurrentProjectPath: () => mocks.projectPath,
}))
vi.mock('../../services/project-access', () => ({
  projectAccess: { assertCurrentProjectContext: vi.fn(() => ({ rootPath: mocks.projectPath })) },
}))
vi.mock('../../utils/config-utils', async importOriginal => ({
  ...await importOriginal<typeof import('../../utils/config-utils')>(),
  readJsonFile: vi.fn((_path: string, fallback: unknown) => fallback),
}))
vi.mock('../../repositories/finalization-repository', () => ({
  FinalizationRepository: { knowledgeDocumentChapters: () => mocks.chapters },
}))

import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { importText, readDocumentCopy } from '../../knowledge-base'
import { leaveCopyUnindexed } from '../../../test/helpers/unindexed-knowledge-copy'
import { getProjectDataRoot } from '../../services/project-data-locator'
import { removeDirectoryWithWindowsRetry } from '../../utils/remove-directory'
import { addChunks, closeConnection, getConnection, readKnowledgeCopy, removeDocument, writeKnowledgeCopy, readPortableKnowledgeSnapshot, restorePortableKnowledgeSnapshot } from '../../vector-store'
import { registerKBController } from '../kb-controller'

const roots: string[] = []
function workspace(): string {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  const root = fs.mkdtempSync(path.resolve('.runtime/.cache/same-name-'))
  roots.push(root)
  prepareCanonicalStorageFixture(root)
  return root
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const session = { projectId: 'project', leaseId: 'lease', projectPath: mocks.projectPath }
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`)
  return await handler({ sender: { id: 1, once: vi.fn() } }, ...args, session) as T
}

interface Imported { success: boolean; docId: string; replaced?: string[] }
interface Version { id: string; contentHash: string | null }
const importMaterial = (text: string, fileName: string, ...replaces: [Version[]?]) =>
  call<Imported>('kb:import-planning-text', text, fileName, mocks.projectPath, ...replaces)
const asConfirmed = (...ids: string[]) => Promise.all(ids.map(async (id): Promise<Version> =>
  ({ id, contentHash: (await call<{ contentHash?: string }>('kb:read-document-copy', id, mocks.projectPath)).contentHash ?? null })))
const importChapter = (text: string, fileName: string) => call<Imported>('kb:import-text', text, fileName, mocks.projectPath)
const copyFileOf = (id: string) => path.join(getProjectDataRoot(mocks.projectPath), 'knowledge-copies', `${createHash('sha256').update(id, 'utf8').digest('hex')}.json`)
const conflicts = (...materials: Array<{ fileName: string; text: string }>) =>
  call<unknown[]>('kb:planning-import-conflicts', materials, mocks.projectPath)

async function editCopy(docId: string, content: string): Promise<void> {
  const copy = await call<{ contentHash: string }>('kb:read-document-copy', docId, mocks.projectPath)
  expect(await call('kb:save-document-copy', docId, content, copy.contentHash, mocks.projectPath)).toMatchObject({ success: true, copy: { content, indexStatus: 'current' } })
}

async function library(): Promise<Array<[string, string, string | undefined]>> {
  const documents = await call<ListedDocument[]>('kb:list-documents', mocks.projectPath)
  const rows = await Promise.all(documents.map(async ({ id, role, fileName }): Promise<[string, string, string | undefined]> =>
    [role, fileName, (await call<{ content?: string }>('kb:read-document-copy', id, mocks.projectPath)).content]))
  return rows.sort()
}

function breakDocumentListing(db: Awaited<ReturnType<typeof getConnection>>): void {
  const openTable = db.openTable
  vi.spyOn(db, 'openTable').mockImplementation(async (...args) => {
    const table = await Reflect.apply(openTable, db, args)
    if (args[0] === 'documents') {
      const query = table.query.bind(table)
      vi.spyOn(table, 'query').mockImplementation(() => {
        const filtered = query()
        const listing = query()
        vi.spyOn(listing, 'toArray').mockRejectedValue(new Error('EIO'))
        vi.spyOn(listing, 'filter').mockImplementation(condition => filtered.filter(condition))
        return listing
      })
    }
    return table
  })
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.chapters.clear()
  mocks.projectPath = workspace()
  registerKBController()
})
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeConnection(root)
    await removeDirectoryWithWindowsRetry(root)
  }
})

it('没有替换指令时，导入同名资料不删旧的，两份名字分得清', async () => {
  await importMaterial('港口的守塔人', '人物.txt')
  expect(await importMaterial('旧城的老板娘', '人物.txt')).toMatchObject({ success: true })
  expect(await importMaterial('山里的猎户', '人物.txt')).toMatchObject({ success: true })

  expect(await library()).toEqual([
    ['author-material', '人物 (2).txt', '旧城的老板娘'],
    ['author-material', '人物 (3).txt', '山里的猎户'],
    ['author-material', '人物.txt', '港口的守塔人'],
  ].sort())
})

it('页内改过的副本不会被同名原文件冲掉', async () => {
  const first = await importMaterial('原文', '人物.txt')
  await editCopy(first.docId, '作者改过的内容')
  await importMaterial('原文', '人物.txt')

  expect((await library()).map(([, , content]) => content).sort()).toEqual(['作者改过的内容', '原文'].sort())
})

it('内容相同的同名资料不重复存，编过号的那份也认得出', async () => {
  const first = await importMaterial('港口', '人物.txt')
  const second = await importMaterial('旧城', '人物.txt')

  expect(await importMaterial('港口', '人物.txt')).toMatchObject({ success: true, docId: first.docId })
  expect(await importMaterial('旧城', '人物.txt')).toMatchObject({ success: true, docId: second.docId })
  expect(await library()).toHaveLength(2)
})

it('改过还没更新检索的资料，再导入相同内容后就能查到', async () => {
  const first = await importMaterial('原文写着灯塔', '人物.txt')
  leaveCopyUnindexed(mocks.projectPath, first.docId, '改成了钟楼')
  expect(await call('kb:search', '钟楼', 5, mocks.projectPath)).toEqual([])

  expect(await importMaterial('改成了钟楼', '人物.txt')).toMatchObject({ success: true, docId: first.docId })
  expect(await call('kb:search', '钟楼', 5, mocks.projectPath)).toEqual([expect.objectContaining({ text: '改成了钟楼' })])
})

it('列表只标出还查不到的那一份；查找结果带所在书架', async () => {
  const first = await importMaterial('灯塔下的港口', '人物.txt')
  await importMaterial('灯塔旁的旧城', '地点.txt')
  const chapter = await importChapter('灯塔熄了', '第1章 雾钟.txt')
  mocks.chapters.set(chapter.docId, 1)
  await addChunks(mocks.projectPath, 'novel', '参考.txt', ['灯塔的参考'], undefined, undefined, { corpusKind: 'reference' })

  expect((await call<Array<{ fileName: string; role: string }>>('kb:search', '灯塔', 5, mocks.projectPath)).map(({ fileName, role }) => [fileName, role]).sort()).toEqual([
    ['人物.txt', 'author-material'], ['参考.txt', 'reference'], ['地点.txt', 'author-material'], ['第1章 雾钟.txt', 'finalized-chapter'],
  ].sort())

  leaveCopyUnindexed(mocks.projectPath, first.docId, '港口改过')
  const listed = await call<Array<{ fileName: string; stale?: true }>>('kb:list-documents', mocks.projectPath)
  expect(listed.filter(({ stale }) => stale).map(({ fileName }) => fileName)).toEqual(['人物.txt'])
  await editCopy(first.docId, '港口又改过')
  expect((await call<Array<{ stale?: true }>>('kb:list-documents', mocks.projectPath)).filter(({ stale }) => stale)).toEqual([])
})

it('只替换点名的那一份，新的沿用原名', async () => {
  const first = await importMaterial('港口', '人物.txt')
  await importMaterial('旧城', '人物.txt')
  expect(await importMaterial('新的港口', '人物.txt', await asConfirmed(first.docId))).toMatchObject({ replaced: [first.docId] })

  expect(await library()).toEqual([
    ['author-material', '人物 (2).txt', '旧城'],
    ['author-material', '人物.txt', '新的港口'],
  ].sort())
})

it('确认之后旧资料又改过，就不替换，两份都留', async () => {
  const first = await importMaterial('港口', '人物.txt')
  const confirmed = await asConfirmed(first.docId)
  await editCopy(first.docId, '确认之后才写的')
  const imported = await importMaterial('旧城', '人物.txt', confirmed)

  expect(imported.replaced).toEqual([])
  expect((await library()).map(([, fileName, content]) => [fileName, content]).sort()).toEqual([['人物 (2).txt', '旧城'], ['人物.txt', '确认之后才写的']])
})

it('上次替换没删掉旧资料时，再导入相同内容会重新问，选替换就补删', async () => {
  const old = await importMaterial('港口', '人物.txt')
  const unfinished = await importText('旧城', '人物.txt', mocks.projectPath, 'openai', { provider: '', baseUrl: '', apiKey: '' }, 'author-material')
  const asked = await conflicts({ fileName: '人物.txt', text: '旧城' })

  expect(asked).toEqual([expect.objectContaining({ materialIndex: 0, documents: [expect.objectContaining({ id: old.docId })] })])
  expect(await importMaterial('旧城', '人物.txt', await asConfirmed(old.docId, unfinished.docId!))).toMatchObject({ success: true, docId: unfinished.docId, replaced: [old.docId] })
  expect(await library()).toEqual([['author-material', '人物.txt', '旧城']])
})

it('副本内容和检索记录对不上时，再导入相同内容会重建检索', async () => {
  const first = await importMaterial('原文写着灯塔', '人物.txt')
  const root = getProjectDataRoot(mocks.projectPath)
  writeKnowledgeCopy(root, first.docId, { ...readKnowledgeCopy(root, first.docId)!, content: '改成了钟楼' })
  await importMaterial('改成了钟楼', '人物.txt')

  expect(await readDocumentCopy(first.docId, mocks.projectPath)).toMatchObject({ indexStatus: 'current' })
})

it('补删时副本文件被占用，也如实报告旧资料已删', async () => {
  const old = await importMaterial('港口', '人物.txt')
  const unfinished = await importText('旧城', '人物.txt', mocks.projectPath, 'openai', { provider: '', baseUrl: '', apiKey: '' }, 'author-material')
  const confirmed = await asConfirmed(old.docId)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const remove = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('EBUSY') })
  const result = await importMaterial('旧城', '人物.txt', confirmed)
  remove.mockRestore()

  expect(result).toMatchObject({ success: true, docId: unfinished.docId, replaced: [old.docId] })
  expect(await library()).toEqual([['author-material', '人物.txt', '旧城']])
})

it('清理之后读不出文档表，也如实报告删掉了哪份', async () => {
  const db = await getConnection(mocks.projectPath)
  const old = await importMaterial('港口', '人物.txt')
  const result = await addChunks(mocks.projectPath, 'current', '人物.txt', ['旧城'], undefined, undefined, {
    corpusKind: 'project-knowledge',
    supersedes: document => {
      if (document.id !== old.docId) return false
      breakDocumentListing(db)
      return true
    },
  })
  vi.restoreAllMocks()

  expect(result).toMatchObject({ success: true, removed: [old.docId] })
  expect((await library()).map(([, , content]) => content)).toEqual([undefined])
})

it('没有副本的旧版资料，选替换就替换', async () => {
  await addChunks(mocks.projectPath, 'legacy', '人物.txt', ['旧版资料'], undefined, undefined, { corpusKind: 'project-knowledge' })

  expect(await conflicts({ fileName: '人物.txt', text: '旧城' })).toEqual([expect.objectContaining({ documents: [expect.objectContaining({ id: 'legacy', contentHash: null })] })])
  expect(await importMaterial('旧城', '人物.txt', [{ id: 'legacy', contentHash: null }])).toMatchObject({ success: true, replaced: ['legacy'] })
  expect(await library()).toEqual([['author-material', '人物.txt', '旧城']])
})

it('副本在、但读不出时，选替换也留着旧的', async () => {
  const old = await importMaterial('港口', '人物.txt')
  fs.writeFileSync(copyFileOf(old.docId), '坏掉的副本')
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  expect(await importMaterial('旧城', '人物.txt', [{ id: old.docId, contentHash: null }])).toMatchObject({ success: true, replaced: [] })
  const documents = await call<ListedDocument[]>('kb:list-documents', mocks.projectPath)
  expect(documents.map(({ fileName }) => fileName).sort()).toEqual(['人物 (2).txt', '人物.txt'])
})

it('编号中间缺了一份时，后面的相同内容仍认得出', async () => {
  await importMaterial('港口', '人物.txt')
  const second = await importMaterial('旧城', '人物.txt')
  const third = await importMaterial('山里', '人物.txt')
  await removeDocument(mocks.projectPath, second.docId)

  expect(await conflicts({ fileName: '人物.txt', text: '山里' })).toEqual([])
  expect(await importMaterial('山里', '人物.txt')).toMatchObject({ success: true, docId: third.docId })
  expect(await library()).toHaveLength(2)
})

it('资料目录读不出时停止导入，不当成空知识库', async () => {
  await importMaterial('港口', '人物.txt')
  closeConnection(mocks.projectPath)
  fs.rmSync(path.join(getProjectDataRoot(mocks.projectPath), 'lancedb', 'documents.lance', '_versions'), { recursive: true })

  await expect(conflicts({ fileName: '人物.txt', text: '旧城' })).rejects.toThrow()
  expect(await importMaterial('旧城', '人物.txt')).toMatchObject({ success: false })
})

it('替换指令点到定稿章节或拆书参考时不删它们', async () => {
  const chapter = await importChapter('定稿正文', '第1章 雾钟.txt')
  await addChunks(mocks.projectPath, 'novel', '第1章 雾钟.txt', ['参考正文'], undefined, undefined, { corpusKind: 'reference' })
  await importMaterial('作者的提纲', '第1章 雾钟.txt', await asConfirmed(chapter.docId, 'novel', 'missing'))

  expect((await library()).map(([role]) => role)).toEqual(['author-material', 'finalized-chapter', 'reference'])
})

it('定稿、作者资料、拆书参考同名时，导入哪一种都不清掉另外两种', async () => {
  const name = '第1章 雾钟.txt'
  await addChunks(mocks.projectPath, 'novel', name, ['参考正文'], undefined, undefined, { corpusKind: 'reference' })
  await importMaterial('作者的提纲', name)
  const chapter = await importChapter('定稿正文', name)
  mocks.chapters.set(chapter.docId, 1)
  await importMaterial('作者的第二份提纲', name)

  expect(await library()).toEqual([
    ['author-material', '第1章 雾钟 (2).txt', '作者的第二份提纲'],
    ['author-material', name, '作者的提纲'],
    ['finalized-chapter', name, '定稿正文'],
    ['reference', name, undefined],
  ].sort())
})

it('重新定稿和失败重试照旧换掉同名的旧定稿，包括没有声明角色、只有定稿关联的旧文档', async () => {
  await addChunks(mocks.projectPath, 'legacy-chapter', '第2章 茶馆.txt', ['旧版定稿'], undefined, undefined, { corpusKind: 'project-knowledge' })
  mocks.chapters.set('legacy-chapter', 2)
  const unlinked = await importChapter('第一次', '第1章 雾钟.txt')
  const retried = await importChapter('第二次', '第1章 雾钟.txt')
  const replaced = await importChapter('新版定稿', '第2章 茶馆.txt')

  const documents = await call<ListedDocument[]>('kb:list-documents', mocks.projectPath)
  expect(documents.map(document => document.id).sort()).toEqual([retried.docId, replaced.docId].sort())
  expect(documents.map(document => document.id)).not.toContain(unlinked.docId)
})

it('旧版留下的同名文档分不清是定稿还是资料时，重新定稿不删它', async () => {
  await addChunks(mocks.projectPath, 'unlinked-legacy', '第1章 雾钟.txt', ['来历不明'], undefined, undefined, { corpusKind: 'project-knowledge' })
  const chapter = await importChapter('定稿正文', '第1章 雾钟.txt')

  const documents = await call<ListedDocument[]>('kb:list-documents', mocks.projectPath)
  expect(documents.map(({ id, role }) => [id, role]).sort()).toEqual([[chapter.docId, 'finalized-chapter'], ['unlinked-legacy', 'author-material']].sort())
})

it('导入前列出会撞上的旧资料：只列同名、内容不同的创作资料，并标出改过的', async () => {
  const people = await importMaterial('人物原文', '人物.txt')
  await editCopy(people.docId, '人物改过')
  await importMaterial('地点原文', '地点.txt')
  await importChapter('定稿正文', '第1章 雾钟.txt')

  expect(await conflicts(
    { fileName: '地点.txt', text: '地点原文' },
    { fileName: '人物.txt', text: '人物原文' },
    { fileName: '第1章 雾钟.txt', text: '提纲' },
    { fileName: '新资料.txt', text: '新的' },
  )).toEqual([{ materialIndex: 1, fileName: '人物.txt', documents: [{ id: people.docId, contentHash: (await asConfirmed(people.docId))[0].contentHash, importedAt: expect.any(String), edited: true }] }])
})

it('一次选的几份同名文件互不算冲突；其中一份和旧的相同时，旧的不进替换名单', async () => {
  expect(await conflicts({ fileName: '人物.txt', text: '港口' }, { fileName: '人物.txt', text: '旧城' })).toEqual([])
  await importMaterial('港口', '人物.txt')

  expect(await conflicts({ fileName: '人物.txt', text: '旧城' }, { fileName: '人物.txt', text: '港口' })).toEqual([])
  expect(await conflicts({ fileName: '人物.txt', text: '旧城' }, { fileName: '人物.txt', text: '山里' }))
    .toEqual([expect.objectContaining({ materialIndex: 0, fileName: '人物.txt' })])
})

it('两份都留之后，便携导出再恢复，两份都在', async () => {
  await importMaterial('港口', '人物.txt')
  await importMaterial('旧城', '人物.txt')
  await importChapter('定稿正文', '人物.txt')
  const snapshot = await readPortableKnowledgeSnapshot(getProjectDataRoot(mocks.projectPath))
  const before = await library()
  expect(before).toHaveLength(3)

  mocks.projectPath = workspace()
  await restorePortableKnowledgeSnapshot(getProjectDataRoot(mocks.projectPath), snapshot)
  expect(await library()).toEqual(before)
})
