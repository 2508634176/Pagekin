import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { describeFinalizationStepError, finalizationStepErrorCode, planFinalizationRetry } from '../finalization-step-error'
import { appErrorMessage } from '../../i18n/app-errors'
import { shown } from '../../i18n/__tests__/shown-locale'

const zh = (zhCNText: string) => zhCNText
const en = (_zhCNText: string, enUSText: string) => enUSText

describe('定稿后处理步骤错误', () => {
  it('去掉 IPC 包装后只认本流程的错误码', () => {
    expect(finalizationStepErrorCode("Error invoking remote method 'project-session:invoke': Error: ROOT_BUDGET_EXHAUSTED")).toBe('ROOT_BUDGET_EXHAUSTED')
    expect(finalizationStepErrorCode('FINALIZATION_GENERATION_INCOMPLETE')).toBe('FINALIZATION_GENERATION_INCOMPLETE')
    expect(finalizationStepErrorCode('network error: socket hang up')).toBeUndefined()
  })

  it('断流说明提示重试，额度用完说明不提示重试', () => {
    expect(describeFinalizationStepError('FINALIZATION_GENERATION_INCOMPLETE', zh)).toBe('这一步没生成完。请重试。')
    expect(describeFinalizationStepError('ROOT_BUDGET_EXHAUSTED', zh)).toBe('这次的请求额度用完了，重试没用。请重新定稿。')
    expect(describeFinalizationStepError('ROOT_BUDGET_EXHAUSTED', en)).not.toMatch(/Select Retry/)
  })

  it('生成记录不完整或已失效：给可读说明，不提示重试', () => {
    expect(finalizationStepErrorCode("Error invoking remote method 'project-session:invoke': Error: GENERATION_FINALIZATION_ARTIFACT_INVALID")).toBe('GENERATION_FINALIZATION_ARTIFACT_INVALID')
    expect(describeFinalizationStepError('GENERATION_FINALIZATION_ARTIFACT_INVALID', zh)).toContain('重新定稿本章')
    expect(describeFinalizationStepError('GENERATION_FINALIZATION_ARTIFACT_INVALID', en)).not.toMatch(/GENERATION_|Select Retry/)
  })

  it('生成记录写入失败阻断了 root：给可读说明，不提示重试', () => {
    expect(finalizationStepErrorCode("Error invoking remote method 'project-session:invoke': Error: GENERATION_STORAGE_FAILED")).toBe('GENERATION_STORAGE_FAILED')
    expect(describeFinalizationStepError('GENERATION_STORAGE_FAILED', zh)).toContain('请检查磁盘空间')
    expect(describeFinalizationStepError('GENERATION_STORAGE_FAILED', en)).not.toMatch(/GENERATION_STORAGE_FAILED|Select Retry/)
  })

  it('#491 角色状态来源冲突：中英文都说明定稿已保存、去哪里手动改，不带错误码', () => {
    const raw = "Error invoking remote method 'finalization-generation:commit': Error: FINALIZED_CHARACTER_SOURCE_CONFLICT"
    expect(finalizationStepErrorCode(raw)).toBe('FINALIZED_CHARACTER_SOURCE_CONFLICT')
    const zhText = describeFinalizationStepError(raw, zh), enText = describeFinalizationStepError(raw, en)
    expect(zhText).toContain('定稿已保存，角色状态没更新')
    expect(zhText).toContain('不行就到角色名单改')
    expect(enText).toContain('on the Cast page')
    for (const text of [zhText, enText]) expect(text).not.toMatch(/Error invoking|FINALIZED_CHARACTER|请点「重试」|Select Retry/u)
  })

  it('#484 角色状态字段在生成期间被改动：记成码，中英文说明改动没被覆盖、去哪里改', () => {
    const raw = "Error invoking remote method 'project-session:invoke': Error: FINALIZED_CHARACTER_FIELD_CONFLICT"
    expect(finalizationStepErrorCode(raw)).toBe('FINALIZED_CHARACTER_FIELD_CONFLICT')
    const zhText = describeFinalizationStepError(raw, zh), enText = describeFinalizationStepError(raw, en)
    expect(zhText).toContain('定稿已保存')
    expect(zhText).toContain('没有覆盖，请到角色名单改')
    expect(enText).toContain('Update it on the Cast page')
    expect(zhText).not.toBe(describeFinalizationStepError('FINALIZED_CHARACTER_SOURCE_CONFLICT', zh))
    for (const text of [zhText, enText]) expect(text).not.toMatch(/Error invoking|FINALIZED_CHARACTER|请点「重试」|Select Retry/u)
  })

  const contractCodes = [...new Set(readFileSync(new URL('../finalized-continuity.ts', import.meta.url), 'utf8').match(/FINALIZED_CHARACTER_[A-Z_]+[A-Z]/gu))]
  it('#552 IDENTITY_REQUIRED 在章节要点提交时也会出现：说明不能说成角色卡没更新', () => {
    const raw = "Error invoking remote method 'finalization-generation:commit': Error: FINALIZED_CHARACTER_IDENTITY_REQUIRED"
    for (const text of [describeFinalizationStepError(raw, zh), appErrorMessage(shown('zh-CN'), new Error('FINALIZED_CHARACTER_IDENTITY_REQUIRED'))]) {
      expect(text).toContain('对不上')
      expect(text).not.toContain('角色状态没更新')
    }
    for (const text of [describeFinalizationStepError(raw, en), appErrorMessage(shown('en-US'), new Error('FINALIZED_CHARACTER_IDENTITY_REQUIRED'))]) {
      expect(text).toMatch(/don’t match/u)
      expect(text).not.toContain('character cards were not updated')
    }
    expect(planFinalizationRetry({ kb_import: { ok: true }, chapter_notes: { ok: false, error: raw } }).rows).toEqual(new Map([['chapter_notes', ['chapter_notes']]]))
  })

  it('#552 角色状态合同码全集：每个都有说明，告诉作者可以重试或换模型，不露原码', () => {
    expect(contractCodes).toHaveLength(8)
    for (const code of contractCodes) {
      const raw = `Error invoking remote method 'finalization-generation:commit': Error: ${code}`
      expect(finalizationStepErrorCode(raw), code).toBe(code)
      const zhText = describeFinalizationStepError(raw, zh), enText = describeFinalizationStepError(raw, en)
      expect(zhText, code).toContain('定稿已保存')
      expect(zhText, code).toContain('请重试，或给「定稿后处理」换模型')
      expect(enText, code).toContain('Retry, or change the model for After finalizing')
      for (const text of [zhText, enText]) expect(text, code).not.toMatch(/Error invoking|FINALIZED_CHARACTER/u)
      expect(planFinalizationRetry({ kb_import: { ok: true }, chapter_notes: { ok: true }, character_cards: { ok: false, error: code } }))
        .toMatchObject({ rows: new Map([['character_cards', ['character_cards']]]), card: ['character_cards'] })
    }
  })

  it('旧版本存下的带 IPC 包装的步骤错误也换成可读说明', () => {
    expect(describeFinalizationStepError("Error invoking remote method 'project-session:invoke': Error: FINALIZATION_GENERATION_INCOMPLETE", zh))
      .toBe(describeFinalizationStepError('FINALIZATION_GENERATION_INCOMPLETE', zh))
  })

  it('源变化与模型变化给同一说明，表外错误不在这里说明', () => {
    expect(describeFinalizationStepError('GENERATION_MODEL_CHANGED', en)).toBe(describeFinalizationStepError('FINALIZATION_GENERATION_SOURCE_CHANGED', en))
    expect(describeFinalizationStepError('GENERATION_SOURCE_CHANGED_MODEL', en)).toBe(describeFinalizationStepError('FINALIZATION_GENERATION_SOURCE_CHANGED', en))
    expect(describeFinalizationStepError('network error: socket hang up', en)).toBeUndefined()
  })

  it('结果不可用不否认已发请求并提示重试', () => {
    expect(finalizationStepErrorCode('FINALIZATION_GENERATION_RESULT_UNUSABLE')).toBe('FINALIZATION_GENERATION_RESULT_UNUSABLE')
    expect(describeFinalizationStepError('FINALIZATION_GENERATION_RESULT_UNUSABLE', zh)).toBe('AI 返回的内容不能用。请重试。')
    expect(describeFinalizationStepError('FINALIZATION_GENERATION_RESULT_UNUSABLE', en)).not.toMatch(/no new model request/)
  })

  it('#708 没拿到结果时不断言请求失败：ARTIFACT_REQUIRED 与 OUTCOME_UNKNOWN 同一说明', () => {
    for (const code of ['FINALIZATION_GENERATION_ARTIFACT_REQUIRED', 'FINALIZATION_GENERATION_OUTCOME_UNKNOWN']) {
      expect(describeFinalizationStepError(code, zh)).toBe('定稿已保存，这一步没拿到结果。请重试。')
      expect(describeFinalizationStepError(code, en)).not.toMatch(/did not finish|no new model request/i)
    }
  })

  describe('#512 提交时项目数据已变', () => {
    const IPC = "Error invoking remote method 'project-session:invoke': Error: "
    const failed = (error: string) => ({ ok: false, error })

    it.each([
      'GENERATION_FINALIZATION_NOTES_CHANGED',
      'GENERATION_FINALIZATION_IDENTITY_CHANGED',
      'FINALIZED_CHARACTER_CONTEXT_CHANGED',
      'FINALIZED_CHARACTER_ID_RETIRED',
    ])('%s：中英文都给作者能照着做的说明，不带错误码', code => {
      expect(finalizationStepErrorCode(`${IPC}${code}`)).toBe(code)
      for (const text of [describeFinalizationStepError(`${IPC}${code}`, zh), describeFinalizationStepError(code, en)]) {
        expect(text).not.toMatch(/Error invoking|GENERATION_|FINALIZED_/u)
      }
      expect(describeFinalizationStepError(code, en)).not.toMatch(/\p{Script=Han}/u)
    })

    it('章节要点在生成期间被作者改过：行上的重试只跑要点，说明改动已保留，提醒重试前先复制', () => {
      const plan = planFinalizationRetry({
        kb_import: { ok: true },
        chapter_notes: failed('GENERATION_FINALIZATION_NOTES_CHANGED'),
        character_cards: failed('GENERATION_FINALIZATION_PREDECESSOR_REQUIRED'),
      })
      expect([...plan.rows.entries()]).toEqual([['chapter_notes', ['chapter_notes']]])
      expect(plan.card).toEqual(['chapter_notes', 'character_cards'])
      const zhText = describeFinalizationStepError('GENERATION_FINALIZATION_NOTES_CHANGED', zh)
      const enText = describeFinalizationStepError('GENERATION_FINALIZATION_NOTES_CHANGED', en)
      expect(zhText).toBe('章节要点中途变过，已保留。重试会换成新的，请先复制。')
      expect(enText).toContain('Retrying replaces them, so copy them first')
      expect(zhText).not.toContain('请重试')
      expect(enText).not.toMatch(/Try again\.$/u)
    })

    it.each([
      'GENERATION_FINALIZATION_IDENTITY_CHANGED',
      'FINALIZED_CHARACTER_CONTEXT_CHANGED',
      'FINALIZED_CHARACTER_ID_RETIRED',
    ])('%s：重试也过不去，这一行和整卡都不重试，说明告诉作者重新定稿', code => {
      for (const stepKey of ['chapter_notes', 'character_cards']) {
        const plan = planFinalizationRetry({ kb_import: { ok: true }, chapter_notes: { ok: true }, [stepKey]: failed(`${IPC}${code}`) })
        expect({ rows: [...plan.rows.keys()], card: plan.card }).toEqual({ rows: [], card: [] })
      }
      expect(describeFinalizationStepError(code, zh)).toContain('重新定稿本章')
      expect(describeFinalizationStepError(code, en)).toContain('Finalize this chapter again')
    })

    it('章节要点记着成功、角色状态却报要先完成要点（要点已过期）：这一行和整卡的重试都连要点一起重跑', () => {
      const plan = planFinalizationRetry({ kb_import: { ok: true }, chapter_notes: { ok: true }, character_cards: failed(`${IPC}GENERATION_FINALIZATION_PREDECESSOR_REQUIRED`) })
      expect({ rows: [...plan.rows], card: plan.card }).toEqual({
        rows: [['character_cards', ['chapter_notes', 'character_cards']]], card: ['chapter_notes', 'character_cards'] })
    })

    it('等「导入知识库」的清理步骤：导入已成功时只重跑清理，不重新导入', () => {
      const plan = planFinalizationRetry({ kb_import: { ok: true }, remove_replaced_knowledge: failed('FINALIZATION_REPLACED_KNOWLEDGE_IMPORT_REQUIRED') })
      expect(plan.rows.has('remove_replaced_knowledge')).toBe(true)
      expect(plan.card).toEqual(['remove_replaced_knowledge'])
    })

    it('没登记的错误在现有步骤上照常可以重试', () => {
      const plan = planFinalizationRetry({ kb_import: failed('向量服务没有响应'), chapter_notes: { ok: true }, character_cards: { ok: true } })
      expect({ rows: [...plan.rows.keys()], card: plan.card }).toEqual({ rows: ['kb_import'], card: ['kb_import'] })
    })
  })

  describe('#512 旧版本跑批里留下、现在流程已没有的步骤', () => {
    it('没登记的错误也不排进按行重试与整卡重试，单独列出', () => {
      const plan = planFinalizationRetry({
        kb_import: { ok: false, error: '向量服务没有响应' },
        chapter_notes: { ok: true },
        character_cards: { ok: true },
        style_analysis: { ok: false, error: '模型长时间没有响应' },
      })
      expect({ rows: [...plan.rows.keys()], card: plan.card, retired: [...plan.retired] })
        .toEqual({ rows: ['kb_import'], card: ['kb_import'], retired: ['style_analysis'] })
    })

    it('只有旧步骤失败时，整张卡没有可以重试的步骤', () => {
      const plan = planFinalizationRetry({ kb_import: { ok: true }, chapter_notes: { ok: true }, character_cards: { ok: true }, style_analysis: { ok: false } })
      expect({ rows: [...plan.rows.keys()], card: plan.card }).toEqual({ rows: [], card: [] })
    })
  })
})


