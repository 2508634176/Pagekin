## quotejump-scenarios.mjs 的场景（点审稿引用跳到正文，#1346）

场景在 `scripts/redesign/quotejump-scenarios.mjs`，第 3 章草稿 v2，1280 宽，浅色深色都跑。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `quotejump-draft` | 点引用后那一句选中并在中间附近，浮动条不挡它（`quotejump-after`、`quotejump-long`、`quotejump-first`）；找不到时提示一句，选区和滚动位置不变（`quotejump-missing`）；预检意见的引用出自前文时另有说明（`quotejump-earlier`）；勾选不变，直接打字改掉那一句 | 正文与审稿报告 | #1346 |
| `quotejump-keyboard` | 从勾选框按 Tab 到引用（`quotejump-focus`），回车跳转 | 正文与审稿报告 | #1346 |
| `quotejump-final` | 定稿后点引用能跳并标出那一句，没有浮动条，打字不改正文。用假模型 | 定稿章与审稿报告 | #1346 |
