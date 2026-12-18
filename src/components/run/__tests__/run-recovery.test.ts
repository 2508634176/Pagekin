import { describe, expect, it } from 'vitest'
import { buildRecoveryEntries, canResumeDraft, EMPTY_RECOVERY_SOURCES, isInFlight, outlineSourceChangedNote, type DraftEntry, type RecoverySources, type ReviewEntry } from '../run-recovery'

const handle = { projectId: '灯塔', epoch: '会话', rootActionId: '预算', runId: '正文' }
const artifact = (artifactId: string, compositionEligible: boolean) => ({
  ...handle, artifactId, attemptId: `${artifactId}-请求`, text: `片段${artifactId}`, textHash: 'a'.repeat(64),
  revision: 1, durableRevision: 1, status: 'completed', compositionEligible,
})
const view = (runId: string, extra: Record<string, unknown> = {}) => ({ handle: { ...handle, runId }, status: 'failed', artifacts: [], ...extra })

function draft(recovery: Record<string, unknown>, artifacts = [artifact('甲', true), artifact('乙', false)]): DraftEntry {
  const sources: RecoverySources = { ...EMPTY_RECOVERY_SOURCES, drafts: [{
    view: view('正文', { artifacts, ledger: { physicalRequests: 3 } }) as never,
    recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind: 'absent' }, ...recovery } as never,
  }] }
  return buildRecoveryEntries(sources, 'zh-CN')[0] as DraftEntry
}

function review(recovery: Record<string, unknown>, { status = 'failed', output = {}, operation = 'review-chapter', locale = 'zh-CN' }: {
  status?: string; output?: Record<string, unknown>; operation?: string; locale?: 'zh-CN' | 'en-US'
} = {}): ReviewEntry {
  const sources: RecoverySources = { ...EMPTY_RECOVERY_SOURCES, reviews: [{
    view: view('审稿', { status, ...output }) as never,
    recovery: { handle, modelId: '模型', sourceStatus: 'current', canResume: true, attemptedPurposes: [operation],
      context: { operation, source: { chapterNumber: 3 } }, ...recovery } as never,
  }] }
  return buildRecoveryEntries(sources, locale)[0] as ReviewEntry
}

describe('单章写作中断', () => {
  it('没有已存续写方案时要先勾选可续接的片段', () => {
    const entry = draft({ composition: null })
    expect(entry).toMatchObject({ title: '第4章候选', usage: '已用 3 次请求', actionLabel: '确认继续已选正文', needsPick: true })
    expect(entry.artifacts.map(item => item.selectable)).toEqual([true, false])
    expect(canResumeDraft(entry, [])).toBe(false)
    expect(canResumeDraft(entry, ['甲'])).toBe(true)
  })

  it('英文界面的请求次数按单复数写', () => {
    const entry = (physicalRequests: number) => buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: view('正文', { artifacts: [artifact('甲', true)], ledger: { physicalRequests } }) as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind: 'absent' } } as never,
    }] }, 'en-US')[0] as DraftEntry
    expect(entry(1).usage).toBe('1 request used')
    expect(entry(3).usage).toBe('3 requests used')
  })

  it('没写出字的片段不列出', () => {
    const entry = draft({ composition: null }, [artifact('甲', true), { ...artifact('空', true), text: '  ' }])
    expect(entry.artifacts.map(item => item.id)).toEqual(['甲'])
  })

  it('草稿保存后正文又改过，只为复制没落盘的尾段而列出时只能复制，不能续写', () => {
    const entry = draft({ composition: { artifactIds: ['甲'] }, draftSave: { kind: 'changed' } })
    expect(entry).toMatchObject({ title: '第4章生成记录', actionLabel: '已保存，正文已修改' })
    expect(entry.artifacts.every(item => !item.selectable)).toBe(true)
    expect(canResumeDraft(entry, [])).toBe(false)
    expect(canResumeDraft(entry, ['甲'])).toBe(false)
  })

  it('草稿保存后又改过时，说明让作者去「正文」打开这一章，不提已删除的草稿箱（#663）', () => {
    const changed = { composition: { artifactIds: ['甲'] }, draftSave: { kind: 'changed' } }
    const entry = draft(changed)
    expect(entry.note).toContain('「正文」打开第 4 章')
    expect(entry.note).not.toContain('草稿箱')

    const english = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: view('正文', { artifacts: [artifact('甲', true)] }) as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], ...changed } as never,
    }] }, 'en-US')[0] as DraftEntry
    expect(english.note).toContain('Open Chapter 4 in Manuscript')
    expect(english.note).not.toMatch(/\bDrafts\b/u)
  })

  it('只写完细纲时不用勾选，可重做一次细纲或沿原细纲继续', () => {
    const outline = { composition: null, attemptedPurposes: ['chapter-draft-short-outline'] }
    const retry = draft({ ...outline, draftShortOutline: { retry: { kind: 'available' } } }, [])
    expect(retry.actionLabel).toBe('重做一次细纲并继续写稿')
    expect(canResumeDraft(retry, [])).toBe(true)
    expect(draft({ ...outline, draftShortOutline: { completedOutput: '细纲' } }, []).actionLabel).toBe('沿原细纲继续写稿')
  })
})

