import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../test/helpers/canonical-project-fixture'
import { importText } from '../knowledge-base'
import { getProjectDataRoot } from '../services/project-data-locator'
import { version1Snapshot } from '../../test/helpers/captured-knowledge'
import { verifyGenerationKnowledge } from '../services/generation-knowledge-source'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'
import {
  addChunks, closeConnection, getConnection, listDocuments, readPortableKnowledgeSnapshot,
  restorePortableKnowledgeSnapshot, serializePortableKnowledgeSnapshot, verifyPortableKnowledgeSnapshot,
} from '../vector-store'

const model = { provider: 'openai', baseUrl: '', apiKey: '' }
const roots: string[] = []

function workspace(): string {
  fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
  const root = fs.mkdtempSync(path.resolve('.runtime/.cache/material-role-'))
  roots.push(root)
  prepareCanonicalStorageFixture(root)
  return root
}

async function roles(projectPath: string): Promise<Record<string, unknown>> {
  return Object.fromEntries((await listDocuments(projectPath)).map(document => [document.fileName, document.materialRole]))
}

let projectPath: string
beforeEach(() => { projectPath = workspace() })
afterEach(async () => {
  for (const root of roots.splice(0)) {
    closeConnection(root)
    await removeDirectoryWithWindowsRetry(root)
  }
})

describe('知识库文档的角色声明', () => {
  it('导入时声明的角色读得回来，没声明的旧文档和拆书参考为空', async () => {
    await addChunks(projectPath, 'old', '旧笔记.txt', ['旧港的灯塔。'], undefined, undefined, { corpusKind: 'project-knowledge' })
    expect((await importText('守塔人姓周。', '人物小传.txt', projectPath, 'openai', model, 'author-material')).success).toBe(true)
    expect((await importText('林岚登上灯塔。', '第1章 雾钟.txt', projectPath, 'openai', model, 'finalized-chapter')).success).toBe(true)
    await addChunks(projectPath, 'reference', '第1章 雾港.txt', ['铜铃响了三声。'], undefined, undefined, { corpusKind: 'reference' })

    expect(await roles(projectPath)).toEqual({
      '旧笔记.txt': undefined,
      '人物小传.txt': 'author-material',
      '第1章 雾钟.txt': 'finalized-chapter',
      '第1章 雾港.txt': undefined,
    })
  })

  it('列出旧作品的资料不改文档表，正在写的章用到的资料仍能通过复核', async () => {
    await addChunks(projectPath, 'old', '旧笔记.txt', ['旧港的灯塔。'], undefined, undefined, { corpusKind: 'project-knowledge' })
    const projectStorageRoot = getProjectDataRoot(projectPath)
    const snapshot = await version1Snapshot({ projectStorageRoot, query: '灯塔' })
    expect(snapshot.items).toHaveLength(1)

    expect(await listDocuments(projectPath)).toHaveLength(1)

    await expect(verifyGenerationKnowledge({ projectStorageRoot, snapshot })).resolves.toBeUndefined()
    const documents = await (await getConnection(projectPath)).openTable('documents')
    expect((await documents.schema()).fields.map(field => field.name)).not.toContain('materialRole')
  })

  it('便携导出与恢复带着角色，没有角色的文档恢复后仍为空', async () => {
    await addChunks(projectPath, 'old', '旧笔记.txt', ['旧港的灯塔。'], undefined, undefined, { corpusKind: 'project-knowledge' })
    await importText('守塔人姓周。', '人物小传.txt', projectPath, 'openai', model, 'author-material')
    await importText('林岚登上灯塔。', '第1章 雾钟.txt', projectPath, 'openai', model, 'finalized-chapter')
    const exported = JSON.parse(serializePortableKnowledgeSnapshot(await readPortableKnowledgeSnapshot(getProjectDataRoot(projectPath))).toString('utf8'))
    const target = workspace()

    await restorePortableKnowledgeSnapshot(getProjectDataRoot(target), exported)

    expect(await roles(target)).toEqual({ '旧笔记.txt': undefined, '人物小传.txt': 'author-material', '第1章 雾钟.txt': 'finalized-chapter' })
    await expect(verifyPortableKnowledgeSnapshot(getProjectDataRoot(target), exported)).resolves.toBe(true)
  })

  it('便携文件里认不出的角色被拒绝', async () => {
    await importText('守塔人姓周。', '人物小传.txt', projectPath, 'openai', model, 'author-material')
    const exported = JSON.parse(serializePortableKnowledgeSnapshot(await readPortableKnowledgeSnapshot(getProjectDataRoot(projectPath))).toString('utf8'))
    exported.documents[0].materialRole = 'someone-else'

    await expect(restorePortableKnowledgeSnapshot(getProjectDataRoot(workspace()), exported)).rejects.toThrow('PORTABLE_KNOWLEDGE_INVALID')
  })
})
