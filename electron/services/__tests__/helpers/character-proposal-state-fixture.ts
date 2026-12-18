import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../../migrations/baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../../../migrations/desktop-registry'
import { migrateSchema } from '../../../migrations/runner'
import { SqliteSchemaAdapter } from '../../../migrations/sqlite-schema-adapter'
import { getProjectDb } from '../../../database'
import { FinalizationRepository } from '../../../repositories/finalization-repository'
import { commitCharacterIdentities, refreshCharacterIdentityProjection } from '../../../repositories/character-roster-repository'
import { SummaryRepository } from '../../../repositories/summary-repository'
import { GenerationRunRepository, textHash } from '../../../repositories/generation-run-repository'
import { createMainGenerationOwner } from '../../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../../model-execution-lease'
import { readMainGenerationPolicy } from '../../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../../generation-source-binding'
import { generationOutputContract } from '../../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../../generation-run-service'
import type { CharacterRosterEntry } from '../../../../src/shared/character-roster'
import type { ImportGlobalFactsReceipt } from '../../../../src/shared/import-global-facts'
import { CharacterProposalService } from '../../character-proposal-service'
import { proveCharacterProposal } from '../../generation-character-proposal-proof'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

export const PROPOSAL_TEST_MODEL: ModelProfile = {
  id: 'synthetic',
  name: '合成模型',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'gpt-4.1',
  apiKey: 'synthetic-fixture-key',
  baseUrl: 'https://api.openai.com/v1',
  temperature: 0.7,
  maxTokens: 2048,
  purposes: ['generation'],
  capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true },
}

export interface ChapterFixture {
  draftId: number
  chapterNumber: number
  finalizationId: string
  prose: string
}

