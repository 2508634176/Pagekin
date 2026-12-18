import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  appliedReviewNotes,
  buildParagraphRevision,
  formatAllSkippedSummary,
  formatNumberedParagraphs,
  formatParagraphPatchDigest,
  indexParagraphs,
  ParagraphRevisionError,
  resolveSkippedNotes,
} from '../paragraph-revision'
import type { HumanConfirmedReviewSnapshot } from '../human-confirmed-review'

const LONG_PARAS = Array.from({ length: 12 }, (_, index) =>
  `第${index + 1}段：林岚站在北堤石阶上望着潮水起伏，手里攥着那枚编号零七的黄铜钥匙，风声从灯塔外墙掠过，远处船灯忽明忽暗。`,
)
const SOURCE_LF = LONG_PARAS.join('\n\n')
const SOURCE_CRLF = LONG_PARAS.join('\r\n\r\n')
const SOURCE_SINGLE = LONG_PARAS.join('\n')

function snapshotWith(items: HumanConfirmedReviewSnapshot['items'], authorGuidance = ''): HumanConfirmedReviewSnapshot {
  return {
    kind: 'human-confirmed-review',
    schemaVersion: 2,
    sourceReviewId: 1,
    sourceDraft: { id: 1, chapterNumber: 1, version: 1, status: 'draft', content: SOURCE_LF },
    summary: '审稿摘要',
    authorGuidance,
    items,
  }
}

describe('indexParagraphs', () => {
  it('reconstructs arbitrary text byte-for-byte in both blank-line and single-line modes', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constant(''),
            fc.constant('   '),
            fc.constant('\t'),
            fc.string({ minLength: 1, maxLength: 30 }).filter(value => !value.includes('\n') && !value.includes('\r')),
          ),
          { minLength: 0, maxLength: 12 },
        ),
        fc.constantFrom('\n', '\r\n'),
        (lines, eol) => {
          const source = lines.join(eol)
          const doc = indexParagraphs(source)
          if (doc.paragraphs.length === 0) {
            expect(doc.leading).toBe(source)
            expect(doc.trailing).toBe('')
            expect(doc.separators).toEqual([])
            return
          }
          let rebuilt = doc.leading + doc.paragraphs[0]!.raw
          for (let i = 1; i < doc.paragraphs.length; i++) {
            rebuilt += doc.separators[i - 1]! + doc.paragraphs[i]!.raw
          }
          rebuilt += doc.trailing
          expect(rebuilt).toBe(source)
          expect(doc.paragraphs.map(p => p.index)).toEqual(doc.paragraphs.map((_, idx) => idx + 1))
        },
      ),
      { numRuns: 200 },
    )
  })

  it('uses blank-line mode when blank lines separate blocks and single-line fallback when none do', () => {
    const lf = indexParagraphs(SOURCE_LF)
    expect(lf.mode).toBe('blank-line')
    expect(lf.lineEnding).toBe('\n')
    expect(lf.defaultSeparator).toBe('\n\n')
    expect(lf.paragraphs).toHaveLength(12)

    const crlf = indexParagraphs(SOURCE_CRLF)
    expect(crlf.mode).toBe('blank-line')
    expect(crlf.lineEnding).toBe('\r\n')
    expect(crlf.defaultSeparator).toBe('\r\n\r\n')
    expect(crlf.paragraphs).toHaveLength(12)

    const single = indexParagraphs(SOURCE_SINGLE)
    expect(single.mode).toBe('single-line')
    expect(single.lineEnding).toBe('\n')
    expect(single.defaultSeparator).toBe('\n')
    expect(single.paragraphs).toHaveLength(12)
  })

  it('keeps blank-line mode when there is only a single non-empty line', () => {
    const single = indexParagraphs('只有一行正文。')
    expect(single.mode).toBe('blank-line')
    expect(single.paragraphs).toHaveLength(1)
    expect(formatNumberedParagraphs(single)).toBe('[1] 只有一行正文。')
  })
})

