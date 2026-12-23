import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decodeCharacterDetails,
  decodeCharacterIdentityManifest,
  parseArchitectureCharacterProposal,
  validateCharacterDetail,
} from '../character-proposal-parser'
import {
  failureText,
  hasOwnErrorCopy,
  isRegisteredErrorCode,
  knownAppErrorMessage,
} from '../../i18n/app-errors'
import { shown } from '../../i18n/__tests__/shown-locale'
import { characterArchitecturePrompts } from '../../services/prompt-language'
import { GenerateCharactersCommand } from '../../services/workflows/commands/architecture.command'
import { proposalBatchFixture, proposalRuntimeFixture } from '../../services/workflows/commands/__tests__/character-proposal-runtime.fixture'
import { fakeRuntimeDependencies } from '../../services/workflows/commands/__tests__/workflow-generation-runtime.fixture'
import { useProjectStore } from '../../stores/project-store'
import type { NovelConfig } from '../ipc-channels'
import type { CharacterProposalSource } from '../character-proposal'
import type { WritingLanguage } from '../writing-language'
import { initializeLegacyBaselineSchema } from '../../../electron/migrations/baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../../../electron/migrations/desktop-registry'
import { migrateSchema } from '../../../electron/migrations/runner'
import { SqliteSchemaAdapter } from '../../../electron/migrations/sqlite-schema-adapter'
import { GenerationRunRepository, textHash } from '../../../electron/repositories/generation-run-repository'
import { CharacterProposalService } from '../../../electron/services/character-proposal-service'
import { proveCharacterProposal } from '../../../electron/services/generation-character-proposal-proof'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function baseSlots() {
  return [
    {
      slotId: 'slot-1',
      name: 'Lin Zhou',
      role: 'protagonist' as const,
      narrativeDuty: 'Lead the investigation',
      relations: [{ targetSlotId: 'slot-2', relation: 'ally' }],
    },
    {
      slotId: 'slot-2',
      name: 'Su Wan',
      role: 'supporting' as const,
      narrativeDuty: 'Hold the archive key',
      relations: [{ targetSlotId: 'slot-1', relation: 'ally' }],
    },
    {
      slotId: 'slot-3',
      name: 'Gu Yan',
      role: 'antagonist' as const,
      narrativeDuty: 'Protect the cover-up',
      relations: [{ targetSlotId: 'slot-1', relation: 'rival' }],
    },
  ]
}

function baseDetail(slot: ReturnType<typeof baseSlots>[number]): Record<string, unknown> {
  return {
    slotId: slot.slotId,
    name: slot.name,
    role: slot.role,
    gender: 'Male',
    age: '24',
    appearance: 'Tall with a coat',
    personality: 'Calm and guarded',
    background: 'Former archivist',
    abilities: 'Memory recall',
    motivation: 'Expose the ledger',
    arc: 'Learns to trust allies',
    notes: 'Carries a brass token',
    currentState: {
      location: 'Old Harbor',
      powerLevel: 'Mortal',
      physicalState: 'Healthy',
      mentalState: 'Alert',
      keyItems: ['Brass token'],
      recentEvents: ['Arrived at harbor'],
      updatedAtChapter: 0,
    },
  }
}

function openArchitectureProofDb(options: {
  writingLanguage: WritingLanguage
  manifestText: string
  detailText: string
  authorConfig?: Record<string, unknown> | null
}) {
  const db = new Database(':memory:')
  cleanups.push(() => { if (db.open) db.close() })
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.prepare("INSERT INTO project_core(id, project_name, writing_language) VALUES('main', ?, ?)").run(
    'Resilience Book',
    options.writingLanguage,
  )

  const runs = new GenerationRunRepository(() => db)
  const hash = (value: string) => textHash(value)
  const modelRevision = hash('model-revision')
  const fingerprint = {
    chapterBriefHash: hash('brief'),
    authorGuidanceHash: hash('guidance'),
    dependencyHash: hash('deps'),
    contextSnapshotHash: hash('ctx'),
    templateHash: hash('tpl'),
    skillSnapshotHash: hash('skill'),
    modelLeaseRevision: modelRevision,
    policyHash: hash('policy'),
    outputContractHash: hash('contract'),
  }

  const addRun = (runOptions: {
    nonce: string
    manifestText: string
    detailText: string
    authorConfig?: Record<string, unknown> | null
  }) => {
    const sourceManifest: Record<string, unknown> = {
      version: 1,
      operation: 'character-architecture',
      selectedDraftIds: [],
      selectedFinalizedDraftIds: [],
      promptKeys: ['character_dynamics'],
      skillStages: ['planning'],
      modelReceipt: { modelRevision },
      policy: {},
      outputContract: 'structured-data',
      ...(runOptions.authorConfig ? {
        authorInputs: [{
          id: 'architecture:author-config',
          text: JSON.stringify(runOptions.authorConfig),
        }],
      } : {}),
    }
    const opened = runs.open({
      projectId: 'project-1',
      epoch: 'epoch-1',
      operation: 'character-architecture',
      uiActionNonce: runOptions.nonce,
      frozenInputHash: hash(`frozen:${runOptions.nonce}`),
      fingerprint,
      contextSnapshotId: `context:${hash('ctx')}`,
      sourceManifest,
      sourceRefs: [],
      budget: {
        maxPhysicalRequests: 10,
        maxTokenLiability: 100_000,
        maxOutputPerRequest: 4096,
        maxActiveElapsedMs: 600_000,
      },
    })

    const recordArtifact = (nonce: string, purpose: string, text: string) => {
      const reserved = runs.reserve(opened.runId, nonce, hash(nonce), 2048, 2048, undefined, purpose)
      runs.markDispatched(reserved.attempt.attemptId)
      runs.snapshot(reserved.attempt.attemptId, 0, text)
      const settled = runs.settle(reserved.attempt.attemptId, null, 'stop')
      return settled.artifact!
    }

    const manifestArtifact = recordArtifact(`${runOptions.nonce}:manifest`, 'character-architecture-manifest', runOptions.manifestText)
    const detailArtifact = recordArtifact(`${runOptions.nonce}:details`, 'character-architecture-details', runOptions.detailText)
    const source: CharacterProposalSource = {
      kind: 'generation',
      inputKind: 'architecture',
      handle: {
        projectId: 'project-1',
        epoch: 'epoch-1',
        rootActionId: opened.rootActionId,
        runId: opened.runId,
      },
      manifestArtifactId: manifestArtifact.artifactId,
      artifacts: [manifestArtifact, detailArtifact].map(({ artifactId, revision, textHash: artifactHash }) => ({
        artifactId,
        revision,
        textHash: artifactHash,
      })),
    }

    return { source, manifestArtifact, detailArtifact }
  }

  const firstRun = addRun({
    nonce: 'nonce-1',
    manifestText: options.manifestText,
    detailText: options.detailText,
    authorConfig: options.authorConfig,
  })

  return { db, runs, addRun, ...firstRun }
}