export function createCharacterProposalStateFixture(
  cleanup: (() => void)[],
  options?: {
    chapters?: { chapterNumber: number; title: string; prose: string; withSummarySnapshot?: boolean }[]
    dispatch?: GenerationRunServiceDependencies['dispatch']
    initialCharacters?: { name: string; role?: 'protagonist' | 'supporting' }[]
  },
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-prop-state-'))
  const db = new Database(':memory:')
  vi.mocked(getProjectDb).mockReturnValue(db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name) VALUES('main','测试作品')")

  const seededIds = new Map<string, string>()
  if (options?.initialCharacters?.length) {
    db.transaction(() => {
      const receipt = commitCharacterIdentities(db, {
        approval: {
          operationId: 'seed-initial-characters',
          expectedRevision: 0,
          action: 'author-edit',
          source: {
            kind: 'author',
            source: { projectId: 'project', epoch: 'epoch', sourceId: 'seed', revision: 1, contentHash: textHash('seed') },
          },
        },
        changes: [],
        creations: options.initialCharacters!.map((character, index) => ({
          selectionKey: `seed:${index}`,
          fields: { name: character.name, role: character.role ?? 'supporting' },
        })),
        retireIds: [],
        relationships: [],
        resolutions: [],
      }, () => true)
      refreshCharacterIdentityProjection(db)
      receipt.created.forEach((created, index) => {
        seededIds.set(options.initialCharacters![index]!.name, created.characterId)
      })
    })()
  }

  const chapters: ChapterFixture[] = []
  for (const chapter of options?.chapters ?? []) {
    const contentResult = db.prepare('INSERT INTO contents(body) VALUES(?)').run('草稿')
    const draftResult = db.prepare("INSERT INTO drafts_all(chapter_number,version,status,content_id,word_count) VALUES(?,1,'draft',?,2)")
      .run(chapter.chapterNumber, Number(contentResult.lastInsertRowid))
    const draftId = Number(draftResult.lastInsertRowid)
    const finalizationId = `finalized-${chapter.chapterNumber}`
    db.prepare('INSERT INTO blueprints(chapter_number,title) VALUES(?,?)').run(chapter.chapterNumber, chapter.title)
    FinalizationRepository.commit({
      finalizationId,
      draftId,
      chapterNumber: chapter.chapterNumber,
      chapterTitle: chapter.title,
      content: chapter.prose,
      contentHash: textHash(chapter.prose),
      contentRevision: 1,
      targetFileName: `第${chapter.chapterNumber}章.txt`,
    })
    if (chapter.withSummarySnapshot !== false) {
      SummaryRepository.saveFinalizedContinuity({
        draftId,
        chapterNumber: chapter.chapterNumber,
        chapterNotes: `第${chapter.chapterNumber}章要点`,
        facts: [],
        projectionGeneration: 0,
        source: { draftId, finalizationId, chapterNumber: chapter.chapterNumber, contentHash: textHash(chapter.prose) },
      }, db)
    }
    chapters.push({ draftId, chapterNumber: chapter.chapterNumber, finalizationId, prose: chapter.prose })
  }

  const dispatchSpy = vi.fn<GenerationRunServiceDependencies['dispatch']>(options?.dispatch ?? (async (_req, opts) => {
    opts.onVisible({ kind: 'delta', text: '{"updates":[]}' })
    return { finishReason: 'stop', usage: null }
  }))
  const deps = {
    db,
    projectStorageRoot: root,
    globalDataRoot: root,
    readBuiltinPrompt: (key: string) => JSON.stringify({ key, systemRole: '编辑', content: '{{chapter_content}} {{existing_cards_json}}' }),
  }
  const owner = createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch: 'epoch',
    assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: () => PROPOSAL_TEST_MODEL }),
    loadModel: () => PROPOSAL_TEST_MODEL,
    dispatch: dispatchSpy,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, {
      ...selection,
      projectId: 'project',
      epoch: 'epoch',
      modelReceipt,
      policy,
      outputContract: generationOutputContract(selection),
    }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(
      deps,
      previous,
      'epoch',
      modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy),
    ).binding,
  })
  cleanup.push(() => {
    owner.suspendForProjectClose()
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const stageImportProposal = (operationId: string, entries: CharacterRosterEntry[]) => {
    const core = {
      genre: '悬疑',
      subGenre: '',
      targetAudience: '大众',
      totalChapters: 10,
      wordsPerChapter: 3000,
      plotStructure: 'three_act' as const,
      narrativePov: 'third_limited' as const,
      goldenFinger: '',
      globalGuidance: '',
      coreOutline: '',
      worldSetting: '',
      protagonistProfile: '',
      premise: '',
      worldbuilding: '',
      synopsis: '',
    }
    const proposalSource = {
      operationId,
      expectedRosterRevision: 0,
      core,
      characterEntries: entries,
    }
    const payloadHash = textHash(JSON.stringify(proposalSource))
    const receipt: ImportGlobalFactsReceipt = {
      operationId,
      payloadHash,
      idempotent: false,
      core,
      characterProposal: { proposalBatchId: `cpb:${operationId}`, sourceHash: payloadHash },
      proposalSource,
    }
    db.prepare('INSERT INTO import_global_fact_operations(operation_id,payload_hash,receipt_json) VALUES(?,?,?)')
      .run(operationId, payloadHash, JSON.stringify(receipt))
    const runs = new GenerationRunRepository(() => db)
    const service = new CharacterProposalService(db, 'project', (source, forWrite) => {
      const proved = proveCharacterProposal(db, runs, 'project', source, forWrite, () => {})
      if (source.kind === 'import' && !proved.provenance) {
        return {
          ...proved,
          provenance: {
            kind: 'generated',
            modelRevision: textHash('model-v1'),
            source: { projectId: 'project', epoch: 'epoch', sourceId: source.operationId, revision: 0, contentHash: proved.sourceHash },
          },
        }
      }
      return proved
    })
    return { service, batch: service.stage({ kind: 'import', operationId }) }
  }

  const runFinalizedExtraction = async (chapter: ChapterFixture, payload: unknown) => {
    dispatchSpy.mockImplementationOnce(async (_req, opts) => {
      opts.onVisible({ kind: 'delta', text: JSON.stringify(payload) })
      return { finishReason: 'stop', usage: null }
    })
    const prepared = owner.readFinalizedCharacterContext(chapter.draftId)
    const opened = owner.beginFinalizationGeneration({ slot: { source: prepared.context.source, stepKey: 'character_cards' }, modelId: PROPOSAL_TEST_MODEL.id })
    const executed = await owner.executeFinalizationGeneration({ handle: opened.view.handle })
    const artifact = executed.run.artifacts.at(-1)!
    const receipt = owner.commitFinalizationGeneration({
      handle: opened.view.handle,
      artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash },
    })
    if (receipt.stepKey !== 'character_cards') throw new Error('expected character_cards receipt')
    return receipt
  }

  return { db, owner, chapters, seededIds, dispatchSpy, stageImportProposal, runFinalizedExtraction }
}

export function importEntry(name: string, currentState?: CharacterRosterEntry['currentState']): CharacterRosterEntry {
  return {
    name,
    role: 'protagonist',
    gender: '女',
    age: '24',
    appearance: '黑发',
    personality: '沉静',
    background: '灯塔看守',
    abilities: '航海',
    motivation: '寻找真相',
    relationships: [],
    arc: '成长',
    notes: '',
    ...(currentState ? { currentState } : {}),
  }
}
