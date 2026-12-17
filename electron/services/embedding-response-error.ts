export class EmbeddingResponseValidationError extends Error {
  readonly code = 'EMBEDDING_RESPONSE_INVALID' as const

  constructor(provider: 'OpenAI' | 'Gemini', details: string) {
    super(`${provider} Embedding 响应无效：${details}`)
    this.name = 'EmbeddingResponseValidationError'
  }
}

export type EmbeddingRefusal = 'EMBEDDING_NO_BALANCE' | 'EMBEDDING_KEY_REJECTED' | 'EMBEDDING_NOT_ENABLED' | 'EMBEDDING_FREE_MODEL_OPENCODE_ONLY' | 'EMBEDDING_MODEL_NOT_FOUND' | 'EMBEDDING_RATE_LIMITED'

export class EmbeddingRequestError extends Error {
  readonly code = 'EMBEDDING_REQUEST_FAILED' as const

  constructor(
    readonly provider: 'OpenAI' | 'Gemini',
    readonly status: number,
    readonly refusal?: EmbeddingRefusal,
    readonly retryAfterMs?: number,
  ) {
    super('EMBEDDING_REQUEST_FAILED')
    this.name = 'EmbeddingRequestError'
  }
}
