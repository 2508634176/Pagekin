## f2pw-scenarios.mjs 的场景（打开作品后立刻生成时旧提示词覆盖被当成坏文件）

场景在 `scripts/redesign/f2pw-scenarios.mjs`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `f2pw-legacy-prompt-immediate-review` | 示例作品放一个合法的旧覆盖 `consistency_check.json`（无语言后缀、无 `writingLanguage`），重载后从书房打开，不等加载完就进第 4 章点「AI 审稿」：不出「请到「设置 → 提示词模板」修好」，审稿报告打开，假模型收到的审稿请求里带着旧覆盖内容的标记「【旧覆盖标记 F2PW】」；磁盘上是 `consistency_check.zh-CN.json`（内容与旧覆盖相同，补了 `writingLanguage: zh-CN`）加 `.legacy/consistency_check.json.bak`，旧文件已清空（`f2pw-legacy-prompt-immediate-review`） | 章节页审稿报告（中文） | final2 N1 |
