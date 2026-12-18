import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { generationOutputContract } from '../../../src/shared/generation-owner-contract'
import { getProjectDb } from '../../database'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import { renderPlotOutlineSynopsis } from '../../../src/shared/plot-outline-contract'
import { ProjectCoreRepository, type ProjectCoreSynopsisCommitRequest } from '../../repositories/project-core-repository'
import { captureGraphGenerationContext } from '../graph-generation-source'

vi.mock('../../database', async original => ({ ...await original<typeof import('../../database')>(), getProjectDb: vi.fn() }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: (() => void)[] = []
afterEach(() => { cleanup.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks() })

type Dispatch = GenerationRunServiceDependencies['dispatch']
const DEAD = '温若死了'
const found = (chapterNumber = 2) => JSON.stringify({ findings: [{ chapterNumber, eventIds: ['e1'], issue: '温若已死，这一章还让她探水。', suggestion: '改成陆昭探水。' }] })

function fixture() {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/state-check-tests'); fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, '项目-')); prepareCanonicalStorageFixture(root)
  const file = path.join(root, '.ai-novel', 'project.db'); let db = new Database(file); vi.mocked(getProjectDb).mockImplementation(() => db)
  db.exec("INSERT INTO project_core(id,project_name,total_chapters,synopsis) VALUES('main','渡河',12,'渡河'); INSERT INTO blueprints(chapter_number,title,key_events) VALUES(1,'雨夜','温若中箭'); INSERT INTO contents(id,body) VALUES(1,'原稿'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,2)")
  const prose = '第一支箭正中温若心口。'
  FinalizationRepository.commit({ finalizationId: '定稿1', draftId: 1, chapterNumber: 1, chapterTitle: '雨夜', content: prose, contentHash: textHash(prose), contentRevision: 1, targetFileName: '第一章.txt' })
  const blueprint = db.prepare('INSERT INTO blueprints(chapter_number,title,key_events,characters) VALUES(?,?,?,?)')
  for (let chapter = 2; chapter <= 8; chapter++) blueprint.run(chapter, `第${chapter}章`, '温若在船头探水', '温若')
  const node = db.prepare(`INSERT INTO character_continuity_events(event_id,subject_id,subject_name,target_id,target_name,aspect,value,effective_chapter,provenance_json,draft_id,evidence_json)
    VALUES(?,?,?,NULL,NULL,?,?,?,?,?,?)`)
  const derived = JSON.stringify({ kind: 'derived', source: { draftId: 1, finalizationId: '定稿1', chapterNumber: 1, contentHash: textHash(prose) } })
  node.run(DEAD, '甲', '温若', 'physicalState', '已死，被油布盖住。', 1, derived, 1, JSON.stringify({ seq: 1, quote: { start: 0, end: 10, text: prose } }))
  node.run('温若的位置', '甲', '温若', 'location', '船上', 1, derived, 1, JSON.stringify({ seq: 2, quote: { start: 0, end: 10, text: prose } }))
  node.run('陆昭的刀', '乙', '陆昭', 'keyItems', '一把刀', 1, JSON.stringify({ kind: 'author', operationId: '作者' }), null, JSON.stringify({ seq: 3 }))
  const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'fixture-only', baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 1024, purposes: ['generation'], capabilities: { contextWindowTokens: 32768, maxOutputTokens: 1024, reasoning: false, structuredOutput: true, usage: true } }
  let text = found()
  let hold: Promise<void> | null = null
  const spy = vi.fn<Dispatch>(async (_request, options) => {
    if (hold) await hold
    options.onVisible({ kind: 'delta', text }); return { finishReason: 'stop', usage: null }
  })
  const deps = { db, projectStorageRoot: root, globalDataRoot: root, readBuiltinSkill: readBuiltinWritingSkill,
    readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language)) }
  const make = (epoch: string) => createMainGenerationOwner({ database: db, projectId: 'project', epoch, assertCurrent: () => {}, leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model, dispatch: spy,
    buildBinding: (selection, receipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId: 'project', epoch, modelReceipt: receipt, policy, outputContract: generationOutputContract(selection) }).binding,
    rebuildBinding: (previous, receipt) => rebuildGenerationSourceBinding(deps, previous, epoch, receipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  const owners = [make('epoch-1')]
  const owner = () => owners.at(-1)!
  cleanup.push(() => { owners.forEach(item => { try { item.suspendForProjectClose() } catch { return } }); db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const begin = (nonce: string) => owner().beginGraphGeneration({ input: { kind: 'state-check', finalizationId: '定稿1' }, modelId: 'synthetic', uiActionNonce: nonce })
  return {
    owner, spy, begin, get db() { return db },
    reply: (next: string) => { text = next },
    holdDispatch: () => { let release!: () => void; hold = new Promise<void>(resolve => { release = resolve }); return () => { hold = null; release() } },
    check: async (nonce: string) => { const begun = begin(nonce); await owner().executeGraphGeneration({ handle: begun.view.handle }); return begun },
    roots: () => db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get(),
    reopen: () => { owner().suspendForProjectClose(); db.close(); db = new Database(file); deps.db = db; owners.push(make(`epoch-${owners.length + 1}`)); return owner() },
  }
}

it('有新变化：自己开一条运行，窗口是之后最近 5 章未定稿蓝图，只带蓝图里出场人物的四栏', async () => {
  const f = fixture()
  const begun = await f.check('state-check:定稿1')
  expect(begun.view.operation).toBe('blueprint-state-check')
  expect(begun.context).toMatchObject({ kind: 'state-check', chapters: [2, 3, 4, 5, 6].map(chapterNumber => ({ chapterNumber })) })
  expect(begun.context.kind === 'state-check' && begun.context.nodes.map(node => node.eventId)).toEqual([DEAD])
  expect(f.db.prepare("SELECT json_extract(binding_json,'$.sourceManifest.graphGenerationTask.purpose') FROM generation_runs").pluck().get()).toBe('blueprint-state-check')
  expect(f.db.prepare("SELECT json_extract(action_json,'$.parentRootActionId') FROM generation_roots").pluck().get()).toBeNull()
})

it('没有要对的节点：不建运行，不发请求', async () => {
  const f = fixture()
  await f.check('state-check:第一次')
  const roots = f.roots()
  expect(() => f.begin('state-check:第二次')).toThrow('GENERATION_GRAPH_STATE_CHECK_NOTHING_NEW')
  expect(f.roots()).toBe(roots)
  expect(f.spy).toHaveBeenCalledTimes(1)
})

it('同一个点击号再发起：返回同一条运行，再执行也不多调一次模型；关书重开也一样', async () => {
  const f = fixture()
  const first = await f.check('state-check:定稿1')
  const again = f.begin('state-check:定稿1')
  expect(again.view.handle.runId).toBe(first.view.handle.runId)
  await f.owner().executeGraphGeneration({ handle: again.view.handle })
  f.reopen()
  const reopened = f.begin('state-check:定稿1')
  expect(reopened.view.handle.runId).toBe(first.view.handle.runId)
  await f.owner().executeGraphGeneration({ handle: reopened.view.handle })
  expect(f.spy).toHaveBeenCalledTimes(1)
})

it('回包读不出：这些变化不算对过，下次照样带上', async () => {
  const f = fixture()
  f.reply('不是 JSON')
  const bad = await f.check('state-check:坏')
  expect(f.owner().readGraphGeneration({ handle: bad.view.handle }).result).toBeUndefined()
  f.reply(found())
  const next = await f.check('state-check:补查')
  expect(next.context.kind === 'state-check' && next.context.nodes.map(node => node.eventId)).toEqual([DEAD])
})

it('回包里有被丢弃的无效条目：有效条目照常显示，但本次不算全对过，下次仍补查', async () => {
  const f = fixture()
  f.reply(JSON.stringify({ findings: [
    { chapterNumber: 2, eventIds: ['e1'], issue: '温若已死，这一章还让她探水。', suggestion: '改成陆昭探水。' },
    { chapterNumber: 2, eventIds: ['e999'], issue: '未知节点', suggestion: '删掉' },
  ] }))
  const partial = await f.check('state-check:部分丢弃')
  expect(f.owner().readGraphGeneration({ handle: partial.view.handle }).result).toMatchObject({ kind: 'state-check', droppedFindings: 1 })
  expect(f.owner().listStateFindings()).toHaveLength(1)
  f.reply(found())
  const next = await f.check('state-check:补查')
  expect(next.context.kind === 'state-check' && next.context.nodes.map(node => node.eventId)).toEqual([DEAD])
})

it('两章蓝图按与节点表相反的顺序提及不同人物时，重绑保持冻结顺序并正常执行', async () => {
  const f = fixture()
  f.db.prepare("UPDATE blueprints SET key_events='陆昭在岸边磨刀', characters='陆昭' WHERE chapter_number=2").run()
  f.db.prepare("UPDATE blueprints SET key_events='温若在船头探水', characters='温若' WHERE chapter_number=3").run()
  f.db.prepare('DELETE FROM blueprints WHERE chapter_number > 3').run()
  f.reply(JSON.stringify({ findings: [{ chapterNumber: 3, eventIds: ['e2'], issue: '温若已死。', suggestion: '改成陆昭。' }] }))
  const begun = await f.check('state-check:反序出场')
  expect(begun.context.kind === 'state-check' && begun.context.nodes.map(node => node.eventId)).toEqual(['陆昭的刀', DEAD])
  expect(f.owner().readGraphGeneration({ handle: begun.view.handle })).toMatchObject({ sourceStatus: 'current', result: { kind: 'state-check' } })
  expect(f.owner().listStateFindings().map(finding => finding.chapterNumber)).toEqual([3])
})

it('本条发起后另一条先读出结果：本条照样发出；读出自己的结果后来源仍是 current', async () => {
  const f = fixture()
  const earlier = f.begin('state-check:先发起')
  await f.check('state-check:后发起先跑完')
  await expect(f.owner().executeGraphGeneration({ handle: earlier.view.handle })).resolves.toBeDefined()
  expect(f.spy).toHaveBeenCalledTimes(2)
  expect(f.owner().readGraphGeneration({ handle: earlier.view.handle })).toMatchObject({ sourceStatus: 'current', result: { kind: 'state-check' } })
})

it('后台检查不顶掉作者手动的 AI 检查', async () => {
  const f = fixture()
  const manual = f.owner().beginGraphGeneration({ input: { kind: 'continuity' }, modelId: 'synthetic', uiActionNonce: '手动' })
  await f.owner().executeGraphGeneration({ handle: manual.view.handle })
  await f.check('state-check:定稿1')
  expect(f.owner().readLatestContinuityCheck()?.view.handle.runId).toBe(manual.view.handle.runId)
})

it('读提醒：显示依据、人物编号、栏目、来源章和豁免键', async () => {
  const f = fixture()
  await f.check('state-check:定稿1')
  expect(f.owner().listStateFindings()).toEqual([{ chapterNumber: 2, eventIds: [DEAD], subjects: [{ subjectId: '甲', aspect: 'physicalState' }], sourceChapter: 1,
    issue: '温若已死，这一章还让她探水。', stableFactKeys: ['state:甲:physicalState'] }])
})

it('读提醒：没有检查记录时是空的', () => {
  expect(fixture().owner().listStateFindings()).toEqual([])
})

it('读提醒：那一章蓝图改了就不显示', async () => {
  const f = fixture()
  await f.check('state-check:定稿1')
  f.db.prepare("UPDATE blueprints SET key_events='陆昭在船头探水' WHERE chapter_number=2").run()
  expect(f.owner().listStateFindings()).toEqual([])
})

it('读提醒：那一章定稿了就不显示', async () => {
  const f = fixture()
  await f.check('state-check:定稿1')
  f.db.exec("INSERT INTO contents(id,body) VALUES(2,'第二章'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,2,1,'draft',2,3)")
  FinalizationRepository.commit({ finalizationId: '定稿2', draftId: 2, chapterNumber: 2, chapterTitle: '第2章', content: '第二章', contentHash: textHash('第二章'), contentRevision: 1, targetFileName: '第二章.txt' })
  expect(f.owner().listStateFindings()).toEqual([])
})

it('读提醒：依据的状态又变了就不显示', async () => {
  const f = fixture()
  await f.check('state-check:定稿1')
  f.db.prepare(`INSERT INTO character_continuity_events(event_id,subject_id,subject_name,target_id,target_name,aspect,value,effective_chapter,provenance_json,draft_id,evidence_json)
    VALUES('复活','甲','温若',NULL,NULL,'physicalState','从假死中醒来',2,?,NULL,?)`).run(JSON.stringify({ kind: 'author', operationId: '作者改' }), JSON.stringify({ seq: 9 }))
  expect(f.owner().listStateFindings()).toEqual([])
})

it('读提醒：依据所在的章删进回收站就不显示', async () => {
  const f = fixture()
  await f.check('state-check:定稿1')
  f.db.prepare("UPDATE drafts_all SET status='deleted',deletion_id='删除1',deleted_from_status='finalized',deleted_at='2026-12-18' WHERE id=1").run()
  expect(f.owner().listStateFindings()).toEqual([])
})

function outlineEditFixture(f: ReturnType<typeof fixture>) {
  const outline = f.owner().begin({ operation: 'generate-plot-outline', uiActionNonce: 'outline', modelId: 'synthetic', selectedDraftIds: [], selectedFinalizedDraftIds: [],
    promptKeys: ['synopsis'], skillStages: ['planning'], output: 'visible-text',
    authorInputs: [{ id: 'architecture:author-config', text: JSON.stringify({ totalChapters: 3 }) },
      { id: 'architecture:planning-intent', text: JSON.stringify({ version: 'architecture-action-v1', priorSteps: [], synopsisRange: { from: 1, to: 3 } }) }] })
  const context = f.owner().readContext(outline.handle)
  const payload: ProjectCoreSynopsisCommitRequest = {
    synopsis: renderPlotOutlineSynopsis('## 第1章：雨夜渡河\n温若在渡口中箭身亡，陆昭收起残纸。', 1, context.plotOutline!.sourceExpected),
    expected: context.plotOutline!.sourceExpected,
    authorRecovery: { sourceHandle: outline.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: 'author-outline-1', committedRange: { from: 1, to: 1 } },
  }
  return { outline, payload }
}

it('读提醒：坏回包或已丢弃产物的运行跳过，不影响读出更早的有效提醒', async () => {
  const f = fixture()
  await f.check('state-check:有效')
  f.db.prepare("UPDATE blueprints SET key_events='温若在船头探水（改）' WHERE chapter_number=3").run()
  f.reply('不是 JSON')
  await f.check('state-check:坏回包')
  expect(f.owner().listStateFindings()).toHaveLength(1)
})

it('检查在途时，情节大纲的续写状态、恢复稿可写与保存修改都不被挡', async () => {
  const f = fixture()
  const { outline, payload } = outlineEditFixture(f)
  const release = f.holdDispatch()
  const begun = f.begin('state-check:定稿1')
  const work = f.owner().executeGraphGeneration({ handle: begun.view.handle })
  try {
    await vi.waitFor(() => expect(f.spy).toHaveBeenCalledTimes(1))
    const context = f.owner().readContext(outline.handle)
    expect(context.plotOutlineRecovery!.writeState).toEqual({ kind: 'ready' })
    expect(context.planningContinuation!.state).toBe('ready')
    const saved = f.db.transaction(() => f.owner().commitPlotOutlineAuthorEdit(payload)).immediate()
    expect(saved).toMatchObject({ kind: 'author-edit', remainingRange: { from: 2, to: 3 }, idempotent: false })
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(payload.synopsis)
  } finally {
    release()
    await work
  }
})

it('账本里有在途状态的后台检查尝试（无内存 pending）时，保存大纲修改也不被挡', async () => {
  const f = fixture()
  const { outline, payload } = outlineEditFixture(f)
  const begun = await f.check('state-check:定稿1')
  f.db.prepare("UPDATE generation_attempts SET attempt_json=json_set(attempt_json,'$.status','dispatch-marked') WHERE run_id=?").run(begun.view.handle.runId)
  expect(f.owner().readContext(outline.handle).plotOutlineRecovery!.writeState).toEqual({ kind: 'ready' })
  const saved = f.db.transaction(() => f.owner().commitPlotOutlineAuthorEdit(payload)).immediate()
  expect(saved).toMatchObject({ kind: 'author-edit', remainingRange: { from: 2, to: 3 }, idempotent: false })
})

it('手动 AI 检查在途时，情节大纲恢复稿和保存修改照旧被挡', async () => {
  const f = fixture()
  const { outline, payload } = outlineEditFixture(f)
  const release = f.holdDispatch()
  const manual = f.owner().beginGraphGeneration({ input: { kind: 'continuity' }, modelId: 'synthetic', uiActionNonce: '手动检查' })
  const work = f.owner().executeGraphGeneration({ handle: manual.view.handle })
  try {
    await vi.waitFor(() => expect(f.spy).toHaveBeenCalledTimes(1))
    const context = f.owner().readContext(outline.handle)
    expect(context.plotOutlineRecovery!.writeState).toEqual({ kind: 'blocked', reason: 'in-flight' })
    expect(context.planningContinuation!.state).toBe('in-flight')
    expect(() => f.db.transaction(() => f.owner().commitPlotOutlineAuthorEdit(payload)).immediate())
      .toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_IN_FLIGHT')
  } finally {
    release()
    await work
  }
})

it('长书规模：300 章蓝图、3000 多条节点、12 条检查记录与 2000 条无关运行下正确读出提醒', async () => {
  const f = fixture()
  const blueprint = f.db.prepare('INSERT OR REPLACE INTO blueprints(chapter_number,title,key_events,characters) VALUES(?,?,?,?)')
  const names = Array.from({ length: 100 }, (_, i) => `人物${i}`)
  for (let chapter = 9; chapter <= 300; chapter++) blueprint.run(chapter, `第${chapter}章`, `${names.slice(chapter % 90, chapter % 90 + 6).join('、')}赶路`, '')
  const node = f.db.prepare(`INSERT INTO character_continuity_events(event_id,subject_id,subject_name,target_id,target_name,aspect,value,effective_chapter,provenance_json,draft_id,evidence_json)
    VALUES(?,?,?,NULL,NULL,?,?,?,?,NULL,?)`)
  let seq = 10
  const author = JSON.stringify({ kind: 'author', operationId: '作者' })
  f.db.transaction(() => {
    for (const name of names) for (const aspect of ['physicalState', 'keyItems', 'powerLevel', 'location']) for (let k = 0; k < 8; k++) {
      node.run(`n${seq}`, `id-${name}`, name, aspect, `${name}${aspect}${k}`, 1 + k * 30, author, JSON.stringify({ seq: seq++ }))
    }
  })()
  expect(f.db.prepare('SELECT COUNT(*) FROM character_continuity_events').pluck().get()).toBeGreaterThan(3000)
  f.reply(JSON.stringify({ findings: [2, 3, 4, 5, 6].map(chapterNumber => ({ chapterNumber, eventIds: ['e1'], issue: '温若已死。', suggestion: '改。' })) }))
  for (let i = 0; i < 12; i++) {
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number BETWEEN 2 AND 6').run(`温若在船头探水${i}`)
    await f.check(`state-check:${i}`)
  }
  const sample = f.db.prepare('SELECT binding_json FROM generation_runs LIMIT 1').pluck().get() as string
  const root = f.db.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)')
  const runRow = f.db.prepare("INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,'completed',?,?)")
  f.db.transaction(() => {
    for (let i = 0; i < 2000; i++) {
      const rootKey = JSON.stringify(['project', 'chapter-draft', `fill-${i}`])
      root.run(`fill-${i}`, rootKey, JSON.stringify({ projectId: 'project', operation: 'chapter-draft' }), '{}')
      runRow.run(`fill-${i}`, `fill-${i}`, sample, 1_700_000_000_000 + i, JSON.stringify([rootKey, null]))
    }
  })()
  f.reopen()
  expect(f.owner().listStateFindings().map(finding => finding.chapterNumber)).toEqual([2, 3, 4, 5, 6])
})

it('第 3 章又跑了 12 次检查后，未改动的第 2 章有效提醒仍不会过期消失', async () => {
  const f = fixture()
  f.reply(found(2))
  await f.check('state-check:第2章初查')
  f.reply(found(3))
  for (let i = 1; i <= 12; i++) {
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=3').run(`温若在船头探水第${i}版`)
    await f.check(`state-check:第3章改版${i}`)
  }
  expect(f.owner().listStateFindings().map(finding => finding.chapterNumber)).toEqual([2, 3])
})

it('来源校验失败时不提前读取状态检查历史', () => {
  const f = fixture()
  const readStateCheckHistory = vi.fn(() => [])
  expect(() => captureGraphGenerationContext(
    f.db,
    { kind: 'state-check', finalizationId: '不存在的定稿' },
    { projectId: 'project', epoch: 'epoch-1' },
    'key-1',
    { readStateCheckHistory },
  )).toThrow('GENERATION_GRAPH_FINALIZATION_REQUIRED')
  expect(readStateCheckHistory).not.toHaveBeenCalled()
})

it('未开始的运行重绑冻结上下文后，stateCheckChapters 缓存同步失效', () => {
  const f = fixture()
  const started = f.owner().beginGraphGeneration({ input: { kind: 'state-check', finalizationId: '定稿1' }, modelId: 'synthetic', uiActionNonce: 'cache-evict' })
  const runId = started.view.handle.runId
  const repo = new GenerationRunRepository(() => f.db)
  expect(repo.stateCheckChapters(runId)?.[0]?.keyEvents).toBe('温若在船头探水')
  const run = repo.get(runId)
  const next = structuredClone(run.binding)
  const ctx = next.sourceManifest.graphGenerationContext as { chapters: { keyEvents: string }[] }
  ctx.chapters[0]!.keyEvents = '温若在船尾划桨'
  repo.replaceUnstartedBinding(runId, run.binding, next)
  expect(repo.stateCheckChapters(runId)?.[0]?.keyEvents).toBe('温若在船尾划桨')
})
