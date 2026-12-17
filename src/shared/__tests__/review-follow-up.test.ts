import { describe, expect, it } from 'vitest'
import type { ChapterGoalReviewItem, FrozenChapterGoals } from '../chapter-goal-review'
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
const build = (followUp: ReviewFollowUp, answer: unknown, sourceContent = AFTER, frozenGoals = frozen(followUp.goals)) => buildFollowUpReport({
  content: typeof answer === 'string' ? answer : JSON.stringify(answer), sourceContent, frozenGoals, writingLanguage: 'zh-CN', uiLocale: 'zh-CN', preflightFindings: [], followUp })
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

  it('作者自己写的意见没有原引文：说删了也不算改好', () => {
    const followUp = plan([note({ origin: 'author', findingId: undefined, quote: undefined, severity: 'warning' })])!
    expect(build(followUp, { previous: [answer({ removed: true })], items: [] }).items[0]).toMatchObject({ verdict: 'unsure', severity: 'unknown' })
  })

  it.each(['不是 JSON', '{"previous":[]}', '{"items":[]}', '[]'])('整份回包不合格时抛错，不产出报告：%s', content => {
    expect(() => build(plan([note()])!, content)).toThrow()
  })

  it('没有要核对的意见时，回包可以不带 previous', () => {
    expect(parseFollowUpResult('{"items":[]}', plan([])!)).toMatchObject({ items: [] })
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
  it('没改到的目标原样带过去，证据在现稿里重新定位，不去问模型', () => {
    const completed = goal('ch3:keyEvents:1', 'completed', '雨一直没停')
    const followUp = plan([projected(completed, { severity: 'pass', decision: 'ignore' })], [completed])!
    expect(followUp).toMatchObject({ asked: [], skipped: [] })
    const report = build(followUp, { previous: [], items: [] })
    expect((report.goalReview as { items: ChapterGoalReviewItem[] }).items).toEqual([{ ...completed, evidence: [at(AFTER, '雨一直没停')] }])
    expect(report.items).toEqual([expect.not.objectContaining({ verdict: expect.anything() })])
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
})