describe('appliedReviewNotes', () => {
  it('assigns unique 1..K IDs across ai and author items in snapshot order', () => {
    const snapshot = snapshotWith([
      { category: '时间', severity: 'error', description: 'AI意见一', quote: '潮水起伏', decision: 'apply', origin: 'ai' },
      { category: '细节', severity: 'warning', description: '忽略项', quote: '风声', decision: 'ignore', origin: 'ai' },
      { category: '作者补充', severity: 'warning', description: '作者意见一', decision: 'apply', origin: 'author' },
      { category: '道具', severity: 'error', description: 'AI意见二', quote: '黄铜钥匙', decision: 'apply', origin: 'ai' },
    ])
    expect(appliedReviewNotes(snapshot)).toEqual([
      { id: 1, itemIndex: 0, origin: 'ai', category: '时间', description: 'AI意见一', quote: '潮水起伏' },
      { id: 2, itemIndex: 2, origin: 'author', category: '作者补充', description: '作者意见一' },
      { id: 3, itemIndex: 3, origin: 'ai', category: '道具', description: 'AI意见二', quote: '黄铜钥匙' },
    ])
  })
})

const aiNotes = (count: number) => Array.from({ length: count }, (_, idx) => ({ id: idx + 1, origin: 'ai' as const }))

