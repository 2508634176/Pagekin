import fs from 'node:fs'
import path from 'node:path'

function codesIn(files: string[], pattern: RegExp): string[] {
  const codes = new Set<string>()
  for (const file of files) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(pattern)) codes.add(match[0])
  }
  return [...codes].sort()
}

export function secureFileSystemCodes(files: readonly string[]): string[] {
  const sources = files.filter(file => path.posix.dirname(file) === 'electron/security' && /\.(ts|m|cs|ps1)$/.test(file))
  return codesIn([...sources, 'src/shared/file-helper.ts'].map(file => path.resolve(file)), /SECURE_FS_[A-Z0-9_]+/g)
}

export function externalFileGrantCodes(): string[] {
  return codesIn([path.resolve('electron/services/external-file-grant-service.ts')], /EXTERNAL_FILE_GRANT_[A-Z0-9_]+/g)
}

export const READ_FAILURE_TEXT = {
  SECURE_FS_INVALID_TEXT: '这个文件不是 UTF-8 编码的文本。请用文本编辑器另存为 UTF-8 后重新导入。',
  SECURE_FS_FILE_TOO_LARGE: '这个文件超过 64 MB，读不进来。请拆成几个小文件后重新导入。',
  SECURE_FS_OPEN_FAILED: '系统不让打开这个文件。请把它复制到桌面等普通文件夹，再重新导入。',
  SECURE_FS_FILE_IN_USE: '这个文件正被别的程序占用。请关掉打开它的程序，再重新导入。',
  SECURE_FS_HELPER_UNAVAILABLE: '作品还在，手写的设定和正文照常保存。书童的文件助手用不了，多半是被杀毒软件拦截了，所以 AI 写作、导入文件和导出小说用不了。请在杀毒软件的隔离区恢复它并设为信任，或重新安装书童。',
  SECURE_FS_HELPER_UNAVAILABLE_MACOS: '作品还在，手写的设定和正文照常保存。书童的文件助手用不了，所以 AI 写作、导入文件和导出小说用不了。请重新安装书童。',
  SECURE_FS_HELPER_TIMEOUT: '作品还在，但书童的文件助手太久没有回应，这次操作可能没完成。请稍后再试，还不行就重启书童。',
  generic: '无法读取所选文件；请重新选择后再试。',
} as const

export function expectedReadFailureText(code: string): string {
  return Object.hasOwn(READ_FAILURE_TEXT, code)
    ? READ_FAILURE_TEXT[code as keyof typeof READ_FAILURE_TEXT]
    : READ_FAILURE_TEXT.generic
}
