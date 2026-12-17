import type { LocalizedText } from '../../../i18n/core'

export const proseFindLabel = ({ replace }: { replace: boolean }, text: LocalizedText) => replace
  ? text('查找和替换', 'Find and replace', '検索と置換')
  : text('查找', 'Find', '検索')
