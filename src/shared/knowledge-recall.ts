export const RECIPROCAL_RANK_K = 60

export function fuseRecall<T>(meaning: readonly T[], words: readonly T[], identity: (item: T) => string): T[] {
  const fused = new Map<string, { item: T; score: number; order: number }>()
  for (const ranking of [words, meaning]) {
    const seen = new Set<string>()
    for (const item of ranking) {
      const key = identity(item)
      if (seen.has(key)) continue
      seen.add(key)
      const entry = fused.get(key) ?? { item, score: 0, order: fused.size }
      fused.set(key, { item, score: entry.score + 1 / (RECIPROCAL_RANK_K + seen.size), order: entry.order })
    }
  }
  return [...fused.values()].sort((left, right) => right.score - left.score || left.order - right.order).map(entry => entry.item)
}
