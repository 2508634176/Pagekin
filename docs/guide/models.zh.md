[English](models.en.md) | **中文**

[← 回到 README](../../README.md)

# 模型与服务

## 支持的模型与服务

书童不提供模型，也不代管额度。你在设置里填上自己的服务地址、模型名和 API Key。软件支持四种调用协议：

- **OpenAI 兼容协议**：Chat Completions 接口兼容的服务都可以用。
- **OpenAI Responses 协议**：兼容 OpenAI Responses API 的服务，只用于生成模型。
- **Gemini 原生协议**：Google Gemini。
- **Anthropic 协议**：Messages 接口兼容的服务，例如智谱的 Anthropic 接口。

设置里内置了这些服务商的预设：

| 服务商 | 协议 | 说明 |
| --- | --- | --- |
| DeepSeek | OpenAI 兼容 | 预设地址 `https://api.deepseek.com` |
| SiliconFlow（硅基流动） | OpenAI 兼容 | 预设地址 `https://api.siliconflow.cn/v1` |
| BigModel（智谱） | OpenAI 兼容 | 预设地址 `https://open.bigmodel.cn/api/paas/v4` |
| BigModel（智谱 Anthropic） | Anthropic | 预设地址 `https://open.bigmodel.cn/api/anthropic` |
| OpenAI | OpenAI 兼容 | 预设地址 `https://api.openai.com` |
| xAI（Grok） | OpenAI 兼容 | 预设地址 `https://api.x.ai/v1` |
| Google Gemini | Gemini 原生 | 预设地址 `https://generativelanguage.googleapis.com` |
| OpenCode Go | OpenAI 兼容 | 预设地址 `https://opencode.ai/inference/go/openai/v1` |
| Ollama（本地） | OpenAI 兼容 | 模型跑在你自己的电脑上，不用 API Key |
| LM Studio（本地） | OpenAI 兼容 | 预设地址 `http://127.0.0.1:1234/v1`，不用 API Key |
| NovelAI | OpenAI 兼容 | 最小兼容支持，未用真实账号完整验证 |
| 自定义 | 四种协议任选 | 填任意兼容服务的地址 |

「自定义」只是在上面四种协议里换地址、模型名和凭据，不是任意 HTTP 接口。Azure、KoboldAI 原生接口等需要单独的适配器，换个 URL 不能保证能用。

- **模型列表**：填好地址和 API Key 后，自动获取端点的模型列表，也可以直接输入任意名称。模型名填成本机模型文件路径（例如 llama.cpp）也可以。
- **上下文窗口**：选中模型后自动填上下文窗口，并标出来源（来自服务商、内置资料、默认值、你填的或实测）。写单章正文时，如果服务商以超长拒绝，且书童能从报错里读出真实窗口，就记下这个窗口，缩减参考材料后自动重写一次。
- **分工模型**：在「设置 → 高级 → 分工模型」里，给规划、写稿、审稿、修稿、定稿后处理分别指定模型，没指定的跟随默认模型。
- **检索模型**：知识库的语义检索需要一个支持向量的模型。可以在设置的「检索模型」里单独配置，没配时，标了向量用途的默认模型会顶替；都没有时，知识库按字词查找，照样能写，但长篇里容易漏掉前文细节，建议配上。重排模型可选。

### 用 OpenCode Go 订阅

