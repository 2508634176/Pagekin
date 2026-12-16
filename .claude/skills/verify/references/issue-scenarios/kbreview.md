## kbreview-scenarios.mjs 的场景（审稿、修稿查创作资料，#1312）

场景在 `scripts/redesign/kbreview-scenarios.mjs`。前三个用夹具模型，抓第 4 章审稿、直接修稿那次请求的提示词，核对资料段和侧页说明对得上。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `kbreview-review` | 两份资料都进了审稿的提示词，侧页写「用了 2 段创作资料」，中英日侧页没有横向溢出 | 运行侧页 | #1312 |
| `kbreview-revise` | 同上，换成直接修稿 | 运行侧页 | #1312 |
| `kbreview-unavailable` | 知识库查不成时审稿照样存下报告，侧页说明没查成 | 运行侧页 | #1312 |

后四个要加 `--real-model`，同一部作品里连跑 `KBREVIEW_RUNS` 次（默认 5），返回每次存下的报告或修稿，以及选材收据。服务商中途断开的那次不计，另记 `interrupted`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `real-kbreview-conflict` | 正文有两处和资料相反，看审稿报不报 | 正文页 | #1312 |
| `real-kbreview-consistent` | 正文和资料一致，看审稿会不会误报 | 正文页 | #1312 |
| `real-kbreview-refine` | 作者要求「按设定改对」，看改得对不对 | 正文页 | #1312 |
| `real-kbreview-tight` | 模型窗口 `KBREVIEW_WINDOW`（默认 10700），看被审正文和前一章在不在。要设 `EDITOR_CONTEXT_BOOK` | 正文页 | #1312 |