describe('重开再定稿后清理旧版本（ADR-0024）', () => {
  const IPC = "Error invoking remote method 'project-session:invoke': Error: "
  const failed = (error: string) => ({ ok: false, error })
  const CODES = [
    'FINALIZATION_REPLACED_KNOWLEDGE_IMPORT_REQUIRED',
    'FINALIZATION_REPLACED_KNOWLEDGE_EDITED',
    'FINALIZATION_REPLACED_KNOWLEDGE_NOT_REMOVED',
    'FINALIZATION_REPLACED_MANUSCRIPT_PUBLICATION_REQUIRED',
    'FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["Chapter 1.txt"]',
    'FINALIZATION_REPLACED_MANUSCRIPT_BUSY:["Chapter 1.txt"]',
    'FINALIZATION_REPLACED_CLEANUP_PENDING',
  ]

  it.each(CODES)('%s：中英文都给作者能照着做的说明，不带错误码', code => {
    expect(finalizationStepErrorCode(`${IPC}${code}`)).toBe(code)
    for (const text of [describeFinalizationStepError(`${IPC}${code}`, zh), describeFinalizationStepError(code, en)]) {
      expect(text).not.toMatch(/Error invoking|FINALIZATION_|\{names\}/u)
    }
    expect(describeFinalizationStepError(code, en)).not.toMatch(/\p{Script=Han}/u)
  })

  it('留下的或删不掉的旧文件按名字列出', () => {
    const names = 'FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["第1章 雾钟.txt","第1章 雾钟 (2).txt"]'
    expect(describeFinalizationStepError(names, zh)).toContain('「第1章 雾钟.txt」、「第1章 雾钟 (2).txt」')
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_MANUSCRIPT_BUSY:["Chapter 1.txt"]', en)).toContain('“Chapter 1.txt”')
  })

  it('英文说明随文件数用单数或复数', () => {
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["a.txt"]', en)).toBe(
      "The old file “a.txt” was edited, so it was kept. Delete it yourself if you don’t need it, then retry.")
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["a.txt","b.txt"]', en)).toBe(
      "The old files “a.txt”, “b.txt” were edited, so they were kept. Delete them yourself if you don’t need them, then retry.")
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_MANUSCRIPT_BUSY:["a.txt"]', en)).toBe(
      "The old file “a.txt” is in use or read-only and was not deleted. Fix that, then retry.")
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_MANUSCRIPT_BUSY:["a.txt","b.txt"]', en)).toBe(
      "The old files “a.txt”, “b.txt” are in use or read-only and were not deleted. Fix that, then retry.")
  })

  it('改过的旧知识库文档重试也不删，不摆重试；其余情形可以重试，新文档没导入时先重试导入', () => {
    const plan = planFinalizationRetry({
      kb_import: failed('向量服务没有响应'),
      remove_replaced_knowledge: failed('FINALIZATION_REPLACED_KNOWLEDGE_IMPORT_REQUIRED'),
      remove_replaced_manuscripts: failed('FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["第1章 雾钟.txt"]'),
      chapter_notes: { ok: true },
      character_cards: { ok: true },
    })
    expect({ rows: [...plan.rows.keys()], card: plan.card })
      .toEqual({ rows: ['kb_import', 'remove_replaced_manuscripts'], card: ['kb_import', 'remove_replaced_knowledge', 'remove_replaced_manuscripts'] })

    const edited = planFinalizationRetry({ kb_import: { ok: true }, remove_replaced_knowledge: failed('FINALIZATION_REPLACED_KNOWLEDGE_EDITED') })
    expect({ rows: [...edited.rows.keys()], card: edited.card }).toEqual({ rows: [], card: [] })
    expect(describeFinalizationStepError('FINALIZATION_REPLACED_KNOWLEDGE_EDITED', zh)).toContain('没有删')
  })

  it('文件名里有 $ 也原样写出', () => {
    const error = 'FINALIZATION_REPLACED_MANUSCRIPT_KEPT:["第1章 $& 与 $`.txt"]'
    expect(describeFinalizationStepError(error, zh)).toContain('「第1章 $& 与 $`.txt」')
    expect(describeFinalizationStepError(error, en)).toContain('“第1章 $& 与 $`.txt”')
  })
})

