import { Fragment } from 'react'
import { useCharacterStore } from '../../../stores/character-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { openBuiltinEditor } from '../../../stores/open-builtin-editor'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { PreflightExemptButtons, PreflightFindingSource } from '../write/PreflightFindingParts'
import { basisLine } from './basis-line'
import { BlueprintAiFindings } from './BlueprintAiCheckParts'
import type { BlueprintAiCheck } from './use-blueprint-ai-check'
import type { BlueprintContinuityNotice } from './use-blueprint-continuity-notice'

function openCharacter(characterId: string, name: string) {
  useCharacterStore.getState().setSelectedId(characterId)
  openBuiltinEditor('character-editor', name, 'character')
}

export default function BlueprintContinuityNotices({ chapterNumber, notice, ai }: { chapterNumber: number; notice: BlueprintContinuityNotice; ai: BlueprintAiCheck }) {
  const text = useLocaleStore(s => s.text)
  const exempted = notice.exempted(chapterNumber)
  const stateFindings = notice.stateFindings(chapterNumber)
  return (
    <>
      {notice.findings(chapterNumber).map(finding => (
        <Notice
          key={finding.stableFactKey}
          tone="warn"
          title={text(finding.issue.zhCN, finding.issue.enUS, finding.issue.jaJP ?? finding.issue.enUS)}
          actions={(
            <>
              <PreflightExemptButtons busy={notice.busy} onExempt={scope => void notice.exempt(chapterNumber, finding, scope)} />
              {finding.characterId && (
                <Button variant="text" size="sm" onClick={() => openCharacter(finding.characterId!, text('角色名单', 'Cast', '登場人物一覧'))}>
                  {text('去看这个角色', 'View character', 'この人物を見る')}
                </Button>
              )}
            </>
          )}
        >
          <p><PreflightFindingSource finding={finding} /></p>
          <p>{text(finding.suggestion.zhCN, finding.suggestion.enUS, finding.suggestion.jaJP ?? finding.suggestion.enUS)}</p>
        </Notice>
      ))}
      {stateFindings.map(finding => {
        const detail = finding.stateCheck!
        return (
          <Notice
            key={finding.stableFactKey}
            tone="warn"
            title={text(finding.issue.zhCN, finding.issue.enUS, finding.issue.jaJP ?? finding.issue.enUS)}
          >
            <div className="stage-bp-ai-item stage-bp-state-item">
              <p className="stage-bp-ai-issue stage-bp-state-issue">{detail.issue}</p>
              <details className="stage-bp-state-details">
                <summary>{text('查看依据与原文', 'View basis & quote', '根拠と原文を見る')}</summary>
                <div className="stage-bp-state-basis">
                  {detail.basis.map(item => (
                    <Fragment key={item.node.eventId}>
                      <p>{text('依据：', 'Basis: ', '根拠：')}{basisLine(item.node, text)}</p>
                      {item.quote && <p className="stage-bp-state-quote">{text(`原文：「${item.quote}」`, `Quote: “${item.quote}”`, `原文：「${item.quote}」`)}</p>}
                    </Fragment>
                  ))}
                </div>
              </details>
              <div className="stage-bp-ai-actions">
                <PreflightExemptButtons busy={notice.busy} onExempt={scope => void notice.exempt(chapterNumber, finding, scope)} />
              </div>
            </div>
          </Notice>
        )
      })}
      {exempted && (
        <Notice
          tone="info"
          title={exempted.scope === 'book' ? text('已记下，全书不再提示。', 'Noted. No more reminders in this book.', '記録しました。この作品では以後表示しません。') : text('已记下，这一章不再提示。', 'Noted. No more reminders for this chapter.', '記録しました。この章では以後表示しません。')}
          actions={<Button variant="text" size="sm" disabled={notice.busy} onClick={() => void notice.undo()}>{text('撤销', 'Undo', '取り消す')}</Button>}
        />
      )}
      <BlueprintAiFindings chapterNumber={chapterNumber} ai={ai} />
    </>
  )
}
