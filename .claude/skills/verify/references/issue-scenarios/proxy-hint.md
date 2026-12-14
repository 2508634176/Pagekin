## 连不上云端时去填代理（#1250 F7）

场景在 `scripts/redesign/proxy-hint-scenarios.mjs`。编辑假模型，Base URL 填 `https://relay.example.com/v1`，主进程的 `fetch` 对这个主机直接抛出指定的网络错误，不发真实请求。真实代理（HTTP、SOCKS5、要求登录）由 `scripts/network-proxy-journey.mjs` 验证。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `proxy-hint` | 代理关着、连接超时：有提示和「设置代理」；点它先问要不要放弃修改，继续编辑后填过的地址还在；1024×640 再测一次；代理开着再超时，提示和按钮都没有；代理要求登录时换成单独一句，放弃修改后到网络代理页 | 模型表单、放弃确认、1024×640、要求登录、网络代理页各一张 | #1250 |
| `proxy-hint-en`、`proxy-hint-ja` | 英文、日文界面的提示和按钮 | 模型表单，各一张 | #1250 |
