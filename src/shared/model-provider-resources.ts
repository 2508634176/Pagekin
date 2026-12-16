export const MODEL_PROVIDER_RESOURCE_URLS = {
  'siliconflow-invite': 'https://cloud.siliconflow.cn/i/klFgdwZa',
  'siliconflow-console': 'https://cloud.siliconflow.cn',
  'siliconflow-docs': 'https://docs.siliconflow.cn',
  'deepseek-keys': 'https://platform.deepseek.com/api_keys',
  'siliconflow-keys': 'https://cloud.siliconflow.cn/account/ak',
  'bigmodel-keys': 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
  'openai-keys': 'https://platform.openai.com/api-keys',
  'gemini-keys': 'https://aistudio.google.com/apikey',
  'opencode-go-keys': 'https://opencode.ai/console',
  'xai-keys': 'https://console.x.ai/team/default/api-keys',
} as const

export type ModelProviderResourceId = keyof typeof MODEL_PROVIDER_RESOURCE_URLS

export function isModelProviderResourceId(value: unknown): value is ModelProviderResourceId {
  return typeof value === 'string'
    && Object.prototype.hasOwnProperty.call(MODEL_PROVIDER_RESOURCE_URLS, value)
}
