import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { useProjectStore } from '../../stores/project-store'
import { registerEditorExitSaveHandler, useEditorStore } from '../../stores/editor-store'
import { routeModelId } from '../../services/model-routing'
import { useWorkflowStore } from '../../stores/workflow-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import type { NovelConfig, ProjectData } from '../../shared/ipc-channels'
import { resolveWritingLanguage } from '../../shared/writing-language'
import type { GeneratableField } from '../../services/workflows/commands/generate-field.command'
import { freezeWritingSkillsSnapshot } from '../../services/agent/writing-skill-bindings'
import { randomUUID } from '../../utils/id'
import {
  captureProjectSession,
  isProjectSessionCurrent,
  isProjectSessionPath,
} from '../project-session-gate'
import type { SaveOutcome } from './save-feedback'
import { displayedErrorMessage, authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'

const useSavesInFlight = create<Record<string, boolean>>(() => ({}))

export const NOVEL_GENRES = ['玄幻', '仙侠', '都市', '科幻', '历史', '军事', '游戏', '末世', '悬疑', '灵异', '言情', '古言', '现言', '奇幻', '武侠', '轻小说', '同人', '职场']

export function novelConfigSessionKey(currentProject: ProjectData | null, projectKey: string): string {
  const projectSession = captureProjectSession(currentProject)
  return projectSession && isProjectSessionPath(projectSession, projectKey)
    ? `${projectSession.projectId}:${projectSession.leaseId}`
    : `inactive:${projectKey}`
}

export function useNovelConfigForm(projectKey: string) {
  const currentProject = useProjectStore(s => s.currentProject)
  const updateNovelConfig = useProjectStore(s => s.updateNovelConfig)
  const saveProject = useProjectStore(s => s.saveProject)
  const addLog = useWorkflowStore.getState().addLog
  const sessionKey = novelConfigSessionKey(currentProject, projectKey)
  const saving = useSavesInFlight(s => s[sessionKey] === true)
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome>('idle')
  const [showGenerateConfig, setShowGenerateConfig] = useState(false)
  const text = useLocaleStore(s => s.text)
  const t = useLocaleStore(s => s.t)
  const [generateSession, setGenerateSession] = useState<ReturnType<typeof captureProjectSession>>(null)
  const [generatingState, setGeneratingState] = useState<{ sessionKey: string; field: GeneratableField } | null>(null)
  const [generateErrorState, setGenerateErrorState] = useState<{ sessionKey: string; field: GeneratableField; message: string } | null>(null)
  const generatingField = generatingState?.sessionKey === sessionKey ? generatingState.field : null
  const generateError = generateErrorState?.sessionKey === sessionKey
    ? { field: generateErrorState.field, message: generateErrorState.message }
    : null

  const projectMatches = currentProject?.path === projectKey
  const config = projectMatches ? currentProject.novelConfig : null
  const dirty = useEditorStore(state => state.tabs.some(
    tab => tab.type === 'config' && tab.projectKey === projectKey && tab.dirty,
  ))
  const exitSaveRef = useRef<(propagateFailure?: boolean) => Promise<boolean>>(async () => false)
  useEffect(() => {
    registerEditorExitSaveHandler({
      type: 'config',
      projectKey,
      save: async () => { await exitSaveRef.current(true) },
    })
  }, [projectKey])

  const update = <K extends keyof NovelConfig>(key: K, value: NovelConfig[K]) => {
    if (!config) return
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    updateNovelConfig({ [key]: value }, projectSession)
    setSaveOutcome('idle')
    setGenerateErrorState(error => (error?.sessionKey === sessionKey && error.field === key ? null : error))
  }

  const save = async (propagateFailure = false): Promise<boolean> => {
    const projectSession = captureProjectSession(currentProject)
    if (!config || useSavesInFlight.getState()[sessionKey] || !projectSession || !isProjectSessionPath(projectSession, projectKey)) return false
    useSavesInFlight.setState({ [sessionKey]: true })
    setSaveOutcome('idle')
    try {
      const saved = await saveProject(projectSession)
      if (!isProjectSessionCurrent(projectSession)) return false
      if (!saved) throw authorError(currentInterfaceLocale(), { note: note('项目配置未能写入磁盘', 'The project configuration could not be written to disk.', 'プロジェクトの設定をディスクに書き込めませんでした。') })
      addLog('info', text('小说配置已保存', 'Novel configuration saved', '小説の設定を保存しました。'))
      const stillDirty = useEditorStore.getState().tabs.some(
        tab => tab.type === 'config' && tab.projectKey === projectKey && tab.dirty,
      )
      setSaveOutcome(stillDirty ? 'idle' : 'saved')
      return true
    } catch (error) {
      if (isProjectSessionCurrent(projectSession)) {
        setSaveOutcome('failed')
        console.error('[NovelConfigEditor] 保存失败:', error)
        const reason = displayedErrorMessage(currentInterfaceLocale(), error)
        addLog('error', text(`保存失败：${reason}`, `Save failed: ${reason}`, `保存に失敗しました：${reason}`))
      }
      if (propagateFailure) throw error
      return false
    } finally {
      useSavesInFlight.setState({ [sessionKey]: false })
    }
  }
  useEffect(() => {
    exitSaveRef.current = save
  })

  const openGenerateDialog = () => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    if (!routeModelId('generate-global-config')) {
      addLog('error', t('error.generationModelMissing'))
      return
    }
    setGenerateSession(projectSession)
    setShowGenerateConfig(true)
  }

  const generateField = async (fieldKey: GeneratableField) => {
    const projectSession = captureProjectSession(currentProject)
    if (!projectSession || !isProjectSessionPath(projectSession, projectKey)) return
    if (!routeModelId(`generate-field:${fieldKey}`)) {
      addLog('error', t('error.generationModelMissing'))
      return
    }
    if (generatingField) return

    setGeneratingState({ sessionKey, field: fieldKey })
    setGenerateErrorState(error => (error?.sessionKey === sessionKey ? null : error))
    try {
      const { GenerateFieldCommand } = await import('../../services/workflows/commands/generate-field.command')
      if (!isProjectSessionCurrent(projectSession)) return
      const writingLanguage = resolveWritingLanguage(currentProject?.novelConfig.writingLanguage)
      const writingSkills = await freezeWritingSkillsSnapshot(projectSession, writingLanguage, ['planning'])
      if (!isProjectSessionCurrent(projectSession)) return
      const cmd = new GenerateFieldCommand(fieldKey)
      await cmd.execute({
        step: { id: '', commandId: '', name: '', params: {} },
        context: {
          runId: `config-field:${randomUUID()}`,
          projectPath: projectSession.projectPath,
          projectSession,
          writingLanguage,
          uiLocale: useLocaleStore.getState().locale,
          interfaceLocale: currentInterfaceLocale(),
          writingSkills,
          data: {},
          cancelled: false,
        },
        callbacks: {
          log: (msg: string) => useWorkflowStore.getState().addLog('info', msg),
          setProgress: () => { },
          appendText: () => { },
        },
      })
    } catch (e) {
      if (!isProjectSessionCurrent(projectSession)) return
      const draftChanged = e instanceof Error && e.message === 'GENERATION_AUTHOR_DRAFT_CHANGED'
      const reason = displayedErrorMessage(currentInterfaceLocale(), e)
      addLog('error', draftChanged
        ? text(
          '设定中途改过，你的修改还在。请重新生成。',
          'The setup changed partway; your edits are kept. Generate again.',
          '途中で作品設定が変わりました。変更は残っています。もう一度生成してください。',
        )
        : text(`生成失败：${reason}`, `Generation failed: ${reason}`, `生成に失敗しました：${reason}`))
      setGenerateErrorState({ sessionKey, field: fieldKey, message: draftChanged
        ? text('生成期间设定改过了，已保留你的修改，请再生成一次', 'The setup changed while generating. Your edits are kept; generate again', '生成中の設定変更は保持されています。もう一度生成してください。')
        : reason.replace(/[。.]\s*$/, '') })
    } finally {
      setGeneratingState(current => (current?.sessionKey === sessionKey ? null : current))
    }
  }

  const applyGeneratedTo = (session: ReturnType<typeof captureProjectSession>) => (parsed: Partial<NovelConfig>) => {
    if (!isProjectSessionCurrent(session)) return
    updateNovelConfig(parsed, session)
  }

  const generateDialog = {
    isOpen: showGenerateConfig,
    onClose: () => {
      setGenerateSession(null)
      setShowGenerateConfig(false)
    },
    onGenerated: applyGeneratedTo(generateSession),
  }

  return {
    config,
    projectMatches,
    dirty,
    saving,
    saveOutcome,
    update,
    save,
    generatingField,
    generateError,
    generateField,
    openGenerateDialog,
    generateDialog,
    applyGeneratedTo,
  }
}
