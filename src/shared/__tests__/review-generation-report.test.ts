import { describe, expect, it } from 'vitest'
import { freezeChapterGoals, parseChapterGoalReview, withChapterAvoidGoals } from '../chapter-goal-review'
import type { ConsistencyFinding } from '../consistency-preflight'
import { buildReviewGenerationReport, parseReviewGenerationResult, findPreviousChapterItems, readReviewReportRule } from '../review-generation-report'
import { createHumanConfirmedReviewSnapshot, renderHumanConfirmedReviewBrief } from '../human-confirmed-review'

const passingItem = { category: '剧情连贯性', severity: 'pass', description: '未发现矛盾。' }
const passing = { summary: '原始总结。', items: [passingItem] }
const source = '她合上已经装订好的相册。两人约定周三再搬设备。'
const goals = freezeChapterGoals(3, '完成相册；约定周三搬设备')
const answers = [
  { id: goals.items[0]!.id, status: 'completed', description: '装订已完成。', evidence: [{ quote: '已经装订好的相册' }] },
  { id: goals.items[1]!.id, status: 'completed', description: '约定已达成。', evidence: [{ quote: '两人约定周三再搬设备。' }] },
]

function build(overrides: Partial<Parameters<typeof buildReviewGenerationReport>[0]> = {}) {
  return buildReviewGenerationReport({
    content: JSON.stringify({ ...passing, goalReviews: answers }),
    sourceContent: source,
    frozenGoals: goals,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN',
    preflightFindings: [],
    ...overrides,
  })
}

