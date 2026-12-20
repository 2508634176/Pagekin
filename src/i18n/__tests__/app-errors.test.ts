import { describe, expect, it } from 'vitest'
import { appErrorMessage, archiveFailureMessage, damagedReviewCycleMessage, omittedReviewCyclesMessage, displayedErrorMessage, errorCodeOf, errorMessageForModel, failureText, importStopFailure, knownAppErrorMessage, legacyImportFailureMessage, projectDeleteFailureMessage, projectOpenFailureMessage, catalogNote } from '../app-errors'
import { shown } from './shown-locale'
import { translate } from '../core'

describe('localized application errors', () => {
  it('maps stable error codes to localized messages', () => {
    expect(appErrorMessage(shown('en-US'), { code: 'KNOWLEDGE_BASE_NATIVE_UNAVAILABLE' }))
      .toContain('a component is missing')
    expect(appErrorMessage(shown('zh-CN'), { code: 'PROJECT_NOT_OPEN' }))
      .toBe('请先打开项目。')
    expect(appErrorMessage(shown('en-US'), { errorCode: 'PROJECT_NOT_OPEN' }))
      .toBe('Open a project first.')
    expect(appErrorMessage(shown('zh-CN'), { errorCode: 'PROJECT_ROOT_REQUIRED' }))
      .toContain('.ai-novel 文件夹的作品文件夹')
    expect(appErrorMessage(shown('en-US'), { errorCode: 'PROJECT_ROOT_REQUIRED' }))
      .toContain('Choose the book folder')
    expect(appErrorMessage(shown('zh-CN'), new Error('SOURCE_CHANGED_SINCE_PROBE')))
      .toContain('作品文件正被改动')
  })

  it('explains an archive that stopped on an unsafe projection instead of showing the raw code', () => {
    expect(appErrorMessage(shown('zh-CN'), { errorCode: 'PORTABLE_UNSAFE_PROJECTION' })).toBe('没有完成，作品没变。有项数据放不进存档，请反馈给我们。')
    expect(displayedErrorMessage(shown('en-US'), new Error('PORTABLE_UNSAFE_PROJECTION'))).toContain('Not completed')
  })

  it('导出重来一次资料仍被改：说明作品没动、资料被改了、再点哪个按钮，不露原码（#744）', () => {
    const code = 'PORTABLE_EXPORT_SOURCE_CHANGED'
    expect(displayedErrorMessage(shown('zh-CN'), new Error(code))).toBe('没有导出，途中资料被改了。请再导出一次。')
    expect(displayedErrorMessage(shown('en-US'), new Error(code))).toBe('Nothing was exported: the book changed partway. Export again.')
    expect(displayedErrorMessage(shown('ja-JP'), new Error(code))).not.toContain(code)
  })

  it('导出时头像文件坏了：说明作品没动、哪类资料坏了、在哪个按钮修，不说资料被改（#744）', () => {
    const code = 'PORTABLE_EXPORT_AVATAR_DAMAGED'
    expect(displayedErrorMessage(shown('zh-CN'), new Error(code))).toBe('没有导出，作品没变。有角色头像坏了，请到角色名单重选。')
    expect(displayedErrorMessage(shown('en-US'), new Error(code))).toBe('Nothing was exported, and your book is unchanged. A character’s avatar is damaged. Choose it again on the Cast page.')
    expect(displayedErrorMessage(shown('ja-JP'), new Error(code))).not.toContain(code)
  })

  it('导出中途意外停止：说明作品没动、所选位置可能已有存档、换名再导，不露原码（#702）', () => {
    const code = 'PORTABLE_EXPORT_INTERRUPTED'
    expect(displayedErrorMessage(shown('zh-CN'), new Error(code))).toBe('导出中断，可能留下存档文件。请换个文件名再导出。')
    expect(displayedErrorMessage(shown('en-US'), new Error(code))).toBe('The export was interrupted and may have left an archive file. Export again with a new name.')
    expect(displayedErrorMessage(shown('ja-JP'), new Error(code))).not.toContain(code)
    expect(displayedErrorMessage(shown('ja-JP'), new Error(code))).not.toContain('作成されませんでした')
  })

  it.each(['PORTABLE_ARCHIVE_SOURCE_CHANGED', 'PORTABLE_ARCHIVE_SOURCE_UNSAFE'])('恢复时存档被改（%s）：不叫作者去点导出（#744）', code => {
    expect(displayedErrorMessage(shown('zh-CN'), new Error(code))).not.toContain('导出')
    expect(displayedErrorMessage(shown('en-US'), new Error(code))).not.toContain('Export')
  })

  it('shows the general explanation for an unknown error instead of its text', () => {
    expect(appErrorMessage(shown('en-US'), new Error('disk full'))).toBe(translate('en-US', 'error.unregisteredCode'))
  })
})

it.each(['KNOWLEDGE_BASE_NATIVE_UNAVAILABLE','LEGACY_VECTOR_MIGRATION_BLOCKED'])('maps knowledge preparation IPC error %s without exposing internal details', code => {
 expect(appErrorMessage(shown('en-US'),new Error(`Error invoking remote method 'generation:prepare-draft-context': Error: ${code}`)))
   .toBe(appErrorMessage(shown('en-US'),{errorCode:code}))
})

