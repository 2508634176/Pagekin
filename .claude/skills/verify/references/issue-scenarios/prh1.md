## prh1-scenarios.mjs 的场景（#845 PR-H1）

| 场景 | 内容 | 截图 | 来源 |
|---|---|---|---|
| `prh1-merge-failure-en` | 中文界面审稿、修稿、稍后再合并；换英文界面后把主进程的 `db:revision-merge` 换成返回登记码 `REVISION_NOT_PENDING`，点「Finish merge」：通知是「Could not merge the revision.」加上该码的英文说明，不夹中文、不露码 | 合并失败通知 | #922 |
| `prh1-prompt-unreadable-en` | 项目 `.ai-novel/prompts/consistency_check.json` 只有 key（主进程只核对 key 与语言会放行，渲染端判为结构不对）；英文界面点「AI review」：运行卡片给出带文件名的说明「Nothing was generated. Fix “consistency_check.zh-CN.json” in Settings > Prompt templates.」并指到「Prompt templates」 | 运行卡片 | #845、#935 |
| `prh1-prompt-bad-json-en` | 同一文件写成坏 JSON；英文界面点「AI review」：主进程生成准入先失败，运行卡片给「Nothing was generated. Fix “consistency_check.json” in Settings > Prompt templates.」并指到「Prompt templates」（码后面带文件名过 IPC），界面不露解析器原文和码 | 运行卡片 | #935、#998 |
