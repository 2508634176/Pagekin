## opencode-go-scenarios.mjs 的场景（OpenCode Go，#1275）

场景在 `scripts/redesign/opencode-go-scenarios.mjs`。主进程发往 opencode.ai 的请求由场景接管：列表和报错直接回夹具，写作请求转到本机假服务，不联网。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `opencode-go` | 选 OpenCode Go 后地址已填好，模型下拉只列写作模型；订阅到期、Key 不对、额度用完各显示对应说明，界面不露对方的续订链接；换成可用的 Key 后保存并连通，设为默认后写第 3 章，同一章的几次请求用同一个会话标识 | 模型表单、模型列表、正文（中文） | #1275 |
| `opencode-go-fixed-sampling` | 先填模型名、后拉到列表：窗口和「不收温度」都存下，测试连接和写章的请求都不带温度 | 正文（中文） | #1275 |
| `opencode-go-en`、`opencode-go-ja` | 英文、日文界面下的表单、模型下拉和到期说明 | 模型表单（英文、日文） | #1275 |
