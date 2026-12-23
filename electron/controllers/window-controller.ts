import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, type IpcMainInvokeEvent, type RenderProcessGoneDetails } from 'electron'
import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import { handle } from '../ipc/handle'
import { getGlobalDataRoot } from '../services/app-data-locator'
import { holdSessionEnd } from '../services/session-end-hold'
import { forgetUnsavedEditsClaims, settleUnsavedEditsOnClose } from '../services/unsaved-edits-store'
import { activeGenerationRunSummaries, type ActiveGenerationRunSummary } from './generation-controller'

interface RendererDiagnosticRecord {
  timestamp: string
  event: 'render-process-gone' | 'unresponsive'
  windowId: number
  reason: string
  exitCode: number | null
  activeRuns: ActiveGenerationRunSummary[]
}

function resolveRendererDiagnosticLogPath(): string | null {
  try {
    return path.join(getGlobalDataRoot(), 'logs', 'renderer-diagnostics.jsonl')
  } catch {
    return null
  }
}

function persistRendererDiagnostic(windowId: number, diagnostic: Pick<RendererDiagnosticRecord, 'event' | 'reason' | 'exitCode'>): void {
  const activeRuns = ignoreFailureSync('Failed to read active generation runs for renderer diagnostic', () => activeGenerationRunSummaries()) ?? []
  const record: RendererDiagnosticRecord = {
    timestamp: new Date().toISOString(),
    event: diagnostic.event,
    windowId,
    reason: diagnostic.reason,
    exitCode: diagnostic.exitCode,
    activeRuns,
  }
  console.error('[window] renderer diagnostic', record)
  const logPath = resolveRendererDiagnosticLogPath()
  if (!logPath) return
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8')
  } catch (error) {
    console.warn('[window] failed to persist renderer diagnostic', error)
  }
}

interface WindowCloseGuardState {
  approved: boolean
  quitRequested: boolean
  pendingRequestId: string | null
  requestSequence: number
}

const closeGuardStates = new WeakMap<BrowserWindow, WindowCloseGuardState>()

function getSenderWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

export function installWindowCloseGuard(win: BrowserWindow): void {
  const state: WindowCloseGuardState = {
    approved: false,
    quitRequested: false,
    pendingRequestId: null,
    requestSequence: 0,
  }
  closeGuardStates.set(win, state)
  const noteQuitRequest = () => { state.quitRequested = true }
  app.on('before-quit', noteQuitRequest)
  win.on('closed', () => app.off('before-quit', noteQuitRequest))
  const forgetRenderer = (diagnostic?: Pick<RendererDiagnosticRecord, 'event' | 'reason' | 'exitCode'>) => {
    state.pendingRequestId = null
    state.quitRequested = false
    holdSessionEnd(null)
    forgetUnsavedEditsClaims(win.webContents)
    if (diagnostic) persistRendererDiagnostic(win.id, diagnostic)
  }
  win.webContents.on('did-navigate', () => forgetRenderer())
  win.webContents.on('render-process-gone', (_event, details?: RenderProcessGoneDetails) => {
    forgetRenderer({
      event: 'render-process-gone',
      reason: typeof details?.reason === 'string' && details.reason ? details.reason : 'unknown',
      exitCode: typeof details?.exitCode === 'number' ? details.exitCode : null,
    })
  })
  win.on('unresponsive', () => {
    persistRendererDiagnostic(win.id, { event: 'unresponsive', reason: 'unresponsive', exitCode: null })
  })
  win.on('close', (event) => {
    if (
      state.approved
      || win.webContents.isDestroyed()
      || win.webContents.isCrashed()
      || win.webContents.isLoadingMainFrame()
    ) return
    event.preventDefault()
    if (state.pendingRequestId) return
    state.pendingRequestId = `${win.id}:${++state.requestSequence}`
    win.webContents.send('window:close-requested', { requestId: state.pendingRequestId })
  })
}

export function registerWindowController() {
  handle('window:minimize', async (event) => {
    const win = getSenderWindow(event)
    win?.minimize()
    return { success: !!win }
  })

  handle('window:toggle-maximize', async (event) => {
    const win = getSenderWindow(event)
    if (!win) return { success: false }

    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }

    return { success: true, maximized: win.isMaximized() }
  })

  handle('window:close', async (event) => {
    const win = getSenderWindow(event)
    win?.close()
    return { success: !!win }
  })

  handle('window:hold-session-end', async (_event, reason: string | null) => {
    holdSessionEnd(reason)
    return { success: true }
  })

  handle('window:resolve-close', async (event, requestId: unknown, decision: unknown) => {
    const win = getSenderWindow(event)
    const state = win ? closeGuardStates.get(win) : undefined
    if (
      !win
      || !state
      || typeof requestId !== 'string'
      || state.pendingRequestId !== requestId
      || (decision !== 'proceed' && decision !== 'cancel')
    ) return { success: false }

    state.pendingRequestId = null
    if (decision === 'cancel') {
      state.quitRequested = false
      return { success: true }
    }

    state.approved = true
    settleUnsavedEditsOnClose(win.webContents)
    if (state.quitRequested) app.quit()
    else win.close()
    return { success: true }
  })
}
