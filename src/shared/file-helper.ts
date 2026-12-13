import { failureOf } from './failure'
import type { InterfaceLocale } from '../i18n/types'

export type FileHelperPlatform = 'win32' | 'darwin'

export const FILE_HELPER_FAILURE_KEYS = {
  SECURE_FS_HELPER_UNAVAILABLE: 'error.fileHelperUnavailable',
  SECURE_FS_HELPER_UNAVAILABLE_MACOS: 'error.fileHelperUnavailableMac',
  SECURE_FS_HELPER_TIMEOUT: 'error.fileHelperTimeout',
} as const

type FileHelperCode = keyof typeof FILE_HELPER_FAILURE_KEYS

export const FILE_HELPER_UNAVAILABLE: Readonly<Record<FileHelperPlatform, FileHelperCode>> = {
  win32: 'SECURE_FS_HELPER_UNAVAILABLE',
  darwin: 'SECURE_FS_HELPER_UNAVAILABLE_MACOS',
}

export function fileHelperFailure(error: unknown): { code: FileHelperCode } | undefined {
  const code = failureOf(error)?.code
  return code && Object.hasOwn(FILE_HELPER_FAILURE_KEYS, code) ? { code: code as FileHelperCode } : undefined
}

const GUIDE = 'https://github.com/EthanYoQ/Pagekin/blob/master/docs/guide'
const GUIDE_SECTIONS: Readonly<Record<FileHelperPlatform, Readonly<Record<'zh' | 'en', string>>>> = {
  win32: { zh: '杀毒软件拦截或删掉了文件', en: 'antivirus-software-blocked-or-deleted-a-file' },
  darwin: { zh: 'macosapple-silicon-与-intel', en: 'macos-apple-silicon-and-intel' },
}

export function fileHelperGuideUrl(platform: FileHelperPlatform, locale: InterfaceLocale): string {
  const language = locale === 'zh-CN' ? 'zh' : 'en'
  return `${GUIDE}/install.${language}.md#${encodeURIComponent(GUIDE_SECTIONS[platform][language])}`
}
