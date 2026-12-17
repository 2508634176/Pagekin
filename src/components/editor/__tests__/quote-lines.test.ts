import { describe, expect, it } from 'vitest'
import { splitQuote } from '../quote-lines'

describe('把引用拆成行', () => {
  it('换行统一成编辑器存正文的写法，每行的起点对得上规整后的引用', () => {
    const { passage, lines } = splitQuote('他没有\r\n\u3000\u3000回头。\r雨停了。')
    expect(passage).toBe('他没有\n\u3000\u3000回头。\n雨停了。')
    expect(lines.map(line => line.text)).toEqual(['他没有', '\u3000\u3000回头。', '雨停了。'])
    expect(lines.map(line => passage.slice(line.start, line.start + line.text.length))).toEqual(lines.map(line => line.text))
  })

  it('空行和很长的空白行不算一行，后面的起点不变', () => {
    const blank = ' '.repeat(32_000)
    expect(splitQuote(`甲\n\n${blank}\n乙`).lines).toEqual([{ text: '甲', start: 0 }, { text: '乙', start: blank.length + 4 }])
  })

  it('U+2028 不算换行', () => {
    expect(splitQuote('甲\u2028乙').lines).toEqual([{ text: '甲\u2028乙', start: 0 }])
  })
})