describe('parseReviewGenerationResult', () => {
  it('accepts one strict JSON object or the original JSON fence and preserves category bytes and nonempty pass quotes', () => {
    const content = JSON.stringify({ ...passing, items: [{ ...passingItem, category: '  原始类别  ', quote: '  原文。  ' }] })
    const expected = { ...passing, items: [{ ...passingItem, category: '  原始类别  ', quote: '原文。' }] }
    expect(parseReviewGenerationResult(content)).toEqual(expected)
    expect(parseReviewGenerationResult(` \n\`\`\`JSON\t\r\n${content}\r\n\`\`\` \n`)).toEqual(expected)
    expect(parseReviewGenerationResult(JSON.stringify({ ...passing, items: Array.from({ length: 10 }, () => passingItem) })).items).toHaveLength(10)
  })

  it.each(['', ' \t\r\n '])('omits an empty pass quote just like an absent quote: %j', quote => {
    expect(parseReviewGenerationResult(JSON.stringify({ ...passing, items: [{ ...passingItem, quote }] })))
      .toEqual(parseReviewGenerationResult(JSON.stringify(passing)))
  })

  it('preserves complete Unicode fields while retaining explicit legacy replay', () => {
    const content = JSON.stringify({
      summary: ` ${'🌙'.repeat(121)} `,
      items: [{ category: '人物', severity: 'warning', description: ` ${'言'.repeat(201)} `, quote: ` ${'𠮷'.repeat(161)} ` }],
    })
    const result = parseReviewGenerationResult(content)
    expect(result.summary).toBe('🌙'.repeat(121))
    expect(result.items[0]?.description).toBe('言'.repeat(201))
    expect(result.items[0]?.quote).toBe('𠮷'.repeat(161))
    const legacy = parseReviewGenerationResult(content, 1)
    expect(legacy.summary).toBe('🌙'.repeat(120))
    expect(legacy.items[0]?.description).toBe('言'.repeat(200))
    expect(legacy.items[0]?.quote).toBe('𠮷'.repeat(160))
  })

  it('retains a long qualification and the complete uniquely locatable quote', () => {
    const prefix = '他说，' + '这是一段重复出现的回忆，'.repeat(18)
    const quote = prefix + '最后一次发生在清晨。'
    const sourceContent = quote + '\n' + prefix + '最后一次发生在傍晚。'
    const description = '需要结合当前段落与前文的关系核对，'.repeat(15) + '但这只是人物的错误猜测，客观叙述并无矛盾，不应修改。'
    const summary = '核对人物陈述与客观事实。'.repeat(12) + '保留末尾限定。'
    const frozenGoals = freezeChapterGoals(1, '确认时间')
    const result = build({ content: JSON.stringify({ summary, items: [{ category: '时间', severity: 'warning', description, quote }],
      goalReviews: [{ id: frozenGoals.items[0]!.id, status: 'completed', description: '时间已确认。', evidence: [{ quote }] }] }),
      sourceContent, frozenGoals })
    expect(result.summary).toBe(summary)
    expect(result.items[0]?.description).toBe(description)
    expect(result.items[0]?.quote).toBe(quote)
    expect(sourceContent.split(result.items[0]!.quote as string)).toHaveLength(2)
    expect(sourceContent.split(quote.slice(0, 160))).toHaveLength(3)
  })

  it.each([
    ['array root', []],
    ['null root', null],
    ['missing summary', { items: [passingItem] }],
    ['empty summary', { ...passing, summary: ' \n ' }],
    ['non-array items', { ...passing, items: {} }],
    ['no items', { ...passing, items: [] }],
    ['too many items', { ...passing, items: Array.from({ length: 11 }, () => passingItem) }],
    ['null item', { ...passing, items: [null] }],
    ['array item', { ...passing, items: [[]] }],
    ['unknown severity', { ...passing, items: [{ ...passingItem, severity: 'unknown' }] }],
    ['blank category', { ...passing, items: [{ ...passingItem, category: ' ' }] }],
    ['non-string description', { ...passing, items: [{ ...passingItem, description: 1 }] }],
    ['blank description', { ...passing, items: [{ ...passingItem, description: '\n' }] }],
    ['non-string quote', { ...passing, items: [{ ...passingItem, quote: null }] }],
    ['extra root key', { ...passing, approved: true }],
    ['model normalized goal contract', { ...passing, goalReview: {} }],
    ['model stable fact key', { ...passing, items: [{ ...passingItem, stableFactKey: 'forged' }] }],
    ['model source chapter', { ...passing, items: [{ ...passingItem, sourceChapter: 1 }] }],
  ])('rejects %s before normalization', (_label, value) => {
    expect(() => parseReviewGenerationResult(JSON.stringify(value))).toThrow('invalid review contract')
    if (value && !Array.isArray(value)) {
      expect(() => parseReviewGenerationResult(`审查结果：\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n以上。`))
        .toThrow('invalid review contract')
    }
  })

  it.each(['error', 'warning'])('requires a nonempty quote for %s', severity => {
    for (const quote of [undefined, '', ' \t\n ']) {
      expect(() => parseReviewGenerationResult(JSON.stringify({ ...passing, items: [{ ...passingItem, severity, quote }] })))
        .toThrow('invalid review contract')
    }
    const item = { ...passingItem, severity, quote: '原文。' }
    expect(parseReviewGenerationResult(JSON.stringify({ ...passing, items: [item] })).items).toEqual([item])
  })

  it.each([
    `explanation ${JSON.stringify(passing)}`,
    `\`\`\`\n${JSON.stringify(passing)}\n\`\`\``,
    `<think>private</think>${JSON.stringify(passing)}`,
    `审查结果：\n\`\`\`json\n${JSON.stringify(passing)}\n\`\`\`\n以上。`,
  ])('accepts a unique complete visible report without regenerating its wrapper: %s', content => {
    expect(parseReviewGenerationResult(content)).toEqual(passing)
  })

  it('keeps quoted brackets, escaped quotes and backslashes inside the complete report', () => {
    const report = { summary: '检查结束。', items: [{ category: '表达', severity: 'warning',
      description: '原句含有 }、[ 和 "引号"，保留 \\ 标记。', quote: '他说："{先关门}"。' }] }
    expect(parseReviewGenerationResult(`说明\n${JSON.stringify(report)}\n结束`)).toEqual(report)
  })

  it.each([
    '{"summary":"broken",',
    `${JSON.stringify(passing)} ${JSON.stringify({ ...passing, summary: '另一个结论。' })}`,
    `${JSON.stringify(passing)} ${JSON.stringify(passing)}`,
    `{"metadata":true}\n${JSON.stringify(passing)}`,
    `${JSON.stringify(passing)}\n{"summary":"尚未结束`,
    `<think>${JSON.stringify(passing)}</think>没有最终报告`,
    `<think>${JSON.stringify(passing)}`,
  ])('rejects ambiguity, truncation and hidden-only reports: %s', content => {
    expect(() => parseReviewGenerationResult(content)).toThrow()
  })

  it('excludes a complete hidden candidate before selecting the visible report', () => {
    expect(parseReviewGenerationResult(`<think>${JSON.stringify({ ...passing, summary: '隐藏候选。' })}</think>结果如下\n${JSON.stringify(passing)}`))
      .toEqual(passing)
  })

  it.each([
    `说明\n[${JSON.stringify(passing)}]\n结束`,
    `说明\n[${JSON.stringify(passing)}`,
    `说明\n[[${JSON.stringify(passing)}]\n结束`,
    `说明\n\`\`\`json\n[${JSON.stringify(passing)}]\n\`\`\`\n结束`,
  ])('rejects complete or truncated array roots without selecting their inner report: %s', content => {
    expect(() => parseReviewGenerationResult(content)).toThrow()
  })
  it('ignores a complete explanatory array without selecting any nested report', () => {
    const hiddenByArray = { ...passing, summary: '数组内候选不能成为报告。' }
    expect(parseReviewGenerationResult(`说明 []\n[${JSON.stringify(hiddenByArray)}]\n报告\n${JSON.stringify(passing)}`)).toEqual(passing)
  })
})

