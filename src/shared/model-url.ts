export function parseModelUrl(address: string): URL {
  const trimmed = address.trim()
  if (!URL.canParse(trimmed)) throw new TypeError('The model URL is malformed.')
  return new URL(trimmed)
}
