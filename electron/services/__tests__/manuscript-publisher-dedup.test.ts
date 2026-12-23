import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeProjectDatabase } from '../../database'
import { openCanonicalProjectFixture } from '../../../test/helpers/canonical-project-fixture'
import { reopenWithContent } from '../../../test/helpers/reopened-draft'
import { countDraftUnits } from '../../../src/shared/draft-units'
import { DraftRepository } from '../../repositories/draft-repository'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import {
  publishManuscript,
  removeManuscriptIfUnchanged,
  republishTarget,
  writtenManuscripts,
} from '../manuscript-publisher'
import { removeReplacedManuscripts } from '../replaced-final-cleanup'

let projectRoot = ''

beforeEach(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-dedup-pub-'))
})

afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(projectRoot, { recursive: true, force: true })
})

const file = (name: string) => path.join(projectRoot, name)
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

describe('实体稿发布首行重复章头去重（#1401）', () => {
  it.each([
    {
      name: '中文数字纯文本重复章头',
      chapterNumber: 1,
      chapterTitle: '陈阿婆的渡票',
      content: '第一章 陈阿婆的渡票\n\n渡口石阶泛着青苔。',
      expected: '第1章 陈阿婆的渡票\n\n渡口石阶泛着青苔。',
    },
    {
      name: '前导空行、双全角空格与多连空行',
      chapterNumber: 2,
      chapterTitle: '纸扎铺的封套',
      content: '\r\n　　\r\n　　第二章：纸扎铺的封套\r\n\r\n\r\n　　门帘被风掀开一角。',
      expected: '第2章 纸扎铺的封套\n\n　　门帘被风掀开一角。',
    },
    {
      name: '错章号但精确匹配非空章名',
      chapterNumber: 6,
      chapterTitle: '第一百零八号',
      content: '第七章 第一百零八号\n\n旧号牌压在抽屉底层。',
      expected: '第6章 第一百零八号\n\n旧号牌压在抽屉底层。',
    },
    {
      name: 'Markdown 井号前缀的重复章头',
      chapterNumber: 3,
      chapterTitle: '酒葫芦里的旧事',
      content: '## 第三章——酒葫芦里的旧事\n\n\n酒香散在雨夜里。',
      expected: '第3章 酒葫芦里的旧事\n\n酒香散在雨夜里。',
    },
    {
      name: '英文 Chapter 前缀的重复章头',
      chapterNumber: 4,
      chapterTitle: 'Night Library',
      content: 'Chapter Four - Night Library\n\nDust floated in the beam.',
      expected: '第4章 Night Library\n\nDust floated in the beam.',
    },
  ])('新发布去除重复章头：$name', async ({ chapterNumber, chapterTitle, content, expected }) => {
    const targetFileName = `第${chapterNumber}章 ${chapterTitle}.txt`
    await publishManuscript({ projectRoot, targetFileName, chapterNumber, chapterTitle, content })
    expect(fs.readFileSync(file(targetFileName), 'utf8')).toBe(expected)
  })

  it.each([
    {
      name: '非章头 Markdown 小节标题 # 场景一 保留在正文',
      chapterNumber: 1,
      chapterTitle: '雾钟',
      content: '# 场景一\n\n钟声穿过海雾。',
      expected: '第1章 雾钟\n\n# 场景一\n\n钟声穿过海雾。',
    },
    {
      name: '错章号后标题接正文文字不误删',
      chapterNumber: 4,
      chapterTitle: '归来',
      content: '第七章 归来的人已经不在了。\n\n石阶上空无一人。',
      expected: '第4章 归来\n\n第七章 归来的人已经不在了。\n\n石阶上空无一人。',
    },
    {
      name: '无标题章首句「第一章结束。」不误删',
      chapterNumber: 1,
      chapterTitle: '',
      content: '第一章结束。\n\n夜雨落下来。',
      expected: '第1章\n\n第一章结束。\n\n夜雨落下来。',
    },
  ])('防误删：$name', async ({ chapterNumber, chapterTitle, content, expected }) => {
    const targetFileName = chapterTitle ? `第${chapterNumber}章 ${chapterTitle}.txt` : `第${chapterNumber}章.txt`
    await publishManuscript({ projectRoot, targetFileName, chapterNumber, chapterTitle, content })
    expect(fs.readFileSync(file(targetFileName), 'utf8')).toBe(expected)
  })
})