describe('还在写的生成', () => {
  it('这次打开里有运行正在写这一章时不算可恢复；运行已经结束（会话内失败）或上次打开时没写完的都算', () => {
    const running = (epoch: string) => buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: { ...view('正文', { status: 'running', artifacts: [artifact('甲', true)] }), handle: { ...handle, epoch } } as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind: 'absent' } } as never,
    }] }, 'zh-CN')[0]
    const writing = (chapter: number) => ({ type: 'chapter_creation' as const, resourceKeys: [`chapter:${chapter}`] })
    expect(isInFlight(running('本次'), '本次', [writing(4)])).toBe(true)
    expect(isInFlight(running('本次'), '本次', [writing(5)])).toBe(false)
    expect(isInFlight(running('本次'), '本次', [])).toBe(false)
    expect(isInFlight(running('上次'), '本次', [writing(4)])).toBe(false)
    expect(isInFlight(draft({}), '会话', [])).toBe(false)
  })

  it('单章写作在这次打开里失败后，接着跑包含这一章的批量（含暂停）时，单章恢复卡照样列出', () => {
    const entry = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: view('正文', { status: 'running', artifacts: [artifact('甲', true)], unsavedTails: [{ attemptId: '尾段', artifactId: '甲', durableRevision: 1, text: '未落盘的尾段', failureCode: 'X' }] }) as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind: 'absent' } } as never,
    }] }, 'zh-CN')[0]
    const batch = { type: 'batch_generate' as const, resourceKeys: ['chapter:3', 'chapter:4', 'chapter:5'] }
    expect(isInFlight(entry, '会话', [batch])).toBe(false)
    expect(isInFlight(entry, '会话', [{ type: 'chapter_creation', resourceKeys: ['chapter:4'] }])).toBe(true)
  })

  it.each([
    [undefined, '定'.repeat(400)],
    ['draft-visible-v3', '定'.repeat(400)],
    ['draft-visible-v2', `先写的一遍。${'定'.repeat(400)}`],
  ])('候选正文显示勾选后会合出的文字，旧稿照旧：%s', (algorithm, shown) => {
    const text = `先写的一遍。${'定'.repeat(400)}`
    const [entry] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: view('正文', { artifacts: [{ ...artifact('甲', true), text, finalStart: 6 }] }) as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind: 'absent' },
        composition: algorithm ? { algorithm, artifactIds: ['甲'], text: shown } : null } as never,
    }] }, 'zh-CN')
    expect((entry as DraftEntry).artifacts.map(item => item.text)).toEqual([shown])
  })

  it.each([
    ['定稿写到一半断开、不能续接的片段', false, 'absent'],
    ['草稿已保存之后又改过', true, 'changed'],
  ])('%s：给出原文全文，先写的那一遍也能复制', (_name, compositionEligible, kind) => {
    const text = `先写的一遍。${'定'.repeat(400)}`
    const [entry] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, drafts: [{
      view: view('正文', { artifacts: [{ ...artifact('甲', compositionEligible), text, finalStart: 6 }] }) as never,
      recovery: { handle, operation: 'chapter-draft', chapterNumber: 4, attemptedPurposes: ['chapter-draft'], draftSave: { kind }, composition: null } as never,
    }] }, 'zh-CN')
    expect((entry as DraftEntry).artifacts).toEqual([{ id: '甲', text, selectable: false }])
  })

  it('审稿在这次打开里失败、持久状态仍是 running 时也算可恢复', () => {
    const entry = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, reviews: [{
      view: view('审稿', { status: 'running' }) as never,
      recovery: { handle, modelId: '模型', sourceStatus: 'current', canResume: true, attemptedPurposes: ['review-chapter'],
        context: { operation: 'review-chapter', source: { chapterNumber: 3 } } } as never,
    }] }, 'zh-CN')[0]
    expect(isInFlight(entry, '会话', [])).toBe(false)
    expect(isInFlight(entry, '会话', [{ type: 'chapter_creation', resourceKeys: ['chapter:3'] }])).toBe(true)
  })

  it('批量正文由进行中（含暂停）的同范围批量运行推进时不算可恢复，运行结束后算', () => {
    const [entry] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, batches: [{ batchId: '批次', completedChapters: [1],
      nextChapterNumber: 4, sourceCurrent: true, range: { startChapter: 3, endChapter: 5 } } as never] }, 'zh-CN')
    const live = (type: 'batch_generate' | 'chapter_creation', chapters: number[]) => ({ type, resourceKeys: chapters.map(chapter => `chapter:${chapter}`) })
    expect(isInFlight(entry, '本次', [live('batch_generate', [3, 4, 5])])).toBe(true)
    expect(isInFlight(entry, '本次', [live('batch_generate', [4, 5, 6])])).toBe(false)
    expect(isInFlight(entry, '本次', [live('chapter_creation', [3, 4, 5])])).toBe(false)
    expect(isInFlight(entry, '本次', [])).toBe(false)
  })
})

