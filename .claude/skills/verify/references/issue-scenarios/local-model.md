## 本地和局域网模型不用 Key（#1250 F6）

场景在 `scripts/redesign/local-model-scenarios.mjs`。主进程的 `fetch` 对 `127.0.0.1:1234`（当作 LM Studio）、`192.168.1.20:11434`（当作局域网 Ollama）和硅基流动直接返回固定内容，不发真实请求。绕过代理不在这里测，看 `electron/__tests__/network-proxy-local-hosts.http.test.ts`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `local-model` | 选「LM Studio（本地）」后地址已填好、Key 提示「本地部署可留空」，列表拉得到，保存时测一次并写「已连通」；自定义服务商填局域网地址，同样不填 Key 能存；重排模型返回 404 时说 Base URL 不对，「改一下再试」把光标放进 Base URL | 模型列表展开、表单（含 1024×640）、局域网表单、保存后的列表、重排表单 | #1250 |
| `local-model-en`、`local-model-ja` | 同上，英文、日文界面 | 同上，没有 1024×640 | #1250 |