describe('buildReviewGenerationReport', () => {
  it('keeps frozen goal wording and per-goal source evidence, then removes raw model goalReviews', () => {
    const result = build()
    const normalized = parseChapterGoalReview(result.goalReview)!
    expect(result.summary).toBe(passing.summary)
    expect(result).not.toHaveProperty('goalReviews')
    expect(result.items[0]).toEqual(passingItem)
    expect(normalized.items.map(item => item.text)).toEqual(goals.items.map(item => item.text))
    expect(normalized.items.map(item => item.status)).toEqual(['completed', 'completed'])
    for (const item of normalized.items) for (const evidence of item.evidence) {
      expect(source.slice(evidence.start, evidence.end)).toBe(evidence.quote)
    }
    expect(result.items.slice(1).map(item => item.goalId)).toEqual(goals.items.map(item => item.id))
  })

  it.each([
    ['missing goal', [answers[0]]],
    ['duplicate goal', [answers[0], answers[0], answers[1]]],
    ['rewritten goal', [{ ...answers[0], text: '改成准备相册' }, answers[1]]],
    ['foreign goal', [{ ...answers[0], id: 'foreign' }, answers[1]]],
    ['invalid evidence', [{ ...answers[0], evidence: [{ quote: '模型编造的原文' }] }, answers[1]]],
    ['absent evidence', [{ ...answers[0], evidence: [] }, answers[1]]],
    ['invalid completion label', [{ ...answers[0], status: 'pass' }, answers[1]]],
    ['missing model goals', undefined],
  ])('keeps %s unknown rather than declaring an overall pass', (_label, goalReviews) => {
    const result = build({ content: JSON.stringify({ ...passing, goalReviews }) })
    expect(result.summary).toBe('审稿包含待核实项目，不能视为全部通过。')
    expect(result.items.some(item => item.severity === 'unknown')).toBe(true)
    expect(parseChapterGoalReview(result.goalReview)?.items.map(item => item.text)).toEqual(goals.items.map(item => item.text))
  })

  it('checks quotes only against the supplied source, including UTF-16 positions', () => {
    const frozenGoals = freezeChapterGoals(1, '锁上门')
    const sourceContent = '🌙她锁上门。'
    const content = JSON.stringify({ ...passing, goalReviews: [{ id: frozenGoals.items[0]!.id, status: 'completed', description: '已经锁门。', evidence: [{ quote: '她锁上门。' }] }] })
    const valid = build({ content, frozenGoals, sourceContent })
    expect(parseChapterGoalReview(valid.goalReview)?.items[0]?.evidence).toEqual([{ quote: '她锁上门。', start: 2, end: 7 }])
    const changed = build({ content, frozenGoals, sourceContent: '她没有锁门。' })
    expect(parseChapterGoalReview(changed.goalReview)?.items[0]?.status).toBe('unknown')
    expect(changed.summary).toContain('不能视为全部通过')
  })

  it.each(['zh-CN', 'en-US'] as const)('keeps unknown above unmet in the %s summary and separates UI from writing language', uiLocale => {
    const goalReviews = [
      { ...answers[0], status: 'unmet', evidence: [{ quote: '明天再装订' }] },
      { ...answers[1], status: 'unknown', evidence: [] },
    ]
    const result = build({ content: JSON.stringify({ ...passing, goalReviews }), sourceContent: '明天再装订。', uiLocale, writingLanguage: 'zh-CN' })
    expect(parseChapterGoalReview(result.goalReview)?.items.map(item => item.status)).toEqual(['unmet', 'unknown'])
    expect(result.summary).toBe(uiLocale === 'en-US'
      ? 'The review contains unresolved items and is not an overall pass.'
      : '审稿包含待核实项目，不能视为全部通过。')
    expect(result.items[1]?.severity).toBe('error')
    expect(result.items[2]?.severity).toBe('unknown')
  })

  it.each(['zh-CN', 'en-US'] as const)('uses the historical %s unmet summary when all goals have verified outcomes', uiLocale => {
    const result = build({
      content: JSON.stringify({ ...passing, goalReviews: [{ ...answers[0], status: 'unmet', evidence: [{ quote: '明天再装订' }] }, answers[1]] }),
      sourceContent: `明天再装订。${source}`,
      uiLocale,
    })
    expect(result.summary).toBe(uiLocale === 'en-US'
      ? 'Some chapter goals are unmet; check their evidence.'
      : '本章存在尚未完成的目标，请核对逐项证据。')
    expect(result.items.some(item => item.severity === 'unknown')).toBe(false)
  })

  it.each([null, undefined])('does not promote absent or unavailable frozen goals to pass: %s', sourceGoals => {
    const result = build({ frozenGoals: freezeChapterGoals(3, sourceGoals) })
    expect(result.items.some(item => item.severity === 'unknown')).toBe(true)
    expect(result.summary).toContain('不能视为全部通过')
  })

  it.each(['zh-CN', 'en-US'] as const)('appends only frozen preflight findings in %s without mutating input or losing model/goal items', uiLocale => {
    const finding: ConsistencyFinding = Object.freeze({
      stableFactKey: 'fact:frozen', severity: 'warning', sourceChapter: 2, evidence: '韩峥已死。',
      issue: Object.freeze({ zhCN: '蓝图与既成事实冲突。', enUS: 'The blueprint conflicts with established facts.' }),
      suggestion: Object.freeze({ zhCN: '核对原文。', enUS: 'Check the source.' }),
    })
    const preflightFindings = Object.freeze([finding])
    const before = JSON.stringify({ goals, preflightFindings })
    const result = build({ preflightFindings, uiLocale })
    expect(result.items).toHaveLength(4)
    expect(result.items[0]).toEqual(passingItem)
    expect(result.items.at(-1)).toEqual({
      category: uiLocale === 'en-US' ? 'Deterministic continuity preflight' : '确定性一致性预检',
      severity: 'warning', description: uiLocale === 'en-US' ? finding.issue.enUS : finding.issue.zhCN,
      quote: finding.evidence, stableFactKey: finding.stableFactKey, sourceChapter: finding.sourceChapter,
    })
    expect(result.summary).toBe(passing.summary)
    expect(JSON.stringify({ goals, preflightFindings })).toBe(before)
  })

  it('retains the strict model shape gate before adding trusted goal and preflight metadata', () => {
    expect(() => build({ content: JSON.stringify({ ...passing, items: [{ ...passingItem, goalId: goals.items[0]!.id }] }) })).toThrow('invalid review contract')
  })
})