describe('审稿与修稿中断', () => {
  it.each([['能恢复，显示会存下的文字', true, 'failed', '定'.repeat(400)], ['没通过保存校验，给原文全文', false, 'failed', `先写的一遍。${'定'.repeat(400)}`],
    ['取消过，只能复制，给原文全文', true, 'cancelled', `先写的一遍。${'定'.repeat(400)}`]])('修稿里自己重写过：%s', (_why, canResume, status, shown) => {
    const text = `先写的一遍。${'定'.repeat(400)}`
    expect(review({ canResume, composition: { algorithm: 'visible-append-v1', artifactIds: ['甲'], text: '定'.repeat(400) } },
      { operation: 'refine-draft', status, output: { artifacts: [{ ...artifact('甲', true), text, finalStart: 6 }] } }).artifacts.map(item => item.text)).toEqual([shown])
  })

  it('已保存的结果总能打开，即使来源变了', () => {
    expect(review({ saved: { id: 1 }, sourceStatus: 'conflict' })).toMatchObject({ actionLabel: '打开已保存结果', canAct: true, notes: [] })
  })

  it('来源变化且未保存时只能复制', () => {
    const entry = review({ sourceStatus: 'conflict', context: { version: 2, operation: 'review-chapter', source: { chapterNumber: 3 } } })
    expect(entry.canAct).toBe(false)
    expect(entry.notes).toEqual(['来源已变化；候选仍可复制，不能直接保存。'])
  })

  it('升级前开跑的旧版本运行说明来自旧版本，不说来源已变化', () => {
    const v1 = { sourceStatus: 'conflict', canResume: false, context: { version: 1, operation: 'review-chapter', source: { chapterNumber: 3 } } }
    expect(review(v1).notes).toEqual(['这次运行来自旧版本；候选仍可复制，不能直接保存。'])
    expect(review(v1, { locale: 'en-US' }).notes).toEqual(['This run is from an older version; copy the candidate to preserve it. Direct saving is unavailable.'])
  })

  it('没有完整审稿报告时提示重新审稿会再调用模型', () => {
    const entry = review({})
    expect(entry).toMatchObject({ actionLabel: '重新审稿', canAct: true, title: '第3章审稿候选' })
    expect(entry.notes).toEqual(['尚无完整审稿报告。重新审稿会重新调用模型；原稿保留。'])
  })

  it('已取消的审稿不能恢复', () => {
    expect(review({}, { status: 'cancelled' }).canAct).toBe(false)
  })
})

