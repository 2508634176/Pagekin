const FILE_NAME_BYTES = 255
const byteLength = (value: string) => new TextEncoder().encode(value).length

export function chapterTitleByteLimit(chapterNumber: number): number {
  const longestNameAroundTitle = `.第${chapterNumber}章  (${'x'.repeat(12)}-999).txt.${'x'.repeat(36)}.tmp`
  return FILE_NAME_BYTES - byteLength(longestNameAroundTitle)
}

export function chapterTitleFitsFileName(chapterNumber: number, title: string): boolean {
  return byteLength(title) <= chapterTitleByteLimit(chapterNumber)
}