describe('#571 作品所在的磁盘不支持知识库的提交方式', () => {
  const raw = "Error invoking remote method 'project-session:invoke': Error: KNOWLEDGE_BASE_VOLUME_UNSUPPORTED"

  it('记成码；中英文说明正文已保存、原因与搬到哪里，不露原码，不追加「请点重试」', () => {
    expect(finalizationStepErrorCode(raw)).toBe('KNOWLEDGE_BASE_VOLUME_UNSUPPORTED')
    const zhText = describeFinalizationStepError(raw, zh), enText = describeFinalizationStepError(raw, en)
    expect(zhText).toContain('已定稿')
    expect(zhText).toContain('退出书童，把作品移到 NTFS/APFS 盘后重试。')
    expect(enText).toMatch(/chapter is final/u)
    expect(enText).toContain('move the book to an NTFS or APFS drive')
    expect(enText).not.toMatch(/\p{Script=Han}/u)
    for (const text of [zhText, enText]) expect(text).not.toMatch(/KNOWLEDGE_BASE|LanceError|os error|Try again/u)
  })

  it('换到支持的磁盘后重试才有用：单步与整卡都还能重试', () => {
    expect(planFinalizationRetry({ kb_import: failedStep(raw), chapter_notes: { ok: true }, character_cards: { ok: true } }))
      .toMatchObject({ rows: new Map([['kb_import', ['kb_import']]]), card: ['kb_import'] })
  })

  it('知识库页导入创作资料走同一个码，说明里没有定稿字样', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const text = appErrorMessage(shown(locale), new Error('KNOWLEDGE_BASE_VOLUME_UNSUPPORTED'))
      expect(text).toMatch(/NTFS\/APFS|NTFS or APFS/u)
      expect(text).not.toMatch(/KNOWLEDGE_BASE|定稿|finalized/u)
    }
  })
})

function failedStep(error: string) { return { ok: false, error } }