describe('审稿候选的片段', () => {
  const REPORT = JSON.stringify({ summary: '时间线需要核对。', items: [
    { category: '连续性', severity: 'pass', description: '人物称呼前后一致。' },
    { category: '节奏', severity: 'warning', description: '第二段铺垫偏长。', quote: '她顺着螺旋楼梯往上走' },
    { category: '连续性', severity: 'error', description: '钟声提前一刻与潮位表矛盾。', quote: '钟声比往常早了一刻' },
  ], goalReviews: [] })
  const output = (text: string, extra: Record<string, unknown> = {}) => ({ output: {
    artifacts: [{ ...handle, artifactId: '报告', attemptId: '报告-请求', text, status: 'completed' }], ...extra,
  } })

  it('审稿报告显示为结论、意见条数与先列问题的要点，复制拿到原文', () => {
    const [item] = review({}, output(REPORT)).artifacts
    expect(item.text).toBe(REPORT)
    expect(item.display).toContain('时间线需要核对。')
    expect(item.display).toContain('（2 条意见，1 项通过）')
    expect(item.display.split('\n')[1]).toContain('钟声提前一刻与潮位表矛盾。')
    expect(item.display).toContain('第二段铺垫偏长。')
    expect(item.display).not.toContain('{')
  })

  it.each([
    ['zh-CN', '（0 条意见，4 项通过）', '4 条意见'],
    ['en-US', '(0 notes, 4 passed)', '4 notes'],
  ] as const)('%s 界面：审稿全部通过时，条数与单章视图一致写 0 条意见，不把通过项算成意见（本批真实模型实测缺陷 3）', (locale, count, wrong) => {
    const allPass = JSON.stringify({ summary: '未发现客观问题。', items: ['措辞', '节奏', '人物', '连续性'].map(category => (
      { category, severity: 'pass', description: '没有问题。' })), goalReviews: [] })
    const [item] = review({}, { ...output(allPass), locale }).artifacts
    expect(item.display.split('\n')[0]).toContain(count)
    expect(item.display).not.toContain(wrong)
  })

  it('英文界面用英文写条数与级别', () => {
    const [item] = review({}, { ...output(REPORT), locale: 'en-US' }).artifacts
    expect(item.display).toContain('(2 notes, 1 passed)')
    expect(item.display).not.toMatch(/条意见|问题|建议/)
  })

  it('解析不了的审稿输出与未落盘的半截报告退回说明，不显示原始 JSON，复制仍是原文', () => {
    const truncated = REPORT.slice(0, 40)
    const entry = review({}, output('{"summary": 没写完', { unsavedTails: [{ attemptId: '尾请求', artifactId: '尾片', durableRevision: 0, text: truncated, failureCode: 'STORAGE_FAILED' }] }))
    expect(entry.artifacts.map(item => item.text)).toEqual(['{"summary": 没写完'])
    expect(entry.tails.map(item => item.text)).toEqual([truncated])
    for (const item of [...entry.artifacts, ...entry.tails]) {
      expect(item.display).toContain('结构化')
      expect(item.display).not.toContain('summary')
    }
  })

  const MERGED = '钟声在正点响起。她顺着螺旋楼梯往上走，铺垫照旧。'
  const RECHECK = JSON.stringify({ summary: '复核：一处已改，一处仍在。', items: [
    { findingId: '甲', targetId: '目标甲', resolved: true, evidenceQuote: '钟声在正点响起', reason: '钟声已改到正点。' },
    { findingId: '乙', targetId: '目标乙', resolved: false, evidenceQuote: '她顺着螺旋楼梯往上走', reason: '铺垫仍偏长。' },
  ] })
  const recheck = (version: 1 | 2) => ({ context: { operation: 'review-chapter', source: { chapterNumber: 3, content: MERGED }, recheck: { version, cycleId: '周期',
    comparisonVersion: 2, mergedHash: 'm', findingSetHash: 'f', findings: [
      { findingId: '甲', targetId: '目标甲', category: '连续性', kind: 'objective', problem: '钟声提前一刻' },
      { findingId: '乙', targetId: '目标乙', category: '节奏', kind: 'literary', problem: '铺垫偏长' },
    ] } } })

  it('复核报告显示结论、条数与先列未解决的要点；模型判为已解决的仍写待核实，复制拿到原文', () => {
    const [item] = review(recheck(2), output(RECHECK)).artifacts
    expect(item.text).toBe(RECHECK)
    const lines = item.display.split('\n')
    expect(lines.slice(0, 2)).toEqual(['复核未能确认全部意见已解决（2 条意见）', '未解决 · 节奏：铺垫仍偏长。'])
    expect(lines[2]).toMatch(/^待核实 · 连续性：.*钟声已改到正点。$/)
    expect(item.display).not.toContain('已解决 ·')
  })

  const FOLLOW_UP = { context: { version: 2, operation: 'review-chapter', source: { chapterNumber: 3, content: MERGED }, writingLanguage: 'zh-CN', uiLocale: 'zh-CN', preflightFindings: [],
    frozenGoals: { chapterNumber: 3, coverage: 'not_configured', items: [] }, followUp: { version: 1, cycleId: '周期', goals: [], changes: [{ before: '旧', after: '新' }],
      asked: [{ item: 0, kind: 'applied', category: '连续性', severity: 'error', description: '钟声提前一刻。', quote: '钟声提前响起' }, { item: 1, kind: 'applied', category: '节奏', severity: 'warning', description: '铺垫偏长。' }],
      skipped: [{ item: 2, category: '用词', severity: 'warning', description: '用词重复。' }] } } }
  const FOLLOW_UP_REPLY = JSON.stringify({ previous: [{ id: 1, status: 'fixed', quote: '钟声在正点响起', description: '已改。' }, { id: 2, status: 'open', quote: '铺垫照旧', description: '还在。' }], checks: [{ change: 1, facts: '钟声时间', against: '', ok: true }], items: [], summary: '模型的话' })

  it('复查和审稿分开显示：标题写复查，摘要按勾选逐条计数，先列没改好的，不列没勾选的；复制拿到原文', () => {
    const entry = review(FOLLOW_UP, output(FOLLOW_UP_REPLY)), [item] = entry.artifacts
    expect(entry.title).toBe('第3章复查候选')
    expect(item.text).toBe(FOLLOW_UP_REPLY)
    expect(item.display.split('\n')).toEqual(['上次勾选 2 条：已改好 1，没改好 1，说不准 0。改动处新问题 0 条。', '建议 · 节奏：铺垫偏长。'])
    const english = review(FOLLOW_UP, { ...output(FOLLOW_UP_REPLY), locale: 'en-US' })
    expect(english.title).toBe('Chapter 3 follow-up candidate')
    expect(english.artifacts[0].display.split('\n')[0]).toBe('Of 2 selected: 1 fixed, 1 not fixed, 0 unclear. New issues in the changes: 0.')
  })

  it('复查摘要先列严重的：改动处新发现的问题排在说不准的前面', () => {
    const reply = JSON.stringify({ previous: [{ id: 1, status: 'unsure', quote: '', description: '说不清。' }, { id: 2, status: 'open', quote: '铺垫照旧', description: '还在。' }],
      checks: [{ change: 1, facts: '钟声时间', against: '', ok: false }], items: [{ change: 1, category: '设定', quote: '钟声在正点响起', description: '钟声改了时间却没交代。', severity: 'error' }], summary: '模型的话' })
    const changed = { context: { ...FOLLOW_UP.context, followUp: { ...FOLLOW_UP.context.followUp, changes: [{ before: '钟声提前响起。', after: '钟声在正点响起。' }] } } }
    expect(review(changed, output(reply)).artifacts[0].display.split('\n').slice(1)).toEqual(['问题 · 设定：钟声改了时间却没交代。', '建议 · 节奏：铺垫偏长。'])
  })

  it('还没重建过、首次请求已用满两次又没拿到结果：按钮不可点，说次数用完；拿到了不能用的结果，下一次是重建，仍可点', () => {
    const twice = { ...FOLLOW_UP, attemptedPurposes: ['review-chapter', 'review-chapter'] }
    expect(review(twice, output('{"summary": 没写完'))).toMatchObject({ canAct: false, notes: ['这次复查的请求次数已用尽。原稿保留，可在审稿侧页重新复查。'] })
    const unusable = { ...twice, latestArtifact: { artifactId: '报告', text: '{"summary": 没写完' }, latestArtifactFinishReason: 'stop' }
    expect(review(unusable, output('{"summary": 没写完'))).toMatchObject({ canAct: true })
  })

  it('复查没拿到能用的结果：退回说明，按钮写重新复查', () => {
    const entry = review(FOLLOW_UP, output('{"summary": 没写完'))
    expect(entry.artifacts[0].display).toBe('这是复查的结构化结果，未能整理成摘要；复制可得到原文。')
    expect(entry.actionLabel).toBe('重新复查')
  })

  it.each([
    ['复查', FOLLOW_UP, FOLLOW_UP_REPLY, '这次复查的请求次数已用尽。原稿保留，可在审稿侧页重新复查。'],
    ['审稿', {}, REPORT, '当前任务的审稿请求次数已用尽。原稿保留，可从原稿发起新的审稿任务。'],
  ] as const)('%s重来两次都没拿到能用的结果：按钮不可点，说次数用完，候选照样能复制', (_name, context, good, usedUp) => {
    const used = (times: number) => ({ ...context, attemptedPurposes: ['review-chapter', ...Array(times).fill('review-chapter-rebuild')] })
    const broken = output('{"summary": 没写完'), exhausted = review(used(2), broken)
    expect(exhausted.canAct).toBe(false)
    expect(exhausted.notes).toEqual([usedUp])
    expect(exhausted.artifacts[0].text).toBe('{"summary": 没写完')
    expect(review(used(1), broken)).toMatchObject({ canAct: true, notes: [expect.stringContaining('重新调用模型')] })
    expect(review({ ...used(2), latestArtifact: { artifactId: '报告', text: good }, latestArtifactFinishReason: 'stop' }, output(good)))
      .toMatchObject({ canAct: true, actionLabel: '恢复此审修任务', notes: [] })
  })

  it('英文界面的复核摘要用英文写条数与状态；第 1 版旧复核在新版本里也按待核实保存，摘要同样写待核实', () => {
    const [item] = review(recheck(1), { ...output(RECHECK), locale: 'en-US' }).artifacts
    const lines = item.display.split('\n')
    expect(lines.slice(0, 2)).toEqual([
      'The recheck could not confirm that every note is resolved (2 items)',
      'Unresolved · 节奏: 铺垫仍偏长。',
    ])
    expect(lines[2]).toMatch(/^Needs verification · 连续性: .*钟声已改到正点。$/)
    expect(item.display).not.toContain('Resolved ·')
  })

  it('证据在合并后正文里找不到或模型漏了意见时，按保存时的口径写待核实，条数仍是全部意见', () => {
    const partial = JSON.stringify({ summary: '复核：已改。', items: [
      { findingId: '甲', targetId: '目标甲', resolved: true, evidenceQuote: '正文里没有这句', reason: '钟声已改到正点。' },
    ] })
    const [item] = review(recheck(1), { ...output(partial), locale: 'en-US' }).artifacts
    expect(item.display.split('\n')[0]).toBe('The recheck could not confirm that every note is resolved (2 items)')
    expect(item.display).not.toContain('Resolved')
    expect(item.display).toContain('Needs verification')
  })

  it('模型自称全部解决、证据也都能定位时，结论不照抄：新提交一律待作者核实，不写全部已解决', () => {
    const claim = (items: unknown[]) => JSON.stringify({ summary: '全部已解决。', items })
    const fixed = { findingId: '甲', targetId: '目标甲', resolved: true, evidenceQuote: '钟声在正点响起', reason: '钟声已改到正点。' }
    for (const version of [1, 2] as const) {
      const [all] = review(recheck(version), output(claim([fixed, { ...fixed, findingId: '乙', targetId: '目标乙', evidenceQuote: '她顺着螺旋楼梯往上走' }]))).artifacts
      expect(all.display).not.toContain('全部已解决。')
      expect(all.display.split('\n')[0]).toBe('复核未能确认全部意见已解决（2 条意见）')
      expect(all.display).not.toContain('已解决 ·')
    }
  })

  it('已保存的复核按保存下来的报告写摘要：升级前按第 1 版保存为已解决的，仍写已解决', () => {
    const saved = (items: unknown[]) => ({ ...recheck(1), latestArtifact: { artifactId: '报告' },
      saved: { content: JSON.stringify({ summary: '复核：一处已改，一处仍在。', items }, null, 2) } })
    const pass = { category: '连续性', severity: 'pass', findingId: '甲', targetId: '目标甲', description: '钟声已改到正点。', quote: '钟声在正点响起', resolved: true }
    const open = { category: '节奏', severity: 'warning', findingId: '乙', targetId: '目标乙', description: '铺垫仍偏长。', quote: '她顺着螺旋楼梯往上走', resolved: false }
    const [mixed] = review(saved([pass, open]), output(RECHECK)).artifacts
    expect(mixed.display.split('\n')).toEqual(['复核未能确认全部意见已解决（2 条意见）', '未解决 · 节奏：铺垫仍偏长。', '已解决 · 连续性：钟声已改到正点。'])
    const [all] = review(saved([pass]), output(RECHECK)).artifacts
    expect(all.display.split('\n')).toEqual(['复核确认全部意见已解决（1 条意见）', '已解决 · 连续性：钟声已改到正点。'])
  })

  it('解析不了的复核输出退回说明，不显示原始 JSON', () => {
    const [item] = review(recheck(2), output('{"summary": 没写完')).artifacts
    expect(item.display).toContain('结构化')
    expect(item.display).not.toContain('summary')
  })

  it('修稿候选是正文，按原文显示', () => {
    const prose = '雾是从海面上一层一层爬上来的。'
    const [item] = review({}, { ...output(prose), operation: 'refine-draft' }).artifacts
    expect(item).toMatchObject({ text: prose, display: prose })
  })
})

