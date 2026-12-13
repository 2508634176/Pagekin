export const markdownAnchors = (markdown: string) => [...markdown.matchAll(/^#{2,6} (.+)$/gmu)]
  .map(([, heading]) => heading!.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/gu, '-'))
