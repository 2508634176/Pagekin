import { isGenerationModel, type RoutableModel } from '../../../shared/model-stage-routing'
import type { SettingsSection } from '../../../stores/layout-store'

type Pair = readonly [string, string, string]

interface ModelSettings {
  loaded: boolean
  models: readonly RoutableModel[]
  defaultModelId: string | null
  defaultEmbeddingModelId: string | null
}

interface RequiredModel {
  defaultId: (settings: ModelSettings) => string | null
  fits: (model: RoutableModel) => boolean
}

export interface SettingsPageSpec {
  id: SettingsSection
  name: Pair
  lede: Pair
  required?: RequiredModel
}

export const REQUIRED: Pair = ['必需', 'Required', '必須']
const NOT_PICKED: Pair = ['未选默认', 'No default', 'デフォルト未設定']
const NOT_SET: Pair = ['未配置', 'Not set', '未設定']

export function requiredMark({ required }: SettingsPageSpec, settings: ModelSettings): Pair | null {
  if (!required) return null
  const candidates = settings.models.filter(required.fits)
  if (!settings.loaded || candidates.some(model => model.id === required.defaultId(settings))) return REQUIRED
  return candidates.length > 0 ? NOT_PICKED : NOT_SET
}

export const SETTINGS_GROUPS: readonly { id: string; name: Pair; pages: readonly SettingsPageSpec[] }[] = [
  { id: 'common', name: ['常用', 'Common', '基本'], pages: [
    { id: 'llm', required: { defaultId: settings => settings.defaultModelId, fits: isGenerationModel }, name: ['AI 模型', 'AI models', 'AIモデル'], lede: ['写作、审稿、修稿都用这里的模型。标为默认的会预先选好，每次运行前仍可临时换。', 'Writing, reviews and revisions use these models. The default is preselected and can be changed before each run.', '執筆、レビュー、改稿にはここで設定したモデルを使います。デフォルトモデルがあらかじめ選ばれますが、実行前にその回だけ変更できます。'] },
    { id: 'embedding', required: { defaultId: settings => settings.defaultEmbeddingModelId, fits: model => model.purposes.includes('embedding') }, name: ['检索模型', 'Retrieval model', '検索モデル'], lede: ['知识库用它按意思找资料，长篇里找前文细节更准。', 'The knowledge base uses it to search by meaning, so details from earlier chapters of a long novel are found more accurately.', 'ナレッジベースはこのモデルで意味から資料を探します。長編でも前の章の細部をより正確に見つけられます。'] },
    { id: 'appearance', name: ['外观', 'Appearance', '外観'], lede: ['改动立即生效，不需要保存。', 'Changes apply right away. No need to save.', '変更はすぐに反映されます。保存は不要です。'] },
  ] },
  { id: 'advanced', name: ['高级', 'Advanced', '詳細'], pages: [
    { id: 'stage-models', name: ['分工模型', 'Models by stage', '工程別モデル'], lede: ['给不同环节指定不同的模型。没指定的环节用「AI 模型」里的默认模型；每次运行前仍可临时换。', 'Assign a model to each stage. Stages left on Default use the default from AI models. You can still switch before each run.', '工程ごとにモデルを指定でき、未指定の工程には「AIモデル」のデフォルトモデルを使います。どの工程でも実行前にその回だけ変更できます。'] },
    { id: 'proxy', name: ['网络代理', 'Network proxy', 'ネットワークプロキシ'], lede: ['连接模型服务需要经过代理时在这里设置，所有 AI 请求都会走它。', 'Set this when model services must be reached through a proxy. Every AI request goes through it.', 'モデルサービスへの接続にプロキシが必要な場合は、ここで設定してください。すべてのAIリクエストがこのプロキシを経由します。'] },
    { id: 'prompts', name: ['提示词模板', 'Prompt templates', 'プロンプトテンプレート'], lede: ['调整 AI 在每个创作环节收到的指导。可以只改这部作品，也可以改成全局默认。', 'Adjust the guidance AI receives at each writing step, for this book or as the global default.', '執筆の各工程でAIに渡す指示を調整できます。この作品だけに適用するか、すべての作品のデフォルトに設定できます。'] },
    { id: 'skills', name: ['写作 Skills', 'Writing skills', '執筆 Skill'], lede: ['安装提示词型的写作 Skill，并绑定到创作阶段。安装前会先让你检查内容。', 'Install prompt-only writing skills and bind them to writing stages. You review each one before installing.', 'プロンプト形式の執筆 Skill をインストールし、執筆の各工程に割り当てます。インストール前に内容を確認できます。'] },
  ] },
  { id: 'other', name: ['其他', 'Other', 'その他'], pages: [
    { id: 'backup', name: ['项目备份', 'Project backup', 'プロジェクトのバックアップ'], lede: ['把作品打包存到本机，或备份到你绑定的云端。恢复时总是另存为一份新的作品副本。', 'Archive the book locally or to a cloud you connect. Restoring always creates a new copy.', '作品をアーカイブにしてこのパソコンに保存するか、連携したクラウドにバックアップできます。復元すると、必ず作品の新しいコピーが作成されます。'] },
    { id: 'about', name: ['关于与更新', 'About & updates', 'バージョン情報とアップデート'], lede: ['版本信息与应用更新。', 'Version information and app updates.', 'バージョン情報を確認し、アプリを更新できます。'] },
  ] },
]

export const SETTINGS_PAGES: readonly SettingsPageSpec[] = SETTINGS_GROUPS.flatMap(group => group.pages)