describe('列表', () => {
  it('按恢复稿、选区建议、审修、批量、单章、旧恢复候选排列，英文界面用英文', () => {
    const sources: RecoverySources = {
      planning: [{ handle: { ...handle, runId: '大纲' }, plotOutlineRecovery: {} } as never],
      editors: [{ view: view('选区', { ledger: { physicalRequests: 1 } }), modelId: '模型', sourceStatus: 'conflict',
        context: { selectedText: '选中', documentText: '全文' } } as never],
      reviews: [],
      batches: [{ batchId: '批次', completedChapters: [1, 2], nextChapterNumber: 3, sourceCurrent: true } as never],
      drafts: [],
      candidates: [{ candidateId: '候选', chapterNumber: 2, chapterTitle: '北堤', visibleText: '旧文', sourceCurrent: false, replacesCandidateId: null } as never],
    }
    const entries = buildRecoveryEntries(sources, 'en-US')
    expect(entries.map(entry => entry.kind)).toEqual(['planning', 'editor', 'batch', 'candidate'])
    expect(entries.map(entry => entry.title)).toEqual([
      'Outline recovery draft', 'Editor selection suggestion', 'Batch drafts: 2 saved; next chapter 3', 'Recovery candidate · Chapter 2 北堤',
    ])
    expect(entries[1]).toMatchObject({ canContinue: false, conflictNote: 'Sources changed; the original suggestion can still be copied.' })
    expect(entries[3]).toMatchObject({ canContinue: false, staleNote: expect.stringContaining('source chapter changed') })
  })
})

