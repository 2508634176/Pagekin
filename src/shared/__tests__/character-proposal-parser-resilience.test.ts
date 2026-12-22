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
import { generationIpcErrorCode } from '../../../electron/controllers/generation-controller'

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
  manifestSourceLanguageField?: WritingLanguage
  includeAuthorConfig?: boolean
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
    ...(options.manifestSourceLanguageField ? { writingLanguage: options.manifestSourceLanguageField } : {}),
    ...(options.includeAuthorConfig ? {
      authorInputs: [{
        id: 'architecture:author-config',
        text: JSON.stringify({
          genre: 'Mystery',
          totalChapters: 20,
          wordsPerChapter: 2500,
          writingLanguage: options.writingLanguage,
        }),
      }],
    } : {}),
  }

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

  const opened = runs.open({
    projectId: 'project-1',
    epoch: 'epoch-1',
    operation: 'character-architecture',
    uiActionNonce: 'nonce-1',
    frozenInputHash: hash('frozen'),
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

  const manifestArtifact = recordArtifact('manifest-1', 'character-architecture-manifest', options.manifestText)
  const detailArtifact = recordArtifact('details-1', 'character-architecture-details', options.detailText)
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

  return { db, runs, source, manifestArtifact, detailArtifact }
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

  it('passes generation-controller error code whitelist and registers localized copy without raw key echo', () => {
    const code = 'CHARACTER_IDENTITY_MANIFEST_INVALID'
    expect(generationIpcErrorCode('character-proposal:stage', new Error(code))).toBe(code)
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

    const v1Empty = {
      ...baseDetail(slot),
      notes: '',
      currentState: { ...(baseDetail(slot).currentState as Record<string, unknown>), keyItems: [] },
    }
    const decodedV1 = decodeCharacterDetails(JSON.stringify({ entries: [v1Empty] }), 1, 'en-US')[0]!
    expect(validateCharacterDetail(decodedV1, 1)).toBeDefined()
  })

  it('preserves byte-identical items and sourceHash for existing non-empty v2 proposals', () => {
    const slots = baseSlots()
    const entries = slots.map(baseDetail)
    const input = {
      manifest: { artifactId: 'manifest-1', text: JSON.stringify({ slots }) },
      details: [{ artifactId: 'details-1', text: JSON.stringify({ entries }) }],
    }

    const zh = parseArchitectureCharacterProposal(input, 2, 'zh-CN')
    const en = parseArchitectureCharacterProposal(input, 2, 'en-US')
    const defaultCall = parseArchitectureCharacterProposal(input)
    expect(zh).toEqual(defaultCall)
    expect(en).toEqual(defaultCall)
    expect(textHash(JSON.stringify(zh))).toBe(textHash(JSON.stringify(en)))
  })

  it.each([
    ['zh-CN', '无', true, false],
    ['en-US', 'none', true, false],
    ['en-US', 'none', false, true],
    ['en-US', 'none', false, false],
  ] as const)(
    'aligns main-process proveCharacterProposal and CharacterProposalService with %s (%s, manifestLang=%s, authorConfig=%s)',
    (writingLanguage, expectedFallback, hasManifestLang, hasAuthorConfig) => {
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
        writingLanguage,
        manifestText,
        detailText,
        manifestSourceLanguageField: hasManifestLang ? writingLanguage : undefined,
        includeAuthorConfig: hasAuthorConfig,
      })

      const expectedItems = parseArchitectureCharacterProposal(
        {
          manifest: { artifactId: f.manifestArtifact.artifactId, text: manifestText },
          details: [{ artifactId: f.detailArtifact.artifactId, text: detailText }],
        },
        2,
        writingLanguage,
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

      if (hasManifestLang || hasAuthorConfig) {
        f.db.prepare("UPDATE project_core SET writing_language = ? WHERE id = 'main'").run(
          writingLanguage === 'en-US' ? 'zh-CN' : 'en-US',
        )
      }
      expect(service.read(staged.proposalBatchId)).toEqual(staged)
    },
  )

  it('forbids extra placeholder keys inside slots in both zh-CN and en-US manifest prompts', () => {
    const zhTask = characterArchitecturePrompts('zh-CN').manifestTask('context', 3)
    const enTask = characterArchitecturePrompts('en-US').manifestTask('context', 3)
    expect(zhTask).toMatch(/占位键|额外.*字段/u)
    expect(enTask).toMatch(/placeholder key|extra.*key|unlisted field/iu)
    expect(enTask).not.toMatch(/[\u3400-\u9fff]/u)
  })
})
