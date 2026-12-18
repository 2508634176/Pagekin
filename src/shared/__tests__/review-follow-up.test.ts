import { describe, expect, it } from 'vitest'
import { unjudgedChapterGoal, type ChapterGoalReview, type ChapterGoalReviewItem, type FrozenChapterGoals } from '../chapter-goal-review'
import type { HumanConfirmedReviewItem } from '../human-confirmed-review'
import { buildFollowUpReport, followUpPrompt, isFollowUpItem, isReviewFollowUp, parseFollowUpResult, planReviewFollowUp, type ReviewFollowUp } from '../review-follow-up'

const BEFORE = ['他拿着三个罐头进了门。', '守塔人说：“钥匙在你父亲那里。”', '林岚把船票撕掉了。', '雨一直没停。'].join('\n\n')
const AFTER = ['他拿着两个罐头进了门。', '守塔人说：“钥匙在你父亲那里。”', '林岚把船票收进口袋，决定留下。', '雨一直没停。'].join('\n\n')
const at = (text: string, quote: string) => ({ quote, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length })
const goal = (id: string, status: ChapterGoalReviewItem['status'], quote?: string, extra: Partial<ChapterGoalReviewItem> = {}): ChapterGoalReviewItem =>
  ({ id, text: `目标${id}`, status, description: '上次的依据', evidence: quote ? [at(BEFORE, quote)] : [], ...extra })
const frozen = (items: readonly { id: string; text: string }[], coverage: FrozenChapterGoals['coverage'] = 'complete'): FrozenChapterGoals =>
  ({ chapterNumber: 3, coverage, items: items.map(({ id, text }) => ({ id, text })) })
const note = (patch: Partial<HumanConfirmedReviewItem> = {}): HumanConfirmedReviewItem =>
  ({ category: '数量', severity: 'error', description: '罐头数目前后不一。', quote: '他拿着三个罐头进了门。', decision: 'apply', origin: 'ai', findingId: 'finding:1', ...patch })
const plan = (confirmed: HumanConfirmedReviewItem[], goals: ChapterGoalReviewItem[] = [goal('ch3:keyEvents:1', 'completed', '钥匙在你父亲那里')], after = AFTER, frozenGoals = frozen(goals)) =>
  planReviewFollowUp({ cycleId: 'cycle:1', confirmed, previousGoals: goals, frozenGoals, writingLanguage: 'zh-CN', before: BEFORE, after })
const build = (followUp: ReviewFollowUp, answer: string | object, sourceContent = AFTER, frozenGoals = frozen(followUp.goals)) => buildFollowUpReport({
  content: typeof answer === 'string' ? answer : JSON.stringify({ checks: checksFor(followUp), ...answer }), sourceContent, frozenGoals, writingLanguage: 'zh-CN', uiLocale: 'zh-CN', preflightFindings: [], followUp })
const checksFor = (followUp: ReviewFollowUp) => followUp.changes.map((_, index) => ({ change: index + 1, facts: '罐头改成两个', against: '', ok: true }))
const answer = (patch: Record<string, unknown>) => ({ id: 1, status: 'fixed', quote: '', removed: false, description: '依据', ...patch })

