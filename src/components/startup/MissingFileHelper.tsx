import { useState } from 'react'
import { ignoreFailure } from '../../shared/ignore-failure'
import type { FileHelperPlatform } from '../../shared/file-helper'
import { ipc } from '../../services/ipc-client'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { Button } from '../ui/Button'

export function MissingFileHelper({ platform, theme, onEnter }: { platform: FileHelperPlatform; theme: string; onEnter: () => void }) {
  const text = useLocaleStore(state => state.text)
  const [guideFailed, setGuideFailed] = useState(false)
  const openGuide = async () => {
    const opened = await ignoreFailure('file helper guide request failed', () =>
      ipc.invoke('startup:open-file-helper-guide', activeInterfaceLocale(useLocaleStore.getState())))
    setGuideFailed(!opened)
  }
  return (
    <main className="paper-ink flex h-screen flex-col items-center justify-center gap-4 px-8" data-theme={theme}>
      <h1 className="text-xl font-semibold">{text('书童少了一个文件', 'Pagekin is missing a file', 'Pagekin のファイルが足りません')}</h1>
      <p role="alert" className="max-w-xl text-balance text-center text-base">{platform === 'win32'
        ? text('文件助手可能被杀毒软件隔离了。请恢复并信任它，或重装书童。', 'Antivirus software may have quarantined the file helper. Restore and trust it, or reinstall Pagekin.', 'ファイル補助プログラムがウイルス対策ソフトに隔離された可能性があります。復元して信頼済みにするか、Pagekin を再インストールしてください。')
        : text('书童的文件助手不见了。请重新安装书童。', 'Pagekin’s file helper is missing. Reinstall Pagekin.', 'Pagekin のファイル補助プログラムが見つかりません。Pagekin を再インストールしてください。')}</p>
      <p className="max-w-xl text-balance text-center text-sm text-[var(--ink-2)]">{text('作品还在，手写的照常保存。AI 写作、导入、导出暂时用不了。', 'Your books are safe and what you write still saves. AI writing, import, and export won’t work for now.', '作品は残っていて、自分で書いた内容は保存できます。AI 執筆、取り込み、書き出しは今は使えません。')}</p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button variant="primary" onClick={() => { void openGuide() }}>{text('查看解决办法', 'See how to fix it', '対処方法を見る')}</Button>
        <Button variant="secondary" onClick={onEnter}>{text('先进书房', 'Go to library anyway', 'このまま本棚へ')}</Button>
        <Button variant="text" onClick={() => { void ignoreFailure('window close failed', () => ipc.invoke('window:close')) }}>{text('关闭应用', 'Close app', 'アプリを閉じる')}</Button>
      </div>
      {guideFailed && <p role="status" className="text-sm text-[var(--ink-2)]">{text('没能打开浏览器，请再试一次。', 'Could not open your browser. Try again.', 'ブラウザーを開けませんでした。もう一度お試しください。')}</p>}
    </main>
  )
}
