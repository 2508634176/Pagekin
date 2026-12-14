export const MODEL_ENDPOINT_INVALID = 'MODEL_ENDPOINT_INVALID'

export function parseModelUrl(address: string): URL {
  const trimmed = address.trim()
  if (!URL.canParse(trimmed)) throw new Error(MODEL_ENDPOINT_INVALID)
  return new URL(trimmed)
}