describe('规划恢复稿', () => {
  it('分批生成的两份大纲恢复稿按各自的章节范围区分标题', () => {
    const outline = (runId: string, from: number, to: number) => ({ handle: { ...handle, runId }, plotOutlineRecovery: {}, plotOutline: { range: { from, to } } }) as never
    const entries = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [outline('第一批', 1, 10), outline('第二批', 11, 16)] }, 'zh-CN')
    expect(entries.map(entry => entry.title)).toEqual(['大纲恢复稿 · 第 1–10 章', '大纲恢复稿 · 第 11–16 章'])
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [outline('第一批', 1, 10)] }, 'en-US')[0].title).toBe('Outline recovery draft · ch. 1–10')
  })

  it.each([
    ['1、5、2、3、4', [1, 5, 2, 3, 4], '这次生成开跑时，大纲的章节没有按章号顺序排列，不能接着生成，恢复稿也不能保存。可以复制已生成的章节，把大纲排好后重新生成。',
      'When this run started, the outline chapters were not in chapter order, so it cannot continue and the recovery draft cannot be saved. Copy the generated chapters, put the outline in order, then generate again.'],
    ['1、2、3、2', [1, 2, 3, 2], '这次生成开跑时，大纲里第 2 章出现了不止一次，不能接着生成，恢复稿也不能保存。可以复制已生成的章节，改好大纲后重新生成。',
      'When this run started, chapter 2 appeared more than once in the outline, so it cannot continue and the recovery draft cannot be saved. Copy the generated chapters, fix the outline, then generate again.'],
  ])('升级前以 %s 的大纲开跑的恢复稿：入口说明不能继续的原因，中英文各一句', (_case, order, zh, en) => {
    const synopsis = `# 情节大纲\n\n${order.map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}`
    const recovery = { handle, plotOutline: { range: { from: 3, to: 5 }, sourceExpected: { synopsis } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-invalid' } } } as never
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0]).toMatchObject({ kind: 'planning', note: zh })
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'en-US')[0]).toMatchObject({ kind: 'planning', note: en })
  })

  it.each([
    ['大纲按序但缺第 2 章', { range: { from: 3, to: 5 }, sourceExpected: { synopsis: '# 情节大纲\n\n## 第1章：第1夜\n这一夜的事。\n\n## 第3章：第3夜\n这一夜的事。' } }],
    ['没有冻结的大纲', undefined],
  ])('来源无效但不是乱序或重复（%s）：入口说明不能继续、不能保存，不提本地保存或继续缺少的章节', (_case, plotOutline) => {
    const recovery = { handle, plotOutline, plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-invalid' } } } as never
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0])
      .toMatchObject({ kind: 'planning', note: '这次生成开跑时，大纲的章节编号与所选范围对不上或缺少章节，不能接着生成，恢复稿也不能保存。可以复制已生成的章节，改好大纲后重新生成。' })
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'en-US')[0])
      .toMatchObject({ kind: 'planning', note: 'When this run started, the outline chapter numbers did not line up with the selected range or a chapter was missing, so it cannot continue and the recovery draft cannot be saved. Copy the generated chapters, fix the outline, then generate again.' })
  })

  it('来源已变的大纲恢复稿：说明只能查看或复制、从本批起始章重新生成，不再说可编辑并本地保存', () => {
    const recovery = { handle, plotOutline: { range: { from: 6, to: 10 }, cursor: { kind: 'request', chapterNumber: 7, attempt: 'normal' } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-changed' } } } as never
    const zh = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0]
    const en = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'en-US')[0]
    expect(zh).toMatchObject({ kind: 'planning', actionLabel: '查看恢复稿' })
    expect(zh.kind === 'planning' && zh.note).toContain('只能查看或复制')
    expect(zh.kind === 'planning' && zh.note).toContain('从第 6 章重来')
    expect(zh.kind === 'planning' && zh.note).not.toContain('可编辑并本地保存')
    expect(en).toMatchObject({ kind: 'planning', actionLabel: 'View recovery draft' })
    expect(en.kind === 'planning' && en.note).toContain('from chapter 6')
    expect(en.kind === 'planning' && en.note).not.toMatch(/save it locally/i)
  })

  it('已写进正式大纲的一批在来源变了之后：只说明只能查看或复制，不叫作者从这批起始章重新生成', () => {
    const recovery = { handle, plotOutline: { range: { from: 1, to: 5 }, cursor: { kind: 'complete' } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-changed' }, inFormalOutline: true } } as never
    const entry = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0]
    expect(entry.kind === 'planning' && entry.note).toContain('只能查看或复制')
    expect(entry.kind === 'planning' && entry.note).not.toContain('重新生成')
  })

  it('最后一章生成完、正式保存被来源检查拒绝的一批：不说已经生成完毕，叫作者从本批起始章重新生成', () => {
    const recovery = { handle, plotOutline: { range: { from: 6, to: 6 }, cursor: { kind: 'complete' } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-changed' }, inFormalOutline: false } } as never
    const zh = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0]
    const en = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'en-US')[0]
    expect(zh.kind === 'planning' && zh.note).not.toContain('已经生成完毕')
    expect(zh.kind === 'planning' && zh.note).toContain('从第 6 章重来')
    expect(en.kind === 'planning' && en.note).toContain('from chapter 6')
    expect(outlineSourceChangedNote(recovery, 'zh-CN')).toContain('从第 6 章重来')
  })

  it.each([11, 100])('从第 %i 章重来的说明不超过 30 字', from => {
    const recovery = { handle, plotOutline: { range: { from, to: from + 4 } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-changed' } } } as never
    const note = outlineSourceChangedNote(recovery, 'zh-CN')!
    expect(note).toContain(`从第 ${from} 章重来`)
    expect([...note].length).toBeLessThanOrEqual(30)
  })

  it.each(['source-changed', 'source-invalid'] as const)('%s 的大纲恢复卡不列「缺第几章」，只按说明重新生成；能写回的照常列', reason => {
    const outline = (writeState: object) => ({ handle, plotOutline: { range: { from: 1, to: 5 }, cursor: { kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' }, sourceExpected: { synopsis: '' } },
      plotOutlineRecovery: { writeState, inFormalOutline: false }, planningContinuation: { state: reason, remainingRange: { from: 3, to: 5 } } }) as never
    const [blocked] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [outline({ kind: 'blocked', reason })] }, 'zh-CN')
    expect(blocked.kind === 'planning' && blocked.meta).not.toContain('缺第')
    const [ready] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [outline({ kind: 'ready' })] }, 'zh-CN')
    expect(ready.kind === 'planning' && ready.meta).toContain('缺第 3–5 章')
  })

  it('已经接着生成过的大纲恢复卡照常列「缺第几章」（主进程对它也报 source-changed）', () => {
    const recovery = { handle, plotOutline: { range: { from: 1, to: 5 }, cursor: { kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' }, sourceExpected: { synopsis: '' } },
      plotOutlineRecovery: { writeState: { kind: 'blocked', reason: 'source-changed' }, inFormalOutline: false },
      planningContinuation: { state: 'continued', remainingRange: { from: 3, to: 5 } } } as never
    const [entry] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')
    expect(entry.kind === 'planning' && entry.meta).toContain('缺第 3–5 章')
  })

  it('只有一章的大纲恢复稿标题写「第 6 章」，不写成「第 6–6 章」', () => {
    const recovery = { handle, plotOutlineRecovery: {}, plotOutline: { range: { from: 6, to: 6 } } } as never
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'zh-CN')[0].title).toBe('大纲恢复稿 · 第 6 章')
    expect(buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [recovery] }, 'en-US')[0].title).toBe('Outline recovery draft · ch. 6')
  })
})

