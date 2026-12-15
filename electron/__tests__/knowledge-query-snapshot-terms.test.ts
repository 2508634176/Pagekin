import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openCanonicalProjectFixture } from '../../test/helpers/canonical-project-fixture'
import { closeProjectDatabase } from '../database'
import { importText } from '../knowledge-base'
import { captureKnowledgePassages } from '../services/generation-knowledge-source'
import { getProjectDataRoot } from '../services/project-data-locator'
import { closeConnection } from '../vector-store'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import { writingKnowledgeQuery, type KnowledgeQuery } from '../../src/shared/knowledge-query'

const model = { provider: 'openai', baseUrl: 'https://unused.example/v1', apiKey: '', modelName: 'fts-only' }
const roots: string[] = []

const matched = async (projectPath: string, query: KnowledgeQuery) => (await captureKnowledgePassages({ projectStorageRoot: getProjectDataRoot(projectPath), query, lanes: ['author'], chapterNumber: 1, linkedChapters: new Map() }))
  .passages.filter(passage => passage.matchedBy !== 'whole-library').map(passage => passage.text)

afterEach(async () => {
  closeProjectDatabase()
  for (const root of roots.splice(0)) {
    closeConnection(root)
    await removeDirectoryWithWindowsRetry(root)
  }
})

describe('chapter drafting knowledge snapshot', () => {
  it('finds material that shares only a word from the end of long key events', async () => {
    fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
    const projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache', 'kb-query-'))
    roots.push(projectPath)
    openCanonicalProjectFixture(projectPath)
    const material = '雾隐一带常年起雾，船家都绕着走。'
    for (const [fileName, text] of [['设定.md', material], ['杂记.md', '山里下着雨，没人说话。']]) {
      expect((await importText(text, fileName, projectPath, 'openai', model, 'author-material')).success).toBe(true)
    }
    const query = writingKnowledgeQuery({
      title: '夜渡',
      keyEvents: '林岚在灯塔里找到父亲留下的旧日志，日志提到沉船当晚有人在码头点灯示警；她决定趁退潮沿北岸礁石搜寻，途中遇见守塔人，两人争执后结伴而行，最终在雾隐渡的石碑下发现暗号。',
      characters: ['林岚', '守塔人'],
    })
    const found = await matched(projectPath, query)
    closeProjectDatabase()
    expect(found).toEqual([material])
  })

  it('finds material that shares only a later word of the author search hint when the blueprint is long', async () => {
    fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
    const projectPath = fs.mkdtempSync(path.resolve('.runtime/.cache', 'kb-query-'))
    roots.push(projectPath)
    openCanonicalProjectFixture(projectPath)
    const material = '账簿藏在阁楼。'
    for (const [fileName, text] of [['设定.md', material], ['杂记.md', '山里下着雨，没人说话。']]) {
      expect((await importText(text, fileName, projectPath, 'openai', model, 'author-material')).success).toBe(true)
    }
    const query = writingKnowledgeQuery({
      knowledgeQueryHint: '潮汐账簿',
      title: '夜渡',
      keyEvents: Array.from({ length: 60 }, (_, index) => `clue${index}`).join('，'),
      characters: ['林岚'],
    })
    const found = await matched(projectPath, query)
    closeProjectDatabase()
    expect(found).toEqual([material])
  })
})
