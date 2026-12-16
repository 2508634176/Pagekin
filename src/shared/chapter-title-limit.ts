const FILE_NAME_BYTES = 255
const WINDOWS_PATH_CHARACTERS = 259
const LONGEST_PROJECT_PATH_CHARACTERS = 85
const byteLength = (value: string) => new TextEncoder().encode(value).length

export function chapterTitleByteLimit(chapterNumber: number): number {
  const longestNameAroundTitle = `.第${chapterNumber}章  (${'x'.repeat(12)}-999).txt.${'x'.repeat(36)}.tmp`
  return FILE_NAME_BYTES - byteLength(longestNameAroundTitle)
}

export function chapterTitleFitsFileName(chapterNumber: number, title: string): boolean {
  return byteLength(title) <= chapterTitleByteLimit(chapterNumber)
}

export function shortenTitleForFileName(chapterNumber: number, title: string): string {
  const longestNameAroundTitle = `第${chapterNumber}章  (${'x'.repeat(12)}-999).txt`
  const characterLimit = WINDOWS_PATH_CHARACTERS - LONGEST_PROJECT_PATH_CHARACTERS - 1 - longestNameAroundTitle.length
  let shortened = ''
  for (const character of title) {
    const next = shortened + character
    if (next.length > characterLimit || !chapterTitleFitsFileName(chapterNumber, next)) return shortened
    shortened = next
  }
  return title
}
