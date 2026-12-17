## 只配线索目标的章，审稿页的覆盖提示（#1192 第 6 项）

场景在 `scripts/redesign/thread-coverage-scenarios.mjs`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `thread-coverage-judged` | 第 5 章没有关键事件，只有一条本章到期的线索。写完本章后审稿，假模型对线索给出带引文的有效判断。审稿页覆盖提示是「本章目标已逐项检查」，全页没有「未配置」（`thread-coverage-judged-sheet`） | 审稿报告，展开检查通过 | #1192 |
| `thread-coverage-invalid` | 同上，假模型给出认不出的结论 `done`，等于没核对这条线索。覆盖提示是「本章目标检查不完整，尚有待核实项」，全页没有「未配置」（`thread-coverage-invalid-sheet`） | 审稿报告 | #1192 |