describe('历史未手改旧实体稿安全回收与作者手改保护', () => {
  it('历史版本按 ^#+ 剥离 # 场景一 落盘的旧实体稿，经 removeManuscriptIfUnchanged 可安全回收', () => {
    const chapter = {
      chapterNumber: 3,
      chapterTitle: 'Who? 3:00',
      content: '# 场景一\n\n钟停在三点。',
    }
    const legacyMasterDisk = '第3章 Who? 3:00\n\n钟停在三点。'
    const legacySanitizedDisk = '第3章 Who_ 3_00\n\n钟停在三点。'
    const published = writtenManuscripts(chapter)

    expect(published[0]).toBe('第3章 Who? 3:00\n\n# 场景一\n\n钟停在三点。')
    expect(published).toContain(legacyMasterDisk)
    expect(published).toContain(legacySanitizedDisk)

    fs.writeFileSync(file('legacy-master.txt'), legacyMasterDisk, 'utf8')
    fs.writeFileSync(file('legacy-sanitized.txt'), legacySanitizedDisk, 'utf8')
    expect(removeManuscriptIfUnchanged(projectRoot, 'legacy-master.txt', published)).toBe('removed')
    expect(removeManuscriptIfUnchanged(projectRoot, 'legacy-sanitized.txt', published)).toBe('removed')
    expect(fs.existsSync(file('legacy-master.txt'))).toBe(false)
    expect(fs.existsSync(file('legacy-sanitized.txt'))).toBe(false)
  })

  it('历史版本未去重落盘的旧实体稿，在重定稿替换清理和幂等重发时都认得且不误删手改稿', async () => {
    openCanonicalProjectFixture(projectRoot)
    const oldContent = '第一章 陈阿婆的渡票\n\n渡口石阶泛着青苔。'
    const oldLegacyDisk = `第1章 陈阿婆的渡票\n\n${oldContent}`
    const oldTarget = '第1章 陈阿婆的渡票.txt'

    const firstDraftId = DraftRepository.create({
      chapterNumber: 1,
      source: 'write',
      content: oldContent,
      wordCount: countDraftUnits(oldContent),
    })
    const firstCommit = FinalizationRepository.commit({
      finalizationId: randomUUID(),
      draftId: firstDraftId,
      chapterNumber: 1,
      chapterTitle: '陈阿婆的渡票',
      content: oldContent,
      contentHash: sha256(oldContent),
      contentRevision: 1,
      targetFileName: oldTarget,
    })
    fs.writeFileSync(file(oldTarget), oldLegacyDisk, 'utf8')
    FinalizationRepository.markPublished(firstCommit.finalizationId)

    expect(republishTarget({
      projectRoot,
      targetFileName: oldTarget,
      chapterNumber: 1,
      chapterTitle: '陈阿婆的渡票',
      content: oldContent,
      finalizationId: 'fin-restore',
      reserved: new Set(),
    })).toBe(oldTarget)

    const newContent = '第一章 陈阿婆的渡票\n\n新修订的正文。'
    const newTarget = '第1章 陈阿婆的渡票 (2).txt'
    const secondDraftId = reopenWithContent(1, newContent)
    const secondCommit = FinalizationRepository.commit({
      finalizationId: randomUUID(),
      draftId: secondDraftId,
      chapterNumber: 1,
      chapterTitle: '陈阿婆的渡票',
      content: newContent,
      contentHash: sha256(newContent),
      contentRevision: 1,
      targetFileName: newTarget,
    })
    await publishManuscript({
      projectRoot,
      targetFileName: newTarget,
      chapterNumber: 1,
      chapterTitle: '陈阿婆的渡票',
      content: newContent,
    })
    FinalizationRepository.markPublished(secondCommit.finalizationId)

    await removeReplacedManuscripts(projectRoot, secondDraftId)

    expect(fs.existsSync(file(oldTarget))).toBe(false)
    expect(fs.readFileSync(file(newTarget), 'utf8')).toBe('第1章 陈阿婆的渡票\n\n新修订的正文。')
  })

  it('作者在磁盘手工改过的旧实体稿绝不被回收，也不被覆盖', async () => {
    const chapter = {
      chapterNumber: 1,
      chapterTitle: '雾钟',
      content: '# 场景一\n\n钟声穿过海雾。',
    }
    const edited = '第1章 雾钟\n\n钟声穿过海雾。\n作者手工补记。'
    const targetFileName = '第1章 雾钟.txt'
    fs.writeFileSync(file(targetFileName), edited, 'utf8')

    expect(removeManuscriptIfUnchanged(projectRoot, targetFileName, writtenManuscripts(chapter))).toBe('changed')
    await expect(publishManuscript({ projectRoot, targetFileName, ...chapter }))
      .rejects.toThrow(/^MANUSCRIPT_TARGET_CONFLICT$/u)
    expect(fs.readFileSync(file(targetFileName), 'utf8')).toBe(edited)
  })
})