describe('buildParagraphRevision', () => {
  it('replaces a single paragraph while keeping all untouched paragraphs and separators byte-identical', () => {
    const messySource = `  \n\n${LONG_PARAS[0]}\r\n \t \r\n${LONG_PARAS[1]}\r\n\r\n\r\n${LONG_PARAS.slice(2).join('\r\n\r\n')}\r\n  `
    const replacement = '第2段：林岚换上了黑色风衣，手里攥着那枚编号零八的铁钥匙，风声从灯塔外墙掠过，远处船灯忽明忽暗。'
    const raw = JSON.stringify({
      edits: [{ p: 2, op: 'replace', text: replacement, for: [1] }],
      skipped: [{ id: 2, reason: '核对设定后此处与作者时间线一致，无需修改。' }],
    })
    const result = buildParagraphRevision({
      source: messySource,
      rawOutput: raw,
      appliedNotes: aiNotes(2),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result.kind).toBe('patched')
    expect(result.appliedEditCount).toBe(1)
    expect(result.skipped).toEqual([{ id: 2, reason: '核对设定后此处与作者时间线一致，无需修改。' }])
    expect(result.content).toBe(`  \n\n${LONG_PARAS[0]}\r\n \t \r\n${replacement}\r\n\r\n\r\n${LONG_PARAS.slice(2).join('\r\n\r\n')}\r\n  `)
  })

  it('handles thinking tags, markdown fences, and prose wrapper around JSON', () => {
    const replacement = '第1段：林岚站在南堤石阶上望着潮水起伏，手里攥着那枚编号零七的黄铜钥匙，风声从灯塔外墙掠过，远处船灯忽明忽暗。'
    const raw = `<think>分析第1段</think>\n\`\`\`json\n${JSON.stringify({ edits: [{ p: 1, op: 'replace', text: replacement, for: [1] }] })}\n\`\`\``
    const result = buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: raw,
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result.kind).toBe('patched')
    expect(result.content.startsWith(replacement)).toBe(true)
  })

  it('strips echoed [p] prefix only when the original paragraph does not start with [p]', () => {
    const logSource = ['[1] 2275-06-07 巡检日志：一切正常。', ...LONG_PARAS.slice(1)].join('\n\n')
    const keepPrefix = buildParagraphRevision({
      source: logSource,
      rawOutput: JSON.stringify({ edits: [{ p: 1, op: 'replace', text: '[1] 2275-06-08 巡检日志：记录到异常信号。', for: [1] }] }),
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(keepPrefix.content.startsWith('[1] 2275-06-08 巡检日志：记录到异常信号。')).toBe(true)

    const stripEcho = buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: JSON.stringify({ edits: [{ p: 3, op: 'replace', text: '[3] 第3段：改写后的新内容，林岚收起了钥匙并转身走下石阶。', for: [1] }] }),
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(stripEcho.content).toContain('\n\n第3段：改写后的新内容，林岚收起了钥匙并转身走下石阶。\n\n')
    expect(stripEcho.content).not.toContain('[3] 第3段')
  })

  it('preserves full-width indentation, detects exact echoes including indented [p] prefix and trailing spaces, collapses single-line blanks, and preserves custom interior gap on insert_after', () => {
    const indent = '\u3000\u3000'
    const indentedSource = [
      `${indent}${LONG_PARAS[0]} `,
      `${indent}${LONG_PARAS[1]}`,
      ...LONG_PARAS.slice(2).map(p => `${indent}${p}`),
    ]
    const withCustomGap = `${indentedSource[0]}\n\n\n${indentedSource.slice(1).join('\n\n')}`
    const editedP2 = `${indent}第2段：林岚换上了黑色风衣，手里攥着那枚编号零八的铁钥匙，风声从灯塔外墙掠过，远处船灯忽明忽暗。`
    const insertedP1 = `${indent}补插段：雨珠顺着屋檐滴在青石板上。`
    const result = buildParagraphRevision({
      source: withCustomGap,
      rawOutput: JSON.stringify({
        edits: [
          { p: 1, op: 'replace', text: `${indent}[1] ${LONG_PARAS[0]} `, for: [2] },
          { p: 1, op: 'insert_after', text: insertedP1, for: [1] },
          { p: 2, op: 'replace', text: `[2] ${editedP2}`, for: [1] },
        ],
        skipped: [{ id: 2, reason: '第1段核对后无需修改。' }],
      }),
      appliedNotes: aiNotes(2),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result.kind).toBe('patched')
    expect(result.appliedEditCount).toBe(2)
    expect(result.content.startsWith(`${indentedSource[0]}\n\n${insertedP1}\n\n\n${editedP2}\n\n`)).toBe(true)

    const singleLineCollapsed = buildParagraphRevision({
      source: SOURCE_SINGLE,
      rawOutput: JSON.stringify({
        edits: [{ p: 2, op: 'replace', text: '第2段甲句。\n \n \n第2段乙句，林岚沿着旧港石阶继续往下走。', for: [1] }],
      }),
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(singleLineCollapsed.kind).toBe('patched')
    expect(singleLineCollapsed.content).toContain('第2段甲句。\n第2段乙句，林岚沿着旧港石阶继续往下走。')
    expect(singleLineCollapsed.content).not.toContain('\n \n')
  })

  it('supports splitting a paragraph, insert_after at p=0 and p=N, multiple inserts, replace+insert_after, and deleting first/middle/last without double blank lines', () => {
    const raw = JSON.stringify({
      edits: [
        { p: 0, op: 'insert_after', text: '楔子段：雨夜尚未散去，码头钟楼敲响了三下。', for: [1] },
        { p: 1, op: 'delete', for: [1] },
        { p: 4, op: 'replace', text: '第4段前半：林岚推开铁门。\n\n\n第4段后半：屋内只有一盏油灯。', for: [2] },
        { p: 4, op: 'insert_after', text: '补插段甲：门闩发出干涩的响声。', linked: true },
        { p: 4, op: 'insert_after', text: '补插段乙：窗外海风卷起盐雾。', linked: true },
        { p: 7, op: 'delete', for: [2] },
        { p: 12, op: 'delete', for: [2] },
      ],
    })
    const result = buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: raw,
      appliedNotes: aiNotes(2),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result.kind).toBe('patched')
    expect(result.content).not.toContain('\n\n\n')
    expect(result.content.startsWith('楔子段：雨夜尚未散去，码头钟楼敲响了三下。\n\n第2段：')).toBe(true)
    expect(result.content).toContain('第4段前半：林岚推开铁门。\n\n第4段后半：屋内只有一盏油灯。\n\n补插段甲：门闩发出干涩的响声。\n\n补插段乙：窗外海风卷起盐雾。\n\n第5段：')
    expect(result.content).toContain(`${LONG_PARAS[5]}\n\n${LONG_PARAS[7]}`)
    expect(result.content.endsWith(LONG_PARAS[10]!)).toBe(true)
  })

  it('supports single-line fallback documents without introducing blank lines', () => {
    const replacement = '第5段：林岚把钥匙塞回衣袋，大步穿过海雾走向石桥，远处船灯忽明忽暗。'
    const result = buildParagraphRevision({
      source: SOURCE_SINGLE,
      rawOutput: JSON.stringify({ edits: [{ p: 5, op: 'replace', text: replacement, for: [1] }] }),
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result.kind).toBe('patched')
    expect(result.content).not.toContain('\n\n')
    const lines = result.content.split('\n')
    expect(lines).toHaveLength(12)
    expect(lines[4]).toBe(replacement)
    expect(lines[3]).toBe(LONG_PARAS[3])
    expect(lines[5]).toBe(LONG_PARAS[5])
  })

  it('returns all-skipped when edits is empty and skipped covers every 1..K note with empty authorGuidance', () => {
    const raw = JSON.stringify({
      edits: [],
      skipped: [
        { id: 1, reason: '设定明确要求此时尚未降雨，原文一致。' },
        { id: 2, reason: '前章结尾钥匙确实在林岚手中，审稿引文误判。' },
      ],
    })
    const result = buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: raw,
      appliedNotes: aiNotes(2),
      authorGuidance: '',
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })
    expect(result).toEqual({
      kind: 'all-skipped',
      content: SOURCE_LF,
      appliedEditCount: 0,
      skipped: [
        { id: 1, reason: '设定明确要求此时尚未降雨，原文一致。' },
        { id: 2, reason: '前章结尾钥匙确实在林岚手中，审稿引文误判。' },
      ],
    })
  })

  it('rejects all-skipped when authorGuidance is non-empty or skipped omits any note', () => {
    const fullSkipped = JSON.stringify({
      edits: [],
      skipped: [{ id: 1, reason: '原文无误。' }],
    })
    expect(() => buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: fullSkipped,
      appliedNotes: aiNotes(1),
      authorGuidance: '把结尾气氛写得更紧张些',
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })).toThrow(ParagraphRevisionError)

    expect(() => buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: fullSkipped,
      appliedNotes: aiNotes(2),
      authorGuidance: '',
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })).toThrow(ParagraphRevisionError)
  })

  it('rejects placing an explicit author-written request into skipped', () => {
    const allSkipped = JSON.stringify({
      edits: [],
      skipped: [{ id: 1, reason: '认为不必改动。' }],
    })
    expect(() => buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: allSkipped,
      appliedNotes: [{ id: 1, origin: 'author' }],
      authorGuidance: '',
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })).toThrow(/Author note 1 cannot be placed in skipped/)

    const mixedSkippedAuthor = JSON.stringify({
      edits: [{ p: 1, op: 'replace', text: '林岚推开北塔第一层的门，月光照亮石阶，她记下第1道刻痕。', for: [1] }],
      skipped: [{ id: 2, reason: '跳过作者亲写要求。' }],
    })
    expect(() => buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: mixedSkippedAuthor,
      appliedNotes: [{ id: 1, origin: 'ai' }, { id: 2, origin: 'author' }],
      authorGuidance: '',
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })).toThrow(/Author note 2 cannot be placed in skipped/)
  })

  it.each([
    ['invalid JSON', 'not json at all', 'INVALID_JSON'],
    ['extra root key', JSON.stringify({ edits: [], extra: true }), 'INVALID_SHAPE'],
    ['missing edits', JSON.stringify({ skipped: [] }), 'INVALID_SHAPE'],
    ['extra edit key', JSON.stringify({ edits: [{ p: 1, op: 'delete', bogus: 1 }] }), 'INVALID_SHAPE'],
    ['unknown op', JSON.stringify({ edits: [{ p: 1, op: 'prepend', text: 'abc' }] }), 'INVALID_OP'],
    ['p=0 for replace', JSON.stringify({ edits: [{ p: 0, op: 'replace', text: 'abc' }] }), 'INVALID_PARAGRAPH'],
    ['p out of range', JSON.stringify({ edits: [{ p: 13, op: 'replace', text: 'abc' }] }), 'INVALID_PARAGRAPH'],
    ['p out of range for insert_after', JSON.stringify({ edits: [{ p: 13, op: 'insert_after', text: 'abc' }] }), 'INVALID_PARAGRAPH'],
    ['empty text on replace', JSON.stringify({ edits: [{ p: 1, op: 'replace', text: '   ' }] }), 'EMPTY_TEXT'],
    ['non-empty text on delete', JSON.stringify({ edits: [{ p: 1, op: 'delete', text: 'x' }] }), 'DELETE_HAS_TEXT'],
    ['duplicate replace on same p', JSON.stringify({ edits: [{ p: 1, op: 'replace', text: 'a' }, { p: 1, op: 'replace', text: 'b' }] }), 'CONFLICTING_EDITS'],
    ['replace + delete on same p', JSON.stringify({ edits: [{ p: 1, op: 'replace', text: 'a' }, { p: 1, op: 'delete' }] }), 'CONFLICTING_EDITS'],
    ['delete + insert_after on same p', JSON.stringify({ edits: [{ p: 1, op: 'delete' }, { p: 1, op: 'insert_after', text: 'a' }] }), 'CONFLICTING_EDITS'],
    ['for id out of range', JSON.stringify({ edits: [{ p: 1, op: 'delete', for: [3] }] }), 'INVALID_FOR'],
    ['duplicate skipped id', JSON.stringify({ edits: [{ p: 1, op: 'delete' }], skipped: [{ id: 1, reason: 'a' }, { id: 1, reason: 'b' }] }), 'INVALID_SKIPPED'],
    ['empty skipped reason', JSON.stringify({ edits: [{ p: 1, op: 'delete' }], skipped: [{ id: 1, reason: '  ' }] }), 'INVALID_SKIPPED'],
    ['contradictory edit.for and skipped', JSON.stringify({ edits: [{ p: 1, op: 'delete', for: [1] }], skipped: [{ id: 1, reason: '不改' }] }), 'CONTRADICTORY_SKIP'],
    ['all paragraphs deleted', JSON.stringify({ edits: LONG_PARAS.map((_, idx) => ({ p: idx + 1, op: 'delete' })) }), 'EMPTY_RESULT'],
    ['noop replace without skipped coverage', JSON.stringify({ edits: [{ p: 1, op: 'replace', text: LONG_PARAS[0] }] }), 'NOOP_UNCOVERED'],
  ])('rejects invalid input: %s', (_label, rawOutput, expectedCode) => {
    try {
      buildParagraphRevision({
        source: SOURCE_LF,
        rawOutput,
        appliedNotes: aiNotes(2),
        wordsPerChapter: 800,
        uiLocale: 'zh-CN',
      })
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(ParagraphRevisionError)
      expect((error as ParagraphRevisionError).code).toBe(expectedCode)
    }
  })

  it('runs assertMateriallyCompleteRevision and rejects excessive deletion', () => {
    const deleteNine = JSON.stringify({
      edits: Array.from({ length: 9 }, (_, idx) => ({ p: idx + 1, op: 'delete' })),
    })
    expect(() => buildParagraphRevision({
      source: SOURCE_LF,
      rawOutput: deleteNine,
      appliedNotes: aiNotes(1),
      wordsPerChapter: 800,
      uiLocale: 'zh-CN',
    })).toThrow('修稿比原稿短太多')
  })

  it('formats skipped notes, all-skipped summary, and recovery digest cleanly', () => {
    const snapshot = snapshotWith([
      { category: '时间', severity: 'error', description: '潮汐时间不对', quote: '潮水起伏', decision: 'apply', origin: 'ai' },
      { category: '道具', severity: 'warning', description: '钥匙编号应为零八', quote: '零七', decision: 'apply', origin: 'ai' },
    ])
    const notes = appliedReviewNotes(snapshot)
    const skipped = resolveSkippedNotes(notes, [{ id: 2, reason: '前章已确立为零七。' }])
    expect(skipped).toEqual([{
      id: 2,
      itemIndex: 1,
      category: '道具',
      description: '钥匙编号应为零八',
      quote: '零七',
      reason: '前章已确立为零七。',
    }])
    expect(formatAllSkippedSummary(skipped, 'zh-CN')).toContain('前章已确立为零七。')
    expect(formatAllSkippedSummary(skipped, 'en-US')).toContain('前章已确立为零七。')
    const raw = JSON.stringify({
      edits: [{ p: 1, op: 'replace', text: '第1段：林岚站在南堤石阶上望着潮水起伏，手里攥着那枚编号零七的黄铜钥匙，风声从灯塔外墙掠过，远处船灯忽明忽暗。', for: [1] }],
      skipped: [{ id: 2, reason: '前章已确立为零七。' }],
    })
    const digest = formatParagraphPatchDigest({
      source: SOURCE_LF,
      rawOutput: raw,
      snapshot,
      wordsPerChapter: 800,
      locale: 'zh-CN',
    })
    expect(digest.assembledText).toContain('南堤石阶')
    expect(digest.display).toContain('已修改 1 处')
    expect(digest.display).toContain('未改 1 条意见')
  })

  it('preserves authorReopened on appliedReviewNotes and rejects skipping author-reopened AI findings', () => {
    const snapshot = snapshotWith([
      {
        category: '连续性',
        severity: 'error',
        description: '门闩裂纹上一轮没改到位',
        quote: '裂纹仍在',
        decision: 'apply',
        origin: 'ai',
        authorReopened: true,
      },
    ])
    const notes = appliedReviewNotes(snapshot)
    expect(notes[0]?.authorReopened).toBe(true)
    try {
      buildParagraphRevision({
        source: SOURCE_LF,
        rawOutput: JSON.stringify({
          edits: [],
          skipped: [{ id: 1, reason: '模型认为无需再改。' }],
        }),
        appliedNotes: notes,
        wordsPerChapter: 800,
        uiLocale: 'zh-CN',
      })
      expect.unreachable('should have thrown AUTHOR_NOTE_SKIPPED')
    } catch (error) {
      expect(error).toBeInstanceOf(ParagraphRevisionError)
      expect((error as ParagraphRevisionError).code).toBe('AUTHOR_NOTE_SKIPPED')
    }
  })
})
