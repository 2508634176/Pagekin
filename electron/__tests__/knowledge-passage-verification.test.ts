import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationKnowledgeSnapshot, GenerationKnowledgeSnapshotV1, GenerationKnowledgeSnapshotV2 } from '../../src/shared/generation-knowledge'
import { prepareCanonicalStorageFixture } from '../../test/helpers/canonical-project-fixture'
import { matchedPassages, textSearch, version1Snapshot, version2Snapshot } from '../../test/helpers/captured-knowledge'
import { clearKnowledgeBase, importPlanningMaterial, importText, readDocumentCopy, removeDocument, saveDocumentCopy } from '../knowledge-base'
import { freezeKnowledgeCandidates, recallKnowledgeCandidates, verifyGenerationKnowledge, type RecalledLane } from '../services/generation-knowledge-source'
import { stopKnowledgeTidy } from '../services/knowledge-tidy'
import { getProjectDataRoot } from '../services/project-data-locator'
import { leaveCopyUnindexed } from '../../test/helpers/unindexed-knowledge-copy'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import { addChunks, closeConnection } from '../vector-store'

vi.mock('../embedding', () => ({ chunkText: (text: string) => text.split('\n\n'), generateEmbeddings: vi.fn() }))

const NO_MODEL = { provider: '', baseUrl: '', apiKey: '' }
const USED = '潮钟设定.md', OTHER = '旧城地图.md'
const USED_TEXT = '潮钟每逢大潮自鸣三声。\n\n守钟人姓沈。'
let projectPath: string

beforeEach(() => {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache/kbv2-'))
  prepareCanonicalStorageFixture(projectPath)
})
afterEach(async () => {
  await stopKnowledgeTidy(projectPath)
  closeConnection(projectPath)
  await removeDirectoryWithWindowsRetry(projectPath)
})

const importMaterial = async (text: string, fileName: string) => {
  const imported = await importText(text, fileName, projectPath, 'openai', NO_MODEL, 'author-material')
  expect(imported.success).toBe(true)
  return imported.docId!
}
const save = async (docId: string, text: string) => {
  const copy = await readDocumentCopy(docId, projectPath)
  expect(await saveDocumentCopy(docId, text, copy.contentHash!, projectPath, NO_MODEL)).toMatchObject({ success: true, copy: { indexStatus: 'current' } })
}
const search = () => ({ projectStorageRoot: getProjectDataRoot(projectPath), query: '潮钟' })
const verify = (snapshot: GenerationKnowledgeSnapshot) => verifyGenerationKnowledge({ projectStorageRoot: getProjectDataRoot(projectPath), snapshot })

async function usedPassage() {
  const used = await importMaterial(USED_TEXT, USED)
  const other = await importMaterial('旧城地图画着三座桥。', OTHER)
  const snapshot = version2Snapshot(await matchedPassages(search()), 3)
  expect(snapshot.passages.map(passage => [passage.documentId, passage.text])).toEqual([[used, '潮钟每逢大潮自鸣三声。']])
  await expect(verify(snapshot)).resolves.toEqual([{ id: used, corpusKind: 'project-knowledge', materialRole: 'author-material' }])
  return { used, other, snapshot }
}

