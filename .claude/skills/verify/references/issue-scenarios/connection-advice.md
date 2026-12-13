## 连接测试的失败说明（#1250 F1）

场景在 `scripts/redesign/connection-advice-scenarios.mjs`。编辑假模型，Base URL 填 `https://api.deepseek.com/v1?key=…`，主进程的 `fetch` 对这个主机直接返回指定的状态码和正文，不发真实请求。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `connection-advice` | 401、402、403、404 带和不带 `model_not_found`、429、200 网页、200 空正文各显示对应的一句，过 3.5 秒还在；展开后有实际请求地址和服务返回，都没有 Key；思考占满回复时显示已连通，Star 条在；最后在 1024×640 再测一次网页 | 模型表单，每种情况一张 | #1250 |
| `connection-advice-en`、`connection-advice-ja` | 英文、日文界面的 402 和思考模型；服务把带 Key 的地址抄进返回，显示成星号 | 模型表单，各两张 | #1250 |
| `connection-advice-no-model` | 删掉唯一的模型：设定页顶部有「没配模型」的提示；蓝图页点「写第 N 章」，弹层里显示「没有可用模型，请到「设置 → AI 模型」添加或设为默认。」 | 设定页、写作弹层各一张 | #1271 |
| `connection-advice-no-default` | 有一个备用模型，默认模型已删掉：设定页提示「还没有选默认的 AI 模型」，点「去设置」到模型列表，不打开添加表单 | 设定页、设置页各一张 | #1271 |
