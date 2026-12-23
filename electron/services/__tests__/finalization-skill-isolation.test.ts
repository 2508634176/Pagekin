import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding, type GenerationSourceBindingInput } from '../generation-source-binding'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { getProjectDb } from '../../database'
import { textHash } from '../../repositories/generation-run-repository'
import { admitGenerationLedger } from '../../repositories/generation-ledger-admission'
import { generationOutputContract } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { FinalizationGenerationSlot } from '../../../src/shared/finalization-generation'
import type { GenerationRunServiceDependencies } from '../generation-run-service'

vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn() }))

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose()
  vi.restoreAllMocks()
})

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const prose = '林岚走进了北塔。'

function writeFixtureFile(root: string, relativePath: string, content: string) {
  const target = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
}

function createFixture(options: { forceLegacyReviewStage?: boolean } = {}) {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/b17-pr01-finalization-skills')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'case-'))
  const projectStorageRoot = path.join(root, 'project')
  const globalDataRoot = path.join(root, 'global')
  fs.mkdirSync(projectStorageRoot, { recursive: true })
  fs.mkdirSync(globalDataRoot, { recursive: true })
  prepareCanonicalStorageFixture(root)
  let db = new Database(path.join(root, '.ai-novel', 'project.db'))
  vi.mocked(getProjectDb).mockReturnValue(db)
  db.exec("INSERT INTO characters(name,character_id,cs_provenance) VALUES('林岚','character-lan','{}')")
  db.exec("INSERT INTO project_core(id,project_name) VALUES('main','定稿隔离测试'); INSERT INTO blueprints(chapter_number,title) VALUES(1,'北塔'); INSERT INTO contents(id,body) VALUES(1,'旧稿'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,2)")
  FinalizationRepository.commit({
    finalizationId: 'finalized-1',
    draftId: 1,
    chapterNumber: 1,
    chapterTitle: '北塔',
    content: prose,
    contentHash: textHash(prose),
    contentRevision: 1,
    targetFileName: '第一章.txt',
  })
  const characterId = db.prepare("SELECT character_id FROM characters WHERE name='林岚'").pluck().get() as string
  const model: ModelProfile = {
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
  const characterReply = JSON.stringify({
    updates: [{ characterId, currentState: { location: '北塔' }, evidence: { start: 0, end: prose.length, text: prose } }],
  })
  const dispatch: GenerationRunServiceDependencies['dispatch'] = async (request, dispatchOptions) => {
    const purpose = (request as { task?: { purpose?: string } }).task?.purpose
    dispatchOptions.onVisible({ kind: 'delta', text: purpose === 'finalized-character-state' ? characterReply : '林岚进入北塔。' })
    return { finishReason: 'stop', usage: null }
  }
  const deps = {
    db,
    projectStorageRoot,
    globalDataRoot,
    readBuiltinPrompt: (key: string) => JSON.stringify({ key, systemRole: '定稿编辑', content: '{{chapter_content}} {{existing_cards_json}}' }),
  }
  let forceLegacyReviewStage = options.forceLegacyReviewStage === true
  const makeOwner = (epoch: string) => createMainGenerationOwner({
    database: db,
    projectId: 'project',
    epoch,
    assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: id => (id === model.id ? model : null) }),
    loadModel: id => (id === model.id ? model : null),
    dispatch,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, {
      ...selection,
      skillStages: forceLegacyReviewStage ? ['review'] : selection.skillStages,
      projectId: 'project',
      epoch,
      modelReceipt,
      policy,
      outputContract: generationOutputContract(selection),
    }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(
      deps,
      previous,
      epoch,
      modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy),
    ).binding,
  })
  const owner = makeOwner('epoch-1')
  const reopen = () => {
    owner.suspendForProjectClose()
    db.close()
    db = new Database(path.join(root, '.ai-novel', 'project.db'))
    admitGenerationLedger(db)
    deps.db = db
    vi.mocked(getProjectDb).mockReturnValue(db)
    forceLegacyReviewStage = false
    const next = makeOwner('epoch-2')
    cleanups.unshift(() => next.suspendForProjectClose())
    return next
  }
  cleanups.push(() => {
    owner.suspendForProjectClose()
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const modelReceiptHash = hash('model')
  const bindingInput: GenerationSourceBindingInput = {
    projectId: 'project',
    epoch: 'epoch-1',
    operation: 'chapter',
    chapterNumber: 1,
    selectedDraftIds: [],
    selectedFinalizedDraftIds: [1],
    promptKeys: ['draft'],
    skillStages: [],
    modelReceipt: {
      modelId: 'synthetic',
      provider: 'openai',
      protocol: 'openai',
      modelName: 'gpt-4.1',
      modelRevision: modelReceiptHash,
      endpointFingerprint: modelReceiptHash,
      capabilityEvidence: {
        source: { contextWindowTokens: 'unknown', maxOutputTokens: 'user-operational-cap', featureFlags: 'unknown' },
        subjectFingerprint: modelReceiptHash,
        contextWindowTokens: 8000,
        maxOutputTokens: 1000,
        reasoning: false,
        structuredOutput: false,
        usage: true,
      },
    },
    policy: { version: 'fixture-v1', maxPhysicalRequests: 2 },
    outputContract: 'visible-text',
  }
  const source = owner.readFinalizedCharacterContext(1).context.source
  return {
    owner,
    reopen,
    get db() { return db },
    deps,
    bindingInput,
    projectStorageRoot,
    globalDataRoot,
    source,
  }
}

describe('generation-source-binding skill isolation and missing-file guard', () => {
  it.each([
    ['corrupted json', '{not-valid-json'],
    ['invalid schema', JSON.stringify({ version: 2, bindings: null })],
  ])('short-circuits before parsing writing-skills.json when skillStages is empty (%s)', (_label, content) => {
    const f = createFixture()
    writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', content)
    const built = buildGenerationSourceBinding(f.deps, { ...f.bindingInput, skillStages: [] })
    expect(built.binding.sourceManifest.skillStages).toEqual([])
    expect(built.binding.fingerprint.skillSnapshotHash).toBe(hash(JSON.stringify([])))
  })

  it.each(['user', 'project'] as const)('throws GENERATION_SKILL_MISSING when a bound %s skill file is absent', scope => {
    const f = createFixture()
    writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', JSON.stringify({
      version: 1,
      bindings: { drafting: `${scope}:absent-skill` },
    }))
    expect(() => buildGenerationSourceBinding(f.deps, { ...f.bindingInput, skillStages: ['drafting'] }))
      .toThrow(/^GENERATION_SKILL_MISSING$/u)
  })
})

