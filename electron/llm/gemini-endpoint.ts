import { parseModelUrl } from '../../src/shared/model-url'

export function geminiModelsUrl(baseUrl: string): URL {
  const endpoint = parseModelUrl(baseUrl)
  const root = endpoint.pathname.replace(/\/+$/u, '').replace(/\/v1beta(?:\/models)?$/u, '')
  endpoint.pathname = `${root}/v1beta/models`
  return endpoint
}

export function geminiModelUrl(baseUrl: string, modelName: string, method: string, query: Record<string, string> = {}): string {
  const endpoint = geminiModelsUrl(baseUrl)
  endpoint.pathname = `${endpoint.pathname}/${modelName}:${method}`
  for (const [name, value] of Object.entries(query)) endpoint.searchParams.set(name, value)
  return endpoint.toString()
}
