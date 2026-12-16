import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { BookOpen, FileText, FileUp, Library, RefreshCw, Search, X } from 'lucide-react'
import type { KBDocument } from '../../../services/knowledge-service'
import type { ModelProfile } from '../../../shared/ipc-channels'
import type { PlanningImportConflict, SameNameChoice } from '../../../shared/planning-import'
import { countDraftUnits } from '../../../shared/draft-units'
import type { KnowledgeDocumentRole } from '../../../shared/knowledge-document-role'
import { registerEditorExitSaveHandler, useEditorStore, type KnowledgeDraft } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { navigate } from '../../../stores/navigation/navigation-intents'
import { useProjectStore } from '../../../stores/project-store'
import { captureProjectSession } from '../../project-session-gate'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { EmptyState } from '../../ui/EmptyState'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { InkDialog } from '../InkDialog'
import { commandLabel } from '../shortcut-keys'
import { SameNameDialog } from './SameNameDialog'
import { highlight } from './search-highlight'
import { EMPTY_DRAFT, useKnowledgeBase } from './use-knowledge-base'
import { pluralEn } from '../../../shared/plural-en'
import { useDraftUnits } from '../../../hooks/useDraftUnits'

const TOP_K_OPTIONS = [5, 10, 20, 50] as const

function documentName(document: KBDocument): string {
  return document.fileName.replace(/\.[^.]+$/, '')
}

function useQuestion<Subject, Answer>(answerWhenLeft: Answer) {
  const [subject, setSubject] = useState<Subject | null>(null)
  const settle = useRef<((answer: Answer) => void) | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      settle.current?.(answerWhenLeft)
    }
  }, [answerWhenLeft])
  const ask = (next: Subject) => new Promise<Answer>(resolve => {
    if (!mounted.current) return resolve(answerWhenLeft)
    settle.current = resolve
    setSubject(next)
  })
  const answer = (given: Answer) => {
    settle.current?.(given)
    setSubject(null)
  }
  return { subject, ask, answer }
}