describe('generation error codes from the main process', () => {
  it.each([
    ["Error invoking remote method 'generation:commit-draft': Error: GENERATION_DRAFT_DEPENDENCY_STALE", '前一章'],
    ["Error invoking remote method 'generation:begin': Error: GENERATION_DRAFT_NOT_CURRENT", '当前稿'],
    ["Error invoking remote method 'review-revision:prepare': Error: GENERATION_REVIEW_LINEAGE_UNPROVEN", '整章重审'],
    ["Error invoking remote method 'character-proposal:list-pending-finalized': Error: GENERATION_PROJECT_SESSION_STALE", '当前作品里重做'],
    ['Error: GENERATION_REQUEST_FAILED', '请再试'],
    ["Error invoking remote method 'finalization-generation:commit': Error: FINALIZED_CHARACTER_SOURCE_CONFLICT", '定稿已保存，角色状态没更新。请重试，不行就到角色名单改。'],
    ["Error invoking remote method 'finalization-generation:commit': Error: FINALIZED_CHARACTER_FIELD_CONFLICT", '没有覆盖'],
    ["Error invoking remote method 'review-revision:prepare': Error: GENERATION_REVIEW_RESTORED_HISTORY", '恢复备份前'],
  ])('turns %s into a full sentence without the IPC wrapper', (raw, hint) => {
    for (const error of [raw, new Error(raw)]) {
      const zh = knownAppErrorMessage(shown('zh-CN'), error)
      expect(zh).toContain(hint)
      expect(zh).not.toMatch(/Error invoking|GENERATION_|FINALIZED_/u)
      expect(knownAppErrorMessage(shown('en-US'), error)).toMatch(/^[A-Z][^_]+\.$/u)
    }
  })

  it('tells the author a pre-restore review cannot drive a revision or recheck, and names the full review button (#702)', () => {
    const error = new Error("Error invoking remote method 'review-revision:prepare': Error: GENERATION_REVIEW_RESTORED_HISTORY")
    const generic = new Error('GENERATION_REVIEW_LINEAGE_UNPROVEN')
    for (const [locale, restored, button] of [['zh-CN', '恢复', '整章重审'], ['en-US', 'restore', 'full review'], ['ja-JP', '復元', '章全体をレビュー']] as const) {
      const message = knownAppErrorMessage(shown(locale), error)
      expect(message).toContain(restored)
      expect(message).toContain(button)
      expect(message).not.toBe(knownAppErrorMessage(shown(locale), generic))
    }
  })

  it('审稿或修稿交给 AI 的内容超过上限：前文、设定、蓝图已不计入，叫作者缩短本章正文或自己填的要求（#702）', () => {
    const error = new Error("Error invoking remote method 'generation:begin': Error: GENERATION_REVIEW_CONTEXT_TOO_LARGE")
    for (const [locale, notCounted, shorten] of [
      ['zh-CN', /前文|设定|蓝图/u, /正文加要求太长，请缩短/u],
      ['en-US', /earlier chapters|settings|blueprint/iu, /The chapter and your request are too long\. Shorten them/u],
      ['ja-JP', /前の章|設定|ブループリント/u, /本文と要望が長すぎます。短くして/u],
    ] as const) {
      const message = knownAppErrorMessage(shown(locale), error)!
      expect(message).not.toMatch(notCounted)
      expect(message).toMatch(shorten)
      expect(message).not.toContain('GENERATION_REVIEW_CONTEXT_TOO_LARGE')
    }
  })

  it('写作材料没能核对上（定稿回执、来源上限或旧审稿都会报）：不猜是审稿，也不叫作者再点「AI 审稿」（#702）', () => {
    const error = new Error("Error invoking remote method 'generation:resume': Error: GENERATION_MATERIAL_DECISION_INVALID")
    for (const [locale, kept, review] of [['zh-CN', '作品没变', /审稿/u], ['en-US', 'Your book is unchanged', /review/iu], ['ja-JP', '作品はそのまま', /レビュー|review/iu]] as const) {
      const message = knownAppErrorMessage(shown(locale), error)!
      expect(message).toContain(kept)
      expect(message).not.toMatch(review)
      expect(message).not.toContain('GENERATION_MATERIAL_DECISION_INVALID')
    }
  })

  it('leaves unregistered codes and prose to the caller', () => {
    expect(knownAppErrorMessage(shown('zh-CN'), "Error invoking remote method 'generation:begin': Error: GENERATION_SOMETHING_NEW")).toBeUndefined()
    expect(knownAppErrorMessage(shown('zh-CN'), '模型服务返回 HTTP 429')).toBeUndefined()
  })
})

it('does not promise that a stale-session action never ran', () => {
  const raw = "Error invoking remote method 'generation:begin': Error: GENERATION_PROJECT_SESSION_STALE"
  const zh = knownAppErrorMessage(shown('zh-CN'), raw)!, en = knownAppErrorMessage(shown('en-US'), raw)!
  expect(zh).toContain('结果用不了')
  expect(zh).not.toMatch(/没有执行|未执行/u)
  expect(en).toContain('result')
  expect(en).not.toMatch(/did not run|was not run/iu)
})

it.each(['GENERATION_MODEL_CHANGED', 'GENERATION_IMPORT_MODEL_CHANGED', 'GENERATION_SOURCE_CHANGED_MODEL'])('explains %s mid-generation instead of falling back to the raw code', code => {
  const wrapped = `Error invoking remote method 'generation:execute': Error: ${code}`
  expect(knownAppErrorMessage(shown('zh-CN'), wrapped)).toContain('模型设置中途改过')
  expect(knownAppErrorMessage(shown('en-US'), wrapped)).toContain('model settings changed')
})

it.each([
  ['GENERATION_SKILL_BUNDLE_DAMAGED', '重装', 'Install it again'],
  ['GENERATION_FINALIZATION_RECOVERY_UNAVAILABLE', '生成记录已变化', 'generation record changed'],
])('explains %s instead of falling back to the raw code', (code, zh, en) => {
  const wrapped = `Error invoking remote method 'generation:execute': Error: ${code}`
  expect(knownAppErrorMessage(shown('zh-CN'), wrapped)).toContain(zh)
  expect(knownAppErrorMessage(shown('en-US'), wrapped)).toContain(en)
})

it.each(['GENERATION_DRAFT_NOT_CURRENT', 'GENERATION_FINALIZED_SOURCE_NOT_CURRENT'])('does not promise that %s happened before any model request', code => {
  const raw = `Error invoking remote method 'generation:commit-draft': Error: ${code}`
  expect(knownAppErrorMessage(shown('zh-CN'), raw)).not.toMatch(/没有调用模型|未调用模型/u)
  expect(knownAppErrorMessage(shown('en-US'), raw)).not.toMatch(/no model request/iu)
})

it('does not blame a book switch when the request carried no session at all', () => {
  const raw = "Error invoking remote method 'generation:begin': Error: GENERATION_PROJECT_SESSION_REQUIRED"
  const zh = knownAppErrorMessage(shown('zh-CN'), raw)!, en = knownAppErrorMessage(shown('en-US'), raw)!
  expect(zh).toContain('重新打开')
  expect(zh).not.toContain('已切换')
  expect(en).not.toMatch(/switched/iu)
})

it.each([
  'GENERATION_SOURCE_CHANGED_DURING_SNAPSHOT',
  'GENERATION_ASSET_CHANGED_DURING_SNAPSHOT',
  'GENERATION_REVIEW_CONTEXT_CHANGED',
  'GENERATION_AUTHOR_DRAFT_CHANGED',
])('explains %s as a mid-run source change', code => {
  const wrapped = `Error invoking remote method 'generation:begin': Error: ${code}`
  expect(knownAppErrorMessage(shown('zh-CN'), wrapped)).toBe(knownAppErrorMessage(shown('zh-CN'), 'GENERATION_SOURCE_CHANGED'))
  expect(knownAppErrorMessage(shown('en-US'), wrapped)).toBe(knownAppErrorMessage(shown('en-US'), 'GENERATION_SOURCE_CHANGED'))
})

