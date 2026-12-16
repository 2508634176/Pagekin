import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnthropicProvider } from '../anthropic-provider'
import { OpenAIProvider } from '../openai-provider'
import { GeminiProvider } from '../gemini-provider'
import { OpenAIResponsesProvider } from '../openai-responses-provider'
import { VisibleStreamFilter } from '../visible-stream'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import replies from '../../../src/shared/__tests__/fixtures/draft-final-start.json'

const model: ModelProfile = { id: 'fixture', name: 'fixture', modelName: 'fixture', provider: 'custom', protocol: 'openai',
  apiKey: 'synthetic-only', baseUrl: 'https://example.invalid', temperature: 0.7, maxTokens: 100, purposes: ['generation'] }
function stream(events: string[]) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: new ReadableStream({ start(controller) {
    for (const event of events) controller.enqueue(new TextEncoder().encode(event))
    controller.close()
  } }) })))
}
function callbacks() {
  return { temperature: 0.7, maxTokens: 100, signal: new AbortController().signal, visibleOnly: true,
    onChunk: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onUsageEvidence: vi.fn(), onReasoning: vi.fn() }
}
afterEach(() => vi.unstubAllGlobals())

describe('durable owner visible-only provider boundary', () => {
  it.each(Array.from({ length: 18 }, (_, index) => index))('holds split think markup at boundary %i without trimming author-visible whitespace', split => {
    const filter = new VisibleStreamFilter(), text = ' \r\n甲<think>秘密</think>乙😀 \n'
    const chunks = [text.slice(0, split), text.slice(split)]
    expect(chunks.map(chunk => filter.push(chunk)).join('')).toBe(' \r\n甲乙😀 \n')
    expect(filter.text).toBe(' \r\n甲乙😀 \n')
  })
  it('keeps unfinished thought and partial opening markup out of a terminal snapshot', () => {
    const filter = new VisibleStreamFilter()
    expect(filter.push('甲<th')).toBe('甲')
    expect(filter.push('ink>hidden')).toBe('')
    expect(filter.text).toBe('甲')
  })
  it('scans a large author chunk without blocking the main process for seconds', () => {
    const filter = new VisibleStreamFilter()
    const text = '正文'.repeat(50_000) + 'İ<THINK>隐藏</THINK>末尾'
    const started = performance.now()
    expect(filter.push(text)).toBe('正文'.repeat(50_000) + 'İ末尾')
    expect(performance.now() - started).toBeLessThan(1_000)
  })
  it.each([
    { error: { message: 'provider failure' } },
    { candidates: [{ content: { parts: [{ text: 42 }] } }] },
    { candidates: [{ content: { parts: [{ text: 'hidden', thought: 'true' }] } }] },
    { candidates: 'invalid' },
    null,
  ])('rejects malformed Gemini data after a previously observed STOP: %j', async payload => {
    stream([
      'data: {"candidates":[{"content":{"parts":[{"text":"作者正文 "}]},"finishReason":"STOP"}]}\n',
      `data: ${JSON.stringify(payload)}\n`,
    ])
    const options = callbacks()
    await new GeminiProvider().generateStream({ ...model, protocol: 'gemini' }, [], options)
    expect(options.onDone).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), '作者正文 ', undefined)
  })
  it('never emits protocol reasoning fields or re-appends the terminal whole text', async () => {
    stream([
      'data: {"choices":[{"delta":{"reasoning_content":"protocol secret"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" 甲<th"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ink>inband secret</think>乙 \\n"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30,"completion_tokens_details":{"reasoning_tokens":7}}}\n\n',
      'data: [DONE]\n\n',
    ])
    const options = callbacks()
    await new OpenAIProvider().generateStream(model, [], options)
    expect(options.onError).not.toHaveBeenCalled()
    expect(options.onChunk.mock.calls.flat().join('')).toBe(' 甲乙 \n')
    expect(options.onDone).toHaveBeenCalledExactlyOnceWith(' 甲乙 \n', { promptTokens: 10, completionTokens: 20, totalTokens: 30 }, 'stop')
    expect(options.onUsageEvidence).toHaveBeenCalledExactlyOnceWith({ usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 }, reasoningTokens: 7,
      accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'openai' })
    expect(options.onReasoning.mock.calls.flat().join('')).toBe('protocol secretinband secret')
  })
  it('keeps Responses reasoning summaries and split in-band thought out of the visible text', async () => {
    const event = (payload: Record<string, unknown>) => `data: ${JSON.stringify(payload)}\n\n`
    stream([
      event({ type: 'response.reasoning_summary_text.delta', delta: 'protocol secret' }),
      event({ type: 'response.output_text.delta', delta: ' 甲<th' }),
      event({ type: 'response.output_text.delta', delta: 'ink>inband secret</think>乙 \n' }),
      event({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30, output_tokens_details: { reasoning_tokens: 7 } } } }),
    ])
    const options = callbacks()
    await new OpenAIResponsesProvider().generateStream({ ...model, protocol: 'openai-responses' }, [], options)
    expect(options.onError).not.toHaveBeenCalled()
    expect(options.onChunk.mock.calls.flat().join('')).toBe(' 甲乙 \n')
    expect(options.onDone).toHaveBeenCalledExactlyOnceWith(' 甲乙 \n', { promptTokens: 10, completionTokens: 20, totalTokens: 30 }, 'stop')
    expect(options.onReasoning.mock.calls.flat().join('')).toBe('protocol secretinband secret')
  })
  it('retains only the visible prefix after a transport failure', async () => {
    stream(['data: {"choices":[{"delta":{"reasoning_content":"hidden","content":"甲 "}}]}\n\n'])
    const options = callbacks()
    await new OpenAIProvider().generateStream(model, [], options)
    expect(options.onDone).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledWith(expect.any(String), '甲 ', undefined)
    expect(options.onChunk.mock.calls.flat().join('')).toBe('甲 ')
  })
  it.each([false, true])('collects all Gemini visible parts with visibleOnly=%s', async visibleOnly => {
    stream(['data: {"candidates":[{"content":{"parts":[{"text":"hidden","thought":true},{"text":" 甲"},{"functionCall":{"secret":"tool"}},{"text":"乙 ","thought":false}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":20,"thoughtsTokenCount":7,"totalTokenCount":37}}\n'])
    const options = callbacks()
    await new GeminiProvider().generateStream({ ...model, protocol: 'gemini' }, [], { ...options, visibleOnly })
    expect(options.onError).not.toHaveBeenCalled()
    expect(options.onChunk.mock.calls.flat().join('')).toBe(' 甲乙 ')
    expect(options.onDone).toHaveBeenCalledExactlyOnceWith(' 甲乙 ', { promptTokens: 10, completionTokens: 27, totalTokens: 37 }, 'stop')
    expect(options.onUsageEvidence).toHaveBeenCalledExactlyOnceWith({ usage: { promptTokens: 10, completionTokens: 20, totalTokens: 37 }, reasoningTokens: 7,
      accounting: 'separately-billed', totalIncludesReasoning: true, protocol: 'gemini' })
    expect(options.onReasoning.mock.calls.flat().join('')).toBe('hidden')
  })
  it('delivers split in-band thoughts separately and never synthesizes text from usage tokens', async () => {
    stream([
      'data: {"choices":[{"delta":{"content":"前<th"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ink>秘密<em>里</em></thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>后"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"completion_tokens_details":{"reasoning_tokens":50}}}\n\n',
      'data: [DONE]\n\n',
    ])
    const options = callbacks()
    await new OpenAIProvider().generateStream(model, [], options)
    expect(options.onChunk.mock.calls.flat().join('')).toBe('前后')
    expect(options.onDone).toHaveBeenCalledWith('前后', undefined, 'stop')
    expect(options.onReasoning.mock.calls.flat().join('')).toBe('秘密<em>里</em>')
  })
  it('keeps Gemini thought parts and in-band thoughts out of visible output', async () => {
    stream(['data: {"candidates":[{"content":{"parts":[{"text":"推理","thought":true},{"text":"前<th"},{"text":"ink>内</think>后"}]},"finishReason":"STOP"}]}\n'])
    const options = callbacks()
    await new GeminiProvider().generateStream({ ...model, protocol: 'gemini' }, [], options)
    expect(options.onChunk.mock.calls.flat().join('')).toBe('前后')
    expect(options.onDone).toHaveBeenCalledWith('前后', undefined, 'stop')
    expect(options.onReasoning.mock.calls.flat().join('')).toBe('推理内')
  })
  it('does not turn a Gemini persistence callback failure into a successful completion', async () => {
    stream(['data: {"candidates":[{"content":{"parts":[{"text":"甲"}]},"finishReason":"STOP"}]}\n'])
    const options = callbacks()
    options.onChunk.mockImplementation(() => { throw new Error('synthetic disk full') })
    await new GeminiProvider().generateStream({ ...model, protocol: 'gemini' }, [], options)
    expect(options.onDone).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledExactlyOnceWith('Error: synthetic disk full', '甲', undefined)
  })
})

