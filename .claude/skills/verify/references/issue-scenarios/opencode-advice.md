## opencode-advice-scenarios.mjs 的场景（OpenCode 的两种拒绝，#1275）

场景在 `scripts/redesign/opencode-advice-scenarios.mjs`。主进程发往 opencode.ai 的请求由场景接管，模型列表照常给，写作请求回服务商的原文（组织编号已换掉），不联网。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `opencode-advice` | Go 地址回 400 说被训练设置挡住：提示到控制台处理，按钮是「再试一次」；普通入口回 429 说免费模型只能在 OpenCode 里用：提示换付费模型或 Go，点「改一下再试」后光标在模型名称里 | 模型表单，每种一张（中文） | #1275 |
| `opencode-advice-en`、`opencode-advice-ja` | 英文、日文界面下的同样两种情况 | 模型表单，各两张 | #1275 |
