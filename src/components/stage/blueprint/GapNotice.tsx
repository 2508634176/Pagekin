import { useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import type { TrashedChapter } from '../../../shared/chapter-deletion'
import type { ChapterBlueprint } from '../../../services/workflows/directory-workflow'
import type { ChapterGap } from '../../../shared/chapter-sequence'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { restoreTrashedChapter } from '../trash/trash-actions'

export type GapTrash = TrashedChapter | null | 'unknown'

export default function GapNotice({ gap, blueprint, unsaved, trashed, onWrite, onAddBlueprint, clearAction }: {
  gap: ChapterGap
  blueprint: ChapterBlueprint | null
  unsaved: boolean
  trashed: GapTrash
  onWrite: (blueprint: ChapterBlueprint) => void
  onAddBlueprint: (chapterNumber: number) => void
  clearAction?: ReactNode
}) {
  const text = useLocaleStore(s => s.text)
  const [restoring, setRestoring] = useState(false)
  const head = gap.from
  const many = gap.to > gap.from
  const zhRange = many ? `第 ${gap.from}～${gap.to} 章` : `第 ${head} 章`
  const enRange = many ? `Chapters ${gap.from}–${gap.to}` : `Chapter ${head}`
  const jaRange = many ? `第${gap.from}–${gap.to}章` : `第${head}章`
  const inTrash = trashed !== null && trashed !== 'unknown' ? trashed : null
  const rewrite = inTrash?.chapterNumber === head
  const canRewrite = rewrite && blueprint !== null && !unsaved
  const writeLabel = rewrite
    ? text(`重写第 ${head} 章`, `Rewrite chapter ${head}`, `第${head}章を書き直す`)
    : text(`写第 ${head} 章`, `Write chapter ${head}`, `第${head}章を執筆`)
  const addLabel = text(`补上第 ${head} 章蓝图`, `Add chapter ${head} blueprint`, `第${head}章のブループリントを追加`)

  const order = many
    ? text(`请从第 ${head} 章起逐章写。`, `Write them one at a time from chapter ${head}. `, `第${head}章から順に執筆してください。`)
    : ''
  const nextStep = order + (blueprint && unsaved
    ? text(`先保存第 ${head} 章蓝图，再写这一章。`, `Save the chapter ${head} blueprint first, then write it.`, `先に第${head}章のブループリントを保存してから、この章を執筆してください。`)
    : blueprint
    ? text(`点「${writeLabel}」补上。`, `Choose “${writeLabel}” to fill the gap.`, `「${writeLabel}」で補ってください。`)
    : text(
        `蓝图也没了，请先点「${addLabel}」。`,
        `Chapter ${head}’s blueprint is gone too. Choose “${addLabel}” first.`,
        `ブループリントもありません。先に「${addLabel}」を選んでください。`,
      ))

  const restore = () => {
    if (!inTrash || restoring) return
    setRestoring(true)
    void restoreTrashedChapter(inTrash).finally(() => setRestoring(false))
  }

  const actions = (
    <>
      {inTrash && (
        <Button variant="secondary" size="sm" disabled={restoring} onClick={restore}>
          <RotateCcw size={13} aria-hidden />{restoring ? text('恢复中…', 'Restoring…', '復元中…') : text('恢复', 'Restore', '復元')}
        </Button>
      )}
      {blueprint
        ? !unsaved && <Button variant="secondary" size="sm" onClick={() => onWrite(blueprint)}>{writeLabel}</Button>
        : <Button variant="secondary" size="sm" onClick={() => onAddBlueprint(head)}>{addLabel}</Button>}
      {clearAction}
    </>
  )

  if (inTrash) {
    const trashedNumber = inTrash.chapterNumber
    const zhTitle = many ? `${zhRange}已删除，第 ${trashedNumber} 章的正文在回收站里` : `${zhRange}已删除，正文在回收站里`
    const enTitle = many ? `${enRange} were deleted; chapter ${trashedNumber}’s text is in the trash` : `${enRange} was deleted; its text is in the trash`
    const jaTitle = many ? `${jaRange}は削除済みで、第${trashedNumber}章の本文はゴミ箱にあります` : `${jaRange}は削除済みで、本文はゴミ箱にあります`
    return (
      <Notice tone="info" title={text(zhTitle, enTitle, jaTitle)} actions={actions}>
        {canRewrite
          ? text(`点「恢复」放回这一章，或者重写。${order}`,
              `Choose “Restore” to put it back, or rewrite it. ${order}`,
              `「復元」でこの章を戻すか、書き直してください。${order}`)
          : text(`点「恢复」放回这一章。${order}`,
              `Choose “Restore” to put it back. ${order}`,
              `「復元」でこの章を戻してください。${order}`)}
      </Notice>
    )
  }

  if (gap.cause === 'deleted') {
    return (
      <Notice tone="info" title={text(`${zhRange}的正文已删除`, `${enRange} ${many ? 'were' : 'was'} deleted`, `${jaRange}の本文は削除済み`)} actions={actions}>
        {trashed === 'unknown'
          ? nextStep
          : text(`删掉的正文找不回来。${nextStep}`,
              `The deleted text can’t be recovered. ${nextStep}`,
              `削除した本文は復元できません。${nextStep}`)}
      </Notice>
    )
  }
  return (
    <Notice tone="warn" title={text(`${zhRange}还没写，后面却已有正文`, `${enRange} ${many ? 'are' : 'is'} unwritten, but later chapters have text`, `${jaRange}は未執筆ですが、後続の章には本文があります`)} actions={actions}>
      {text(`${nextStep}「清除误导入正文…」会清空全书，只在全是误导入时用。`,
        `${nextStep} “Clear imported text…” clears the whole book. Use it only if all the text was imported by mistake.`,
        `${nextStep}「誤って取り込んだ本文を消去…」は全章の本文を消します。すべて誤取り込みの場合だけ使ってください。`)}
    </Notice>
  )
}
