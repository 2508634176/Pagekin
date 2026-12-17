import { embeddingBatchSize } from '../src/shared/embedding-options'
import { localHostOf } from '../src/shared/local-host'
import { geminiModelUrl } from './llm/gemini-endpoint'
import { connectionAdvice } from './llm/connection-advice'
import { modelFetch } from './llm/model-fetch'
import { EmbeddingRequestError, EmbeddingResponseValidationError, type EmbeddingRefusal } from './services/embedding-response-error'
import type { MessageKey } from '../src/i18n/messages/en-US'

const EMBEDDING_SILENCE_LIMIT_MS = 30 * 60_000
const RELEASE_SMOKE_BASE_URL_PREFIX = 'vela-release-smoke://'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function invalidEmbeddingResponse(provider: 'OpenAI' | 'Gemini', details: string): never {
  throw new EmbeddingResponseValidationError(provider, details)
}

async function parseEmbeddingJsonResponse(
  provider: 'OpenAI' | 'Gemini',
  res: Response,
): Promise<unknown> {
  try {
    return await res.json() as unknown
  } catch {
    invalidEmbeddingResponse(
      provider,
      `服务端返回非 JSON 响应（HTTP ${res.status}；响应体无法解析为 JSON）。请检查 Base URL、网关或鉴权页。`,
    )
  }
}

const REFUSALS: Partial<Record<MessageKey, EmbeddingRefusal>> = {
  'error.connectionTestNoBalance': 'EMBEDDING_NO_BALANCE',
  'error.connectionTestKeyRejected': 'EMBEDDING_KEY_REJECTED',
  'error.connectionTestNotEnabled': 'EMBEDDING_NOT_ENABLED',
  'error.connectionTestFreeModelOpenCodeOnly': 'EMBEDDING_FREE_MODEL_OPENCODE_ONLY',
  'error.connectionTestModelNotFound': 'EMBEDDING_MODEL_NOT_FOUND',
  'error.connectionTestRateLimited': 'EMBEDDING_RATE_LIMITED',
}

async function embeddingHttpError(provider: 'OpenAI' | 'Gemini', response: Response): Promise<EmbeddingRequestError> {
  const { status } = response
  const body = await response.text().catch(() => '')
  const retryAfterSeconds = Number.parseInt(response.headers.get('retry-after') ?? '', 10)
  return new EmbeddingRequestError(provider, status, REFUSALS[connectionAdvice({ status, body })],
    retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : undefined)
}

function validateEmbeddingVectors(
  provider: 'OpenAI' | 'Gemini',
  vectors: readonly unknown[],
): number[][] {
  let expectedDimension: number | undefined
  const validated: number[][] = []

  for (let vectorIndex = 0; vectorIndex < vectors.length; vectorIndex += 1) {
    const vector = vectors[vectorIndex]
    if (!Array.isArray(vector) || vector.length === 0) {
      invalidEmbeddingResponse(provider, `第 ${vectorIndex + 1} 个向量为空或不是数组`)
    }
    if (expectedDimension === undefined) {
      expectedDimension = vector.length
    } else if (vector.length !== expectedDimension) {
      invalidEmbeddingResponse(
        provider,
        `第 ${vectorIndex + 1} 个向量为 ${vector.length} 维，期望 ${expectedDimension} 维`,
      )
    }

    const values: number[] = []
    for (let valueIndex = 0; valueIndex < vector.length; valueIndex += 1) {
      const value = vector[valueIndex]
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
        invalidEmbeddingResponse(
          provider,
          `第 ${vectorIndex + 1} 个向量的第 ${valueIndex + 1} 个值不是有限数字（收到 ${String(value)}）`,
        )
      }
      values.push(value)
    }
    validated.push(values)
  }

  return validated
}

function validateOpenAIEmbeddings(data: unknown, batchLength: number): number[][] {
  if (!isRecord(data) || !Array.isArray(data.data)) {
    invalidEmbeddingResponse('OpenAI', 'data 不是数组')
  }

  const responseItems = data.data
  const errors: string[] = []
  if (responseItems.length !== batchLength) {
    errors.push(`数量 ${responseItems.length}，期望 ${batchLength}`)
  }

  const seenIndexes = new Set<number>()
  const embeddingsByIndex: Array<number[] | undefined> = Array.from({ length: batchLength })
  for (const item of responseItems) {
    if (!isRecord(item) || !Array.isArray(item.embedding)) {
      errors.push('data 项缺少 embedding 数组')
      continue
    }

    const rawIndex = item.index
    if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex)) {
      errors.push(`index ${String(rawIndex)} 不是整数`)
      continue
    }
    const index = rawIndex
    if (index < 0 || index >= batchLength) {
      errors.push(`index ${index} 超出范围 0..${Math.max(batchLength - 1, 0)}`)
      continue
    }
    if (seenIndexes.has(index)) {
      errors.push(`index ${index} 重复`)
      continue
    }

    seenIndexes.add(index)
    embeddingsByIndex[index] = item.embedding as number[]
  }

  const missingIndexes = Array.from({ length: batchLength }, (_value, index) => index)
    .filter(index => !seenIndexes.has(index))
  if (missingIndexes.length > 0) {
    errors.push(`index 覆盖不完整，缺少 ${missingIndexes.join(', ')}`)
  }
  if (errors.length > 0) {
    invalidEmbeddingResponse('OpenAI', errors.join('；'))
  }

  return validateEmbeddingVectors('OpenAI', embeddingsByIndex)
}

