## 定稿后角色没更新时当场说明（#1349）

场景在 `scripts/redesign/finalnotice-scenarios.mjs`。假模型只拦「更新角色状态」这一类请求，其余步骤照常成功。失败类场景都会走完「看到提示 → 去重试 → 重试成功 → 记录恢复」。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `finalnotice-filter` | 回 `finish_reason: content_filter`：提示、右上角、运行卡、历史都写「角色没更新」，原因是「内容被模型服务拦截」，只自动请求 1 次；不换模型重试会再请求，原因不变；在「分工模型」换模型后重试成功 | 提示、侧页、历史、去重试后的章节页、恢复后 | #1349 |
| `finalnotice-blocked400` | HTTP 400 带百炼的 `data_inspection_failed`：表现同上 | 同上 | #1349 |
| `finalnotice-unknown400` | HTTP 400 但认不出是拦截：原因维持「这一步没拿到结果」 | 同上 | #1349 |
| `finalnotice-broken` | 回的不是 JSON：自动重做后仍失败，原因是角色没更新 | 同上 | #1349 |
| `finalnotice-success` | 全部成功：仍提示「已完成」，没有警告 | 章节页 | #1349 |
| `finalnotice-cancel` | 后处理中途取消：记为已取消，不说完成 | 运行侧页 | #1349 |
| `finalnotice-batch` | 批量自动定稿停在角色更新：写明是哪一步，章节页给出「重试失败步骤」 | 运行侧页与章节页 | #1349 |
| `finalnotice-reopened` | 角色没更新，作者又重新打开这一章修改：「去重试」打开仍生效的定稿版，重试成功 | 定稿版的后处理区 | #1349 |