it('审修前文变化（GENERATION_REVIEW_HISTORY_CHANGED）：不限定阶段、说明草稿未改并统一三语术语（#1394）', () => {
  const wrapped = "Error invoking remote method 'review-revision:prepare': Error: GENERATION_REVIEW_HISTORY_CHANGED"
  for (const [locale, expected, required, forbidden] of [
    ['zh-CN', '没能继续，草稿没改。前文已变化，请先定稿前文或重写本章。', [/草稿没改/u, /定稿/u, /重写/u], /生成期间|没有保存|没能开始|GENERATION_/u],
    ['en-US', 'Not finished; your draft is unchanged. An earlier chapter this draft depends on changed. Finalize it or rewrite this chapter.', [/draft is unchanged/u, /rewrite/u], /Not saved|while generating|regenerate|GENERATION_/iu],
    ['ja-JP', '完了できませんでした。草稿は変更されていません。参照していた前の章が変わっています。対象の章を定稿するか、この章を書き直してください。', [/草稿は変更されていません/u, /定稿/u, /書き直し/u], /保存されていません|確定|再生成|GENERATION_/u],
  ] as const) {
    const message = knownAppErrorMessage(shown(locale), wrapped)!
    expect(message).toBe(expected)
    for (const pattern of required) expect(message).toMatch(pattern)
    expect(message).not.toMatch(forbidden)
  }
})

it.each(['CHARACTER_ID_REVISION_CONFLICT', 'CHARACTER_ID_UNKNOWN'])('explains %s without assuming a proposal is open', code => {
  expect(knownAppErrorMessage(shown('en-US'), code)).not.toMatch(/proposal/iu)
  expect(knownAppErrorMessage(shown('zh-CN'), code)).not.toContain('提议')
})

describe('project session and external file errors from the main process (#474 B4)', () => {
  it.each([
    ["Error invoking remote method 'db:draft-list': ProjectSessionStaleError: PROJECT_SESSION_DATABASE_MISMATCH", 'the book was switched'],
    ['ProjectSessionStaleError: PROJECT_SESSION_STALE', 'the book was switched'],
    ["Error invoking remote method 'kb:stats': Error: PROJECT_SESSION_REQUIRED", 'Reopen the book'],
    ['Error: PROJECT_CONTEXT_CHANGED', 'the book was switched'],
    ["Error invoking remote method 'project:create': Error: EXTERNAL_FILE_GRANT_EXPIRED", 'Choose it again'],
  ])('explains %s in English without the wrapper or the code', (raw, english) => {
    expect(appErrorMessage(shown('en-US'), raw)).toContain(english)
    expect(appErrorMessage(shown('en-US'), raw)).not.toMatch(/Error|PROJECT_|EXTERNAL_/u)
    expect(appErrorMessage(shown('zh-CN'), raw)).not.toMatch(/[A-Z]{3,}_/u)
  })

  it('translates a registered code thrown by a dialog handler; plain renderer text is not shown', () => {
    const exists = new Error("Error invoking remote method 'dialog:select-project-archive-export': Error: PROJECT_ARCHIVE_TARGET_EXISTS")
    expect(displayedErrorMessage(shown('en-US'), exists)).toBe('The target file already exists. Choose another file name; project archives never overwrite existing files.')
    expect(displayedErrorMessage(shown('zh-CN'), exists)).toBe('目标文件已存在，请选择其他文件名。项目存档不会覆盖已有文件。')
    expect(displayedErrorMessage(shown('en-US'), new Error('Could not open the archive.'))).toBe(translate('en-US', 'error.unregisteredCode'))
  })
})