function validateGeminiEmbeddings(data: unknown, batchLength: number): number[][] {
  if (!isRecord(data) || !Array.isArray(data.embeddings)) {
    invalidEmbeddingResponse('Gemini', 'embeddings 不是数组')
  }

  const responseItems = data.embeddings
  const errors: string[] = []
  if (responseItems.length !== batchLength) {
    errors.push(`数量 ${responseItems.length}，期望 ${batchLength}`)
  }

  const embeddings: number[][] = []
  for (const item of responseItems) {
    if (!isRecord(item) || !Array.isArray(item.values)) {
      errors.push('embeddings 项缺少 values 数组')
      continue
    }
    embeddings.push(item.values as number[])
  }
  if (errors.length > 0) {
    invalidEmbeddingResponse('Gemini', errors.join('；'))
  }

  return validateEmbeddingVectors('Gemini', embeddings)
}

function releaseSmokeEmbeddings(
  texts: string[],
  model: { baseUrl: string; apiKey: string; modelName?: string; releaseSmokeDimension?: 768 | 1536 },
): number[][] | undefined {
  const token = process.env.AI_NOVEL_RELEASE_SMOKE_TOKEN
  const commandArgument = token ? `--ai-novel-release-smoke=${token}` : ''
  const dimension = model.releaseSmokeDimension ?? Number(/^release-smoke-(768|1536)$/.exec(model.modelName ?? '')?.[1])
  if (
    process.env.AI_NOVEL_RELEASE_SMOKE !== '1'
    || !token
    || !/^[a-f0-9]{32,128}$/i.test(token)
    || process.argv.filter(argument => argument === commandArgument).length !== 1
    || model.apiKey !== token
    || model.baseUrl !== `${RELEASE_SMOKE_BASE_URL_PREFIX}${token}`
    || (dimension !== 768 && dimension !== 1536)
  ) {
    return undefined
  }

  const size = dimension
  return texts.map((text) => {
    let state = 2166136261
    for (let index = 0; index < text.length; index += 1) {
      state = Math.imul(state ^ text.charCodeAt(index), 16777619) >>> 0
    }
    return Array.from({ length: size }, (_value, index) => {
      state = Math.imul(state ^ (index + 1), 16777619) >>> 0
      return (state / 0xffffffff) * 2 - 1
    })
  })
}

const KNOWN_OPENAI_COMPATIBLE_ROOTS = new Set([
  'https://api.openai.com',
  'https://api.deepseek.com',
])

const isLocalOllama = ({ protocol, port, hostname }: URL) => protocol === 'http:' && port === '11434' && localHostOf(hostname) !== null

function ollamaOpenAIEmbeddingBaseUrl(baseUrl: string): string | undefined {
  try {
    const parsed = new URL(baseUrl)
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    if (
      !isLocalOllama(parsed)
      || pathname !== '/api'
      || parsed.username
      || parsed.password
      || parsed.search
      || parsed.hash
    ) {
      return undefined
    }
    return `${parsed.protocol}//${parsed.host}/v1`
  } catch {
    return undefined
  }
}

function buildOpenAIEmbeddingUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  if (base.endsWith('/embeddings')) {
    return base
  }
  if (/\/v\d+(?:[a-z0-9.-]*)$/i.test(base)) {
    return `${base}/embeddings`
  }
  const root = URL.canParse(base) ? new URL(base) : null
  if (KNOWN_OPENAI_COMPATIBLE_ROOTS.has(base.toLowerCase()) || root?.pathname === '/' && isLocalOllama(root)) {
    return `${base}/v1/embeddings`
  }
  return `${base}/embeddings`
}

