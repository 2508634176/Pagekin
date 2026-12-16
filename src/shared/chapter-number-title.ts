const CHINESE_DIGITS = '零一二三四五六七八九'
const CHINESE_UNITS = ['', '十', '百', '千', '万']
const ROMAN = [['m', 1000], ['cm', 900], ['d', 500], ['cd', 400], ['c', 100], ['xc', 90], ['l', 50], ['xl', 40], ['x', 10], ['ix', 9], ['v', 5], ['iv', 4], ['i', 1]] as const
const ENGLISH = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const ENGLISH_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function chinese(value: number): string {
  return Array.from(String(value), (digit, index) => digit === '0'
    ? '零' : `${CHINESE_DIGITS[Number(digit)]}${CHINESE_UNITS[String(value).length - 1 - index]}`)
    .join('').replace(/零+/gu, '零').replace(/零$/u, '').replace(/^一十/u, '十')
}

function roman(value: number): string {
  let rest = value
  return ROMAN.map(([letters, size]) => {
    const count = Math.floor(rest / size)
    rest -= count * size
    return letters.repeat(count)
  }).join('')
}

function english(value: number): string {
  for (const [name, size] of [['thousand', 1000], ['hundred', 100]] as const) {
    if (value >= size) return `${english(Math.floor(value / size))}-${name}${value % size ? `-${english(value % size)}` : ''}`
  }
  if (value < 20) return ENGLISH[value]
  return value % 10 === 0 ? ENGLISH_TENS[value / 10] : `${ENGLISH_TENS[Math.floor(value / 10)]}-${ENGLISH[value % 10]}`
}

export function titleIsOwnChapterNumber(chapterNumber: number, title: string): boolean {
  const plain = title.normalize('NFKC').toLowerCase().trim().replace(/^#{1,3}\s+/u, '').replace(/[\s.。、:·—–-]+$/u, '')
  const isNumber = (value: string) => /^\d+$/u.test(value) && Number(value) === chapterNumber
  const chineseName = /^第\s*(\S+?)\s*章$/u.exec(plain)?.[1]
  if (chineseName) {
    return isNumber(chineseName)
      || chineseName.replaceAll('〇', '零').replaceAll('两', '二').replace(/^一十/u, '十') === chinese(chapterNumber)
  }
  const englishName = /^chapter\s+(.+)$/u.exec(plain)?.[1]
  if (englishName) {
    return isNumber(englishName) || englishName === roman(chapterNumber) || englishName.replace(/\s+(?:and\s+)?/gu, '-') === english(chapterNumber)
  }
  return isNumber(plain)
}