1. 在 [OpenCode 控制台](https://opencode.ai/console)创建个人 API Key。
2. 在书童里打开「设置 → AI 模型」，点「添加模型」，服务商选「OpenCode Go」。
3. 粘贴 Key，从列表里选一个模型，保存。

不用自己选协议。以前按「自定义」填过 Go 的，不管是旧的 `zen/go` 地址还是新地址，都不用改。

- 能拉到模型列表，不代表这个 Key 能写作：订阅到期后列表照样拉得到。以连接测试的结果为准。
- 测试提示订阅已到期，或控制台没放行这个模型时，到 OpenCode 控制台处理。部分模型要先在控制台的「Settings › Privacy」里把 Regions 选上 Global。
- 提示没放行，除了地区，也可能是被同一页的训练设置「Allow paid endpoints that train on request data」挡住。打开它，服务商就可以用你发去的稿子做训练；不愿意就换别的模型。
- OpenCode 说明，名字带「Contributor」的模型会用你发去的内容做训练。不想稿子被这样用，就不要开通它们。
- 普通入口（`https://opencode.ai/inference/openai/v1`）的免费模型只能在 OpenCode 里用，在书童里要用付费模型或 Go。
- 官方说 Go 面向 OpenCode 和同类编程工具，要求发送这类工具常见的请求，并会监测滥用；没写明能否用于写作，订阅前请先看[官方说明](https://opencode.ai/docs/go/)。

### 用代理软件上网

书童不跟随系统代理。浏览器能打开服务商的网站、书童却连接超时，多半是这里没填：

1. 打开「设置 → 网络代理」，打开「启用代理」。
2. 代理类型选 HTTP 或 SOCKS5，两种都能用，要和代理软件里那个端口的类型一致。
3. 主机地址填 `127.0.0.1`，端口照代理软件里写的填，再按「保存代理设置」。

主机地址只填 IP 或主机名，前面不加 `http://`。书童填不了代理的用户名和密码，提示「代理要求登录」时，换一个不用登录的代理端口。

### 用 Ollama 跑本地模型

```text
服务商：   Ollama（本地）或自定义
协议：     OpenAI 兼容
Base URL： http://127.0.0.1:11434/v1
API Key：  留空
模型：     你的 Ollama 模型名，例如 qwen3:14b
```

向量模型也用 `/v1` 地址。不要填 `http://127.0.0.1:11434/api`，那是 Ollama 的原生接口。

### 用 LM Studio 跑本地模型

1. 在 LM Studio 里下载一个模型，打开 Developer 页，打开「Start server」开关。
2. 在书童的「设置 → AI 模型」点「添加模型」，服务商选「LM Studio（本地）」。
3. Base URL 保持 `http://127.0.0.1:1234/v1`，API Key 留空，从模型列表里选一个。LM Studio 改过端口的，把 1234 换成新端口。
4. 点「保存配置」，书童会先测一次连接。

在 LM Studio 的 Server Settings 里打开了身份验证的，把那里生成的 API Token 填进 API Key。

### 用局域网里另一台电脑的模型

先让那台电脑的服务接受局域网连接，它默认只接受本机连接：

- **Ollama**：把环境变量 `OLLAMA_HOST` 设成 `0.0.0.0:11434`，再重启 Ollama。Windows 先退出任务栏里的 Ollama，在系统设置里搜「环境变量」，加到你的账户下，再打开 Ollama。macOS 在终端运行 `launchctl setenv OLLAMA_HOST "0.0.0.0:11434"`，再重启 Ollama。
- **LM Studio**：打开「Serve on Local Network」。官方建议同时打开身份验证。

这样设置后，同一网络里的其他设备也能连到它，只在信得过的网络里用。

再在书童里选对应的服务商（「Ollama（本地）」或「LM Studio（本地）」），把 Base URL 里的 `localhost` 或 `127.0.0.1` 换成那台电脑的局域网地址，例如 `http://192.168.1.20:11434/v1`。以 `10.`、`172.16.` 到 `172.31.`、`192.168.` 开头的 IP 地址，和以 `.local` 结尾的主机名，书童都当作本地服务：没开身份验证的，API Key 可以留空，连接测试最多等 120 秒，开着网络代理也直接连接。

### 本地模型慢，或者记不住前文

- **慢**：运行 `ollama ps` 看 `PROCESSOR` 一栏。不是 `100% GPU`，说明模型有一部分在用 CPU，换小一点的模型会快。第一次测试要等模型载入，超时了就等它载入完再测。
- **记不住前文**：Ollama 的上下文窗口默认跟着显存走，不到 24 GB 时是 4,096，写长篇不够用。在 Ollama 的设置里调大，或者用环境变量 `OLLAMA_CONTEXT_LENGTH` 指定，再用 `ollama ps` 的 `CONTEXT` 一栏核对。窗口越大越占显存。
- **窗口数字**：服务商选「Ollama（本地）」或「LM Studio（本地）」时，书童会读它的实际窗口。模型设置里的「上下文窗口」标着「默认值」时，说明没读到，请在那里填实际窗口。

书童对你有用的话，去[仓库首页](https://github.com/EthanYoQ/Pagekin)点右上角的 ⭐ Star。
