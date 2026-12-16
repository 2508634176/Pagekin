import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openCanonicalProjectFixture } from '../../../test/helpers/canonical-project-fixture'
import { reopenWithContent } from '../../../test/helpers/reopened-draft'
import { listTemporaryDirectory } from '../../../test/helpers/temporary-directory'
import { countDraftUnits } from '../../../src/shared/draft-units'
import { closeProjectDatabase } from '../../database'
import { DraftRepository } from '../../repositories/draft-repository'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { ChapterDeletionService, removeDeletedManuscript } from '../chapter-deletion-service'
import { FinalizationService } from '../finalization-service'
import { assertProjectStoragePathSupported } from '../project-storage-preflight'
import { publishManuscript, republishTarget, resolveManuscriptTarget, writtenManuscripts } from '../manuscript-publisher'
import { removeReplacedManuscripts } from '../replaced-final-cleanup'

const TITLE = 'Who? 3:00'
const FILE = '第3章 Who_ 3_00.txt'
const WRITTEN = '第3章 Who? 3:00\n\n钟停在三点。'
const WRITTEN_EARLIER = '第3章 Who_ 3_00\n\n钟停在三点。'
const BODY = '钟停在三点。'

let projectRoot = ''
const file = (name: string) => path.join(projectRoot, name)
const manuscripts = () => Object.fromEntries(listTemporaryDirectory(projectRoot).map(entry => entry.name).filter(name => name.endsWith('.txt') || name.endsWith('.tmp')).sort()
  .map(name => [name, fs.readFileSync(file(name), 'utf8')]))