describe('version 2 knowledge snapshots are verified passage by passage (#1312)', () => {
  it.each<[string, (other: string) => Promise<unknown>]>([
    ['importing another material', () => importMaterial('潮钟之外另有一口哑钟。', '哑钟.md')],
    ['importing a split reference book', () => addChunks(projectPath, 'reference', '参考小说.txt', ['潮钟响了'], undefined, undefined, { corpusKind: 'reference' })],
    ['editing another material', other => save(other, '旧城地图重画了五座桥。')],
    ['deleting another material', other => removeDocument(other, projectPath)],
  ])('stays valid after %s', async (_name, write) => {
    const { other, snapshot } = await usedPassage()
    await write(other)
    await expect(verify(snapshot)).resolves.toHaveLength(1)
  })

  it.each<[string, (used: string) => Promise<unknown>]>([
    ['deleted', used => removeDocument(used, projectPath)],
    ['edited while updating search failed', async used => leaveCopyUnindexed(projectPath, used, '潮钟改为自鸣五声。')],
    ['edited and saved', used => save(used, '潮钟改为自鸣五声。\n\n守钟人姓沈。')],
    ['extended around the unchanged passage', used => save(used, `${USED_TEXT}\n\n钟楼后来塌了。`)],
    ['replaced by a same-name import', used => importPlanningMaterial(`${USED_TEXT}改过。`, USED, projectPath, 'openai', NO_MODEL, new Map(), [{ id: used, contentHash: createHash('sha256').update(USED_TEXT, 'utf8').digest('hex') }])],
    ['cleared with the whole library', () => clearKnowledgeBase(projectPath)],
  ])('is rejected once the used material is %s', async (_name, write) => {
    const { used, snapshot } = await usedPassage()
    await write(used)
    await expect(verify(snapshot)).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')
  })

  it.each<[string, Partial<GenerationKnowledgeSnapshotV2['passages'][number]>]>([
    ['text', { text: '潮钟从不作响。' }],
    ['content hash', { contentHash: 'f'.repeat(64) }],
    ['chunk', { chunkId: '不存在的片段' }],
    ['file name', { fileName: OTHER }],
  ])('is rejected when the frozen %s does not match the library', async (_name, change) => {
    const { snapshot } = await usedPassage()
    Object.assign(snapshot.passages[0]!, change)
    await expect(verify(snapshot)).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')
  })

  it.each([1, 2] as const)('notices a later material whose copy disappears while an earlier one is being checked (version %s)', async version => {
    await importMaterial('潮钟每逢大潮自鸣三声。', USED)
    await importMaterial('潮钟之外另有一口哑钟。', OTHER)
    const captured = await version1Snapshot(search())
    const version2 = version2Snapshot(await matchedPassages(search()), 3)
    const [first, second] = captured.items.map(item => path.join(getProjectDataRoot(projectPath), 'knowledge-copies', `${createHash('sha256').update(item.documentId, 'utf8').digest('hex')}.json`))
    expect([first, second].map(file => fs.existsSync(file!))).toEqual([true, true])
    const lstat = fs.promises.lstat
    const spy = vi.spyOn(fs.promises, 'lstat').mockImplementation((async (file: fs.PathLike) => {
      const stat = await lstat(file)
      if (file === first) fs.rmSync(second!, { force: true })
      return stat
    }) as typeof fs.promises.lstat)
    try {
      await expect(verify(version === 1 ? captured : version2)).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')
      expect(fs.existsSync(second!)).toBe(false)
    } finally { spy.mockRestore() }
  })

  it.each<[string, number, (captured: GenerationKnowledgeSnapshotV1, recalled: RecalledLane[]) => Promise<unknown>, (result: Promise<unknown>) => Promise<unknown>]>([
    ['finding passages', 2, () => matchedPassages(search()), result => expect(result).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')],
    ['freezing reranked passages', 1, (_captured, recalled) => freezeKnowledgeCandidates(search().projectStorageRoot, recalled, recalled.flatMap(lane => lane.candidates)), result => expect(result).resolves.toBeNull()],
    ['verifying a version 1 snapshot', 1, captured => verify(captured), result => expect(result).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')],
  ])('notices while %s that the copy disappears between two passages of one material', async (_name, checks, run, expectRefused) => {
    const docId = await importMaterial('潮钟每逢大潮自鸣三声。\n\n潮钟之外另有一口哑钟。', USED)
    const captured = await version1Snapshot(search())
    expect(captured.items.map(item => item.documentId)).toEqual([docId, docId])
    const recalled = await recallKnowledgeCandidates(textSearch(search()))
    const copy = path.join(getProjectDataRoot(projectPath), 'knowledge-copies', `${createHash('sha256').update(docId, 'utf8').digest('hex')}.json`)
    expect(fs.existsSync(copy)).toBe(true)
    const lstat = fs.promises.lstat
    let checked = 0
    const spy = vi.spyOn(fs.promises, 'lstat').mockImplementation((async (file: fs.PathLike) => {
      const stat = await lstat(file)
      if (file === copy && ++checked === checks) fs.rmSync(copy)
      return stat
    }) as typeof fs.promises.lstat)
    try {
      await expectRefused(run(captured, recalled))
      expect(fs.existsSync(copy)).toBe(false)
    } finally { spy.mockRestore() }
  })

  it('passes without passages whatever the library does, even when the library cannot be read', async () => {
    const { snapshot } = await usedPassage()
    const searched: GenerationKnowledgeSnapshotV2 = { ...snapshot, passages: [] }
    const unavailable: GenerationKnowledgeSnapshotV2 = { ...searched, outcome: { kind: 'unavailable', reason: 'legacy-migration' } }
    await importMaterial('潮钟之外另有一口哑钟。', '哑钟.md')
    fs.writeFileSync(path.join(getProjectDataRoot(projectPath), 'vectors.json'), '[]')
    await expect(verify(searched)).resolves.toEqual([])
    await expect(verify(unavailable)).resolves.toEqual([])
    await expect(verify(snapshot)).rejects.toThrow('GENERATION_KNOWLEDGE_LEGACY_PENDING')
  })

  it('still fails a version 1 snapshot on an unrelated import', async () => {
    await importMaterial(USED_TEXT, USED)
    const captured = await version1Snapshot(search())
    await expect(verify(captured)).resolves.toBeUndefined()
    await importMaterial('潮钟之外另有一口哑钟。', '哑钟.md')
    await expect(verify(captured)).rejects.toThrow('GENERATION_KNOWLEDGE_SOURCE_STALE')
  })

  it.each<[string, (snapshot: GenerationKnowledgeSnapshotV2) => unknown]>([
    ['has no passage list', snapshot => ({ ...snapshot, passages: undefined })],
    ['has an empty slot in its passage list', snapshot => ({ ...snapshot, passages: [null] })],
    ['has a passage without its document', snapshot => ({ ...snapshot, passages: snapshot.passages.map(passage => ({ ...passage, documentId: undefined })) })],
    ['has a passage without its relevance', snapshot => ({ ...snapshot, passages: snapshot.passages.map(passage => ({ ...passage, score: undefined })) })],
    ...[Number.NaN, Infinity, -0.1, 1.1, '0.5', null].map(score => [`gives a passage the relevance ${String(score)}`, (snapshot: GenerationKnowledgeSnapshotV2) => ({ ...snapshot, passages: snapshot.passages.map(passage => ({ ...passage, score })) })] as [string, (snapshot: GenerationKnowledgeSnapshotV2) => unknown]),
    ['lists the same passage twice', snapshot => ({ ...snapshot, passages: [...snapshot.passages, ...snapshot.passages] })],
  ])('calls a snapshot that %s invalid instead of stale', async (_name, malform) => {
    const { snapshot } = await usedPassage()
    await expect(verify(malform(snapshot) as never)).rejects.toThrow('GENERATION_KNOWLEDGE_INVALID_SNAPSHOT')
  })

  it('refuses a snapshot version it does not know', async () => {
    await expect(verify({ version: 3, passages: [] } as never)).rejects.toThrow('GENERATION_KNOWLEDGE_INVALID_SNAPSHOT')
  })
})
