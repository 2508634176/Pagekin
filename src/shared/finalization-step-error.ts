import type { StepCopy } from './run-step-names'

type StepRetry = 'prompt' | 'described' | 'never' | { after: string; rerunIfSucceeded?: true }

export const CHAPTER_RESTORED_REPROJECTION_PENDING = 'CHAPTER_RESTORED_REPROJECTION_PENDING'

export const POST_PROCESS_INTERRUPTED = 'POST_PROCESS_INTERRUPTED'
export const POST_PROCESS_STEP_FAILED = 'POST_PROCESS_STEP_FAILED'

export const FINALIZATION_CONTENT_FILTERED = 'FINALIZATION_GENERATION_CONTENT_FILTERED'

const FINALIZATION_STEP_ERRORS: { code: RegExp; zh: string; en: string; ja: string; enMany?: string; retry: StepRetry }[] = [
  { code: /^FINALIZATION_GENERATION_INCOMPLETE$/, retry: 'prompt',
    zh: '这一步没生成完。', en: 'This step did not finish generating.',
    ja: 'このステップは生成の途中で止まりました。' },
  { code: /^FINALIZATION_GENERATION_(ARTIFACT_REQUIRED|OUTCOME_UNKNOWN)$/, retry: 'prompt',
    zh: '定稿已保存，这一步没拿到结果。', en: 'The chapter is final, but this step got no result.',
    ja: '定稿は保存済みですが、このステップの結果を受け取れませんでした。' },
  { code: /^FINALIZATION_GENERATION_RESULT_UNUSABLE$/, retry: 'prompt',
    zh: 'AI 返回的内容不能用。', en: 'The AI’s reply could not be used.',
    ja: 'AI の応答を使えませんでした。' },
  { code: /^FINALIZATION_GENERATION_CONTENT_FILTERED$/, retry: 'described',
    zh: '内容被模型服务拦截。请给「定稿后处理」换模型再重试。',
    en: 'The model service blocked this content. Change the model for After finalizing, then retry.',
    ja: 'モデルサービスが内容をブロックしました。「定稿後処理」のモデルを変えてから再試行してください。' },
  { code: /^GENERATION_FINALIZATION_RECOVERY_UNAVAILABLE$/, retry: 'prompt',
    zh: '旧记录不能用了，这一步没有生成。', en: 'The old record can’t be used, so this step did not run.',
    ja: '以前の記録を使えないため、このステップは生成していません。' },
  { code: /^GENERATION_DISPATCH_BLOCKED$/, retry: 'prompt',
    zh: '上一次请求还没结束，这一步没有生成。', en: 'The last request is still running, so this step did not run.',
    ja: '前回のリクエストが終わっていないため、このステップは生成していません。' },
  { code: /^GENERATION_CONTEXT_LENGTH_EXCEEDED$/, retry: 'never',
    zh: '内容太长。请给「定稿后处理」换上下文更长的模型，再重新定稿。',
    en: 'The text is too long; retrying won’t help. Choose a model with a longer context for After finalizing, then finalize again.',
    ja: '内容が長すぎるため、再試行しても変わりません。「定稿後処理」を、より長い入力に対応するモデルに変えてから定稿し直してください。' },
  { code: /^GENERATION_PROVIDER_AUTH_FAILED$/, retry: 'described',
    zh: '定稿已保存。API Key 无效或没余额，请查设置再重试。',
    en: 'The chapter is final. The API key is invalid or the account is out of credit. Check Settings, then retry.',
    ja: '定稿は保存済みです。API Key が無効か、残高が足りません。設定で確認してから再試行してください。' },
  { code: /^(ROOT_BUDGET_EXHAUSTED|USAGE_EXCEEDED_RESERVATION)$/, retry: 'never',
    zh: '这次的请求额度用完了，重试没用。请重新定稿。',
    en: 'This run’s request limit is used up; retrying won’t help. Finalize the chapter again.',
    ja: '今回のリクエスト枠を使い切ったため、再試行しても変わりません。定稿し直してください。' },
  { code: /^(FINALIZATION_GENERATION_SOURCE_CHANGED|GENERATION_FINALIZATION_SOURCE_CHANGED|GENERATION_SOURCE_CHANGED|GENERATION_SOURCE_CHANGED_MODEL|GENERATION_MODEL_CHANGED)$/, retry: 'never',
    zh: '定稿或模型设置改过，请重新定稿本章。', en: 'The final text or model settings changed. Finalize this chapter again.',
    ja: '定稿かモデル設定が変わりました。この章を定稿し直してください。' },
  { code: /^GENERATION_STORAGE_FAILED$/, retry: 'never',
    zh: '记录没存下来。请检查磁盘空间，再重新定稿本章。',
    en: 'The record was not saved. Check disk space, then finalize this chapter again.',
    ja: '記録を保存できませんでした。ディスクの空きを確認し、この章を定稿し直してください。' },
  { code: /^GENERATION_FINALIZATION_ARTIFACT_INVALID$/, retry: 'never',
    zh: '旧记录不能用了，请重新定稿本章。', en: 'The old record can’t be used. Finalize this chapter again.',
    ja: '以前の記録を使えません。この章を定稿し直してください。' },
  { code: /^FINALIZED_CHARACTER_SOURCE_CONFLICT$/, retry: 'described',
    zh: '定稿已保存，角色状态没更新。请重试，不行就到角色名单改。',
    en: 'The chapter is final, but character states were not updated. Retry, or edit them on the Cast page.',
    ja: '定稿は保存済みですが、人物の状態は未更新です。再試行するか、「登場人物一覧」で編集してください。' },
  { code: /^FINALIZED_CHARACTER_IDENTITY_REQUIRED$/, retry: 'described',
    zh: '定稿已保存，角色名对不上。请重试，或给「定稿后处理」换模型。',
    en: 'The chapter is final, but the AI’s characters don’t match the cast. Retry, or change the model for After finalizing.',
    ja: '定稿は保存済みですが、AI の返した人物が登場人物一覧と一致しません。再試行するか、「定稿後処理」のモデルを変えてください。' },
  { code: /^FINALIZED_CHARACTER_(UPDATES_INVALID|UPDATE_INVALID|EVIDENCE_MISSING|EVIDENCE_NOT_UNIQUE|EVIDENCE_INVALID|FIELD_INVALID|DUPLICATE_ID)$/, retry: 'described',
    zh: '定稿已保存，角色没更新。请重试，或给「定稿后处理」换模型。',
    en: 'The chapter is final, but character states were not updated. Retry, or change the model for After finalizing.',
    ja: '定稿は保存済みですが、人物の状態は未更新です。再試行するか、「定稿後処理」のモデルを変えてください。' },
  { code: /^FINALIZED_CHARACTER_FIELD_CONFLICT$/, retry: 'never',
    zh: '定稿已保存。角色状态中途变过，没有覆盖，请到角色名单改。',
    en: 'The chapter is final. This character’s state changed in the meantime, so it was kept. Update it on the Cast page.',
    ja: '定稿は保存済みです。途中で変わった人物の状態は上書きしていません。「登場人物一覧」で変更してください。' },
  { code: /^(GENERATION_FINALIZATION_IDENTITY_CHANGED|FINALIZED_CHARACTER_CONTEXT_CHANGED)$/, retry: 'never',
    zh: '定稿已保存，这一步没写入，别的章变了。请重新定稿本章。',
    en: 'The chapter is final, but this step was not saved because another chapter changed. Finalize this chapter again.',
    ja: '定稿は保存済みですが、別の章が変わったため、このステップは保存していません。この章を定稿し直してください。' },
  { code: /^FINALIZED_CHARACTER_ID_RETIRED$/, retry: 'never',
    zh: '定稿已保存，这一步没写入，有角色被删了。请重新定稿本章。',
    en: 'The chapter is final, but this step was not saved because one of its characters was deleted. Finalize this chapter again.',
    ja: '定稿は保存済みですが、登場人物が削除されたため、このステップは保存していません。この章を定稿し直してください。' },
  { code: /^GENERATION_FINALIZATION_NOTES_CHANGED$/, retry: 'described',
    zh: '章节要点中途变过，已保留。重试会换成新的，请先复制。',
    en: 'The chapter notes changed in the meantime and were kept. Retrying replaces them, so copy them first.',
    ja: '途中で変わった章の要点は残っています。再試行すると置き換わるため、先にコピーしてください。' },
  { code: /^KNOWLEDGE_BASE_VOLUME_UNSUPPORTED$/, retry: 'described',
    zh: '已定稿。退出书童，把作品移到 NTFS/APFS 盘后重试。',
    en: 'The chapter is final, but this drive can’t hold the knowledge base. Quit Pagekin, move the book to an NTFS or APFS drive, then open it from there and retry.',
    ja: '定稿は保存済みですが、このドライブではナレッジベースを使えません。アプリを終了し、作品を NTFS か APFS のドライブに移し、開き直してから再試行してください。' },
  { code: /^GENERATION_FINALIZATION_PREDECESSOR_REQUIRED$/, retry: { after: 'chapter_notes', rerunIfSucceeded: true },
    zh: '需要先完成「章节剧情要点」。', en: 'Chapter plot notes must finish first.',
    ja: '先に「章のプロット要点」を完了してください。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_IMPORT_REQUIRED$/, retry: { after: 'kb_import' },
    zh: '请先完成「导入知识库」。旧版本先留着。',
    en: 'Finish Import into knowledge base first. The old version is kept for now.',
    ja: '先に「ナレッジベースに取り込む」を完了してください。旧版は残してあります。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_EDITED$/, retry: 'never',
    zh: '知识库里的旧版本可能改过，没有删，写作时仍会查到。',
    en: 'The old version in the knowledge base may have been edited, so it was kept. Writing may still find it.',
    ja: 'ナレッジベースの旧版は編集された可能性があるため残しました。執筆時に検索されることがあります。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_NOT_REMOVED$/, retry: 'described',
    zh: '知识库里的旧版本没删掉，请稍后重试。',
    en: 'The old version in the knowledge base was not removed. Retry later.',
    ja: 'ナレッジベースの旧版を削除できませんでした。しばらくしてから再試行してください。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_PUBLICATION_REQUIRED$/, retry: 'described',
    zh: '请先重新写入本章的正文文件，再重试。旧文件还在。',
    en: 'Write this chapter’s manuscript file again, then retry. The old file is still there.',
    ja: 'この章の本文ファイルを書き直してから再試行してください。旧ファイルは残っています。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_KEPT(?::.*)?$/su, retry: 'described',
    zh: '旧文件{names}改过，没有删。不要了就自己删掉再重试。',
    en: 'The old file {names} was edited, so it was kept. Delete it yourself if you don’t need it, then retry.',
    enMany: 'The old files {names} were edited, so they were kept. Delete them yourself if you don’t need them, then retry.',
    ja: '旧ファイル{names}は編集されたため残しました。不要なら削除してから再試行してください。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_BUSY(?::.*)?$/su, retry: 'described',
    zh: '旧文件{names}正被占用或只读，没删掉。请处理后重试。',
    en: 'The old file {names} is in use or read-only and was not deleted. Fix that, then retry.',
    enMany: 'The old files {names} are in use or read-only and were not deleted. Fix that, then retry.',
    ja: '旧ファイル{names}は使用中か読み取り専用のため削除できませんでした。解除してから再試行してください。' },
  { code: /^FINALIZATION_REPLACED_CLEANUP_PENDING$/, retry: 'described',
    zh: '旧定稿还没清理，请重试。改过的内容会留着。',
    en: 'The old final version is not cleaned up yet. Retry; anything you edited is kept.',
    ja: '旧版の定稿がまだ片付いていません。再試行してください。編集した内容は残ります。' },
  { code: /^POST_PROCESS_INTERRUPTED$/, retry: 'described',
    zh: '这一步中途停了，请重试。', en: 'This step stopped partway. Retry it.',
    ja: 'このステップは途中で止まりました。再試行してください。' },
  { code: /^CHAPTER_RESTORED_REPROJECTION_PENDING$/, retry: 'described',
    zh: '这一章恢复后还没进知识库，请重试。',
    en: 'This restored chapter is not in the knowledge base yet. Retry to add it.',
    ja: '復元した章がまだナレッジベースにありません。再試行してください。' },
]