const PRE_PR_V2_BASELINE_SOURCE_HASH = '53967bf67e3f2386b353053df40bd2f723a2b5503b4d324546ebfbec6516016b'
const PRE_PR_V2_BASELINE_BATCH_ID = 'cpb:d04c66f21f7cc54b796ea84d2a68be1bca375c979d97aa355131c00cd8aeb076'

function seedPrePrBaselineV2Receipt(db: InstanceType<typeof Database>, authorConfig?: Record<string, unknown>) {
  const slots = baseSlots()
  const entries = slots.map(baseDetail)
  const manifestText = JSON.stringify({ slots })
  const detailText = JSON.stringify({ entries })
  const rootActionId = '00000000-0000-4000-8000-000000000001'
  const runId = '00000000-0000-4000-8000-000000000002'
  const manifestAttemptId = '00000000-0000-4000-8000-000000000003'
  const manifestArtifactId = '00000000-0000-4000-8000-000000000004'
  const detailAttemptId = '00000000-0000-4000-8000-000000000005'
  const detailArtifactId = '00000000-0000-4000-8000-000000000006'
  const modelRevision = textHash('model-revision')
  const fingerprint = {
    chapterBriefHash: textHash('brief'),
    authorGuidanceHash: textHash('guidance'),
    dependencyHash: textHash('deps'),
    contextSnapshotHash: textHash('ctx'),
    templateHash: textHash('tpl'),
    skillSnapshotHash: textHash('skill'),
    modelLeaseRevision: modelRevision,
    policyHash: textHash('policy'),
    outputContractHash: textHash('contract'),
  }
  const budget = {
    maxPhysicalRequests: 10,
    maxTokenLiability: 100_000,
    maxOutputPerRequest: 4096,
    maxActiveElapsedMs: 600_000,
  }
  const action = {
    projectId: 'project-1',
    epoch: 'epoch-1',
    operation: 'character-architecture',
    uiActionNonce: 'baseline-v2',
    frozenInputHash: textHash('frozen:baseline-v2'),
    rootActionId,
    status: 'active',
  }
  const sourceManifest: Record<string, unknown> = {
    version: 1,
    operation: 'character-architecture',
    selectedDraftIds: [],
    selectedFinalizedDraftIds: [],
    promptKeys: ['character_dynamics'],
    skillStages: ['planning'],
    modelReceipt: { modelRevision },
    policy: {},
    outputContract: 'structured-data',
    ...(authorConfig ? { authorInputs: [{ id: 'architecture:author-config', text: JSON.stringify(authorConfig) }] } : {}),
  }
  const runBinding = {
    projectId: 'project-1',
    epoch: 'epoch-1',
    fingerprint,
    contextSnapshotId: `context:${textHash('ctx')}`,
    sourceManifest,
    sourceRefs: [],
  }
  db.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)')
    .run(rootActionId, 'baseline-v2-key', JSON.stringify(action), JSON.stringify(budget))
  db.prepare('INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,?,?,?)')
    .run(runId, rootActionId, JSON.stringify(runBinding), 'running', 1, 'baseline-v2-open')

  const insertSettledArtifact = (
    attemptId: string,
    reservationId: string,
    artifactId: string,
    nonce: string,
    purpose: string,
    text: string,
  ) => {
    const attempt = {
      attemptId,
      reservationId,
      rootActionId,
      status: 'settled',
      reservedTokens: 2048,
      requestedOutputTokens: 2048,
    }
    const artifact = {
      artifactId,
      attemptId,
      rootActionId,
      projectId: 'project-1',
      epoch: 'epoch-1',
      fingerprint,
      revision: 1,
      text,
      textHash: textHash(text),
    }
    const usage = {
      requestHash: textHash(nonce),
      usagePolicy: null,
      purpose,
      artifactIdentity: { artifactId, epoch: 'epoch-1', fingerprint },
      result: { finishReason: 'stop', usage: null },
    }
    db.prepare('INSERT INTO generation_attempts(attempt_id,reservation_id,run_id,root_action_id,attempt_json,usage_receipt_json,invocation_nonce) VALUES(?,?,?,?,?,?,?)')
      .run(attemptId, reservationId, runId, rootActionId, JSON.stringify(attempt), JSON.stringify(usage), nonce)
    db.prepare('INSERT INTO generation_artifacts(artifact_id,attempt_id,run_id,artifact_json,revision,status) VALUES(?,?,?,?,?,?)')
      .run(artifactId, attemptId, runId, JSON.stringify(artifact), 1, 'final')
  }

  insertSettledArtifact(manifestAttemptId, 'res-baseline-manifest', manifestArtifactId, 'baseline:manifest', 'character-architecture-manifest', manifestText)
  insertSettledArtifact(detailAttemptId, 'res-baseline-details', detailArtifactId, 'baseline:details', 'character-architecture-details', detailText)

  const source: CharacterProposalSource = {
    kind: 'generation',
    inputKind: 'architecture',
    handle: { projectId: 'project-1', epoch: 'epoch-1', rootActionId, runId },
    manifestArtifactId,
    artifacts: [
      { artifactId: manifestArtifactId, revision: 1, textHash: textHash(manifestText) },
      { artifactId: detailArtifactId, revision: 1, textHash: textHash(detailText) },
    ],
  }
  const items = entries.map((entry, index) => {
    const slot = slots[index]!
    const { slotId, currentState: _state, ...staticFields } = entry
    void _state
    return {
      selectionKey: slotId as string,
      sourceId: `${detailArtifactId}:${slotId as string}`,
      fields: staticFields,
      relationships: slot.relations.map(relation => ({ targetSelectionKey: relation.targetSlotId, relation: relation.relation })),
      rawValue: { manifest: slot, detail: entry },
    }
  })
  const baselineEnvelope = {
    version: 1,
    architectureDerivationVersion: 2,
    projectId: 'project-1',
    proof: {
      items,
      sourceHash: PRE_PR_V2_BASELINE_SOURCE_HASH,
      provenance: {
        kind: 'generated',
        modelRevision,
        source: {
          projectId: 'project-1',
          epoch: 'epoch-1',
          sourceId: runId,
          revision: 0,
          contentHash: PRE_PR_V2_BASELINE_SOURCE_HASH,
        },
      },
    },
    batch: {
      proposalBatchId: PRE_PR_V2_BASELINE_BATCH_ID,
      revision: 0,
      status: 'pending-approval',
      source,
      items: items.map(item => ({ ...item, resolution: { status: 'unresolved', candidateIds: [] } })),
    },
  }
  const encoded = JSON.stringify(baselineEnvelope)
  db.prepare('INSERT INTO character_identity_proposals(proposal_id,owner_character_id,source_key,source_hash,raw_value,candidate_ids_json) VALUES(?,NULL,?,?,?,?)')
    .run(PRE_PR_V2_BASELINE_BATCH_ID, 'character-proposal-v1:project-1', textHash(encoded), encoded, '[]')
  return { source, baselineEnvelope }
}