export default function StageKnowledge({ tabId }: { tabId: string }) {
  const text = useLocaleStore(s => s.text)
  const draftUnits = useDraftUnits()
  const project = useProjectStore(s => s.currentProject)
  const tabDraft = useEditorStore(s => s.tabs.find(tab => tab.id === tabId)?.knowledgeDraft)
  const setTabDraft = useCallback((draft: KnowledgeDraft) => useEditorStore.getState().setKnowledgeDraft(tabId, draft), [tabId])
  const readTabDraft = useCallback(() => useEditorStore.getState().tabs.find(tab => tab.id === tabId)?.knowledgeDraft ?? EMPTY_DRAFT, [tabId])
  const kb = useKnowledgeBase([tabDraft ?? EMPTY_DRAFT, setTabDraft, readTabDraft])
  const { documents, stats, documentCopy, draftContent, dirty, documentBusy, searchResults, index } = kb
  const [shelf, setShelf] = useState<KnowledgeDocumentRole>('author-material')
  const [pendingDocId, setPendingDocId] = useState<string | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const sameName = useQuestion<PlanningImportConflict[], SameNameChoice>('cancel')
  const extraction = useQuestion<ModelProfile, boolean>(false)
  const saveRef = useRef(kb.saveDocument)
  useEffect(() => { saveRef.current = kb.saveDocument })
  useEffect(() => {
    registerEditorExitSaveHandler({ tabId, type: 'knowledge', save: () => saveRef.current() })
  }, [tabId])

  const shelves = useMemo(() => {
    const of = (role: KnowledgeDocumentRole) => documents.filter(document => document.role === role)
    const references = of('reference')
    return [
      {
        role: 'author-material' as const, Icon: FileText, documents: of('author-material'),
        name: text('创作资料', 'Planning material', '創作資料'),
        use: text('写作、审稿、修稿时会查这里', 'Looked up while drafting, reviewing and revising', '執筆・レビュー・改稿時に参照します'),
        empty: text('还没有导入资料。', 'No material imported yet.', '資料はまだインポートされていません。'),
      },
      {
        role: 'finalized-chapter' as const, Icon: BookOpen,
        documents: of('finalized-chapter').sort((left, right) => (left.finalizedChapter ?? Number.MAX_SAFE_INTEGER) - (right.finalizedChapter ?? Number.MAX_SAFE_INTEGER)),
        name: text('定稿章节', 'Final chapters', '定稿済みの章'),
        use: text('定稿后自动收进来，写后面的章时会查', 'Added when finalized, looked up for later chapters', '定稿時に自動で追加され、後の章の執筆時に参照します'),
        empty: text('这里还没有章节。', 'No chapters here yet.', 'ここにはまだ章がありません。'),
      },
      ...(references.length === 0 ? [] : [{
        role: 'reference' as const, Icon: Library, documents: references,
        name: text('拆书参考', 'Analyzed novels', '分析した小説'),
        use: text('拆书得来的参考，写作、审稿、修稿都不引用', 'From novel breakdowns, never used for drafting, reviewing or revising', '小説の分析で得た資料で、執筆・レビュー・改稿には使いません'),
      }]),
    ]
  }, [documents, text])
  const current = shelves.find(candidate => candidate.role === shelf) ?? shelves[0]
  const selected = documents.find(document => document.id === kb.selectedDocId) ?? null
  const editable = selected?.role === 'author-material'
  const readOnlyStaleHint = (role: KnowledgeDocumentRole, edited: boolean) => {
    if (role === 'reference') return text('更新检索后，这里才能查到它。', 'Update search to find it here.', '検索インデックスを更新すると、ここで検索できます。')
    if (edited) return text('旧内容已不再使用。更新检索后才查得到新的。', 'The old text is no longer used. Update search to make the new text available.', '古い内容はもう使われません。検索インデックスを更新すると、新しい内容を参照できます。')
    return text('更新检索后，写作时才能查到这一章。', 'Update search so writing can find this chapter.', '検索インデックスを更新すると、執筆時にこの章を参照できます。')
  }
  const pendingName = documents.find(document => document.id === pendingDocId)
  const hasMeaningSearch = index.status?.embeddingConfigured === true && stats.vectorDimension > 0
    && !index.status.resumable && index.status.vectorlessCount < index.status.totalChunks
  const suggestRetrievalModel = useLLMStore(s => s.defaultModelId !== null) && !hasMeaningSearch && index.status?.embeddingConfigured === false
  const vectorless = index.status?.embeddingConfigured ? index.status.vectorlessCount : 0
  const loadError = kb.loadError || index.statusError
  const documentsKnown = kb.documentsLoaded && !kb.loadError

  const pick = (docId: string) => {
    if (docId === kb.selectedDocId) return
    if (dirty) setPendingDocId(docId)
    else void kb.openDocument(docId)
  }

  const runSearch = (event: FormEvent) => {
    event.preventDefault()
    if (!kb.searchQuery.trim()) return
    void kb.search()
  }

  const clearSearch = () => {
    kb.setSearchQuery('')
    kb.clearResults()
  }

  const startImport = () => void kb.importPlanningMaterials(sameName.ask, extraction.ask)

  const openSettings = () => navigate({ kind: 'settings', section: 'embedding' })

  return (
    <div className="stage-kb-frame">
      <div className="stage-kb">
        <nav className="stage-kb-col stage-kb-docs" aria-label={text('资料', 'Materials', '資料')}>
          <div className="stage-kb-head">
            <h1 className="stage-kb-title">{text('知识库', 'Knowledge base', 'ナレッジベース')}</h1>
            <Button variant="icon" size="sm" aria-label={text('刷新资料', 'Refresh materials', '資料を更新')} onClick={() => void kb.reload()}>
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
          </div>
          <p className="stage-kb-help">{text('写作、审稿、修稿时，AI 会查创作资料；写作时还会查定稿章节。', 'AI looks up planning material while drafting, reviewing and revising, plus final chapters while drafting.', '執筆・レビュー・改稿時に、AIが創作資料を参照します。執筆時は定稿済みの章も参照します。')}</p>
          <Button variant="secondary" className="stage-kb-import" disabled={kb.importing} onClick={startImport}>
            <FileUp size={14} aria-hidden="true" />{kb.importing ? text('导入中…', 'Importing…', 'インポート中…') : text('导入创作资料', 'Import planning material', '創作資料をインポート')}
          </Button>
          <SegmentedControl<KnowledgeDocumentRole>
            label={text('资料书架', 'Material shelves', '資料の本棚')}
            value={current.role}
            onChange={setShelf}
            options={shelves.map(({ role, name, documents: { length } }) => ({
              value: role,
              label: documentsKnown ? text(`${name} ${length}`, `${name} ${length}`, `${name} ${length}件`) : name,
            }))}
          />
          <p className="stage-kb-help">{current.use}</p>
          <ul className="stage-kb-list">
            {current.documents.map(document => (
              <li key={document.id}>
                <button
                  type="button"
                  className="stage-kb-doc"
                  aria-current={document.id === kb.selectedDocId ? 'true' : undefined}
                  onClick={() => pick(document.id)}
                >
                  <current.Icon size={14} aria-hidden="true" />
                  <span>{documentName(document)}</span>
                </button>
              </li>
            ))}
            {current.documents.length === 0 && !kb.loadError && (
              <li className="stage-kb-help">{kb.documentsLoaded ? current.empty : text('正在读取…', 'Loading…', '読み込み中…')}</li>
            )}
          </ul>
          <div className="stage-kb-danger">
            <p>{text('清空全部资料与检索记录，之后需要重新导入。', 'Remove all material and its search records. You will need to import again.', 'すべての資料と検索記録を消去します。資料は再度インポートする必要があります。')}</p>
            <Button variant="danger" size="sm" disabled={kb.clearing || (stats.documentCount === 0 && stats.totalChunks === 0)} onClick={() => setClearOpen(true)}>
              {text('清空知识库…', 'Clear knowledge base…', 'ナレッジベースを空にする…')}
            </Button>
          </div>
        </nav>

        <section className="stage-kb-col stage-kb-reader" aria-label={text('资料原文', 'Material text', '資料の原文')}>
          {loadError && <Notice tone="danger" title={text('读取知识库失败', 'Could not read the knowledge base', 'ナレッジベースを読み込めませんでした。')}>{loadError}</Notice>}
          {!selected ? (
            !kb.documentsLoaded ? <p className="stage-kb-help stage-kb-hint" role="status">{text('正在读取资料…', 'Loading materials…', '資料を読み込み中…')}</p>
            : kb.loadError ? null
            : documents.length === 0 ? (
              <EmptyState
                icon={<BookOpen />}
                heading={text('知识库里还没有资料', 'No material yet', 'ナレッジベースにはまだ資料がありません。')}
                description={text('人物小传、设定笔记都能导入，写作、审稿、修稿时 AI 会查。', 'Import character or world notes. AI looks them up while drafting, reviewing and revising.', '人物の略歴や設定メモをインポートすると、執筆・レビュー・改稿時にAIが参照します。')}
                action={<Button variant="primary" disabled={kb.importing} onClick={startImport}>{text('导入创作资料', 'Import planning material', '創作資料をインポート')}</Button>}
              />
            ) : <p className="stage-kb-help stage-kb-hint">{text('从左边选一份资料查看原文。', 'Pick a material on the left to read it.', '左側で資料を選ぶと、原文を読めます。')}</p>
          ) : (
            <>
              <header className="stage-kb-reader-head">
                <div className="stage-kb-eyebrow">{text('作品资料 · 知识库', 'Reference · Knowledge base', '作品の資料 · ナレッジベース')}</div>
                {editable && documentCopy?.available && (
                  <div className="stage-kb-save">
                    {dirty && <span className="stage-kb-dirty">{text('有未保存的修改', 'Unsaved changes', '未保存の変更あり')}</span>}
                    <Button variant="primary" disabled={documentBusy || !dirty} onClick={() => void kb.saveDocument()} title={commandLabel('s')}>
                      {text('保存副本', 'Save copy', 'コピーを保存')}
                    </Button>
                  </div>
                )}
              </header>
              <h2 className="stage-kb-doc-title">{documentName(selected)}</h2>
              {selected.role === 'finalized-chapter' && (
                <Notice title={text('这一章由定稿自动收入', 'Added automatically when finalized', '定稿時に自動で追加された章')}>
                  {text('这里只能查看。要修改，在正文里重新打开这一章，改完再定稿，新的定稿会替换这一份。', 'You can only read it here. To change it, reopen the chapter in the manuscript, edit it and finalize it again. The new final replaces this entry.', 'ここでは閲覧のみできます。「本文」でこの章を開き直して編集し、再び定稿すると、新しい定稿に差し替わります。')}
                </Notice>
              )}
              {!documentCopy ? <p className="stage-kb-help">{text('正在读取…', 'Loading…', '読み込み中…')}</p>
                : !documentCopy.available ? (
                  <Notice title={text('完整原文不可用', 'The full text is unavailable', '原文を全文表示できません。')}>
                    {text('这份资料的原文没有存进作品，不能在这里查看或修改；它仍能用来查找。', 'This material’s text was not stored in the book, so it cannot be read or edited here. It can still be searched.', '原文が作品に保存されていないため、ここでの閲覧や編集はできません。検索には引き続き使えます。')}
                  </Notice>
                ) : !editable ? (
                  <>
                    {documentCopy.edited && <p className="stage-kb-meta">{text('以前改过的项目副本', 'Previously edited project copy', '以前編集したプロジェクト内のコピー')}</p>}
                    <div className="stage-kb-editor stage-kb-original" role="document" aria-label={selected.role === 'reference' ? text('参考原文', 'Reference text', '参考資料の原文') : text('定稿原文', 'Finalized text', '定稿の原文')}>{documentCopy.content}</div>
                    {documentCopy.indexStatus === 'stale' && (
                      <Notice
                        tone="warn"
                        title={documentCopy.edited ? text('改动还没进入检索', 'Changes are not searchable yet', '変更が検索に未反映') : text('还没进入检索', 'Not searchable yet', '検索に未反映')}
                        actions={<Button variant="secondary" size="sm" disabled={documentBusy} onClick={() => void kb.reindexDocument()}>{text('更新检索', 'Update search', '検索インデックスを更新')}</Button>}
                      >
                        {readOnlyStaleHint(selected.role, documentCopy.edited === true)}
                      </Notice>
                    )}
                  </>
                ) : <>
                  <p className="stage-kb-meta">
                    {documentCopy.edited ? text('已改过的项目副本', 'Edited project copy', '編集済みのプロジェクト内のコピー') : text('项目副本', 'Project copy', 'プロジェクト内のコピー')}
                    {' · '}{draftUnits.amount(countDraftUnits(draftContent))}
                    {' · '}{text('修改不会影响你电脑上的原文件', 'Edits never change the original file on your computer', '編集してもパソコン上の元ファイルには影響しません。')}
                  </p>
                  <textarea
                    className="stage-kb-editor"
                    aria-label={text('项目副本内容', 'Project copy content', 'プロジェクト内のコピーの内容')}
                    value={draftContent}
                    disabled={documentBusy}
                    onChange={event => kb.setDraftContent(event.target.value)}
                  />
                  {documentCopy.indexStatus === 'stale' ? (
                    <Notice
                      tone="warn"
                      title={documentCopy.edited ? text('改动还没进入检索', 'Changes are not searchable yet', '変更が検索に未反映') : text('还没进入检索', 'Not searchable yet', '検索に未反映')}
                      actions={<Button variant="secondary" size="sm" disabled={documentBusy || dirty} onClick={() => void kb.reindexDocument()}>{text('更新检索', 'Update search', '検索インデックスを更新')}</Button>}
                    >
                      {documentCopy.edited
                        ? text('旧内容已不再使用。更新检索后才查得到新的。', 'The old text is no longer used. Update search to make the new text available.', '古い内容はもう使われません。検索インデックスを更新すると、新しい内容を参照できます。')
                        : text('更新检索后，AI 才能查到这份资料。', 'Update search so AI can find this material.', '検索インデックスを更新すると、AIがこの資料を参照できます。')}
                    </Notice>
                  ) : <p className="stage-kb-help">{text('保存后需要更新检索，AI 才能查到新内容。', 'After saving, update search so AI can find the new text.', 'AIが新しい内容を参照できるように、保存後に検索インデックスを更新してください。')}</p>}
                </>}
            </>
          )}
        </section>

        <aside className="stage-kb-col stage-kb-search" aria-label={text('在资料里查找', 'Find in materials', '資料内を検索')}>
          <h2 className="stage-kb-search-title">{text('在资料里查找', 'Find in materials', '資料内を検索')}</h2>
          <form className="stage-kb-search-box" role="search" onSubmit={runSearch}>
            <Search size={14} aria-hidden="true" />
            <input
              className="stage-kb-search-input"
              aria-label={text('查找内容', 'Search text', '検索する内容')}
              placeholder={text('人物、地点、事件……', 'People, places, events…', '人物、場所、出来事など')}
              value={kb.searchQuery}
              onChange={event => kb.setSearchQuery(event.target.value)}
            />
            {kb.searchQuery && (
              <Button variant="icon" size="sm" aria-label={text('清除查找', 'Clear search', '検索語を消去')} onClick={clearSearch}>
                <X size={13} aria-hidden="true" />
              </Button>
            )}
            <Button type="submit" variant="secondary" size="sm" disabled={kb.searching || !kb.searchQuery.trim()}>{text('查找', 'Find', '検索')}</Button>
          </form>
          <p className="stage-kb-help">
            {hasMeaningSearch && text('可以按意思和字词查找。', 'Search by meaning and by words.', '意味や語句で検索できます。')}
            {!hasMeaningSearch && !suggestRetrievalModel && text('可以按字词查找。', 'Search by words.', '語句で検索できます。')}
            {suggestRetrievalModel && <>{text('可以按字词查找。配置检索模型后，还能按意思查找。', 'Search by words. Set up a retrieval model to also search by meaning.', '語句で検索できます。検索モデルを設定すると、意味でも検索できます。')}{' '}
              <Button variant="text" size="sm" onClick={openSettings}>{text('去设置', 'Open settings', '設定を開く')}</Button></>}
          </p>
          {vectorless > 0 && (
            <Notice
              tone="warn"
              title={text(`有 ${vectorless} 段资料还不能按意思查找`, `${vectorless} ${pluralEn(vectorless, 'passage')} cannot be searched by meaning yet`, `資料のうち${vectorless}件はまだ意味で検索できません。`)}
              actions={<Button variant="secondary" size="sm" onClick={openSettings}>{text('去设置补全', 'Complete in settings', '設定で不足分を補う')}</Button>}
            />
          )}
          {searchResults.length > 0 && (
            <div className="stage-kb-results-head">
              <span>{text(`找到 ${searchResults.length} 条`, `${searchResults.length} found`, `${searchResults.length}件見つかりました。`)}</span>
              <label>
                {text('最多显示', 'Show up to', '表示上限：')}
                <select className="pi-input stage-kb-topk" value={kb.topK} onChange={event => kb.changeLimit(Number(event.target.value))}>
                  {TOP_K_OPTIONS.map(value => <option key={value} value={value}>{text(`${value} 条`, `${value}`, `${value}件`)}</option>)}
                </select>
              </label>
            </div>
          )}
          {searchResults.length === 0 && kb.searchedQuery && !kb.searching && (
            <p className="stage-kb-help">{text('没有找到相关的资料。', 'Nothing related was found.', '関連する資料は見つかりませんでした。')}</p>
          )}
          {searchResults[0]?.rerankFallback && (
            <p className="stage-kb-help" role="status">{text('这次没能重排，结果按原顺序显示。', 'Reranking was unavailable this time, so results are in their original order.', '今回は検索結果を並べ替えられなかったため、元の順序で表示します。')}</p>
          )}
          <ol className="stage-kb-results" aria-label={text('查找结果', 'Search results', '検索結果')}>
            {[...searchResults].reverse().map((result, position) => (
              <li key={position} className="stage-kb-result">
                <div className="stage-kb-result-source"><FileText size={12} aria-hidden="true" />{result.fileName.replace(/\.[^.]+$/, '')}</div>
                <p>{highlight(result.text, kb.searchedQuery)}</p>
              </li>
            ))}
          </ol>
        </aside>

        <DangerConfirm
          open={pendingDocId !== null}
          onOpenChange={open => { if (!open) setPendingDocId(null) }}
          title={text('放弃未保存的修改？', 'Discard unsaved changes?', '未保存の変更を破棄しますか？')}
          consequence={text(
            `「${selected ? documentName(selected) : ''}」的项目副本有未保存的修改，切换到「${pendingName ? documentName(pendingName) : ''}」后这些修改会丢失。`,
            `The project copy of “${selected ? documentName(selected) : ''}” has unsaved changes. Switching to “${pendingName ? documentName(pendingName) : ''}” discards them.`,
            `「${selected ? documentName(selected) : ''}」のプロジェクト内のコピーに未保存の変更があります。「${pendingName ? documentName(pendingName) : ''}」に切り替えると、その変更は失われます。`,
          )}
          recoverability={text(`丢弃后无法恢复。想保留就选「继续编辑」，再按 ${commandLabel('s')} 保存。`, `This cannot be undone. Choose “Keep editing” and press ${commandLabel('s')} to keep them.`, `破棄した変更は復元できません。残すには「編集を続ける」を選び、${commandLabel('s')}で保存してください。`)}
          confirmLabel={text('放弃并切换', 'Discard and switch', '変更を破棄して切り替え')}
          cancelLabel={text('继续编辑', 'Keep editing', '編集を続ける')}
          onConfirm={() => { if (pendingDocId) void kb.openDocument(pendingDocId) }}
        />
        <DangerConfirm
          open={clearOpen}
          onOpenChange={setClearOpen}
          title={text('清空知识库？', 'Clear the knowledge base?', 'ナレッジベースを空にしますか？')}
          consequence={text(
            '会删除这部作品已导入的全部资料和检索记录。正文、蓝图和故事架构不受影响。',
            'All imported material and search records of this book are removed. The manuscript, blueprint and story architecture are kept.',
            'この作品にインポートしたすべての資料と検索記録を削除します。本文、ブループリント、物語の構成には影響しません。',
          )}
          recoverability={text('清空后无法恢复，资料需要重新导入。', 'This cannot be undone. Material must be imported again.', '消去後は復元できません。資料を再度インポートしてください。')}
          confirmLabel={text('清空知识库', 'Clear knowledge base', 'ナレッジベースを空にする')}
          cancelLabel={text('取消', 'Cancel', 'キャンセル')}
          onConfirm={() => {
            const session = captureProjectSession(project)
            if (session) void kb.clearAll(session)
          }}
        />
        <SameNameDialog conflicts={sameName.subject} onChoose={sameName.answer} />
        <InkDialog
          open={extraction.subject !== null}
          onOpenChange={open => { if (!open) extraction.answer(false) }}
          title={text('把资料发给模型提取角色卡？', 'Send the material to extract character cards?', '資料をモデルに送信して人物カードを抽出しますか？')}
          description={text('资料已存进这部作品的本地知识库。', 'The material is now stored in this book’s local knowledge base.', '資料はこの作品のローカルのナレッジベースに保存されました。')}
          footer={(
            <>
              <Button variant="secondary" onClick={() => extraction.answer(false)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
              <Button variant="primary" onClick={() => extraction.answer(true)}>{text('发送并提取', 'Send and extract', '送信して抽出')}</Button>
            </>
          )}
        >
          <p className="pi-dialog-text">{text(
            `继续的话，本次选中的全部文字会发给「${extraction.subject?.name ?? ''}」（${extraction.subject?.modelName ?? ''}，${extraction.subject?.baseUrl ?? ''}），用来提取可编辑的角色卡。`,
            `If you continue, all selected text is sent to “${extraction.subject?.name ?? ''}” (${extraction.subject?.modelName ?? ''}, ${extraction.subject?.baseUrl ?? ''}) to extract editable character cards.`,
            `続けると、今回選択した全文を「${extraction.subject?.name ?? ''}」（${extraction.subject?.modelName ?? ''}、${extraction.subject?.baseUrl ?? ''}）に送信し、編集可能な人物カードを抽出します。`,
          )}</p>
        </InkDialog>
      </div>
    </div>
  )
}
