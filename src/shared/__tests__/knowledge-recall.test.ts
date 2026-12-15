import { describe, expect, it } from 'vitest'
import { fuseRecall } from '../knowledge-recall'

const id = (item: { id: string }) => item.id

describe('fuseRecall', () => {
  it('两种召回都排上的段落排在只被一种召回的前面，每段只出现一次', () => {
    const meaning = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const words = [{ id: 'c' }, { id: 'd' }]

    expect(fuseRecall(meaning, words, id).map(id)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('只有一种召回有结果时保持它的原顺序', () => {
    const ranking = [{ id: 'x' }, { id: 'y' }, { id: 'z' }]

    expect(fuseRecall([], ranking, id).map(id)).toEqual(['x', 'y', 'z'])
    expect(fuseRecall(ranking, [], id).map(id)).toEqual(['x', 'y', 'z'])
  })
})
