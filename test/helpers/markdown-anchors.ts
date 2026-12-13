export function markdownAnchors(markdown: string): string[] {
  const seen = new Map<string, number>()
  const prose = markdown.replace(/^ *(`{3,}|~{3,}).*\n[\s\S]*?^ *\1.*$/gmu, '')
  return [...prose.matchAll(/^#{1,6} (.+)$/gmu)].map(([, heading]) => {
    const anchor = heading!.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/gu, '-')
    const repeats = seen.get(anchor) ?? 0
    seen.set(anchor, repeats + 1)
    return repeats ? `${anchor}-${repeats}` : anchor
  })
}