describe('#1399 character identity manifest empty placeholder tolerance and error code', () => {
  it('ignores empty string and null extra placeholder keys only on slots[i] and drops them from decoded slots', () => {
    const slots = baseSlots().map((slot, index) => (
      index === 0
        ? { ...slot, dutyPlaceholder: '', extraNull: null }
        : index === 1
          ? { ...slot, transientHint: '' }
          : slot
    ))
    const decoded = decodeCharacterIdentityManifest(JSON.stringify({ slots }))
    expect(decoded).toEqual(baseSlots())
    expect(Object.keys(decoded[0]!)).toEqual(['slotId', 'name', 'role', 'narrativeDuty', 'relations'])
  })

  it.each([
    ['non-empty string', 'filled'],
    ['whitespace string', ' '],
    ['zero number', 0],
    ['boolean false', false],
    ['empty array', []],
    ['empty object', {}],
  ])('rejects non-empty unknown key on slots[i] (%s) with CHARACTER_IDENTITY_MANIFEST_INVALID', (_label, extraValue) => {
    const slots = baseSlots().map((slot, index) => (index === 0 ? { ...slot, dutyPlaceholder: extraValue } : slot))
    expect(() => decodeCharacterIdentityManifest(JSON.stringify({ slots }))).toThrow(/^CHARACTER_IDENTITY_MANIFEST_INVALID$/u)
  })

  it.each([
    ['empty string', ''],
    ['null', null],
    ['non-empty string', 'extra'],
  ])('still rejects root-level extra keys (%s) with CHARACTER_IDENTITY_MANIFEST_INVALID', (_label, extraValue) => {
    expect(() => decodeCharacterIdentityManifest(JSON.stringify({ slots: baseSlots(), dutyPlaceholder: extraValue })))
      .toThrow(/^CHARACTER_IDENTITY_MANIFEST_INVALID$/u)
  })

  it('registers localized copy for CHARACTER_IDENTITY_MANIFEST_INVALID without raw key echo', () => {
    const code = 'CHARACTER_IDENTITY_MANIFEST_INVALID'
    expect(isRegisteredErrorCode(new Error(code))).toBe(true)
    expect(hasOwnErrorCopy(code)).toBe(true)

    for (const locale of ['zh-CN', 'en-US', 'ja-JP'] as const) {
      const viaKnown = knownAppErrorMessage(shown(locale), new Error(code))
      const viaFailure = failureText(shown(locale), { code })
      expect(viaKnown).toBeTruthy()
      expect(viaFailure).toBe(viaKnown)
      expect(viaKnown).not.toContain(code)
      expect(viaKnown).not.toContain('dutyPlaceholder')
    }
  })

  it('surfaces localized error for non-empty unknown slot key in GenerateCharactersCommand without echoing key name', async () => {
    const projectPath = 'C:/novel-resilience'
    const projectSession = { projectPath, projectId: 'novel-resilience', leaseId: 'lease-1' }
    const novelConfig = {
      genre: '悬疑',
      totalChapters: 10,
      wordsPerChapter: 3000,
      writingLanguage: 'zh-CN',
    } as NovelConfig
    useProjectStore.setState({
      currentProject: { id: 'novel-resilience', path: projectPath, sessionLease: 'lease-1', novelConfig } as never,
    })
    vi.stubGlobal('window', {
      aiNovelAPI: {
        invoke: async (channel: string) => {
          switch (channel) {
            case 'prompt:load-global': return { templates: [], diagnostics: [] }
            case 'fs:check-exists': return false
            case 'db:project-core-get': return { premise: '主角在封城前追查失踪档案的真相，每个知情者都有隐瞒的代价。'.repeat(2) }
            default: throw new Error(channel)
          }
        },
      },
    })
    const slotsWithSecretKey = baseSlots().map((slot, index) => (
      index === 0 ? { ...slot, leakedModelFieldXYZ: 'unexpected-value' } : slot
    ))
    const runtime = fakeRuntimeDependencies(async () => ({
      finishReason: 'stop',
      content: JSON.stringify({ slots: slotsWithSecretKey }),
    }))
    const command = new GenerateCharactersCommand(
      { expectedProjectPath: projectPath, novelConfig },
      proposalRuntimeFixture(runtime),
    )

    let caught: unknown
    try {
      await command.execute({
        step: {},
        callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
        context: {
          runId: 'characters-invalid-key',
          projectPath,
          projectSession,
          writingLanguage: 'zh-CN',
          uiLocale: 'zh-CN',
          interfaceLocale: shown('zh-CN'),
          writingSkills: {},
          data: {},
          cancelled: false,
        },
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const err = caught as Error & { cause?: unknown }
    const expectedCopy = knownAppErrorMessage(shown('zh-CN'), new Error('CHARACTER_IDENTITY_MANIFEST_INVALID'))
    expect(expectedCopy).toBeTruthy()
    expect(err.message).toBe(expectedCopy)
    expect(err.message).not.toContain('leakedModelFieldXYZ')
    expect(err.message).not.toContain('CHARACTER_IDENTITY_MANIFEST_INVALID')
    expect((err.cause as Error | undefined)?.message).toBe('CHARACTER_IDENTITY_MANIFEST_INVALID')
  })

  it('completes GenerateCharactersCommand end-to-end when slots[i] has empty placeholder and en-US details have empty non-anchor fields', async () => {
    const projectPath = 'C:/novel-en-resilience'
    const projectSession = { projectPath, projectId: 'novel-en', leaseId: 'lease-en' }
    const novelConfig = {
      genre: 'Mystery',
      totalChapters: 10,
      wordsPerChapter: 2500,
      writingLanguage: 'en-US',
    } as NovelConfig
    useProjectStore.setState({
      currentProject: { id: 'novel-en', path: projectPath, sessionLease: 'lease-en', novelConfig } as never,
    })
    let stagedSource: CharacterProposalSource | undefined
    vi.stubGlobal('window', {
      aiNovelAPI: {
        invoke: async (channel: string, payload?: unknown) => {
          switch (channel) {
            case 'prompt:load-global': return { templates: [], diagnostics: [] }
            case 'fs:check-exists': return false
            case 'db:project-core-get': return { premise: 'Before the harbor closes, an archivist must trace the forged manifest and expose the hidden conspiracy.' }
            case 'character-proposal:stage': {
              stagedSource = (payload as { source: CharacterProposalSource }).source
              return proposalBatchFixture(stagedSource)
            }
            default: throw new Error(channel)
          }
        },
      },
    })
    const slots = baseSlots().map((slot, index) => (index === 0 ? { ...slot, dutyPlaceholder: '' } : slot))
    const entries = baseSlots().map((slot, index) => (
      index === 2
        ? {
            ...baseDetail(slot),
            gender: '',
            age: null,
            notes: '   ',
            currentState: {
              location: '',
              powerLevel: null,
              physicalState: 'Steady',
              mentalState: '',
              keyItems: [],
              recentEvents: ['', '  '],
              updatedAtChapter: 0,
            },
          }
        : baseDetail(slot)
    ))
    const runtime = fakeRuntimeDependencies(async request => ({
      finishReason: 'stop',
      content: request.purpose === 'character-architecture-manifest'
        ? JSON.stringify({ slots })
        : JSON.stringify({ entries }),
    }))
    const command = new GenerateCharactersCommand(
      { expectedProjectPath: projectPath, novelConfig },
      proposalRuntimeFixture(runtime),
    )

    const preview = await command.execute({
      step: {},
      callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
      context: {
        runId: 'characters-en-empty-ok',
        projectPath,
        projectSession,
        writingLanguage: 'en-US',
        uiLocale: 'en-US',
        interfaceLocale: shown('en-US'),
        writingSkills: {},
        data: {},
        cancelled: false,
      },
    })

    expect(preview).toContain('Lin Zhou')
    expect(stagedSource).toBeDefined()
  })
})

describe('#1399 bilingual v2 empty detail normalization and main-process proof alignment', () => {
  it.each([
    ['zh-CN', '无'],
    ['en-US', 'none'],
  ] as const)('normalizes empty non-structural detail fields for v2 in %s to %s while preserving mixed real list items', (writingLanguage, expectedFallback) => {
    const slot = baseSlots()[0]!
    const entry = {
      slotId: slot.slotId,
      name: slot.name,
      role: slot.role,
      gender: '',
      age: null,
      appearance: '   ',
      personality: [],
      background: ['', null],
      abilities: undefined,
      motivation: '',
      arc: null,
      notes: '  ',
      currentState: {
        location: '',
        powerLevel: '   ',
        physicalState: null,
        mentalState: [],
        keyItems: ['Brass token', '', null],
        recentEvents: ['', '   ', null],
        updatedAtChapter: 5,
      },
    }

    const decoded = decodeCharacterDetails(JSON.stringify({ entries: [entry] }), 2, writingLanguage)[0]!
    expect(validateCharacterDetail(decoded, 2)).toBeUndefined()
    expect(decoded.gender).toBe(expectedFallback)
    expect(decoded.age).toBe(expectedFallback)
    expect(decoded.appearance).toBe(expectedFallback)
    expect(decoded.personality).toBe(expectedFallback)
    expect(decoded.background).toBe(expectedFallback)
    expect(decoded.abilities).toBe(expectedFallback)
    expect(decoded.motivation).toBe(expectedFallback)
    expect(decoded.arc).toBe(expectedFallback)
    expect(decoded.notes).toBe(expectedFallback)
    expect(decoded.currentState?.location).toBe(expectedFallback)
    expect(decoded.currentState?.powerLevel).toBe(expectedFallback)
    expect(decoded.currentState?.physicalState).toBe(expectedFallback)
    expect(decoded.currentState?.mentalState).toBe(expectedFallback)
    expect(decoded.currentState?.keyItems).toBe('Brass token')
    expect(decoded.currentState?.recentEvents).toBe(expectedFallback)
    expect(decoded.currentState?.updatedAtChapter).toBe(0)
  })

  it('keeps structural anchor fields and legacy v1 strict', () => {
    const slot = baseSlots()[0]!
    for (const anchor of ['slotId', 'name', 'role'] as const) {
      const broken = { ...baseDetail(slot), [anchor]: '' }
      const decoded = decodeCharacterDetails(JSON.stringify({ entries: [broken] }), 2, 'en-US')[0]!
      expect(validateCharacterDetail(decoded, 2)).toBeDefined()
    }

    const withRelationships = { ...baseDetail(slot), relationships: [] }
    const decodedRel = decodeCharacterDetails(JSON.stringify({ entries: [withRelationships] }), 2, 'en-US')[0]!
    expect(validateCharacterDetail(decodedRel, 2)).toContain('relationships')

    const v1Cases: Array<{ label: string; mutate: (entry: Record<string, unknown>) => void; expectedField: string }> = [
      { label: 'empty age string', mutate: entry => { entry.age = '' }, expectedField: 'age' },
      { label: 'null age', mutate: entry => { entry.age = null }, expectedField: 'age' },
      { label: 'empty notes', mutate: entry => { entry.notes = '' }, expectedField: 'notes' },
      { label: 'empty keyItems array', mutate: entry => { (entry.currentState as Record<string, unknown>).keyItems = [] }, expectedField: 'currentState.keyItems' },
      { label: 'blank keyItems entries', mutate: entry => { (entry.currentState as Record<string, unknown>).keyItems = ['', '  '] }, expectedField: 'currentState.keyItems' },
      { label: 'empty recentEvents array', mutate: entry => { (entry.currentState as Record<string, unknown>).recentEvents = [] }, expectedField: 'currentState.recentEvents' },
      { label: 'blank recentEvents entries', mutate: entry => { (entry.currentState as Record<string, unknown>).recentEvents = ['', null] }, expectedField: 'currentState.recentEvents' },
    ]
    for (const testCase of v1Cases) {
      const entry = baseDetail(slot)
      testCase.mutate(entry)
      const decodedV1 = decodeCharacterDetails(JSON.stringify({ entries: [entry] }), 1, 'en-US')[0]!
      expect(validateCharacterDetail(decodedV1, 1), testCase.label).toContain(testCase.expectedField)
    }
  })

  it.each([
    ['zh-CN', undefined],
    ['en-US', undefined],
    ['en-US', { genre: 'Mystery', writingLanguage: 'en-US' }],
  ] as const)(
    're-reads a hard-coded pre-PR v2 baseline serialized receipt with exact sourceHash match (%s)',
    (projectLanguage, authorConfig) => {
      const db = new Database(':memory:')
      cleanups.push(() => { if (db.open) db.close() })
      initializeLegacyBaselineSchema(db)
      migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
      db.prepare("INSERT INTO project_core(id, project_name, writing_language) VALUES('main', ?, ?)").run(
        'Baseline V2 Book',
        projectLanguage,
      )
      const { source, baselineEnvelope } = seedPrePrBaselineV2Receipt(db, authorConfig)
      const runs = new GenerationRunRepository(() => db)

      const proof = proveCharacterProposal(db, runs, 'project-1', source, false, () => {}, 2)
      expect(proof.sourceHash).toBe(PRE_PR_V2_BASELINE_SOURCE_HASH)

      const service = new CharacterProposalService(
        db,
        'project-1',
        (candidate, forWrite, version) => proveCharacterProposal(db, runs, 'project-1', candidate, forWrite, () => {}, version),
      )
      expect(service.evidence(PRE_PR_V2_BASELINE_BATCH_ID)).toEqual({
        proposalBatchId: PRE_PR_V2_BASELINE_BATCH_ID,
        sourceHash: PRE_PR_V2_BASELINE_SOURCE_HASH,
      })
      expect(service.read(PRE_PR_V2_BASELINE_BATCH_ID)).toEqual(baselineEnvelope.batch)
    },
  )

  it.each([
    ['zh-CN', 'zh-CN', '无', { genre: '悬疑', totalChapters: 20, wordsPerChapter: 2500, writingLanguage: 'zh-CN' }],
    ['en-US', 'en-US', 'none', { genre: 'Mystery', totalChapters: 20, wordsPerChapter: 2500, writingLanguage: 'en-US' }],
    ['zh-CN', 'zh-CN', '无', { genre: '悬疑', totalChapters: 20, wordsPerChapter: 2500 }],
    ['en-US', 'zh-CN', '无', { genre: 'Mystery', totalChapters: 20, wordsPerChapter: 2500 }],
    ['en-US', 'zh-CN', '无', null],
  ] as const)(
    'freezes proposal language from author-config or constant zh-CN across project_core language toggle on read and approve (project=%s, resolved=%s)',
    (projectLanguage, resolvedLanguage, expectedFallback, authorConfig) => {
      const slots = baseSlots().map((slot, index) => (index === 0 ? { ...slot, dutyPlaceholder: '' } : slot))
      const entries = baseSlots().map((slot, index) => (
        index === 1
          ? {
              ...baseDetail(slot),
              gender: '',
              age: null,
              notes: '   ',
              currentState: {
                ...(baseDetail(slot).currentState as Record<string, unknown>),
                keyItems: [],
                recentEvents: ['', null],
              },
            }
          : baseDetail(slot)
      ))

      const manifestText = JSON.stringify({ slots })
      const detailText = JSON.stringify({ entries })
      const f = openArchitectureProofDb({
        writingLanguage: projectLanguage,
        manifestText,
        detailText,
        authorConfig: authorConfig ? { ...authorConfig } : null,
      })

      const expectedItems = parseArchitectureCharacterProposal(
        {
          manifest: { artifactId: f.manifestArtifact.artifactId, text: manifestText },
          details: [{ artifactId: f.detailArtifact.artifactId, text: detailText }],
        },
        2,
        resolvedLanguage,
      )
      expect(expectedItems[1]!.fields.gender).toBe(expectedFallback)
      expect(expectedItems[1]!.fields.age).toBe(expectedFallback)
      expect(expectedItems[1]!.fields.notes).toBe(expectedFallback)

      const proof = proveCharacterProposal(f.db, f.runs, 'project-1', f.source, false, () => {}, 2)
      expect(proof.items).toEqual(expectedItems)
      expect(proof.sourceHash).toBe(textHash(JSON.stringify([f.source, expectedItems])))

      const service = new CharacterProposalService(
        f.db,
        'project-1',
        (source, forWrite, version) => proveCharacterProposal(f.db, f.runs, 'project-1', source, forWrite, () => {}, version),
      )
      const staged = service.stage(f.source)
      expect(staged.items[1]!.fields.gender).toBe(expectedFallback)
      expect(staged.items[1]!.fields.age).toBe(expectedFallback)
      expect(staged.items[1]!.fields.notes).toBe(expectedFallback)

      f.db.prepare("UPDATE project_core SET writing_language = ? WHERE id = 'main'").run(
        projectLanguage === 'en-US' ? 'zh-CN' : 'en-US',
      )
      expect(service.read(staged.proposalBatchId)).toEqual(staged)

      const approved = service.approve({
        proposalBatchId: staged.proposalBatchId,
        expectedRevision: staged.revision,
        operationId: `adopt-after-toggle-${projectLanguage}-${resolvedLanguage}`,
        selections: staged.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
      })
      expect(approved.batch.status).toBe('approved')
      expect(approved.created).toHaveLength(3)
    },
  )

  it.each([
    ['en-US', 'none'],
    ['zh-CN', '无'],
  ] as const)(
    'preserves existing AI-generated character fields when re-running architecture generation omits background (%s -> %s)',
    (writingLanguage, expectedFallback) => {
      const slots = baseSlots()
      const initialEntries = slots.map((slot, index) => (
        index === 1 ? { ...baseDetail(slot), notes: '' } : baseDetail(slot)
      ))
      const authorConfig = {
        genre: 'Mystery',
        totalChapters: 20,
        wordsPerChapter: 2500,
        writingLanguage,
      }
      const f = openArchitectureProofDb({
        writingLanguage,
        manifestText: JSON.stringify({ slots }),
        detailText: JSON.stringify({ entries: initialEntries }),
        authorConfig,
      })
      const service = new CharacterProposalService(
        f.db,
        'project-1',
        (source, forWrite, version) => proveCharacterProposal(f.db, f.runs, 'project-1', source, forWrite, () => {}, version),
      )

      const initialBatch = service.stage(f.source)
      const initialApproved = service.approve({
        proposalBatchId: initialBatch.proposalBatchId,
        expectedRevision: initialBatch.revision,
        operationId: `adopt-initial-${writingLanguage}`,
        selections: initialBatch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
      })
      const linZhouId = initialApproved.created.find(item => item.selectionKey === 'slot-1')!.characterId
      const suWanId = initialApproved.created.find(item => item.selectionKey === 'slot-2')!.characterId
      const guYanId = initialApproved.created.find(item => item.selectionKey === 'slot-3')!.characterId
      expect(f.db.prepare('SELECT background FROM characters WHERE character_id = ?').pluck().get(linZhouId))
        .toBe('Former archivist')
      expect(f.db.prepare('SELECT notes FROM characters WHERE character_id = ?').pluck().get(suWanId))
        .toBe(expectedFallback)

      const rerunEntries = slots.map((slot, index) => {
        if (index === 0) {
          const omitted = baseDetail(slot)
          delete omitted.background
          return {
            ...omitted,
            appearance: 'Weathered coat and lantern',
            motivation: writingLanguage === 'en-US' ? ' NONE ' : ' 无 ',
          }
        }
        if (index === 1) {
          return { ...baseDetail(slot), notes: 'Keeps the harbor archive ledger' }
        }
        return baseDetail(slot)
      })
      const rerun = f.addRun({
        nonce: 'nonce-2',
        manifestText: JSON.stringify({ slots }),
        detailText: JSON.stringify({ entries: rerunEntries }),
        authorConfig,
      })
      const rerunBatch = service.stage(rerun.source)
      expect(rerunBatch.items[0]!.fields.background).toBe(expectedFallback)

      const rerunApproved = service.approve({
        proposalBatchId: rerunBatch.proposalBatchId,
        expectedRevision: rerunBatch.revision,
        operationId: `adopt-rerun-${writingLanguage}`,
        selections: [
          { selectionKey: 'slot-1', action: 'map', characterId: linZhouId },
          { selectionKey: 'slot-2', action: 'map', characterId: suWanId },
          { selectionKey: 'slot-3', action: 'map', characterId: guYanId },
        ],
      })
      expect(rerunApproved.batch.status).toBe('approved')

      const linRow = f.db.prepare('SELECT background, appearance, motivation FROM characters WHERE character_id = ?').get(linZhouId) as {
        background: string
        appearance: string
        motivation: string
      }
      expect(linRow.background).toBe('Former archivist')
      expect(linRow.motivation).toBe('Expose the ledger')
      expect(linRow.appearance).toBe('Weathered coat and lantern')
      expect(f.db.prepare('SELECT notes FROM characters WHERE character_id = ?').pluck().get(suWanId))
        .toBe('Keeps the harbor archive ledger')
    },
  )

  it('allows architecture v2 renames to fallback tokens while still ignoring omitted non-anchor detail fields', () => {
    const initialSlots = baseSlots()
    const authorConfig = {
      genre: 'Mystery',
      totalChapters: 20,
      wordsPerChapter: 2500,
      writingLanguage: 'zh-CN',
    }
    const f = openArchitectureProofDb({
      writingLanguage: 'zh-CN',
      manifestText: JSON.stringify({ slots: initialSlots }),
      detailText: JSON.stringify({ entries: initialSlots.map(baseDetail) }),
      authorConfig,
    })
    const service = new CharacterProposalService(
      f.db,
      'project-1',
      (source, forWrite, version) => proveCharacterProposal(f.db, f.runs, 'project-1', source, forWrite, () => {}, version),
    )

    const initialBatch = service.stage(f.source)
    const initialApproved = service.approve({
      proposalBatchId: initialBatch.proposalBatchId,
      expectedRevision: initialBatch.revision,
      operationId: 'adopt-initial-anchor-rename',
      selections: initialBatch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
    })
    const linZhouId = initialApproved.created.find(item => item.selectionKey === 'slot-1')!.characterId
    const suWanId = initialApproved.created.find(item => item.selectionKey === 'slot-2')!.characterId
    const guYanId = initialApproved.created.find(item => item.selectionKey === 'slot-3')!.characterId

    const renamedSlots = initialSlots.map((slot, index) => (index === 0 ? { ...slot, name: '无' } : slot))
    const renamedEntries = renamedSlots.map((slot, index) => {
      if (index !== 0) return baseDetail(slot)
      const detail = baseDetail(slot)
      delete detail.background
      return detail
    })
    const rerun = f.addRun({
      nonce: 'nonce-rename-fallback-token',
      manifestText: JSON.stringify({ slots: renamedSlots }),
      detailText: JSON.stringify({ entries: renamedEntries }),
      authorConfig,
    })
    const rerunBatch = service.stage(rerun.source)
    expect(rerunBatch.items[0]!.fields.name).toBe('无')
    expect(rerunBatch.items[0]!.fields.background).toBe('无')

    service.approve({
      proposalBatchId: rerunBatch.proposalBatchId,
      expectedRevision: rerunBatch.revision,
      operationId: 'adopt-rerun-anchor-rename',
      selections: [
        { selectionKey: 'slot-1', action: 'map', characterId: linZhouId },
        { selectionKey: 'slot-2', action: 'map', characterId: suWanId },
        { selectionKey: 'slot-3', action: 'map', characterId: guYanId },
      ],
    })

    const linRow = f.db.prepare('SELECT name, background FROM characters WHERE character_id = ?').get(linZhouId) as {
      name: string
      background: string
    }
    expect(linRow.name).toBe('无')
    expect(linRow.background).toBe('Former archivist')
  })

  it('does not ignore literal fallback tokens on non-architecture-v2 proposals', () => {
    const slots = baseSlots()
    const authorConfig = {
      genre: 'Mystery',
      totalChapters: 20,
      wordsPerChapter: 2500,
      writingLanguage: 'en-US',
    }
    const f = openArchitectureProofDb({
      writingLanguage: 'en-US',
      manifestText: JSON.stringify({ slots }),
      detailText: JSON.stringify({ entries: slots.map(baseDetail) }),
      authorConfig,
    })
    const service = new CharacterProposalService(
      f.db,
      'project-1',
      (source, forWrite, version) => proveCharacterProposal(f.db, f.runs, 'project-1', source, forWrite, () => {}, version),
    )

    const initialBatch = service.stage(f.source)
    const initialApproved = service.approve({
      proposalBatchId: initialBatch.proposalBatchId,
      expectedRevision: initialBatch.revision,
      operationId: 'adopt-initial-before-material',
      selections: initialBatch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
    })
    const linZhouId = initialApproved.created.find(item => item.selectionKey === 'slot-1')!.characterId
    const suWanId = initialApproved.created.find(item => item.selectionKey === 'slot-2')!.characterId

    const modelRevision = textHash('model-revision')
    const opened = f.runs.open({
      projectId: 'project-1',
      epoch: 'epoch-1',
      operation: 'planning-material-character-extraction',
      uiActionNonce: 'nonce-material-literal-none',
      frozenInputHash: textHash('frozen:material'),
      fingerprint: {
        chapterBriefHash: textHash('brief'),
        authorGuidanceHash: textHash('guidance'),
        dependencyHash: textHash('deps'),
        contextSnapshotHash: textHash('ctx'),
        templateHash: textHash('tpl'),
        skillSnapshotHash: textHash('skill'),
        modelLeaseRevision: modelRevision,
        policyHash: textHash('policy'),
        outputContractHash: textHash('contract'),
      },
      contextSnapshotId: `context:${textHash('ctx')}`,
      sourceManifest: {
        version: 1,
        operation: 'planning-material-character-extraction',
        selectedDraftIds: [],
        selectedFinalizedDraftIds: [],
        promptKeys: ['character_dynamics'],
        skillStages: ['planning'],
        modelReceipt: { modelRevision },
        policy: {},
        outputContract: 'structured-data',
        authorInputs: [{
          id: 'planning-material:0',
          text: JSON.stringify({ fileName: 'cast.md', text: 'Lin Zhou literal none update.' }),
        }],
      },
      sourceRefs: [],
      budget: {
        maxPhysicalRequests: 10,
        maxTokenLiability: 100_000,
        maxOutputPerRequest: 4096,
        maxActiveElapsedMs: 600_000,
      },
    })
    const reserved = f.runs.reserve(opened.runId, 'nonce-material:0', textHash('nonce-material:0'), 2048, 2048, undefined, 'planning-material')
    f.runs.markDispatched(reserved.attempt.attemptId)
    f.runs.snapshot(reserved.attempt.attemptId, 0, JSON.stringify({
      results: [{
        sourceId: '1:1',
        characterCards: [
          {
            name: 'Lin Zhou',
            role: 'protagonist',
            background: 'none',
            notes: '无',
          },
          {
            name: 'Su Wan',
            role: 'supporting',
            notes: 'none',
          },
          {
            name: 'Su Wan',
            role: 'supporting',
            notes: 'Later note should not override first literal value',
          },
        ],
      }],
    }))
    const artifact = f.runs.settle(reserved.attempt.attemptId, null, 'stop').artifact!
    const materialSource: CharacterProposalSource = {
      kind: 'generation',
      inputKind: 'planning-material',
      handle: {
        projectId: 'project-1',
        epoch: 'epoch-1',
        rootActionId: opened.rootActionId,
        runId: opened.runId,
      },
      artifacts: [{
        artifactId: artifact.artifactId,
        revision: artifact.revision,
        textHash: artifact.textHash,
      }],
    }
    const materialBatch = service.stage(materialSource)

    service.approve({
      proposalBatchId: materialBatch.proposalBatchId,
      expectedRevision: materialBatch.revision,
      operationId: 'adopt-material-literal-fallback',
      selections: [
        { selectionKey: materialBatch.items[0]!.selectionKey, action: 'map', characterId: linZhouId },
        { selectionKey: materialBatch.items[1]!.selectionKey, action: 'map', characterId: suWanId },
        { selectionKey: materialBatch.items[2]!.selectionKey, action: 'map', characterId: suWanId },
      ],
    })

    const linRow = f.db.prepare('SELECT background, notes FROM characters WHERE character_id = ?').get(linZhouId) as {
      background: string
      notes: string
    }
    expect(linRow.background).toBe('none')
    expect(linRow.notes).toBe('无')
    expect(f.db.prepare('SELECT notes FROM characters WHERE character_id = ?').pluck().get(suWanId))
      .toBe('none')
  })

  it('forbids extra placeholder keys inside slots in both zh-CN and en-US manifest prompts', () => {
    const zhTask = characterArchitecturePrompts('zh-CN').manifestTask('context', 3)
    const enTask = characterArchitecturePrompts('en-US').manifestTask('context', 3)
    expect(zhTask).toMatch(/占位键|额外.*字段/u)
    expect(enTask).toMatch(/placeholder key|extra.*key|unlisted field/iu)
    expect(enTask).not.toMatch(/[\u3400-\u9fff]/u)
  })
})
