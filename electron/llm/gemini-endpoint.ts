export function geminiModelUrl(baseUrl: string, modelName: string, method: string, query: Record<string, string> = {}): string {
  const endpoint = new URL(baseUrl.trim())
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/u, '')}/v1beta/models/${modelName}:${method}`
  for (const [name, value] of Object.entries(query)) endpoint.searchParams.set(name, value)
  return endpoint.toString()
}
