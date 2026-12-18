import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import StageSettings from '../../stage/settings/StageSettings'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
let invoke: ReturnType<typeof vi.fn>

async function renderSection(section: 'proxy' | 'appearance') {
  useLayoutStore.setState({ settingsSection: section })
  await act(async () => root.render(<StageSettings library={false} />))
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'zh-CN' })
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'config:get') return { autoOpenNextChapterAfterFinalize: false }
    if (channel === 'config:set') return { success: true }
    throw new Error(`Unexpected IPC channel: ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
})

describe('settings persistence truthfulness', () => {
  it.each([
    ['business failure', () => Promise.resolve({ success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }), /^设置没有保存，请检查磁盘空间和写入权限。$/],
    ['generic IPC failure', () => Promise.resolve({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } }), /^出了意外问题，暂时说不清原因。请再试一次。$/],
    ['transport rejection', () => Promise.reject(new Error('IPC unavailable')), /^出了意外问题，暂时说不清原因。请再试一次。$/],
  ] as const)('does not report proxy settings as saved after a %s', async (_label, failure, expected) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'config:get') return { proxy: { enabled: false, type: 'http', host: '', port: 7890 } }
      if (channel === 'config:set') return failure()
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })
    await renderSection('proxy')

    await act(async () => page.getByRole('button', { name: '保存代理设置' }).click())

    await expect.element(page.getByText(expected)).toBeVisible()
    await expect.element(page.getByText('已保存')).not.toBeInTheDocument()
  })

  it.each([
    ['CONFIG_FILE_DAMAGED', /自动打开下一章设置保存失败.*没保存，config.json 坏了。请到数据文件夹移走它。/u],
    ['IPC_HANDLER_FAILED', /自动打开下一章设置保存失败.*出了意外问题，暂时说不清原因。请再试一次。/u],
  ] as const)('rolls back the auto-open-next setting after %s', async (code, expected) => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'config:get') return { autoOpenNextChapterAfterFinalize: false }
      if (channel === 'config:set') return { success: false, failure: { code } }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })
    await renderSection('appearance')
    const toggle = page.getByRole('switch', { name: '定稿后打开下一章' })
    await expect.element(toggle).not.toBeChecked()

    await act(async () => (toggle.element() as HTMLInputElement).click())

    await expect.element(toggle).not.toBeChecked()
    await expect.element(page.getByText(expected)).toBeVisible()
  })

  it('后台通知默认开着，关掉后写进配置', async () => {
    await renderSection('appearance')
    const toggle = page.getByRole('switch', { name: '在后台时通知我' })
    await expect.element(toggle).toBeChecked()

    await act(async () => (toggle.element() as HTMLInputElement).click())

    await expect.element(toggle).not.toBeChecked()
    expect(invoke).toHaveBeenCalledWith('config:set', { backgroundStageNotifications: false })
  })

  it('读到已关闭的后台通知时显示为关', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'config:get') return { backgroundStageNotifications: false }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })
    await renderSection('appearance')
    await expect.element(page.getByRole('switch', { name: '在后台时通知我' })).not.toBeChecked()
  })

  it('定稿后自动检查后面的蓝图默认开着，关掉后写进配置', async () => {
    await renderSection('appearance')
    const toggle = page.getByRole('switch', { name: '定稿后自动检查后面的蓝图' })
    await expect.element(toggle).toBeChecked()

    await act(async () => (toggle.element() as HTMLInputElement).click())

    await expect.element(toggle).not.toBeChecked()
    expect(invoke).toHaveBeenCalledWith('config:set', { blueprintStateCheckAfterFinalize: false })
  })

  it('读到已关闭的定稿后自动检查开关时显示为关', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'config:get') return { blueprintStateCheckAfterFinalize: false }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })
    await renderSection('appearance')
    await expect.element(page.getByRole('switch', { name: '定稿后自动检查后面的蓝图' })).not.toBeChecked()
  })
})