beforeEach(() => { projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-forms-')) })
afterEach(() => {
  vi.restoreAllMocks()
  closeProjectDatabase()
  fs.rmSync(projectRoot, { recursive: true, force: true })
})

async function publishedAs(chapterNumber: number, chapterTitle: string): Promise<Record<string, string>> {
  const { fileName } = resolveManuscriptTarget({ projectRoot, chapterNumber, chapterTitle, finalizationId: randomUUID(), reserved: new Set() })
  await publishManuscript({ projectRoot, targetFileName: fileName, chapterNumber, chapterTitle, content: BODY })
  return manuscripts()
}

describe('章头照写作者的章名', () => {
  it.each([
    [TITLE, FILE, WRITTEN],
    ['a<b>c:d"e/f\\g|h?i*j', '第3章 a_b_c_d_e_f_g_h_i_j.txt', '第3章 a<b>c:d"e/f\\g|h?i*j\n\n钟停在三点。'],
    ['To be continued...', '第3章 To be continued.txt', '第3章 To be continued...\n\n钟停在三点。'],
    ['CON', '第3章 CON_.txt', '第3章 CON\n\n钟停在三点。'],
    ['第3章 茶馆', '第3章 第3章 茶馆.txt', '第3章 第3章 茶馆\n\n钟停在三点。'],
    ['——', '第3章 ——.txt', '第3章 ——\n\n钟停在三点。'],
    ['雨夜', '第3章 雨夜.txt', '第3章 雨夜\n\n钟停在三点。'],
    ['为什么？', '第3章 为什么？.txt', '第3章 为什么？\n\n钟停在三点。'],
    ['', '第3章.txt', '第3章\n\n钟停在三点。'],
  ])('%j', async (title, fileName, text) => {
    expect(await publishedAs(3, title)).toEqual({ [fileName]: text })
  })

  it('章名里的换行和控制字符换成空格，章头只有一行', async () => {
    expect(Object.values(await publishedAs(3, '上半\r\n下半\u0007 尾\t声'))).toEqual(['第3章 上半 下半 尾 声\n\n钟停在三点。'])
  })
})

describe('章名就是本章章号时不重复写', () => {
  it.each([
    [3, '第3章'], [3, '第三章'], [3, ' 第 3 章 '], [3, '第３章'], [3, '3'], [3, '003'], [3, '第3章：'], [3, '## 第3章'],
    [3, 'Chapter 3'], [3, 'chapter 3:'], [3, 'CHAPTER III'], [3, 'Chapter Three'], [42, 'Chapter Forty-Two'],
    [10, '第十章'], [12, '第十二章'], [12, '第一十二章'], [102, '第一百零二章'], [102, '第一百〇二章'], [200, '第两百章'], [49, 'Chapter XLIX'],
    [100, 'Chapter One Hundred'], [105, 'Chapter One Hundred and Five'], [342, 'Chapter Three Hundred Forty-Two'], [1200, 'Chapter One Thousand Two Hundred'],
    [400, 'Chapter CD'], [1994, 'Chapter MCMXCIV'], [1234, '第一千二百三十四章'], [10000, '第一万章'], [12005, '第一万二千零五章'],
  ])('第 %i 章叫 %j', async (chapterNumber, title) => {
    expect(await publishedAs(chapterNumber, title)).toEqual({ [`第${chapterNumber}章.txt`]: `第${chapterNumber}章\n\n钟停在三点。` })
  })

  it.each([
    [9, '第三章'], [3, 'Chapter 4'], [3, '1984'], [3, '第三章的秘密'], [3, 'Chapter Three Kings'], [3, '三'], [3, '第3回'], [3, '第万章'], [3, 'Chapter civil'],
  ])('第 %i 章叫 %j，照写', async (chapterNumber, title) => {
    expect(Object.values(await publishedAs(chapterNumber, title))).toEqual([`第${chapterNumber}章 ${title}\n\n钟停在三点。`])
  })
})

describe('超长章名', () => {
  const longestRoot = 85

  it('书的路径最长 85 个字符，是应用自己的上限', () => {
    expect(() => assertProjectStoragePathSupported('r'.repeat(longestRoot), { platform: 'win32' })).not.toThrow()
    expect(() => assertProjectStoragePathSupported('r'.repeat(longestRoot + 1), { platform: 'win32' })).toThrow()
  })

  it.each(['长'.repeat(240), 'a'.repeat(240), '\u{20000}'.repeat(240), `${'a'.repeat(141)} . . . ${'b'.repeat(90)}`])(
    '文件名截短到放得下，章头写全名（%#）', async title => {
      const [[name, text], ...others] = Object.entries(await publishedAs(3, title))
      expect(others).toEqual([])
      expect(text).toBe(`第3章 ${title}\n\n钟停在三点。`)
      expect(name).toMatch(/^第3章 .+[^. ]\.txt$/u)
      expect(Buffer.from(name, 'utf8').toString('utf8')).toBe(name)
      const withLongestSuffix = name.replace(/\.txt$/u, ` (${'f'.repeat(12)}-999).txt`)
      expect(Buffer.byteLength(`.${withLongestSuffix}.${'0'.repeat(36)}.tmp`)).toBeLessThanOrEqual(255)
      expect(longestRoot + 1 + withLongestSuffix.length).toBeLessThanOrEqual(259)
    })

  it('截短后同名的文件已经在：另取名，原文件不动', async () => {
    const title = '长'.repeat(240)
    const [taken] = Object.keys(await publishedAs(3, title))
    fs.writeFileSync(file(taken), '作者自己的文件', 'utf8')
    const { fileName } = resolveManuscriptTarget({ projectRoot, chapterNumber: 3, chapterTitle: title, finalizationId: 'final-new', reserved: new Set() })
    await publishManuscript({ projectRoot, targetFileName: fileName, chapterNumber: 3, chapterTitle: title, content: BODY })
    expect(manuscripts()).toEqual({ [taken]: '作者自己的文件', [fileName]: `第3章 ${title}\n\n钟停在三点。` })
  })

  it('旧版没写出来的长文件名（库里已存）：再试就写出', async () => {
    const title = 'a'.repeat(240)
    await publishManuscript({ projectRoot, targetFileName: `第2章 ${title}.txt`, chapterNumber: 2, chapterTitle: title, content: BODY })
    expect(manuscripts()).toEqual({ [`第2章 ${title}.txt`]: `第2章 ${title}\n\n钟停在三点。` })
  })
})

describe('已发布的旧写法文件', () => {
  const chapter = { chapterNumber: 3, chapterTitle: TITLE, content: BODY }

  it('重新发布时原地换成新写法，不多出一份；再发一次不变', async () => {
    fs.writeFileSync(file(FILE), WRITTEN_EARLIER, 'utf8')
    expect(republishTarget({ projectRoot, targetFileName: FILE, ...chapter, finalizationId: 'final', reserved: new Set() })).toBe(FILE)
    await publishManuscript({ projectRoot, targetFileName: FILE, ...chapter })
    await publishManuscript({ projectRoot, targetFileName: FILE, ...chapter })
    expect(manuscripts()).toEqual({ [FILE]: WRITTEN })
  })

  it.each([
    ['CON', '第3章 CON_\n\n钟停在三点。'],
    ['To be continued...', '第3章 To be continued\n\n钟停在三点。'],
    ['上半\n下半', '第3章 上半_下半\n\n钟停在三点。'],
    ['第3章', '第3章 第3章\n\n钟停在三点。'],
    ['aux.txt', '第3章 aux.txt_\n\n钟停在三点。'],
  ])('v1.5.6 给 %j 写的章头都认得', async (chapterTitle, earlier) => {
    expect(writtenManuscripts({ chapterNumber: 3, chapterTitle, content: BODY })).toContain(earlier)
  })

  it.skipIf(process.platform !== 'win32')('旧文件正被别的程序占着：放开后接着换，不报失败', async () => {
    fs.writeFileSync(file(FILE), WRITTEN_EARLIER, 'utf8')
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) })
      .mockImplementation(rename)
    await publishManuscript({ projectRoot, targetFileName: FILE, ...chapter })
    expect(manuscripts()).toEqual({ [FILE]: WRITTEN })
  })

  it('换写法写到一半停下：旧文件还在，也不留临时文件', async () => {
    fs.writeFileSync(file(FILE), WRITTEN_EARLIER, 'utf8')
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) })
    await expect(publishManuscript({ projectRoot, targetFileName: FILE, ...chapter })).rejects.toThrow('ENOSPC')
    expect(manuscripts()).toEqual({ [FILE]: WRITTEN_EARLIER })
  })

  it.each([['旧写法的文件', WRITTEN_EARLIER], ['还没有文件', null]])('写临时文件期间作者保存了自己的内容（%s）：报冲突，作者的内容不动', async (_name, before) => {
    if (before !== null) fs.writeFileSync(file(FILE), before, 'utf8')
    const write = fs.writeFileSync.bind(fs)
    vi.spyOn(fs, 'writeFileSync').mockImplementation((target, data, options) => {
      write(target, data, options)
      if (String(target).endsWith('.tmp')) write(file(FILE), '作者刚保存的', 'utf8')
    })
    await expect(publishManuscript({ projectRoot, targetFileName: FILE, ...chapter })).rejects.toThrow(/^MANUSCRIPT_TARGET_CONFLICT$/u)
    expect(manuscripts()).toEqual({ [FILE]: '作者刚保存的' })
  })
})