const chunksOf = (text: string, size: number) => size === Infinity ? [text]
  : Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size))
function filtered(text: string, size: number) {
  const starts: number[] = []
  const filter = new VisibleStreamFilter(offset => starts.push(offset))
  const emitted = chunksOf(text, size).map(chunk => filter.push(chunk)).join('')
  return { starts, emitted, text: filter.text }
}
const SIZES = [1, 5, 7, 64, Infinity]

describe('单独的 </think> 给出定稿起点', () => {
  it.each(replies.marked)('$id：五种切分下起点都等于标记前的可见字数，发出的文字不变', ({ content }) => {
    const [before, after] = content.split('</think>') as [string, string]
    for (const size of SIZES) expect(filtered(content, size)).toEqual({ starts: [before.length], emitted: before + after, text: before + after })
  })
  it.each(replies.unmarked)('$id：没有标记就没有起点，文字不变', ({ content }) => {
    for (const size of SIZES) expect(filtered(content, size)).toEqual({ starts: [], emitted: content, text: content })
  })
  it.each([
    ['定稿里又出现一个', '初稿</think>定稿前半</think>定稿后半', [2]],
    ['末尾又出现一个', '初稿</THINK>定稿</think>', [2]],
    ['定稿后面跟一对', '初稿</think>定稿<think>想</think>尾巴', [2]],
    ['前面出现过成对标记', '<think>想</think>正文</think>后文', []],
    ['前面出现过没闭合的标记', '正文<think>想</think>后文</think>尾巴', []],
  ])('%s：只认第一个，且之前没出现过 <think>', (_name, content, starts) => {
    for (const size of SIZES) expect(filtered(content, size).starts).toEqual(starts)
  })
  it.each([
    ['openai', () => new OpenAIProvider(), (text: string) => ({ choices: [{ delta: { content: text } }] }), { choices: [{ delta: {}, finish_reason: 'stop' }] }],
    ['anthropic', () => new AnthropicProvider(), (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }), null],
    ['gemini', () => new GeminiProvider(), (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] }), { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }] }],
    ['openai-responses', () => new OpenAIResponsesProvider(), (text: string) => ({ type: 'response.output_text.delta', item_id: 'm', output_index: 0, content_index: 0, delta: text }), null],
  ] as const)('%s 协议把起点交给调用方，且先于同一块文字', async (protocol, provider, delta, ending) => {
    stream([delta('初稿'), delta('</thi'), delta('nk>定稿'), ...(ending ? [ending] : [])].map(event => `data: ${JSON.stringify(event)}\n\n`))
    const seen: (number | string)[] = []
    await provider().generateStream({ ...model, protocol }, [], { ...callbacks(),
      onFinalStart: offset => { seen.push(offset) }, onChunk: chunk => { seen.push(chunk) } })
    expect(seen).toEqual(['初稿', 2, '定稿'])
  })
})
