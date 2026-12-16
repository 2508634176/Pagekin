import { countDraftUnits } from './draft-units'
import type { VisibleArtifact } from './generation-contract'
import { composeVisibleContinuation, VISIBLE_CONTINUATION_VERSION } from './visible-continuation'

export const DRAFT_VISIBLE_TEXT_VERSION = 'draft-visible-v3' as const
export type DraftVisibleTextVersion = 'draft-visible-v1' | 'draft-visible-v2' | typeof DRAFT_VISIBLE_TEXT_VERSION
export function isDraftVisibleTextVersion(value: unknown): value is DraftVisibleTextVersion {
  return value === 'draft-visible-v1' || value === 'draft-visible-v2' || value === DRAFT_VISIBLE_TEXT_VERSION
}
export const DRAFT_CONDENSE_PURPOSE = 'chapter-draft-condense' as const
export const SPLIT_REPLY_PURPOSES: readonly string[] = ['chapter-draft', 'chapter-draft-continuation', 'chapter-draft-no-progress-recovery', DRAFT_CONDENSE_PURPOSE,
  'refine-draft', 'refine-from-review']

type SplitReplyVersion = DraftVisibleTextVersion | typeof VISIBLE_CONTINUATION_VERSION
const SPLITS_REPLY = {
  'draft-visible-v1': false,
  'draft-visible-v2': false,
  'draft-visible-v3': true,
  'visible-append-v1': true,
} satisfies Record<SplitReplyVersion, boolean>
const FINAL_MIN_UNITS = 300
export function splitDraftReply({ text, finalStart }: Pick<VisibleArtifact, 'text' | 'finalStart'>,
  version: SplitReplyVersion = DRAFT_VISIBLE_TEXT_VERSION): { kept: string; replaced?: string } {
  if (!SPLITS_REPLY[version] || finalStart === undefined) return { kept: text }
  const replaced = text.slice(0, finalStart).trim(), kept = text.slice(finalStart)
  return replaced && countDraftUnits(kept) >= FINAL_MIN_UNITS ? { kept, replaced } : { kept: text }
}

export function stripDraftThinkingTags(text: string): string {
  if (!text) return text
  const withoutPairedThinking = text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
  const orphanClosingTag = /<\/think>/i.exec(withoutPairedThinking)
  if (!orphanClosingTag || orphanClosingTag.index === undefined) {
    return withoutPairedThinking.replace(/<\/?think>/gi, '').trim()
  }

  const hiddenPrefix = withoutPairedThinking.slice(0, orphanClosingTag.index)
  const visibleSuffix = withoutPairedThinking.slice(orphanClosingTag.index + orphanClosingTag[0].length)
  const looksLikeReasoning = /^\s*(?:思考|推理|分析|reasoning|analysis)/iu.test(hiddenPrefix)
  const hasStructuredVisibleSuffix = /^\s*(?:```(?:json)?\s*)?[{[]/iu.test(visibleSuffix)
  const cleaned = looksLikeReasoning || hasStructuredVisibleSuffix
    ? visibleSuffix
    : `${hiddenPrefix}${visibleSuffix}`
  return cleaned.replace(/<\/?think>/gi, '').trim()
}

export function sanitizeDraftText(text: string, version: DraftVisibleTextVersion = DRAFT_VISIBLE_TEXT_VERSION): string {
  const cleaned = stripDraftThinkingTags(text)
    .replace(/^\s*(?:点我继续生成后续内容|继续生成后续内容|请点击继续|未完待续)\s*$/gmi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const paragraphs = cleaned.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
  if (version !== 'draft-visible-v1') return paragraphs.join('\n\n')
  const seen = new Set<string>()
  return paragraphs.filter(paragraph => {
    const key = paragraph.replace(/\s+/g, '')
    if (key.length >= 40 && seen.has(key)) return false
    if (key.length >= 40) seen.add(key)
    return true
  }).join('\n\n')
}

export function composeDraftVisibleContinuation(existing: string, addition: string,
  version: DraftVisibleTextVersion = DRAFT_VISIBLE_TEXT_VERSION): string {
  return sanitizeDraftText(composeVisibleContinuation(sanitizeDraftText(existing, version), sanitizeDraftText(addition, version)), version)
}