describe('定稿、重新定稿、删章和恢复', () => {
  const finalizations = new FinalizationService()
  const deletions = () => new ChapterDeletionService({ finalizations,
    cleaner: { removeManuscript: removeDeletedManuscript, async removeKnowledgeDocument() {} } })

  beforeEach(() => { openCanonicalProjectFixture(projectRoot) })

  async function finalize(content: string, chapterTitle = TITLE): Promise<number> {
    const draftId = DraftRepository.getFinalizedByChapter(3) ? reopenWithContent(3, content)
      : DraftRepository.create({ chapterNumber: 3, source: 'write', content, wordCount: countDraftUnits(content) })
    const result = await finalizations.finalize({ projectRoot, draftId, chapterNumber: 3, chapterTitle, content, contentRevision: 1 })
    expect(result).toMatchObject({ success: true, publicationStatus: 'published' })
    return draftId
  }

  async function finalizedEarlier(text: string, targetFileName: string, chapterTitle: string): Promise<number> {
    const draftId = DraftRepository.create({ chapterNumber: 3, source: 'write', content: BODY, wordCount: countDraftUnits(BODY) })
    const { finalizationId } = FinalizationRepository.commit({ finalizationId: randomUUID(), draftId, chapterNumber: 3, chapterTitle, content: BODY,
      contentHash: createHash('sha256').update(BODY, 'utf8').digest('hex'), contentRevision: 1, targetFileName })
    fs.writeFileSync(file(targetFileName), text, 'utf8')
    FinalizationRepository.markPublished(finalizationId)
    return draftId
  }

  const EARLIER = [
    ['标点', WRITTEN_EARLIER, FILE, TITLE, WRITTEN],
    ['只有章号', '第3章 第3章\n\n钟停在三点。', '第3章 第3章.txt', '第3章', '第3章\n\n钟停在三点。'],
    ['新写法', WRITTEN, FILE, TITLE, WRITTEN],
  ] as const

  it.each(EARLIER)('重新定稿后旧文件被清掉，只剩新的一份（%s）', async (_name, text, targetFileName, title) => {
    await finalizedEarlier(text, targetFileName, title)
    const current = await finalize('钟又走了。', title)
    await removeReplacedManuscripts(projectRoot, current)
    expect(Object.values(manuscripts())).toEqual([expect.stringMatching(/\n\n钟又走了。$/u)])
  })

  it.each(EARLIER)('删章删掉自己写的文件；恢复后按原名重发成新写法（%s）', async (_name, text, targetFileName, title, rewritten) => {
    const draftId = await finalizedEarlier(text, targetFileName, title)
    const service = deletions()
    await service.delete(projectRoot, { draftId, chapterNumber: 3 })
    const [operation] = service.listIncomplete(projectRoot)
    if (operation) await service.confirmLegacyKnowledgeAbsent(projectRoot, operation.operationId)
    expect(manuscripts()).toEqual({})
    const [entry] = (service.listTrash() as { entries: { deletionId: string }[] }).entries
    expect(await service.restore(projectRoot, 'project', { deletionId: entry.deletionId, draftId, expectedMode: 'into-gap' }))
      .toMatchObject({ outcome: 'restored', publicationStatus: 'published' })
    expect(manuscripts()).toEqual({ [targetFileName]: rewritten })
  })

  it('作者改过的文件，删章时照旧留着', async () => {
    const draftId = await finalizedEarlier(`${WRITTEN_EARLIER}\n作者补的一行`, FILE, TITLE)
    const service = deletions()
    await service.delete(projectRoot, { draftId, chapterNumber: 3 })
    const [operation] = service.listIncomplete(projectRoot)
    if (operation) await service.confirmLegacyKnowledgeAbsent(projectRoot, operation.operationId)
    expect(manuscripts()).toEqual({ [FILE]: `${WRITTEN_EARLIER}\n作者补的一行` })
  })
})