describe('选区建议', () => {
  it('按意见改的中断条目带上当时的作者意见', () => {
    const editor = (context: Record<string, unknown>) => buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES,
      editors: [{ view: view('选区'), modelId: '模型', sourceStatus: 'current', context: { selectedText: '选中', documentText: '全文', ...context } } as never] }, 'zh-CN')[0]
    expect(editor({ action: 'instruct', instruction: '改成第一人称' })).toMatchObject({ kind: 'editor', instructionNote: '作者意见：改成第一人称' })
    expect(editor({ action: 'refine' })).toMatchObject({ kind: 'editor', instructionNote: undefined })
  })
})

describe('同一范围的几份规划恢复稿（#608）', () => {
  const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 32).getTime()
  const blueprint = (runId: string, from: number, to: number, createdAtMs: number, extra: Record<string, unknown> = {}) => ({
    handle: { ...handle, runId }, blueprintRecovery: { draft: '蓝图草稿' }, planningDraft: { requestedRange: { from, to }, createdAtMs, standing: 'open' },
    planningContinuation: { state: 'ready', remainingRange: { from: to, to } }, ...extra }) as never

  it('卡片写明生成时的章节范围、还缺的章和按作者时区的生成时间', () => {
    const [zh] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [blueprint('甲', 15, 16, at(7, 14))] }, 'zh-CN')
    expect(zh).toMatchObject({ kind: 'planning', title: '蓝图恢复稿 · 第 15–16 章', meta: '缺第 16 章 · 11月7日 14:32 生成' })
    const [en] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [blueprint('甲', 15, 16, at(7, 14))] }, 'en-US')
    expect(en).toMatchObject({ kind: 'planning', title: 'Blueprint recovery draft · ch. 15–16', meta: 'Missing ch. 16 · Generated Nov 7, 14:32' })
  })

  it('同一范围只突出最新一份，更早的按新到旧折叠为「更早的 N 份」；不同范围各占一张卡', () => {
    const entries = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [
      blueprint('最早', 15, 16, at(7, 9)), blueprint('另一段', 13, 14, at(7, 8)), blueprint('最新', 15, 16, at(7, 11)), blueprint('中间', 15, 16, at(7, 10)),
    ] }, 'zh-CN')
    expect(entries.map(entry => entry.key)).toEqual(['最新', '另一段'])
    const [newest, other] = entries
    expect(newest.kind === 'planning' && newest.earlier.map(entry => entry.key)).toEqual(['中间', '最早'])
    expect(newest.kind === 'planning' && newest.labels.earlier).toBe('更早的 2 份')
    expect(other.kind === 'planning' && other.earlier).toEqual([])
    const [en] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [blueprint('甲', 1, 2, at(7, 9)), blueprint('乙', 1, 2, at(7, 10))] }, 'en-US')
    expect(en.kind === 'planning' && en.labels.earlier).toBe('1 earlier draft')
  })

  it('大纲与蓝图即使范围相同也不合在一起', () => {
    const outline = { ...blueprint('大纲', 1, 2, at(7, 9)) as object, blueprintRecovery: undefined, plotOutlineRecovery: {}, plotOutline: { range: { from: 1, to: 2 } } } as never
    const entries = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [outline, blueprint('蓝图', 1, 2, at(7, 10))] }, 'zh-CN')
    expect(entries.map(entry => entry.title)).toEqual(['蓝图恢复稿 · 第 1–2 章', '大纲恢复稿 · 第 1–2 章'])
  })

  it('有生成正在进行时不给放弃', () => {
    const [idle] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [blueprint('甲', 1, 2, at(7, 9))] }, 'zh-CN')
    expect(idle).toMatchObject({ canDismiss: true })
    const [busy] = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, planning: [blueprint('甲', 1, 2, at(7, 9), { planningContinuation: { state: 'in-flight', remainingRange: { from: 2, to: 2 } } })] }, 'zh-CN')
    expect(busy).toMatchObject({ canDismiss: false })
  })
})