describe('复查：逐条判定', () => {
  const removedAfter = AFTER.replace('他拿着两个罐头进了门。\n\n', '')
  it.each([
    ['改好，引文在现稿里', [answer({ quote: '他拿着两个罐头进了门。' })], AFTER, { verdict: 'fixed', severity: 'pass', quote: '他拿着两个罐头进了门。' }],
    ['改好，引文只差引号样式，存正文原文', [answer({ quote: '守塔人说："钥匙在你父亲那里。"' })], AFTER, { verdict: 'fixed', severity: 'pass', quote: '守塔人说：“钥匙在你父亲那里。”' }],
    ['说改好，引文对不上', [answer({ quote: '他只拿了两个罐头。' })], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['说改好，什么都没引', [answer({})], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['删掉解决，原句确实没了', [answer({ removed: true })], removedAfter, { verdict: 'fixed', severity: 'pass' }],
    ['说删了，原句还在', [answer({ removed: true })], BEFORE.replace('雨一直没停。', '雨停了。'), { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['没改好，引文对得上', [answer({ status: 'open', quote: '他拿着两个罐头进了门。' })], AFTER, { verdict: 'open', severity: 'error', quote: '他拿着两个罐头进了门。' }],
    ['没改好，引文对不上照样算', [answer({ status: 'open', quote: '没有这句' })], AFTER, { verdict: 'open', severity: 'error', quote: '他拿着三个罐头进了门。' }],
    ['模型说不准', [answer({ status: 'unsure' })], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['认不出的状态', [answer({ status: 'done', quote: '他拿着两个罐头进了门。' })], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['漏答', [], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
    ['同一条答了两次', [answer({ quote: '他拿着两个罐头进了门。' }), answer({ status: 'open' })], AFTER, { verdict: 'unsure', severity: 'unknown', quote: '他拿着三个罐头进了门。' }],
  ])('%s', (_name, previous, after, expected) => {
    const followUp = plan([note()], undefined, after)!
    expect(build(followUp, { previous, items: [] }, after).items[0]).toEqual({ category: '数量', description: '罐头数目前后不一。',
      follows: { item: 0, severity: 'error' }, ...expected })
  })

  it.each(['not_configured', 'unknown'] as const)('没有意见、目标和新问题时（目标%s），报告仍有一条可存的条目', coverage => {
    expect(build(plan([], [])!, { previous: [], items: [] }, AFTER, frozen([], coverage)).items).toHaveLength(1)
  })

  it('作者自己写的意见没有原引文：说删了也不算改好', () => {
    const followUp = plan([note({ origin: 'author', findingId: undefined, quote: undefined, severity: 'warning' })])!
    expect(build(followUp, { previous: [answer({ removed: true })], items: [] }).items[0]).toMatchObject({ verdict: 'unsure', severity: 'unknown' })
  })

  it.each(['不是 JSON', '{"previous":[],"checks":[{"change":1},{"change":2}]}', '{"items":[],"checks":[{"change":1},{"change":2}]}', '[]',
    '{"previous":[],"items":[]}', '{"previous":[],"items":[],"checks":[]}', '{"previous":[],"items":[],"checks":"都看过了"}'])('整份回包不合格时抛错，不产出报告：%s', content => {
    expect(() => build(plan([note()])!, content)).toThrow()
  })

  it('没有要核对的意见时，回包可以不带 previous', () => {
    expect(parseFollowUpResult('{"items":[],"checks":[{"change":2},{"change":1}]}', plan([])!)).toMatchObject({ items: [] })
  })
})

describe('复查：本章不要写的内容', () => {
  const avoid = goal('ch3:avoid:1', 'completed'), followUp = plan([], [avoid])!
  const judged = (patch: Record<string, unknown>) => build(followUp, { previous: [answer(patch)], items: [] })

  it('上次没写，正文改过就要重新核对；提示词说明怎么答，不说原句有变动', () => {
    expect(followUp.asked).toMatchObject([{ kind: 'goal-evidence-changed', goalId: 'ch3:avoid:1', severity: 'error' }])
    for (const [language, told] of [['zh-CN', '仍没有写判 fixed'], ['en-US', 'fixed if it is still absent']] as const) {
      const prompt = followUpPrompt(followUp, frozen([avoid]), language)
      expect(prompt).toContain(told)
      expect(prompt).not.toMatch(/原来依据的原句有变动|relied on changed/)
    }
  })

  it('改稿把它写了进来：记成没做到，引出那一句', () => {
    const report = judged({ status: 'open', quote: '林岚把船票收进口袋，决定留下。', description: '写了她决定留下。' })
    expect(report.goalReview).toMatchObject({ items: [{ status: 'unmet', evidence: [at(AFTER, '林岚把船票收进口袋，决定留下。')] }] })
    expect(report.items).toMatchObject([{ goalId: 'ch3:avoid:1', severity: 'error', quote: '林岚把船票收进口袋，决定留下。' }])
  })

  it('仍没有写：没有句子可引也算做到；漏答或说不准不沿用上次的结果', () => {
    expect(judged({}).goalReview).toMatchObject({ items: [{ status: 'completed', evidence: [] }] })
    expect(judged({ status: 'unsure' }).goalReview).toMatchObject({ items: [{ status: 'unknown' }] })
    expect(build(followUp, { previous: [], items: [] }).goalReview).toMatchObject({ coverage: 'unknown', items: [{ status: 'unknown' }] })
  })
})

describe('复查：改动处的新问题', () => {
  const problem = (patch: Record<string, unknown> = {}) =>
    ({ change: 1, category: '数量', quote: '他拿着两个罐头进了门。', description: '和后文对不上。', severity: 'error', ...patch })
  const problems = (items: unknown[]) => build(plan([])!, { previous: [], items }).items.filter(item => item.change !== undefined)

  it('只收指向真实改动、引文对得上、写明问题的', () => {
    expect(problems([problem(), problem({ change: 2, severity: 'warning', quote: '雨一直没停。' })])).toEqual([
      { category: '数量', severity: 'error', description: '和后文对不上。', quote: '他拿着两个罐头进了门。', change: 1 },
      { category: '数量', severity: 'warning', description: '和后文对不上。', quote: '雨一直没停。', change: 2 }])
    expect(problems([problem({ change: 0 }), problem({ change: 3 }), problem({ change: '1' }), problem({ change: undefined }), problem({ quote: '他拿着三个罐头进了门。' }),
      problem({ quote: '' }), problem({ severity: 'pass' }), problem({ description: ' ' }), problem({ category: '' }), null])).toEqual([])
  })

  it('最多留 10 条', () => {
    expect(problems(Array.from({ length: 14 }, (_, index) => problem({ description: `第 ${index + 1} 条` })))).toHaveLength(10)
  })
})

describe('复查：范围从哪里来', () => {
  it('没有改动就没有复查', () => expect(plan([note()], undefined, BEFORE)).toBeNull())

  it('改动段取旧稿和现稿的差别', () => {
    expect(plan([])!.changes).toEqual([
      { before: '他拿着三个罐头进了门。', after: '他拿着两个罐头进了门。' },
      { before: '林岚把船票撕掉了。', after: '林岚把船票收进口袋，决定留下。' }])
  })

  it('勾选的去核对，没勾选的带过去；预检、通过、作者说不改、程序补的条目都不进', () => {
    const followUp = plan([note(), note({ decision: 'ignore', severity: 'warning', description: '节奏偏慢。', quote: '雨一直没停。' }),
      note({ stableFactKey: 'fact:1', sourceChapter: 1 }), note({ severity: 'pass', decision: 'ignore' }), note({ decision: 'waive' }),
      note({ category: '本章目标', severity: 'unknown', description: '本章目标来源或逐项核对不完整，请人工核实。', quote: undefined })])!
    expect(followUp.asked).toEqual([{ item: 0, kind: 'applied', findingId: 'finding:1', category: '数量', severity: 'error', description: '罐头数目前后不一。', quote: '他拿着三个罐头进了门。' }])
    expect(followUp.skipped).toEqual([{ item: 1, category: '数量', severity: 'warning', description: '节奏偏慢。', quote: '雨一直没停。' }])
    const report = build(followUp, { previous: [answer({ quote: '他拿着两个罐头进了门。' })], items: [] })
    expect(report.items[1]).toEqual({ category: '数量', severity: 'warning', description: '节奏偏慢。', quote: '雨一直没停。', follows: { item: 1, severity: 'warning' }, verdict: 'skipped' })
    expect(report.summary).toBe('上次勾选 1 条：已改好 1，没改好 0，说不准 0。改动处新问题 0 条。')
  })
})

describe('复查：本章目标', () => {
  const unmet = goal('ch3:keyEvents:2', 'unmet', '林岚把船票撕掉了')
  const projected = (item: ChapterGoalReviewItem, patch: Partial<HumanConfirmedReviewItem> = {}) => note({ category: '本章目标', severity: 'error', description: `${item.text}\n${item.description}`,
    quote: item.evidence[0]?.quote, goalId: item.id, findingId: 'finding:g', ...patch })
  const ask = (item: ChapterGoalReviewItem, reply: Record<string, unknown>, patch: Partial<HumanConfirmedReviewItem> = {}) => {
    const followUp = plan([projected(item, patch)], [item])!
    const report = build(followUp, { previous: [answer(reply)], items: [] })
    return { followUp, goal: (report.goalReview as { items: ChapterGoalReviewItem[] }).items[0]!, item: report.items.find(candidate => candidate.goalId === item.id)! }
  }

  it('改好且引文对得上：记完成并带新证据', () => {
    const result = ask(unmet, { quote: '林岚把船票收进口袋，决定留下。', description: '写了她留下。' })
    expect(result.goal).toEqual({ id: unmet.id, text: unmet.text, status: 'completed', description: '写了她留下。', evidence: [at(AFTER, '林岚把船票收进口袋，决定留下。')] })
    expect(result.item).toMatchObject({ severity: 'pass', verdict: 'fixed', follows: { item: 0, severity: 'error' } })
  })
  it('改好但没有引文：目标必须有证据，算说不准', () => {
    const result = ask(unmet, { removed: true })
    expect(result.goal).toMatchObject({ status: 'unknown', evidence: [] })
    expect(result.item).toMatchObject({ severity: 'unknown', verdict: 'unsure' })
  })
  it('没改好且引文对得上：记未完成', () => {
    const result = ask(unmet, { status: 'open', quote: '林岚把船票收进口袋' })
    expect(result.goal).toMatchObject({ status: 'unmet', evidence: [at(AFTER, '林岚把船票收进口袋')] })
    expect(result.item).toMatchObject({ severity: 'error', verdict: 'open' })
  })
  it('没改好但引文对不上、旧证据也没了：记待核实', () => {
    expect(ask(unmet, { status: 'open', quote: '没有这句' }).goal).toMatchObject({ status: 'unknown', evidence: [] })
  })
  it('原来就是待核实的目标判没改好，不升成未完成', () => {
    expect(ask(goal('ch3:keyEvents:2', 'unknown'), { status: 'open', quote: '雨一直没停。' }, { severity: 'unknown' }).goal.status).toBe('unknown')
  })
  it('「本章不要写」：原句没了才算改好，不要求引文', () => {
    const avoid = goal('ch3:avoid:1', 'unmet', '林岚把船票撕掉了')
    expect(ask(avoid, {}).goal).toMatchObject({ status: 'completed', evidence: [] })
    const kept = goal('ch3:avoid:1', 'unmet', '雨一直没停')
    expect(ask(kept, { quote: '林岚把船票收进口袋' }).item).toMatchObject({ severity: 'unknown', verdict: 'unsure' })
  })
  it('线索目标：改好记有推进，原来已回收的仍记已回收，没改好记未处理', () => {
    const thread = goal('ch3:thread:4', 'unknown', undefined, { threadOutcome: 'unaddressed' })
    expect(ask(thread, { quote: '守塔人说' }, { severity: 'unknown' }).goal).toMatchObject({ status: 'completed', threadOutcome: 'advanced' })
    expect(ask(thread, { status: 'open' }, { severity: 'unknown' }).goal).toMatchObject({ status: 'unknown', threadOutcome: 'unaddressed', evidence: [] })
    const resolved = goal('ch3:thread:4', 'completed', '林岚把船票撕掉了', { threadOutcome: 'resolved' })
    expect(ask(resolved, { quote: '决定留下' }, { severity: 'pass', decision: 'ignore' }).goal).toMatchObject({ status: 'completed', threadOutcome: 'resolved' })
  })
  it('线索目标说已收束：记已回收；引文对不上就不算；提示词问了这个结论', () => {
    const thread = goal('ch3:thread:4', 'unknown', undefined, { threadOutcome: 'unaddressed' }), ticked = { severity: 'unknown' as const }
    expect(ask(thread, { quote: '守塔人说', outcome: 'resolved' }, ticked).goal).toMatchObject({ status: 'completed', threadOutcome: 'resolved', description: '结论：已回收。依据' })
    expect(ask(thread, { quote: '守塔人说', outcome: 'advanced' }, ticked).goal).toMatchObject({ threadOutcome: 'advanced' })
    expect(ask(thread, { quote: '没有这句', outcome: 'resolved' }, ticked).goal).not.toHaveProperty('threadOutcome')
    const resolved = goal('ch3:thread:4', 'completed', '林岚把船票撕掉了', { threadOutcome: 'resolved' })
    expect(ask(resolved, { quote: '决定留下', outcome: 'advanced' }, { severity: 'pass', decision: 'ignore' }).goal).toMatchObject({ threadOutcome: 'advanced' })
    for (const language of ['zh-CN', 'en-US'] as const) {
      expect(followUpPrompt(plan([projected(thread, ticked)], [thread])!, frozen([thread]), language)).toMatch(/outcome.*resolved.*advanced/)
      expect(followUpPrompt(plan([projected(unmet)], [unmet])!, frozen([unmet]), language)).not.toContain('outcome')
    }
  })
  it.each([
    ['漏答', unmet, undefined, 'unknown'],
    ['认不出的状态', unmet, { status: 'done' }, 'unknown'],
    ['说做到了却引不出正文', unmet, { quote: '没有这句' }, 'unknown'],
    ['说没做到，新旧引文都没有', unmet, { status: 'open', quote: '没有这句' }, 'unknown'],
    ['明确说判断不了', unmet, { status: 'unsure' }, 'complete'],
    ['原来就待核实，这次说没做到', goal('ch3:keyEvents:2', 'unknown'), { status: 'open' }, 'complete'],
    ['做到了且有引文', unmet, { quote: '决定留下' }, 'complete'],
    ['只有线索目标，漏答', goal('ch3:thread:4', 'unknown', undefined, { threadOutcome: 'unaddressed' }), undefined, 'unknown'],
  ] as const)('目标没判出来，就不写每个目标都查过：%s', (_name, target, patch, coverage) => {
    const followUp = plan([projected(target, { severity: 'error' })], [target])!
    expect(build(followUp, { previous: patch ? [answer(patch)] : [], items: [] }).goalReview).toMatchObject({ coverage })
  })
  it('没改到的目标原样带过去，证据在现稿里重新定位，不去问模型', () => {
    const completed = goal('ch3:keyEvents:1', 'completed', '雨一直没停')
    const followUp = plan([projected(completed, { severity: 'pass', decision: 'ignore' })], [completed])!
    expect(followUp).toMatchObject({ asked: [], skipped: [] })
    const report = build(followUp, { previous: [], items: [] })
    expect((report.goalReview as { items: ChapterGoalReviewItem[] }).items).toEqual([{ ...completed, evidence: [at(AFTER, '雨一直没停')] }])
    expect(report.items).toEqual([expect.not.objectContaining({ verdict: expect.anything() })])
  })
  it('上次就没判出来、这次也没去问的目标：不写每个目标都查过', () => {
    const left = { ...unjudgedChapterGoal(goal('ch3:keyEvents:1', 'unknown'), 'zh-CN') }
    expect(build(plan([], [left])!, { previous: [], items: [] }).goalReview).toMatchObject({ coverage: 'unknown' })
    expect(build(plan([], [goal('ch3:keyEvents:1', 'unknown')])!, { previous: [], items: [] }).goalReview).toMatchObject({ coverage: 'complete' })
  })

  it('复查里模型明确说不准的目标留着它的理由，再查一次时不算没判出来', () => {
    const met = goal('ch3:keyEvents:1', 'completed', '林岚把船票撕掉了。')
    const first = build(plan([], [met])!, { previous: [answer({ status: 'unsure', description: '看不出来。' })], items: [] }).goalReview as ChapterGoalReview
    expect(first).toMatchObject({ coverage: 'complete', items: [{ status: 'unknown', description: '看不出来。' }] })
    expect(build(plan([], [...first.items])!, { previous: [], items: [] }).goalReview).toMatchObject({ coverage: 'complete' })
  })

  it('没勾选但证据被改掉的目标重新判：做到了照常通过，没做到留在没勾选里', () => {
    const completed = goal('ch3:keyEvents:1', 'completed', '林岚把船票撕掉了')
    const followUp = plan([projected(completed, { severity: 'pass', decision: 'ignore' }), projected(unmet, { decision: 'ignore' })], [completed, unmet])!
    expect(followUp.skipped).toEqual([])
    expect(followUp.asked.map(({ kind, item, goalId }) => [kind, item, goalId])).toEqual([['goal-evidence-changed', undefined, completed.id], ['goal-evidence-changed', 1, unmet.id]])
    const report = build(followUp, { previous: [answer({ status: 'open', quote: '林岚把船票收进口袋' }), answer({ id: 2, status: 'unsure' })], items: [] })
    expect(report.items).toEqual([
      { category: '本章目标', goalId: completed.id, severity: 'error', description: `${completed.text}\n依据`, quote: '林岚把船票收进口袋' },
      expect.objectContaining({ goalId: unmet.id, severity: 'unknown', verdict: 'skipped', follows: { item: 1, severity: 'error' } })])
    expect(report.summary).toContain('上次勾选 0 条')
  })
  it('蓝图在两次之间改过：新目标没有核对结果，记待核实；旧目标上勾选的意见当普通意见问', () => {
    const changed = [{ id: unmet.id, text: '换了一个目标' }]
    const followUp = plan([projected(unmet)], [unmet], AFTER, frozen(changed))!
    expect(followUp.goals).toEqual([])
    expect(followUp.asked).toEqual([expect.not.objectContaining({ goalId: expect.anything() })])
    const report = build(followUp, { previous: [answer({ quote: '雨一直没停。' })], items: [] }, AFTER, frozen(changed))
    expect(report.goalReview).toMatchObject({ coverage: 'unknown', items: [{ text: '换了一个目标', status: 'unknown' }] })
  })
})

describe('复查：找改动', () => {
  it('章首夹在两行 --- 之间的文字也是正文，改了就算改动', () => {
    const chapter = (door: string) => `---\n\n${door}\n\n---\n\n屋里很暗。`
    expect(planReviewFollowUp({ cycleId: 'cycle:1', confirmed: [], previousGoals: [], frozenGoals: frozen([]), writingLanguage: 'zh-CN',
      before: chapter('门开着。'), after: chapter('门关着。') })!.changes).toEqual([{ before: '门开着。', after: '门关着。' }])
  })
})

describe('复查：冻结的范围与报告条目的形状', () => {
  it('自己产出的范围认得，多字段、缺段、坏证据都不认', () => {
    const followUp = plan([note(), note({ decision: 'ignore' })])!
    expect(isReviewFollowUp(JSON.parse(JSON.stringify(followUp)))).toBe(true)
    for (const bad of [{ ...followUp, extra: 1 }, { ...followUp, version: 2 }, { ...followUp, changes: [] }, { ...followUp, asked: [{ ...followUp.asked[0], apiKey: 'x' }] },
      { ...followUp, asked: [{ ...followUp.asked[0], item: undefined }] }, { ...followUp, goals: [{ ...followUp.goals[0], evidence: [] }] }]) expect(isReviewFollowUp(bad)).toBe(false)
  })
  it.each([
    [{ severity: 'pass', follows: { item: 0, severity: 'error' }, verdict: 'fixed' }, true],
    [{ severity: 'error', follows: { item: 0, severity: 'error' }, verdict: 'fixed' }, false],
    [{ severity: 'error', verdict: 'open' }, false],
    [{ severity: 'error', change: 2 }, true],
    [{ severity: 'error', change: 3 }, false],
    [{ severity: 'unknown', change: 1 }, false],
    [{ severity: 'error', change: 1, follows: { item: 0, severity: 'error' }, verdict: 'open' }, false],
  ])('%j → %s', (item, valid) => expect(isFollowUpItem(item, 2)).toBe(valid))
  it('提示词逐条带编号、原引文和每处改动', () => {
    const followUp = plan([note()])!
    const prompt = followUpPrompt(followUp, frozen(followUp.goals), 'zh-CN')
    expect(prompt).toContain('"原引文":"他拿着三个罐头进了门。"')
    expect(prompt).toContain('改动2\n原文：林岚把船票撕掉了。\n现在：林岚把船票收进口袋，决定留下。')
    expect(followUpPrompt(followUp, frozen(followUp.goals), 'en-US')).toContain('"original_quote":"他拿着三个罐头进了门。"')
  })
  it('支持可选 skipReason：校验放行、旧数据兼容、提示词附带修稿未改理由', () => {
    const withoutSkipReason = plan([note()])!
    expect(isReviewFollowUp(JSON.parse(JSON.stringify(withoutSkipReason)))).toBe(true)
    const withSkipReason = planReviewFollowUp({
      cycleId: 'cycle:1',
      confirmed: [note()],
      previousGoals: [goal('ch3:keyEvents:1', 'completed', '钥匙在你父亲那里')],
      frozenGoals: frozen([{ id: 'ch3:keyEvents:1', text: '目标ch3:keyEvents:1' }]),
      writingLanguage: 'zh-CN',
      before: BEFORE,
      after: AFTER,
      skippedByItemIndex: new Map([[0, '核对设定后原文罐头数量无误。']]),
    })!
    expect(withSkipReason.asked[0]?.skipReason).toBe('核对设定后原文罐头数量无误。')
    expect(isReviewFollowUp(JSON.parse(JSON.stringify(withSkipReason)))).toBe(true)
    expect(isReviewFollowUp({ ...withSkipReason, asked: [{ ...withSkipReason.asked[0], skipReason: '   ' }] })).toBe(false)
    expect(followUpPrompt(withSkipReason, frozen(withSkipReason.goals), 'zh-CN')).toContain('修稿未改理由')
    expect(followUpPrompt(withSkipReason, frozen(withSkipReason.goals), 'zh-CN')).toContain('核对设定后原文罐头数量无误。')
    expect(followUpPrompt(withSkipReason, frozen(withSkipReason.goals), 'en-US')).toContain('Revision skip reason')
  })
})