describe('「本章不要写」写进了正文', () => {
  it('第 1、2 版报告里对不上的引文仍整项待核实，第 3 版按新规则', () => {
    const content = JSON.stringify({ ...passing, goalReviews: [
      { ...answers[0], evidence: [{ quote: '已经 装订好的相册' }, { quote: '正文没有的话' }] }, answers[1]] })
    for (const reportVersion of [1, 2] as const) {
      const report = build({ content, reportVersion })
      expect(report.summary).toBe('审稿包含待核实项目，不能视为全部通过。')
      expect(report.goalReview).toMatchObject({ coverage: 'unknown', items: [{ status: 'unknown', evidence: [] }, { status: 'completed' }] })
    }
    const report = build({ content })
    expect(report).toEqual(build({ content, reportVersion: 3 }))
    expect(report.summary).toBe('原始总结。')
    expect(report.items.every(item => item.severity === 'pass')).toBe(true)
  })

  describe('引自上一章的意见', () => {
    const previous = '钟停了。\n\n“你怕不怕？”她问。他没有回答。'
    const item = (quote: string, severity = 'error') => ({ category: '时间', severity, description: '前后矛盾。', quote })
    const indexes = (items: unknown[], previousChapters = [previous]) => findPreviousChapterItems(JSON.stringify({ summary: '总结。', items }), source, previousChapters)

    it('引文只在上一章才算；本章有、两章都没有、或只要一行在本章，都照常', () => {
      expect(indexes([
        item('他没有回答。'), item('"你怕不怕？"她问。'), item('钟停了。\n他没有回答。', 'warning'),
        item('她合上已经装订好的相册。'), item('两章都没有的话。'), item('他没有回答。\n两人约定周三再搬设备。'),
        item('他没有回答。\n两章都没有的话。'), item('他没有回答。', 'pass'),
      ])).toEqual([0, 1, 2])
      expect(indexes([item('他没有回答。')], [])).toEqual([])
      expect(indexes([item('“她合上已经装订好的相册。\n两人约定周三再搬设备。”')],
        ['他记下“她合上已经装订好的相册。后来两人约定周三再搬设备。”'])).toEqual([])
      expect(findPreviousChapterItems(JSON.stringify({ summary: '总结。', items: [item('他没有回答。')] }), `${source}他没有回答。`, [previous])).toEqual([])
    })

    it('收进报告时不算问题，原文和说明都留着，并记下来自哪一章', () => {
      const items = [item('她合上已经装订好的相册。', 'warning'), item('他没有回答。')]
      const content = JSON.stringify({ summary: '有两处问题。', items, goalReviews: answers })
      const report = build({ content, previousChapterItems: [1] })
      expect(report.items.slice(0, 2)).toEqual([items[0], { ...items[1], severity: 'pass', sourceChapter: 2 }])
      expect(report.summary).toBe('有两处问题。')
      const only = build({ content: JSON.stringify({ summary: '有一处矛盾。', items: [items[1]], goalReviews: answers }), previousChapterItems: [0] })
      expect(only.summary).toBe('没有要改的问题。引自上一章的意见已折叠。')
    })

    it('收据里的规则：修稿不带版本，复验不带折叠序号', () => {
      const folded = { kind: 'review', reportVersion: 3, previousChapterItems: [0] }
      expect(readReviewReportRule(folded, false)).toEqual({ reportVersion: 3, previousChapterItems: [0] })
      expect(readReviewReportRule({ kind: 'review', reportVersion: 3 }, true)).toEqual({ reportVersion: 3 })
      expect(readReviewReportRule({ kind: 'revision' }, false)).toEqual({})
      for (const [stored, recheck] of [[folded, true], [{ kind: 'revision', reportVersion: 3 }, false],
        [{ ...folded, reportVersion: 2 }, false], [{ ...folded, previousChapterItems: [1, 1] }, false]] as const) {
        expect(readReviewReportRule(stored, recheck)).toBeNull()
      }
    })

    it.each([
      ['zh-CN', '有一致性提醒要核对。引自上一章的意见已折叠。'],
      ['en-US', 'Check the consistency warnings. Notes quoting the previous chapter are folded.'],
    ] as const)('只剩一致性提醒时，%s 总评不说没有问题，也不照抄在说已折叠意见的原话', (uiLocale, summary) => {
      const finding: ConsistencyFinding = { stableFactKey: 'death:1:han', severity: 'warning', sourceChapter: 1, evidence: '韩峥已死。',
        issue: { zhCN: '韩峥第 1 章已死，这一章仍安排其出场。', enUS: 'Han died in chapter 1 but is still cast in this chapter.' },
        suggestion: { zhCN: '从出场人物里去掉韩峥。', enUS: 'Remove Han.' } }
      const report = build({ uiLocale, preflightFindings: [finding], previousChapterItems: [0],
        content: JSON.stringify({ summary: '有一处矛盾。', items: [item('他没有回答。')], goalReviews: answers }) })
      expect(report.items.map(entry => entry.severity)).toEqual(['pass', 'pass', 'pass', 'warning'])
      expect(report.summary).toBe(summary)
    })
  })

  it('作者把这一项纳入修稿时，修稿提示词写明写了不该写的内容并附上原文', () => {
    const prose = '苏晚摘下面纱，林舟这才认出她是失踪多年的公主。渡口风大。'
    const frozenGoals = withChapterAvoidGoals(freezeChapterGoals(5, ''), '不要揭示苏晚的真实身份', 'zh-CN')
    const report = build({ sourceContent: prose, frozenGoals, content: JSON.stringify({ ...passing, goalReviews: [
      { id: 'ch5:avoid:1', status: 'unmet', description: '正文揭示了苏晚是公主。', evidence: [{ quote: '林舟这才认出她是失踪多年的公主' }] },
    ] }) })
    const avoid = report.items.find(item => item.goalId === 'ch5:avoid:1')!
    expect(avoid).toMatchObject({ severity: 'error', quote: '林舟这才认出她是失踪多年的公主' })

    const snapshot = createHumanConfirmedReviewSnapshot({
      sourceReviewId: 7, sourceDraft: { id: 3, chapterNumber: 5, version: 1, status: 'reviewed', content: prose },
      summary: String(report.summary), authorGuidance: '', goalReview: parseChapterGoalReview(report.goalReview) ?? undefined,
      items: [{ category: String(avoid.category), severity: 'error', description: String(avoid.description), quote: String(avoid.quote),
        goalId: 'ch5:avoid:1', decision: 'apply', origin: 'ai' }],
    })
    const brief = renderHumanConfirmedReviewBrief(snapshot!, 'zh-CN')
    expect(brief).toContain('[本章不要写 / error] [AI 意见] 写了不该写的：不要揭示苏晚的真实身份')
    expect(brief).toContain('相关原文：林舟这才认出她是失踪多年的公主')
  })
})
