export type QuoteLine = { text: string; start: number }

export function splitQuote(quote: string): { passage: string; lines: QuoteLine[] } {
  const passage = quote.replace(/\r\n?/g, '\n')
  let start = 0
  const lines = passage.split('\n').map(text => {
    const line = { text, start }
    start += text.length + 1
    return line
  })
  return { passage, lines: lines.filter(line => line.text.trim()) }
}