describe('finalization post-processing zero writing-skill isolation (#1416)', () => {
  it.each([
    ['missing review skill file', (f: ReturnType<typeof createFixture>) => {
      writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', JSON.stringify({ version: 1, bindings: { review: 'user:removed-review' } }))
    }],
    ['incompatible review skill language', (f: ReturnType<typeof createFixture>) => {
      writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', JSON.stringify({ version: 1, bindings: { review: 'user:en-review' } }))
      writeFixtureFile(f.globalDataRoot, 'skills/en-review/SKILL.md', '---\nname: en-review\nlanguage: en-US\nstage: review\n---\nEnglish only review.')
    }],
    ['corrupted writing-skills.json', (f: ReturnType<typeof createFixture>) => {
      writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', '{broken-skills')
    }],
  ])('runs chapter_notes and character_cards with skillStages: [] despite %s', async (_label, plant) => {
    const f = createFixture()
    plant(f)

    const notesSlot: FinalizationGenerationSlot = { source: f.source, stepKey: 'chapter_notes' }
    const notesBegin = f.owner.beginFinalizationGeneration({ slot: notesSlot, modelId: 'synthetic' })
    const notesExec = await f.owner.executeFinalizationGeneration({ handle: notesBegin.view.handle })
    const notesArtifact = notesExec.run.artifacts.at(-1)!
    const notesCommit = f.owner.commitFinalizationGeneration({
      handle: notesBegin.view.handle,
      artifact: { artifactId: notesArtifact.artifactId, revision: notesArtifact.revision, textHash: notesArtifact.textHash },
    })
    expect(notesCommit).toMatchObject({ success: true, stepKey: 'chapter_notes' })

    const cardsSlot: FinalizationGenerationSlot = { source: f.source, stepKey: 'character_cards' }
    const cardsBegin = f.owner.beginFinalizationGeneration({ slot: cardsSlot, modelId: 'synthetic' })
    const cardsExec = await f.owner.executeFinalizationGeneration({ handle: cardsBegin.view.handle })
    const cardsArtifact = cardsExec.run.artifacts.at(-1)!
    const cardsCommit = f.owner.commitFinalizationGeneration({
      handle: cardsBegin.view.handle,
      artifact: { artifactId: cardsArtifact.artifactId, revision: cardsArtifact.revision, textHash: cardsArtifact.textHash },
    })
    expect(cardsCommit).toMatchObject({ success: true, stepKey: 'character_cards', applied: 1 })

    const manifests = f.db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[]
    expect(manifests.map(row => JSON.parse(row).sourceManifest.skillStages)).toEqual([[], []])

    writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', JSON.stringify({ version: 1, bindings: { review: 'user:changed-later' } }))
    const reopened = f.reopen()
    expect(reopened.readFinalizationGeneration({ slot: notesSlot })).toMatchObject({ sourceStatus: 'current', effect: notesCommit })
    expect(reopened.readFinalizationGeneration({ slot: cardsSlot })).toMatchObject({ sourceStatus: 'current', effect: cardsCommit })
  })

  it('keeps historical completed finalization runs persisted with skillStages: [review] readable after upgrade', async () => {
    const f = createFixture({ forceLegacyReviewStage: true })
    writeFixtureFile(f.projectStorageRoot, 'writing-skills.json', JSON.stringify({ version: 1, bindings: { review: 'user:legacy-review' } }))
    writeFixtureFile(f.globalDataRoot, 'skills/legacy-review/SKILL.md', '---\nname: legacy-review\nlanguage: zh-CN\nstage: review\n---\n历史审稿指导。')

    const notesSlot: FinalizationGenerationSlot = { source: f.source, stepKey: 'chapter_notes' }
    const notesBegin = f.owner.beginFinalizationGeneration({ slot: notesSlot, modelId: 'synthetic' })
    const notesExec = await f.owner.executeFinalizationGeneration({ handle: notesBegin.view.handle })
    const notesArtifact = notesExec.run.artifacts.at(-1)!
    const notesCommit = f.owner.commitFinalizationGeneration({
      handle: notesBegin.view.handle,
      artifact: { artifactId: notesArtifact.artifactId, revision: notesArtifact.revision, textHash: notesArtifact.textHash },
    })
    const persisted = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(notesBegin.view.handle.runId) as string)
    expect(persisted.sourceManifest.skillStages).toEqual(['review'])

    const reopenedIntact = f.reopen()
    expect(reopenedIntact.readFinalizationGeneration({ slot: notesSlot })).toMatchObject({
      sourceStatus: 'current',
      effect: notesCommit,
    })

    fs.rmSync(path.join(f.globalDataRoot, 'skills/legacy-review/SKILL.md'))
    expect(reopenedIntact.readFinalizationGeneration({ slot: notesSlot })).toMatchObject({
      effect: notesCommit,
    })
  })
})
