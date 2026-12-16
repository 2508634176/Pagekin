import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

it('字词组能用现在的生产代码跑完评估，候选都带字词得分', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'knowledge-rerank-run-')), out = path.join(dir, 'fts.json')
  try {
    const run = spawnSync(process.execPath, [path.resolve(__dirname, '../eval/knowledge-rerank.mjs'), 'run', '--group', 'fts', '--out', out], { encoding: 'utf8' })
    expect(run.status, run.stderr).toBe(0)
    const { queries } = JSON.parse(readFileSync(out, 'utf8')) as { queries: { candidates: { ftsRank: number }[] }[] }
    expect(queries.length).toBeGreaterThan(0)
    for (const { candidates } of queries) {
      expect(candidates.length).toBeGreaterThan(0)
      expect(candidates.every(({ ftsRank }) => ftsRank > 0)).toBe(true)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 60_000)
