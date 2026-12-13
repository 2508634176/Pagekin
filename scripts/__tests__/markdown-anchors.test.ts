import { expect, it } from 'vitest'

import { markdownAnchors } from '../../test/helpers/markdown-anchors'

it('代码块里的井号行不算标题，重复的标题按 GitHub 的规则加序号', () => {
  expect(markdownAnchors([
    '# 安装', '## 安装', '```bash', '## 不是标题', '```', '1. 步骤', '   ~~~', '   ## 也不是', '   ~~~', '## 更新', '### 更新', '## 更新',
  ].join('\n'))).toEqual(['安装', '安装-1', '更新', '更新-1', '更新-2'])
})