export async function embedOpenAI(
  texts: string[],
  model: { baseUrl: string; apiKey: string; modelName?: string },
  signal?: AbortSignal,
): Promise<number[][]> {
  const ollamaCompatibleBaseUrl = ollamaOpenAIEmbeddingBaseUrl(model.baseUrl)
  if (ollamaCompatibleBaseUrl) {
    throw Object.assign(new Error('EMBEDDING_OLLAMA_NATIVE_URL'), { code: 'EMBEDDING_OLLAMA_NATIVE_URL', suggestedBaseUrl: ollamaCompatibleBaseUrl })
  }
  const embeddingModel = model.modelName || 'text-embedding-3-small'
  const url = buildOpenAIEmbeddingUrl(model.baseUrl)
  const res = await modelFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${model.apiKey}`,
    },
    body: JSON.stringify({
      model: embeddingModel,
      input: texts,
    }),
    signal,
  }, EMBEDDING_SILENCE_LIMIT_MS)

  if (!res.ok) {
    throw await embeddingHttpError('OpenAI', res)
  }

  const data = await parseEmbeddingJsonResponse('OpenAI', res)
  return validateOpenAIEmbeddings(data, texts.length)
}

export async function embedGemini(
  texts: string[],
  model: { baseUrl: string; apiKey: string; modelName?: string },
  signal?: AbortSignal,
): Promise<number[][]> {
  const embeddingModel = model.modelName || 'gemini-embedding-001'
  const url = geminiModelUrl(model.baseUrl, embeddingModel, 'batchEmbedContents')
  const requests = texts.map((text) => ({
    model: `models/${embeddingModel}`,
    content: { parts: [{ text }] },
    taskType: 'RETRIEVAL_DOCUMENT',
  }))

  const res = await modelFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': model.apiKey,
    },
    body: JSON.stringify({ requests }),
    signal,
  }, EMBEDDING_SILENCE_LIMIT_MS)

  if (!res.ok) {
    throw await embeddingHttpError('Gemini', res)
  }

  const data = await parseEmbeddingJsonResponse('Gemini', res)
  return validateGeminiEmbeddings(data, texts.length)
}

export async function generateEmbeddings(
  texts: string[],
  protocol: 'openai' | 'gemini',
  model: { baseUrl: string; apiKey: string; modelName?: string },
  configuredBatchSize?: number,
  assertActive?: () => void,
  signal?: AbortSignal,
): Promise<number[][]> {
  if (texts.length === 0) return []
  const smokeEmbeddings = releaseSmokeEmbeddings(texts, model)
  if (smokeEmbeddings) return smokeEmbeddings

  const batchSize = embeddingBatchSize(configuredBatchSize)
  const results: number[][] = []

  for (let i = 0; i < texts.length; i += batchSize) {
    assertActive?.()
    const batch = texts.slice(i, i + batchSize)
    const embeddings = protocol === 'gemini'
      ? await embedGemini(batch, model, signal)
      : await embedOpenAI(batch, model, signal)
    assertActive?.()
    results.push(...embeddings)
  }

  return validateEmbeddingVectors(protocol === 'gemini' ? 'Gemini' : 'OpenAI', results)
}

export function chunkText(
  text: string,
  maxChars: number = 500,
  overlap: number = 50,
): string[] {
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim().length > 0)

  const chunks: string[] = []
  const pushWithinLimit = (value: string) => {
    const normalized = value.trim()
    if (!normalized) return
    if (normalized.length <= maxChars) {
      chunks.push(normalized)
      return
    }

    let start = 0
    while (start < normalized.length) {
      const end = Math.min(start + maxChars, normalized.length)
      chunks.push(normalized.slice(start, end))
      if (end === normalized.length) break
      start = Math.max(start + 1, end - overlap)
    }
  }
  let currentChunk = ''

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (currentChunk) {
        pushWithinLimit(currentChunk)
        currentChunk = ''
      }
      const sentences = para.split(/(?<=[。！？.!?])\s*/)
      let sentenceChunk = ''
      for (const sentence of sentences) {
        if (sentenceChunk.length + sentence.length > maxChars && sentenceChunk.length > 0) {
          pushWithinLimit(sentenceChunk)
          sentenceChunk = sentenceChunk.slice(-overlap) + sentence
        } else {
          sentenceChunk += sentence
        }
      }
      if (sentenceChunk.trim()) {
        currentChunk = sentenceChunk
      }
      continue
    }

    if (currentChunk.length + para.length > maxChars && currentChunk.length > 0) {
      pushWithinLimit(currentChunk)
      currentChunk = currentChunk.slice(-overlap) + '\n\n' + para
    } else {
      currentChunk += (currentChunk ? '\n\n' : '') + para
    }
  }

  if (currentChunk.trim()) {
    pushWithinLimit(currentChunk)
  }

  return chunks.length > 0 ? chunks : [text.trim()]
}