describe('显示处统一的报错说明（#474 渲染层消费处）', () => {
  it.each(['zh-CN', 'en-US'] as const)('%s：剥掉通道与类名前缀再认码，认不出的和没有内容的都用兜底', locale => {
    const stale = knownAppErrorMessage(shown(locale), 'PROJECT_SESSION_STALE')!
    for (const raw of [
      'PROJECT_SESSION_STALE',
      'Error: PROJECT_SESSION_STALE',
      new Error('PROJECT_SESSION_STALE'),
      new Error("Error invoking remote method 'kb:clear-all': Error: PROJECT_SESSION_STALE"),
      { errorCode: 'PROJECT_SESSION_STALE' },
    ]) expect(displayedErrorMessage(shown(locale), raw, '兜底')).toBe(stale)
    expect(displayedErrorMessage(shown(locale), "Error invoking remote method 'fs:read': Error: EBUSY: resource busy", '兜底')).toBe('兜底')
    expect(displayedErrorMessage(shown(locale), new Error("Error invoking remote method 'fs:read': TypeError: boom"), '兜底')).toBe('兜底')
    expect(displayedErrorMessage(shown(locale), '模型服务返回 HTTP 429', '兜底')).toBe('兜底')
    for (const empty of [undefined, null, '', '  ', new Error('')]) expect(displayedErrorMessage(shown(locale), empty, '兜底')).toBe('兜底')
    expect(displayedErrorMessage(shown(locale), { message: '磁盘只读' }, '兜底')).toBe('兜底')
    expect(displayedErrorMessage(shown(locale), { success: false }, '兜底')).toBe('兜底')
  })

  const unregistered = 'ERR_L1_NEVER_REGISTERED_PROBE'
  const codeShaped = [
    unregistered,
    `Error: ${unregistered}`,
    new Error(unregistered),
    new Error(`Error invoking remote method 'project-archive:export': Error: ${unregistered}`),
    { message: unregistered },
  ]
  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('%s：未登记的码不原样给作者看，换成这种界面语言的通用说明（#702）', locale => {
    const general = translate(locale, 'error.unregisteredCode')
    for (const raw of codeShaped) {
      expect(displayedErrorMessage(shown(locale), raw)).toBe(general)
      expect(appErrorMessage(shown(locale), raw)).toBe(general)
    }
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('%s：未登记的码有调用处自己的说明时用它', locale => {
    expect(displayedErrorMessage(shown(locale), new Error(unregistered), '草稿保存失败')).toBe('草稿保存失败')
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('%s：不是码形的原文也不显示，换成通用说明', locale => {
    const general = translate(locale, 'error.unregisteredCode')
    for (const raw of ['模型服务返回 HTTP 429', new Error('Could not save the draft.'), `Error: ${unregistered}: 第 3 章`, 'ENOENT']) {
      expect(displayedErrorMessage(shown(locale), raw)).toBe(general)
    }
  })

  it('回给模型的工具结果保留未登记的码，便于模型和排查读到原因', () => {
    expect(errorMessageForModel('zh-CN', new Error(`Error invoking remote method 'fs:read': Error: ${unregistered}`))).toBe(unregistered)
    expect(errorMessageForModel('en-US', unregistered)).toBe(unregistered)
  })

  it.each(['zh-CN', 'en-US'] as const)('%s：选好的文件夹在使用前被移动或替换时，不把 EXTERNAL_FILE_GRANT_TARGET_CHANGED 交给作者', locale => {
    const message = displayedErrorMessage(shown(locale), 'Error: EXTERNAL_FILE_GRANT_TARGET_CHANGED')
    expect(message).not.toMatch(/EXTERNAL_FILE_GRANT|Error:/u)
    expect(appErrorMessage(shown(locale), 'Error: EXTERNAL_FILE_GRANT_TARGET_CHANGED')).toBe(message)
  })
})

describe('cast, blueprint and draft errors from the main process (#474 B2)', () => {
  it.each([
    ['Error: DRAFT_FINALIZED_READ_ONLY', 'This chapter is finalized', '这一章已经定稿'],
    ['Error: CHARACTER_ROSTER_REVISION_STALE', 'the cast just changed', '角色名单刚被改过'],
    ['Error: CHARACTER_ROSTER_RELATIONSHIP_TARGET_UNKNOWN', 'Choose a character in the cast', '请选名单里的角色'],
    ["Error invoking remote method 'db:blueprint-character-sync-complete': Error: BLUEPRINT_CHARACTER_SYNC_ROSTER_NOT_READY", 'Repair the old character data first', '请先按角色名单的提示修复'],
  ])('explains %s in the interface language without the code', (raw, english, chinese) => {
    expect(displayedErrorMessage(shown('en-US'), new Error(raw))).toContain(english)
    expect(displayedErrorMessage(shown('en-US'), new Error(raw))).not.toMatch(/[A-Z]{3,}_|\p{Script=Han}/u)
    expect(displayedErrorMessage(shown('zh-CN'), new Error(raw))).toContain(chinese)
    expect(displayedErrorMessage(shown('zh-CN'), new Error(raw))).not.toMatch(/[A-Z]{3,}_/u)
  })
})

describe('knowledge base and search index errors from the main process (#474 B3)', () => {
  it.each([
    ['KNOWLEDGE_BASE_COPY_CHANGED', 'Reopen it, then edit', '请重新打开再改'],
    ['EMBEDDING_RESPONSE_INVALID', 'result is unusable', '结果不能用'],
    ["Error invoking remote method 'kb:search': Error: EMBEDDING_SPACE_REGISTRY_INVALID", 'search index is damaged', '检索索引坏了'],
    ['Error: EMBEDDING_SPACE_UNREGISTERED_DATA', 'search index is damaged', '检索索引坏了'],
  ])('explains %s in the interface language without the code', (raw, english, chinese) => {
    expect(appErrorMessage(shown('en-US'), raw)).toContain(english)
    expect(appErrorMessage(shown('en-US'), raw)).not.toMatch(/[A-Z]{3,}_|\p{Script=Han}/u)
    expect(appErrorMessage(shown('zh-CN'), raw)).toContain(chinese)
    expect(appErrorMessage(shown('zh-CN'), raw)).not.toMatch(/[A-Z]{3,}_/u)
  })

  it('prefers the code of a result whose error text was written in the system language', () => {
    const blocked = {
      success: false,
      errorCode: 'LEGACY_VECTOR_MIGRATION_BLOCKED',
      error: '旧知识库数据要修复。请修好 vectors.json 再试。',
    }
    expect(knownAppErrorMessage(shown('en-US'), blocked)).toContain('The old knowledge base data must be repaired')
  })
})

describe('model, model settings and MCP errors from the main process (#474 B6)', () => {
  it.each([
    ['Error: LLM_GLOBAL_CONFIG_CORRUPT', 'config.json is damaged', 'config.json 坏了'],
    ['Error: LLM_DEFAULT_MODEL_ROLLBACK_FAILED', 'model was not deleted', '模型没删掉'],
    ['Error: LLM_STAGE_MODEL_UNAVAILABLE', 'no longer available', '不能用了'],
    ['Error: LLM_STAGE_MODEL_REQUEST_INVALID', 'stage setting was not saved', '分工设置没有保存'],
    ['ModelExecutionLeaseError: MODEL_ENDPOINT_INVALID', 'Base URL is wrong', 'Base URL 填错了'],
    ['GENERATION_KIMI_TEMPERATURE_INVALID', 'temperature from 0 to 1', '温度只能填 0 到 1'],
    ['MCP_CONFIG_INVALID', 'MCP configuration is damaged', 'MCP 配置坏了'],
    ['MCP_CONNECT_FAILED', 'Can’t connect to the MCP server', '连不上 MCP 服务器'],
    ['Error: MCP_REQUEST_TIMEOUT', 'is not responding', '没有回应'],
  ])('explains %s in the interface language without the code', (raw, english, chinese) => {
    expect(appErrorMessage(shown('en-US'), raw)).toContain(english)
    expect(appErrorMessage(shown('en-US'), raw)).not.toMatch(/[A-Z]{3,}_|\p{Script=Han}/u)
    expect(appErrorMessage(shown('zh-CN'), raw)).toContain(chinese)
    expect(appErrorMessage(shown('zh-CN'), raw)).not.toMatch(/[A-Z]{3,}_/u)
  })
})

it('names the output limit setting by its field label when that setting is invalid', () => {
  expect(appErrorMessage(shown('zh-CN'), { errorCode: 'MODEL_OUTPUT_LIMIT_INVALID' })).toContain('最大输出 Tokens')
  expect(appErrorMessage(shown('en-US'), { errorCode: 'MODEL_OUTPUT_LIMIT_INVALID' })).toContain('Max output tokens')
})

describe('import generation stops (#537)', () => {
  it('reads app codes but not platform error codes such as ENOENT', () => {
    expect(errorCodeOf(new Error('GENERATION_STORAGE_FAILED'))).toBe('GENERATION_STORAGE_FAILED')
    expect(errorCodeOf(Object.assign(new Error('open failed'), { code: 'ENOENT' }))).toBeUndefined()
  })

  const nextStep = { 'zh-CN': /「小说拆解与仿写」继续导入。$/u, 'en-US': /[Cc]ontinue the import in Novel breakdown & imitation\.$/u } as const
  const blocked = ['GENERATION_DISPATCH_BLOCKED', 'GENERATION_PARENT_INVALID'] as const

  it.each(['zh-CN', 'en-US'] as const)('tells a request limit, an active-time stop and a blocked generation apart in %s, without codes, and names the only way to finish', locale => {
    const requestLimit = failureText(shown(locale), importStopFailure('ROOT_BUDGET_EXHAUSTED'))
    const activeTime = failureText(shown(locale), importStopFailure('ROOT_BUDGET_EXHAUSTED', true))
    const blockedMessages = blocked.map(code => failureText(shown(locale), importStopFailure(code)))
    const previousAttempt = failureText(shown(locale), importStopFailure('GENERATION_IMPORT_PREVIOUS_ATTEMPT_INCOMPLETE'))
    const storage = failureText(shown(locale), importStopFailure('GENERATION_STORAGE_FAILED', true))
    const all = [requestLimit, activeTime, ...blockedMessages, previousAttempt, storage]
    for (const message of all) {
      expect(message).toBeTruthy()
      expect(message).not.toMatch(/[A-Z]{3,}_[A-Z]/u)
      expect(message).toMatch(nextStep[locale])
      expect(message).not.toBe(knownAppErrorMessage(shown(locale), 'GENERATION_DISPATCH_BLOCKED'))
    }
    expect(new Set([requestLimit, activeTime, blockedMessages[0], previousAttempt, storage]).size).toBe(5)
    expect(storage).not.toBe(knownAppErrorMessage(shown(locale), 'GENERATION_STORAGE_FAILED'))
    expect(new Set(blockedMessages).size).toBe(1)
    if (locale === 'en-US') for (const message of all) expect(message).not.toMatch(/\p{Script=Han}/u)
  })

  it('does not claim the request count ran out when a stop before sending may be the running time', () => {
    expect(failureText(shown('zh-CN'), importStopFailure('ROOT_BUDGET_EXHAUSTED'))).toMatch(/^次数或时长用完/u)
    expect(failureText(shown('en-US'), importStopFailure('ROOT_BUDGET_EXHAUSTED'))).toMatch(/^The import reached its request or time limit/u)
  })

  it.each(['zh-CN', 'en-US'] as const)('tells an author-manuscript inference stop in %s what is saved and that Continue import resumes it, without Start over', locale => {
    const stops: [string, boolean][] = [['ROOT_BUDGET_EXHAUSTED', false], ['ROOT_BUDGET_EXHAUSTED', true], ['GENERATION_DISPATCH_BLOCKED', false],
      ['GENERATION_STORAGE_FAILED', true], ['GENERATION_IMPORT_PREVIOUS_ATTEMPT_INCOMPLETE', false]]
    const saved = { 'zh-CN': /^原稿(?:已保存|在)，/u, 'en-US': /^The manuscript is saved/u }[locale]
    const resume = { 'zh-CN': /「小说拆解与仿写」继续(?:导入)?。$/u, 'en-US': /[Cc]ontinue (?:the import )?in Novel breakdown & imitation\.$/u }[locale]
    const startOver = { 'zh-CN': /重新开始/u, 'en-US': /Start over/u }[locale]
    for (const [code, inFlight] of stops) {
      const author = failureText(shown(locale), importStopFailure(code, inFlight, 'author-manuscript'))
      const reference = failureText(shown(locale), importStopFailure(code, inFlight))
      expect(author).toMatch(saved)
      expect(author).toMatch(resume)
      expect(author).not.toMatch(startOver)
      expect(author).not.toMatch(/[A-Z]{3,}_[A-Z]/u)
      expect(reference).toMatch(nextStep[locale])
      expect(failureText(shown(locale), importStopFailure(code, inFlight, 'reference'))).toBe(reference)
    }
  })

  it.each(['GENERATION_PROVIDER_FAILED', 'IMPORT_RUN_EXECUTION_STALE', 'DEADLINE_EXHAUSTED', 'GENERATION_DIRECTORY_CONTINUATION_BLOCKED'])('leaves %s to the shared explanation', code => {
    expect(importStopFailure(code)).toBeUndefined()
  })

  it.each(['GENERATION_PARENT_INVALID', 'GENERATION_IMPORT_PREVIOUS_ATTEMPT_INCOMPLETE'])('registers a readable explanation for %s', code => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const message = knownAppErrorMessage(shown(locale), `Error invoking remote method 'generation:begin': Error: ${code}`)
      expect(message).toBeTruthy()
      expect(message).not.toBe(knownAppErrorMessage(shown(locale), 'GENERATION_DISPATCH_BLOCKED'))
    }
  })

  it.each(['ROOT_BUDGET_EXHAUSTED', 'GENERATION_DISPATCH_BLOCKED', 'GENERATION_DIRECTORY_CONTINUATION_BLOCKED'])('keeps the shared explanation of %s for other generation paths', code => {
    expect(knownAppErrorMessage(shown('zh-CN'), code)).toBe('这项生成已停止或用完额度。需要时请重新生成。')
  })
})

describe('导入旧项目副本的拒绝原因', () => {
  const FALLBACK = '导入出错'
  it.each([
    ['LEGACY_IMPORT_PATH_INVALID', '选择已失效'],
    ['LEGACY_IMPORT_TARGET_EXISTS', '同名文件夹'],
    ['LEGACY_IMPORT_PATH_OVERLAP', '不能互相包含'],
    ['PROJECT_STORAGE_PATH_UNSUPPORTED', '位置太深'],
    ['LEGACY_IMPORT_UNSUPPORTED_SOURCE', '导不进来'],
    ['LEGACY_IMPORT_UNMAPPED_ASSET', '缺了或多了'],
    ['LEGACY_IMPORT_INVALID_MANIFEST', '缺了或多了'],
    ['LEGACY_IMPORT_UNSAFE_PATH', '链接文件'],
    ['LEGACY_IMPORT_TARGET_UNSAFE_PATH', '副本位置'],
    ['LEGACY_IMPORT_SOURCE_CHANGED', '正被占用'],
    ['LEGACY_IMPORT_COPY_CHANGED', '正被占用'],
    ['LEGACY_IMPORT_KNOWLEDGE_ORIGINAL_UNAVAILABLE', '知识库'],
    ['LEGACY_IMPORT_KNOWLEDGE_ORIGINAL_INVALID', '知识库'],
    ['LEGACY_IMPORT_IO_FAILED', '磁盘空间和权限'],
    ['LEGACY_IMPORT_SQLITE_CONTENT_CHANGED', FALLBACK],
    ['LEGACY_IMPORT_SQLITE_VERIFICATION_FAILED', FALLBACK],
    ['LEGACY_IMPORT_AVATAR_UNRESOLVED', FALLBACK],
    ['LEGACY_IMPORT_AVATAR_INVALID', FALLBACK],
    ['LEGACY_IMPORT_VECTOR_INVALID', FALLBACK],
    ['LEGACY_IMPORT_IDENTITY_INVALID', FALLBACK],
    ['LEGACY_IMPORT_HISTORY_INVALID', FALLBACK],
    ['LEGACY_IMPORT_HISTORY_FREEZE_INVALID', FALLBACK],
    ['LEGACY_IMPORT_HISTORY_AUTHORITY_INVALID', FALLBACK],
    ['LEGACY_IMPORT_ROSTER_UNAVAILABLE', FALLBACK],
    ['VECTOR_MIGRATION_NOT_REGISTERED_ANYWHERE', FALLBACK],
  ])('%s 的说明先讲原文件没动，再讲原因，不露码', (code, reason) => {
    const message = legacyImportFailureMessage(shown('zh-CN'), code)
    expect(message.startsWith('没导入，旧项目没动。')).toBe(true)
    expect(message).toContain(reason)
    expect(message).not.toContain(code)
  })

  it('选的不是旧项目：只说用哪个入口', () => {
    expect(legacyImportFailureMessage(shown('zh-CN'), 'LEGACY_IMPORT_NOT_LEGACY_PROJECT')).toBe('这不是旧项目。原稿用「小说拆解与仿写」，作品用「打开作品」。')
  })

  it('英文也给完整说明', () => {
    expect(legacyImportFailureMessage(shown('en-US'), 'LEGACY_IMPORT_IO_FAILED'))
      .toMatch(/^Nothing was imported\. The old project is unchanged\. .*permissions/u)
  })
})

describe('日文界面的已登记错误', () => {
  it('按日文目录说明，句子之间不加空格；没有内容时用日文的通用说明', () => {
    expect(legacyImportFailureMessage(shown('ja-JP'), 'LEGACY_IMPORT_IO_FAILED'))
      .toMatch(/^取り込まれていません。旧プロジェクトは変更されていません。[^ ]/u)
    expect(failureText(shown('ja-JP'), importStopFailure('GENERATION_STORAGE_FAILED', false, 'author-manuscript')))
      .toMatch(/保存できませんでした。ディスク/u)
    expect(displayedErrorMessage(shown('ja-JP'), 'PROJECT_NOT_OPEN')).toBe('先にプロジェクトを開いてください。')
    expect(displayedErrorMessage(shown('ja-JP'), '')).toBe(translate('ja-JP', 'error.unregisteredCode'))
  })
})

describe('damagedReviewCycleMessage', () => {
  it.each([
    ['zh-CN', { chapterNumber: 2, chapterTitle: '沉船', inTrash: false }, '没有完成，作品没变。第 2 章「沉船」有条审稿记录坏了，请反馈给我们。'],
    ['zh-CN', { chapterNumber: 2, chapterTitle: '沉船', inTrash: true }, '没有完成，作品没变。回收站里第 2 章「沉船」有条审稿记录坏了，请反馈给我们。'],
    ['en-US', { chapterNumber: 2, chapterTitle: '', inTrash: false }, 'Not completed, and your book is unchanged. Chapter 2 has a damaged review record. Please report this to us.'],
    ['zh-CN', { chapterNumber: null, chapterTitle: '', inTrash: false }, '没有完成，作品没变。有项数据放不进存档，请反馈给我们。'],
  ] as const)('%s：只写章号、章名和是否在回收站，不写稿的版本和删除时间（#702）', (locale, damaged, expected) => {
    expect(damagedReviewCycleMessage(shown(locale), damaged)).toBe(expected)
  })
})

describe('archiveFailureMessage', () => {
  it.each([
    ['PORTABLE_PATH_UNSAFE', 'Nothing was exported, and your book is unchanged. A file name can’t go into the archive. Please report this to us.'],
    ['PORTABLE_KNOWLEDGE_INVALID', 'Nothing was exported, and your book is unchanged. A knowledge base entry is damaged. Please report this to us.'],
  ])('英文界面导出报 %s：说出是哪类内容，不露原码（#723）', (code, expected) => {
    expect(archiveFailureMessage(shown('en-US'), 'export', code)).toBe(expected)
  })

  it.each([
    ['export', 'PORTABLE_TARGET_INSIDE_SOURCE', '没有导出，存档不能放进作品文件夹。请换个位置。'],
    ['export', 'PORTABLE_ASSET_MISSING', '没有导出，作品文件不见了。请重新打开作品再试。'],
    ['export', 'PORTABLE_ARCHIVE_PUBLISH_UNSUPPORTED', '没有导出，这个位置存不了。请先导出到本机，再复制过去。'],
    ['export', 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE', '这里写不进去，没有导出。请换个位置。'],
    ['export', 'PORTABLE_EXPORT_FAILED', '没有导出，作品没变。请再试，还不行请反馈给我们。'],
    ['restore', 'PORTABLE_RESTORE_INVALID', '没有恢复，存档坏了或没下载完。请换一个存档。'],
    ['restore', 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE', '这里写不进去，请换个文件夹。没恢复完的副本可以删掉。'],
    ['restore', 'PORTABLE_RESTORE_UNSAFE_TARGET', '这里不能安全写入，请换个文件夹。没恢复完的副本可以删。'],
    ['restore', 'PORTABLE_GRANT_INVALID', '没有恢复，选择已失效。请重新选择存档和文件夹。'],
    ['restore', 'PORTABLE_RESTORE_ARCHIVE_MISSING', '没有恢复，找不到这个存档。请重新选择。'],
    ['restore', 'PORTABLE_RESTORE_ARCHIVE_UNREADABLE', '没有恢复，存档读不了或正被占用。请换一个存档。'],
    ['export', 'PORTABLE_EXPORT_SOURCE_UNREADABLE', '没有导出，作品文件读不了。请稍后再试，或检查文件权限。'],
    ['restore', 'PORTABLE_RESTORE_FAILED', '恢复出错，请再试，还不行请反馈。没恢复完的副本可以删掉。'],
  ] as const)('中文界面%s报 %s：说清原因和下一步，不露原码（#702）', (operation, code, expected) => {
    expect(archiveFailureMessage(shown('zh-CN'), operation, code)).toBe(expected)
  })

  it.each([
    ['export', 'PORTABLE_TARGET_INSIDE_SOURCE', "Nothing was exported: the archive can’t go inside the book folder. Choose another location."],
    ['restore', 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE', 'Can’t write here. Choose another folder. You can delete any unfinished copy.'],
    ['restore', 'PORTABLE_RESTORE_UNSAFE_TARGET', 'This folder is not safe to write to. Choose another one. You can delete any unfinished copy.'],
    ['restore', 'PORTABLE_GRANT_INVALID', 'Nothing was restored: your selection expired. Choose the archive and folder again.'],
    ['restore', 'PORTABLE_RESTORE_ARCHIVE_MISSING', 'Nothing was restored: the archive can’t be found. Choose it again.'],
    ['restore', 'PORTABLE_RESTORE_ARCHIVE_UNREADABLE', 'Nothing was restored: the archive can’t be read or is in use. Choose another one.'],
    ['export', 'PORTABLE_EXPORT_SOURCE_UNREADABLE', 'Nothing was exported: the book files can’t be read. Try again later, or check file permissions.'],
    ['restore', 'PORTABLE_RESTORE_FAILED', 'The restore failed. Try again; if it keeps happening, please report this to us. You can delete any unfinished copy.'],
  ] as const)('英文界面%s报 %s：说清原因和下一步，不露原码（#702）', (operation, code, expected) => {
    expect(archiveFailureMessage(shown('en-US'), operation, code)).toBe(expected)
  })

  it.each([
    ['PORTABLE_GRANT_INVALID', '復元されていません。選択が無効になりました。アーカイブとフォルダーを選び直してください。'],
    ['PORTABLE_RESTORE_ARCHIVE_MISSING', '復元されていません。アーカイブが見つかりません。選び直してください。'],
    ['PORTABLE_RESTORE_ARCHIVE_UNREADABLE', '復元されていません。アーカイブを読めないか、使用中です。別のものを選んでください。'],
    ['PORTABLE_ARCHIVE_TARGET_UNWRITABLE', 'ここには書き込めません。別のフォルダーを選んでください。途中のコピーは削除してかまいません。'],
    ['PORTABLE_RESTORE_UNSAFE_TARGET', 'ここには安全に書き込めません。別のフォルダーを選んでください。途中のコピーは削除してかまいません。'],
    ['PORTABLE_RESTORE_FAILED', '復元に失敗しました。もう一度試し、直らなければご報告ください。途中のコピーは削除してかまいません。'],
  ] as const)('日文界面恢复报 %s：说清原因和下一步，不露原码（#702）', (code, expected) => {
    expect(archiveFailureMessage(shown('ja-JP'), 'restore', code)).toBe(expected)
  })

  it('日文界面导出时作品文件读不了：说是作品文件被占用，不叫作者换位置（#702）', () => {
    expect(archiveFailureMessage(shown('ja-JP'), 'export', 'PORTABLE_EXPORT_SOURCE_UNREADABLE')).toBe('書き出されていません。作品のファイルを読み込めません。少し待つか、ファイルの権限を確認してください。')
  })
})

describe('恢复报错只在确定还没建副本文件夹时才说没有恢复（#702）', () => {
  const locales = ['zh-CN', 'en-US', 'ja-JP'] as const
  const noCopy = { 'zh-CN': '没有恢复', 'en-US': 'Nothing was restored', 'ja-JP': '復元されていません' }
  const unfinished = { 'zh-CN': '没恢复完的副本', 'en-US': 'unfinished copy', 'ja-JP': '途中のコピー' }
  const beforeInstall = [
    'PORTABLE_ARCHIVE_SOURCE_CHANGED', 'PORTABLE_ARCHIVE_SOURCE_UNSAFE', 'PORTABLE_ARCHIVE_INVALID', 'PORTABLE_RESTORE_INVALID',
    'PORTABLE_SCHEMA_UNSUPPORTED', 'PORTABLE_GRANT_INVALID', 'PORTABLE_RESTORE_ARCHIVE_MISSING', 'PORTABLE_RESTORE_ARCHIVE_UNREADABLE',
  ]
  const mayFollowInstall = ['PORTABLE_ARCHIVE_TARGET_UNWRITABLE', 'PORTABLE_RESTORE_UNSAFE_TARGET', 'PORTABLE_RESTORE_FAILED']

  it.each(locales.flatMap(locale => beforeInstall.map(code => [locale, code] as const)))(
    '%s 界面 %s 只会在建副本文件夹前出现：仍说没有新建副本', (locale, code) => {
      expect(archiveFailureMessage(shown(locale), 'restore', code).startsWith(noCopy[locale])).toBe(true)
    })

  it.each(locales.flatMap(locale => mayFollowInstall.map(code => [locale, code] as const)))(
    '%s 界面 %s 可能在副本装到一半时出现：不说没有新建副本，提醒所选文件夹里可能有没恢复完的副本', (locale, code) => {
      const message = archiveFailureMessage(shown(locale), 'restore', code)
      expect(message).not.toContain(noCopy[locale])
      expect(message).toContain(unfinished[locale])
    })

  it.each(locales)('%s 界面云端恢复失败（装到一半也报这个码）：不说没有新建副本', locale => {
    const message = displayedErrorMessage(shown(locale), 'CLOUD_BACKUP_RESTORE_FAILED')
    expect(message).not.toContain(noCopy[locale])
    expect(message).toContain(unfinished[locale])
  })

  it.each(locales)('%s 界面云端世代来自新版本（解包时就拒绝）：说没有新建副本', locale => {
    expect(displayedErrorMessage(shown(locale), 'CLOUD_BACKUP_RESTORE_ARCHIVE_NEWER').startsWith(noCopy[locale])).toBe(true)
  })

  it.each(locales)('%s 界面云端恢复时所选文件夹写不进（装到一半也会报）：不说没有新建副本', locale => {
    const message = displayedErrorMessage(shown(locale), 'CLOUD_BACKUP_RESTORE_TARGET_UNWRITABLE')
    expect(message).not.toContain(noCopy[locale])
    expect(message).toContain(unfinished[locale])
  })
})

describe('云备份已有的说明不变（#702）', () => {
  it.each([
    ['zh-CN', '连不上代理，请到「设置 → 网络代理」检查或关闭。'],
    ['en-US', 'Can’t reach the proxy. Check it or turn it off in Settings > Network proxy.'],
    ['ja-JP', 'プロキシに接続できません。「設定 → ネットワークプロキシ」で確認するか、オフにしてください。'],
  ] as const)('%s 界面代理连不上', (locale, expected) => {
    expect(displayedErrorMessage(shown(locale), 'CLOUD_BACKUP_PROXY_UNREACHABLE')).toBe(expected)
  })

  it.each([
    ['zh-CN', '代理要求登录，请到「设置 → 网络代理」换成不用登录的。'],
    ['en-US', 'The proxy needs a login. Switch to one without a login in Settings > Network proxy.'],
    ['ja-JP', 'プロキシにログインが必要です。「設定 → ネットワークプロキシ」でログイン不要のものに変えてください。'],
  ] as const)('%s 界面代理要求登录，测试模型和云备份同一句', (locale, expected) => {
    for (const code of ['PROXY_LOGIN_REQUIRED', 'CLOUD_BACKUP_PROXY_LOGIN_REQUIRED']) expect(displayedErrorMessage(shown(locale), code)).toBe(expected)
  })
})

describe('omittedReviewCyclesMessage', () => {
  it.each([
    ['zh-CN', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }], '第 2 章「沉船」有条审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['zh-CN', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: true }], '回收站里第 2 章「沉船」有条审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['en-US', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }], 'A damaged review record in Chapter 2 "沉船" was left out of the archive. The text and other reviews are included.'],
    ['ja-JP', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }], '第2章「沉船」のレビュー記録が破損していたため、アーカイブに含めませんでした。本文とその他のレビュー内容は含まれています。'],
    ['zh-CN', [{ chapterNumber: 5, chapterTitle: '', inTrash: false }, { chapterNumber: 2, chapterTitle: '沉船', inTrash: true }, { chapterNumber: 5, chapterTitle: '', inTrash: false }],
      '第 5 章、回收站里第 2 章「沉船」有审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['en-US', [{ chapterNumber: 2, chapterTitle: '', inTrash: false }, { chapterNumber: 5, chapterTitle: '', inTrash: false }],
      'Damaged review records in Chapter 2, Chapter 5 were left out of the archive. The text and other reviews are included.'],
    ['en-US', [{ chapterNumber: 2, chapterTitle: '', inTrash: false }, { chapterNumber: 2, chapterTitle: '', inTrash: true }],
      'Damaged review records in Chapter 2, Chapter 2 in the trash were left out of the archive. The text and other reviews are included.'],
    ['ja-JP', [{ chapterNumber: 2, chapterTitle: '', inTrash: false }, { chapterNumber: 2, chapterTitle: '', inTrash: true }],
      '第2章、ゴミ箱の第2章のレビュー記録が破損していたため、アーカイブに含めませんでした。本文とその他のレビュー内容は含まれています。'],
    ['zh-CN', [{ chapterNumber: 2, chapterTitle: '港口', inTrash: false }, { chapterNumber: 2, chapterTitle: '沉船', inTrash: true }, { chapterNumber: 2, chapterTitle: '港口', inTrash: false }],
      '第 2 章「港口」、回收站里第 2 章「沉船」有审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['zh-CN', [{ chapterNumber: null, chapterTitle: '', inTrash: false }], '有条审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['zh-CN', [{ chapterNumber: null, chapterTitle: '', inTrash: false }, { chapterNumber: null, chapterTitle: '', inTrash: false }],
      '有几条审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['zh-CN', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }, { chapterNumber: null, chapterTitle: '', inTrash: false }],
      '第 2 章「沉船」等处有审稿记录损坏，没放进存档。正文和其他审稿内容都在。'],
    ['en-US', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }, { chapterNumber: null, chapterTitle: '', inTrash: false }],
      'Damaged review records in Chapter 2 "沉船" and elsewhere were left out of the archive. The text and other reviews are included.'],
    ['ja-JP', [{ chapterNumber: 2, chapterTitle: '沉船', inTrash: false }, { chapterNumber: null, chapterTitle: '', inTrash: false }],
      '第2章「沉船」などのレビュー記録が破損していたため、アーカイブに含めませんでした。本文とその他のレビュー内容は含まれています。'],
  ] as const)('%s：%j', (locale, omitted, expected) => {
    expect(omittedReviewCyclesMessage(shown(locale), omitted)).toBe(expected)
  })
})

