import { spawn, type ChildProcess } from 'node:child_process'

let holder: ChildProcess | undefined

export function holdSessionEnd(reason: string | null): void {
  holder?.stdin?.destroy()
  holder = undefined
  if (reason === null || process.platform !== 'linux') return
  const child = spawn('gnome-session-inhibit',
    ['--inhibit', 'logout', '--app-id', 'ai-novel-writer', '--reason', reason, 'cat'],
    { stdio: ['pipe', 'ignore', 'ignore'] })
  holder = child
  child.on('error', error => console.warn('[session-end-hold] 无法登记未保存提醒:', error.message))
  child.on('exit', code => { if (holder === child) console.warn('[session-end-hold] 未保存提醒提前结束，退出码:', code) })
}