const IPC_PREFIX = /^Error invoking remote method '[^']+': Error: /u

const entryOf = (error: string) => FINALIZATION_STEP_ERRORS.find(item => item.code.test(error.replace(IPC_PREFIX, '')))
const retryOf = (error: string | undefined): StepRetry => (error && entryOf(error)?.retry) || 'prompt'

export function finalizationStepErrorCode(message: string): string | undefined {
  return entryOf(message) ? message.replace(IPC_PREFIX, '') : undefined
}

function detailNames(error: string): string[] {
  const detail = /^[A-Z][A-Z0-9_]*:(\[.*\])$/su.exec(error.replace(IPC_PREFIX, ''))?.[1]
  if (!detail) return []
  try {
    const parsed: unknown = JSON.parse(detail)
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

export function describeFinalizationStepError(error: string, text: (zhCNText: string, enUSText: string, jaJPText: string) => string): string | undefined {
  const entry = entryOf(error)
  if (!entry) return undefined
  const names = detailNames(error)
  const prompt = entry.retry === 'prompt'
  return text(
    entry.zh.replace('{names}', () => names.map(name => `「${name}」`).join('、')) + (prompt ? '请重试。' : ''),
    (names.length > 1 && entry.enMany ? entry.enMany : entry.en).replace('{names}', () => names.map(name => `“${name}”`).join(', ')) + (prompt ? ' Try again.' : ''),
    entry.ja.replace('{names}', () => names.map(name => `「${name}」`).join('、')) + (prompt ? '再試行してください。' : ''),
  )
}

const FINALIZE_POST_PROCESS_STEP_KEYS = ['kb_import', 'chapter_notes', 'character_cards', 'remove_replaced_knowledge', 'remove_replaced_manuscripts'] as const
export type FinalizePostProcessStepKey = typeof FINALIZE_POST_PROCESS_STEP_KEYS[number]
const CURRENT_STEPS: ReadonlySet<string> = new Set(FINALIZE_POST_PROCESS_STEP_KEYS)

export type ReplacedFinalCleanupStepKey = Extract<FinalizePostProcessStepKey, `remove_replaced_${string}`>

export const FINALIZE_POST_PROCESS_STEP_NAMES: Readonly<Record<FinalizePostProcessStepKey, StepCopy>> = {
  kb_import: ['导入知识库', 'Import into knowledge base', 'ナレッジベースに取り込む'],
  chapter_notes: ['章节剧情要点', 'Chapter plot notes', '章のプロット要点'],
  character_cards: ['角色状态更新', 'Update character state', 'キャラクターの状態を更新'],
  remove_replaced_knowledge: ['删除旧版本的知识库文档', 'Remove the replaced version from the knowledge base', '置き換えられた版をナレッジベースから削除'],
  remove_replaced_manuscripts: ['删除旧版本的正文文件', "Delete the replaced version's manuscript file", '置き換えられた版の原稿ファイルを削除'],
}

export function planFinalizationRetry(steps: Readonly<Record<string, { ok: boolean; error?: string }>>): { rows: ReadonlyMap<string, readonly string[]>; card: readonly string[]; retired: ReadonlySet<string> } {
  const entries = Object.entries(steps)
  const retired = new Set(entries.map(([key]) => key).filter(key => !CURRENT_STEPS.has(key)))
  const succeeded = new Set(entries.filter(([, step]) => step.ok).map(([key]) => key))
  const unfinished = entries.filter(([key, step]) => !step.ok && !retired.has(key)).map(([key, step]) => ({ key, retry: retryOf(step.error) }))
  const direct = new Set(unfinished.filter(step => step.retry === 'prompt' || step.retry === 'described').map(step => step.key))
  const pick = (ready: (key: string) => boolean) => unfinished
    .filter(step => direct.has(step.key) || typeof step.retry === 'object' && ready(step.retry.after))
    .map(step => step.key)
  const withSucceededPredecessors = (keys: readonly string[]) => {
    const rerun = unfinished.flatMap(step => keys.includes(step.key) && typeof step.retry === 'object' && step.retry.rerunIfSucceeded && succeeded.has(step.retry.after) ? [step.retry.after] : [])
    return entries.map(([key]) => key).filter(key => keys.includes(key) || rerun.includes(key))
  }
  return { rows: new Map(pick(key => succeeded.has(key)).map(key => [key, withSucceededPredecessors([key])])), card: withSucceededPredecessors(pick(key => succeeded.has(key) || direct.has(key))), retired }
}