describe('打开作品时文件暂时读不了（#702）', () => {
  it('三种界面语言都指向作者要再点的那个按钮，书名填进去', () => {
    expect(projectOpenFailureMessage(shown('en-US'), { code: 'PROJECT_OPEN_FILES_BUSY' }, 'Lighthouse'))
      .toBe('Can’t open: the files are in use. Your work is safe. Open “Lighthouse” again in a few seconds.')
    expect(projectOpenFailureMessage(shown('ja-JP'), { code: 'PROJECT_OPEN_IO_FAILED' }, '灯塔'))
      .toBe('作品のファイルを今回は読み込めませんでした。数秒後に『灯塔』をもう一度開いてください。')
  })

  it('其他打开失败照旧说明，不接「再点打开」', () => {
    expect(projectOpenFailureMessage(shown('zh-CN'), { code: 'PROJECT_NOT_OPEN' }, '灯塔')).toBe('请先打开项目。')
  })
})

describe('打开、删除作品失败带着说明时照说明显示（#899）', () => {
  it('打开：说明照显示，文件被占用时仍接「再点打开」', () => {
    expect(projectOpenFailureMessage(shown('en-US'), { code: 'PROJECT_STORAGE_PATH_UNSUPPORTED', note: catalogNote('error.projectPathTooDeepForDatabase', { max: 85 }) }))
      .toBe(translate('en-US', 'error.projectPathTooDeepForDatabase', { max: 85 }))
    expect(projectOpenFailureMessage(shown('zh-CN'), { code: 'PROJECT_OPEN_FILES_BUSY' }, '灯塔')).toMatch(/被占用[\s\S]*打开《灯塔》/u)
  })

  it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('删除没删完而作品已关闭时，%s 说得出是哪部作品', locale => {
    expect(projectDeleteFailureMessage(shown(locale), { code: 'PROJECT_DELETE_FAILED' }, '灯塔')).toContain('灯塔')
  })

  it('删除：说明照显示，没删完时仍接作品现在的状态', () => {
    expect(projectDeleteFailureMessage(shown('ja-JP'), { code: 'PROJECT_DELETE_FILES_BUSY', note: catalogNote('error.projectPathTooDeepForDatabase', { max: 85 }) }))
      .toBe(translate('ja-JP', 'error.projectPathTooDeepForDatabase', { max: 85 }) + translate('ja-JP', 'error.projectDeleteStillOpen'))
  })
})