describe('批注统一修改的恢复卡', () => {
  const annotations = Array.from({ length: 100 }, (_, index) => ({ id: `${index}`, from: index, to: index + 1, selectedText: '字', instruction: '意'.repeat(2000) }))
  const entry = (locale: 'zh-CN' | 'en-US') => buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, editors: [{ view: view('批注'), modelId: '模型', sourceStatus: 'current',
    context: { action: 'batch-instruct', annotations, selectedText: '全文', documentText: '全文' } } as never] }, locale)[0]!

  it('标题不限于章节，说明只写条数，不把一百条批注全文铺在卡上', () => {
    expect(entry('zh-CN')).toMatchObject({ title: '批注修改建议', instructionNote: '作者批注 100 条' })
    expect(entry('en-US')).toMatchObject({ title: 'Annotation revision', instructionNote: '100 author annotations' })
  })
})

describe('按段修稿的恢复卡摘要与复制（#1351）', () => {
  const SOURCE = ['第一段：林岚站在北塔门前，铜灯发烫。', '第二段：门闩上有裂纹，冷风钻了进来。', '第三段：石阶湿滑。'].join('\n\n')
  const PATCHED_P2 = '第二段：门闩裂纹已被石蜡封牢，冷风不再钻进来。'
  const ASSEMBLED = ['第一段：林岚站在北塔门前，铜灯发烫。', PATCHED_P2, '第三段：石阶湿滑。'].join('\n\n')
  const SNAPSHOT = {
    kind: 'human-confirmed-review',
    schemaVersion: 2,
    sourceReviewId: 1,
    sourceDraft: { id: 1, chapterNumber: 3, version: 1, status: 'draft', content: SOURCE },
    summary: '',
    authorGuidance: '',
    items: [
      { category: '连续性', severity: 'error', description: '修补门闩裂纹', decision: 'apply', origin: 'ai' },
      { category: '道具', severity: 'warning', description: '铜灯不应发烫', decision: 'apply', origin: 'ai' },
    ],
  }
  const patchContext = {
    version: 2,
    operation: 'refine-from-review',
    source: { id: 1, chapterNumber: 3, version: 1, status: 'draft', content: SOURCE },
    wordsPerChapter: 100,
    uiLocale: 'zh-CN',
    confirmation: { reviewSourceId: 2, content: '', originalReviewContentHash: '', snapshot: SNAPSHOT },
  }

  it('可解析的按段补丁：展示可读摘要，复制拿到装配后的完整正文', () => {
    const raw = JSON.stringify({
      edits: [{ p: 2, op: 'replace', text: PATCHED_P2, for: [1] }],
      skipped: [{ id: 2, reason: '前章设定铜灯本来温热。' }],
    })
    const entry = review({
      outputContract: 'structured-data',
      canResume: true,
      latestArtifact: { artifactId: 'patch-1', text: raw },
      latestArtifactFinishReason: 'stop',
      attemptedPurposes: ['refine-from-review'],
      context: patchContext,
    }, { operation: 'refine-from-review', output: { artifacts: [{ artifactId: 'patch-1', text: raw }] } })
    expect(entry.artifacts[0]?.display).toContain('已修改 1 处，未改 1 条意见')
    expect(entry.artifacts[0]?.display).toContain('前章设定铜灯本来温热。')
    expect(entry.artifacts[0]?.text).toBe(ASSEMBLED)
    expect(entry.canAct).toBe(true)
  })

  it('全跳过未确认时在恢复卡列出全部不改理由，且不可点恢复', () => {
    const raw = JSON.stringify({
      edits: [],
      skipped: [
        { id: 1, reason: '门闩裂纹是后章伏笔。' },
        { id: 2, reason: '前章设定铜灯本来温热。' },
      ],
    })
    const entry = review({
      outputContract: 'structured-data',
      canResume: false,
      allSkipped: true,
      latestArtifact: { artifactId: 'patch-noop', text: raw },
      latestArtifactFinishReason: 'stop',
      attemptedPurposes: ['refine-from-review'],
      context: patchContext,
    }, { operation: 'refine-from-review', output: { artifacts: [{ artifactId: 'patch-noop', text: raw }] } })
    expect(entry.canAct).toBe(false)
    expect(entry.notes[0]).toContain('核对后未修改正文')
    expect(entry.artifacts[0]?.display).toContain('门闩裂纹是后章伏笔。')
    expect(entry.artifacts[0]?.display).toContain('前章设定铜灯本来温热。')
  })

  it('损坏的按段补丁：提示无法整理摘要，复制保留原始输出', () => {
    const broken = '{"edits":[{"p":2'
    const entry = review({
      outputContract: 'structured-data',
      canResume: false,
      attemptedPurposes: ['refine-from-review', 'refine-from-review-rebuild', 'refine-from-review-rebuild'],
      context: patchContext,
    }, { operation: 'refine-from-review', output: { artifacts: [{ artifactId: 'patch-bad', text: broken }] } })
    expect(entry.artifacts[0]?.display).toContain('按段修稿的结构化结果')
    expect(entry.artifacts[0]?.text).toBe(broken)
    expect(entry.canAct).toBe(false)
  })
})
