import { chapterTitleFitsFileName } from '../shared/chapter-title-limit'

export const CHAPTER_RETITLE_SUPPLEMENT_ZH = `【按正文起名的补充】
下面是这一章已经写好的正文。请按正文重新起 3 个章名，供作者挑选。
起名之前先想清楚两件事，写进输出的 main 和 hidden：
- main：这一章从头到尾围着哪件事转。读完的人跟别人说起这一章，会怎么说它。只写一件，一笔带过的动作、摆设和环境细节不算。
- hidden：这一章到后面才揭开的真相、转折和结果。没有就写「无」。
起名时：
- 3 个章名写的都是 main 那件事，抓住其中一直摆在人物面前的那个人、那样东西、那个地方、那句话或那件要办的事。读完的人一眼认得出说的是这一章；只在一小段里出现过的细节不当章名。
- 章名里不能有 hidden 的内容。没读过正文的人只看章名，不会提前知道真相、转折或结果。会，就换成它指着的那样东西或那件事。
- 最能代表整章的放第一个。3 个切入各不相同，不要同一句话换三种说法。
- 上面规则里「情节大纲里的章名」，在这里指【现在的章名】：它起在正文之前，可能已经对不上。不要照抄，也不要只改一两个字；它写的那件事就是 main 时，换一个说得更准、更完整的。
- 句式和长短向【相邻章名】看齐。
只输出 JSON：{"main":"…","hidden":"…","titles":["…","…","…"]}`

export const CHAPTER_RETITLE_SUPPLEMENT_EN = `[Naming from the finished text]
Below is the finished text of this chapter. Name it again from the text: give 3 titles for the author to choose from.
First settle two things and write them into main and hidden in the output:
- main: the one thing this chapter turns on from start to finish. How would someone who has read it refer to this chapter when telling a friend? Give one thing only. Actions, furnishings and background details mentioned in passing do not count.
- hidden: the truths, reversals and outcomes that only come out later in this chapter. Write “none” if there are none.
Then name it:
- All 3 titles are about main. Take hold of the person, object, place, line or task that stays in front of the characters throughout. Someone who has read the chapter should know at a glance which one it is. A detail that appears in only one short passage is not a title.
- Nothing from hidden may appear in a title. Someone who has not read the chapter must not learn a truth, reversal or outcome from the title alone. If they would, name the object or matter it points to instead.
- Put the title that best stands for the whole chapter first. Each of the 3 comes at it differently; do not give one idea in three wordings.
- Where the rules above say “chapter names in the plot outline”, read “the current title”. It was written before the text and may no longer fit. Do not copy it or change only a word or two; if what it names is main, give a title that says it more precisely and fully.
- Where the rules above mention keyEvents and suspenseHook, read “the text below” and “how the chapter ends”.
- Match the phrasing and length of the neighbouring titles.
Output JSON only: {"main":"…","hidden":"…","titles":["…","…","…"]}`

const CHAPTER_PREFIX = /^(?:第\s*[0-9〇零一二两三四五六七八九十百千]+\s*章|chapter\s+(?:\d+|[ivxlc]+)\b)/iu
const HEADING_MARK = /^#{1,3}\s+/u
const TITLE_SEPARATOR = /^(?:[.．、。_](?![.．])[\s：:·—–-]*|[\s：:·—–-]+)/u
const SEPARATORS_ONLY = /^[\s.．。、_：:·—–-]*$/u
const PARSED_SEPARATOR = /^(?:[.．](?![.．0-9])|[、。_])[\s：:·—–-]*/u
const WRAPPED = /^["'“‘「『《〈][^"'“”‘’「」『』《》〈〉]*["'”’」』》〉]$/u

interface NumberedTitle {
  number: number
  title: string
}

function withoutChapterNumber(title: string): string {
  const trimmed = title.trim()
  const heading = trimmed.replace(HEADING_MARK, '')
  const rest = heading.replace(CHAPTER_PREFIX, '')
  if (SEPARATORS_ONLY.test(rest)) return ''
  if (rest === heading) return trimmed.replace(PARSED_SEPARATOR, '')
  return TITLE_SEPARATOR.test(rest) ? rest.replace(TITLE_SEPARATOR, '') : trimmed
}

export function authorChapterTitle({ number, title }: NumberedTitle, titlesRepeat = false): string {
  const name = withoutChapterNumber(title)
  const isChapterNumber = /^\d+$/u.test(name) && Number(name) === number
  return titlesRepeat || isChapterNumber || !chapterTitleFitsFileName(number, name) ? '' : name
}

export async function importedTitlesRepeat(listChapters: (afterChapterNumber: number) => Promise<readonly NumberedTitle[]>): Promise<boolean> {
  let count = 0
  let first = ''
  let page = await listChapters(0)
  while (page.length > 0) {
    for (const chapter of page) {
      const name = withoutChapterNumber(chapter.title)
      if (count === 0) first = name
      else if (name !== first) return false
      count += 1
    }
    page = await listChapters(page.at(-1)!.number)
  }
  return count > 1
}

export function usableChapterTitles(candidates: unknown, currentTitle: string, chapterNumber: number): string[] {
  if (!Array.isArray(candidates)) return []
  const titles = candidates
    .flatMap(candidate => typeof candidate === 'string' ? [candidate.trim()] : [])
    .filter(title => title && title !== currentTitle.trim() && !/[\r\n]/u.test(title) && !CHAPTER_PREFIX.test(title) && !WRAPPED.test(title) && chapterTitleFitsFileName(chapterNumber, title))
  return [...new Set(titles)].slice(0, 3)
}
