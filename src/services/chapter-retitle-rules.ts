import { chapterTitleFitsFileName } from '../shared/chapter-title-limit'

export const CHAPTER_RETITLE_SUPPLEMENT_ZH = `【按正文起名的补充】
下面是这一章已经写好的正文。请按正文重新起 3 个章名，供作者挑选，最看好的放第一个。
- 上面规则里「情节大纲里的章名」，在这里指【现在的章名】：它起在正文之前，可能已经对不上。不要照抄，也不要只改一两个字。
- 你读完了全文，读者在目录里还一个字没读。章名只取正文前半已经摆出来的人、物、处境；后半才揭开的真相、反转和结局，一律不进章名。
- 3 个章名各取正文里不同的一样东西，不要同一个意思换三种说法。
- 句式和长短向【相邻章名】看齐。
只输出 JSON：{"titles":["…","…","…"]}`

export const CHAPTER_RETITLE_SUPPLEMENT_EN = `[Naming from the finished text]
Below is the finished text of this chapter. Name it again from the text: give 3 titles for the author to choose from, your first choice first.
- Where the rules above say “chapter names in the plot outline”, read “the current title”. It was written before the text and may no longer fit. Do not copy it or change only a word or two.
- Where the rules above mention keyEvents and suspenseHook, read “the second half of the text below” and “how the chapter ends”.
- You have read the whole chapter; a reader looking at the table of contents has read none of it. Use only people, things and situations the first half already puts on the page. Anything revealed, reversed or settled later stays out of the title.
- Each of the 3 titles picks a different thing from the text. Do not give one idea in three wordings.
- Match the phrasing and length of the neighbouring titles.
Output JSON only: {"titles":["…","…","…"]}`

const CHAPTER_PREFIX = /^(?:第\s*[0-9〇零一二两三四五六七八九十百千]+\s*章|chapter\s+(?:\d+|[ivxlc]+)\b)/iu
const WRAPPED = /^["'“‘「『《〈][^"'“”‘’「」『』《》〈〉]*["'”’」』》〉]$/u

export function usableChapterTitles(candidates: unknown, currentTitle: string, chapterNumber: number): string[] {
  if (!Array.isArray(candidates)) return []
  const titles = candidates
    .flatMap(candidate => typeof candidate === 'string' ? [candidate.trim()] : [])
    .filter(title => title && title !== currentTitle.trim() && !/[\r\n]/u.test(title) && !CHAPTER_PREFIX.test(title) && !WRAPPED.test(title) && chapterTitleFitsFileName(chapterNumber, title))
  return [...new Set(titles)].slice(0, 3)
}
