## 复验提示按状态写条数（#1227）

场景在 `scripts/redesign/recheck-hint-scenarios.mjs`，窗口宽 1280。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `recheck-hint-unknown` | 第 4 章审稿给出一项未完成的目标，修稿合并后复验回「已解决」：提示写「复验完成：1 项待核实」，与审稿报告一致，和按钮同一行；英文界面写 `Recheck: 1 unknown` | 正文中文（`recheck-hint-unknown-zh`）、英文（`recheck-hint-unknown-en`） | #1227 |
| `recheck-hint-mixed` | 同上，两项未完成的目标加一条没有核对目标的意见，复验一项回已解决、一项回未解决：提示写「复验完成：1 项未解决，1 项待核实，1 项未验证」，与审稿报告逐项的状态一致 | 正文（`recheck-hint-mixed`）、审稿报告（`recheck-hint-mixed-sheet`） | #1227 |
