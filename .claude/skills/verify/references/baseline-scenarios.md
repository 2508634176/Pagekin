# 基线场景

`baseline-all` 的 8 个场景走纸墨外壳，对当前构建跑（#940 起）。改 `scenarios.mjs` 时读。

## 场景

| 名称 | 对应流程 | 单跑时截图停在 | `baseline-all` 里的不同 |
|---|---|---|---|
| `settings` | 打开设置 | 设置页，落在「AI 模型」 | 截图后关闭设置，接着跑 new-project |
| `new-project` | 新建作品 | 新作品的设定页（核心大纲输入框） | 无 |
| `open-sample` | 打开示例作品 | 流程脊显示蓝图 2 / 100 章，第 1 章打开，是预置的定稿 | 无 |
| `write-chapter` | 从蓝图写第 2 章 | 第 2 章正文写出 | 无 |
| `run-panel` | 重开作品后打开运行侧页 | 运行侧页没有残留的进行中运行，第 2 章仍是写出的草稿 v1 | 无 |
| `review` | 第 2 章 AI 审稿 | 审稿报告与「按 N 项意见修稿」 | 审的是上一步写出的草稿 |
| `revise-merge` | 按意见修稿并合并 | 修稿合并视图；截图后全部用修稿、完成合并，等「定稿」出现 | 无 |
| `finalize` | 第 2 章定稿 | 已定稿（只读），定稿后处理全部完成 | 定稿的是合并后的那一稿 |
| `baseline-all` | 按共享前置串成 2 个会话跑上面 8 个场景 | 8 张截图 | |
| `startup-timing` | 只启动 | 不截图，输出启动耗时 | |

示例作品名为「灯塔」，由公开 IPC 预置后从书房打开：2 章蓝图（「旧港」「北堤」），每章 100 字，第 1 章导入为定稿。第 1 章的正文与假模型的写稿回复不重叠，否则写第 2 章会被判为与上一章结尾重演。`review`、`revise-merge`、`finalize` 单跑时另预置第 2 章草稿 v1。纸墨外壳的运行历史只在内存里，重载后清空，所以 `run-panel` 查的是重开后仍在的东西：没有卡住的运行、写出的草稿。

场景的 `run` 可以调 `context.restart()`：退出应用、用同一隔离目录冷启动（不重写外观），context 里的 `app`、`page` 换成新的，用于验证「重启后仍保持」。

`scripts/redesign/scenarios.mjs` 里每个场景分三段：`setup` 是单跑时的前置（预置作品、写一章、审稿等），`run` 从前置状态走到截图状态，`after` 在截图后执行。一个会话只跑首个场景的 `setup`，然后依次 `run`、截图、`after`。`baseline-all` 的会话在 `BASELINE_SESSIONS`：

- `baseline-shelf`：`settings` → `new-project`。不预置作品，`new-project` 要在空项目目录里建「灯塔」，与示例作品不能共存。
- `baseline-sample`：`open-sample` → `write-chapter` → `run-panel` → `review` → `revise-merge` → `finalize`。预置一次不带第 2 章草稿的示例作品，后面每步接着上一步的状态。

## 不进 baseline-all 的场景

`scenarios.mjs` 的 `EXTRA_SCENARIOS` 只能单跑，不进 `baseline-all`。`run` 的返回值写进结果的 `measured`。需要卡住模型调用时，场景从上下文的 `fake.gate` 调 `hold()`，在 `after` 里 `release()`。`hold()` 只卡对话请求；只走嵌入的步骤（参考文本入库）用 `hold({ embeddings: true })` 连嵌入一起卡。`fake.gate.waiting` 是正卡在门上的请求数，截图前等它大于 0，画面才停在确定的那一步。

旧外壳的写作延迟场景 `write-latency` 已随 #1020 删除，当前构建没有等价的 `writeToOutputMs` 测量；`write-stream` 测的是流式出字，不是同一指标。导航与设置的纸墨外壳场景按页面在 `rd-stage-scenarios.md` 里找（设置类用 `stage-settings-*`）。
