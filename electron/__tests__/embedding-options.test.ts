import { afterEach, describe, expect, it, vi } from 'vitest'

import { chunkText, generateEmbeddings } from '../embedding'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('embedding request controls', () => {
  it('keeps every chunk within the requested character limit, including one very long sentence', () => {
    const chunks = chunkText('春'.repeat(721), 200, 20)

    expect(chunks).toHaveLength(4)
    expect(chunks.every(chunk => chunk.length <= 200)).toBe(true)
  })

  it('uses the configured batch size for OpenAI-compatible embedding requests', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ embedding: [0.1], index: 0 }, { embedding: [0.2], index: 1 }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ embedding: [0.3], index: 0 }, { embedding: [0.4], index: 1 }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ embedding: [0.5], index: 0 }] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    await generateEmbeddings(
      ['一', '二', '三', '四', '五'],
      'openai',
      { baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'local', modelName: 'bge-small-zh' },
      2,
    )

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).input).toEqual(['一', '二'])
    expect(JSON.parse(String(fetchMock.mock.calls[2][1].body)).input).toEqual(['五'])
  })

  it.each(['openai', 'gemini'] as const)('没存批量的 %s 旧配置每批 50 段，和设置页显示的一致', async protocol => {
    const sent: number[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { input, requests } = JSON.parse(String(init.body)) as { input?: unknown[]; requests?: unknown[] }
      const count = (input ?? requests)!.length
      sent.push(count)
      const vectors = Array.from({ length: count }, (_, index) => ({ index, embedding: [0.5], values: [0.5] }))
      return new Response(JSON.stringify({ data: vectors, embeddings: vectors }))
    }))

    await generateEmbeddings(Array.from({ length: 120 }, (_, index) => `第${index + 1}段`), protocol,
      { baseUrl: 'https://embedding.example/v1', apiKey: 'key', modelName: 'embedding' })

    expect(sent).toEqual([50, 50, 20])
  })
})
