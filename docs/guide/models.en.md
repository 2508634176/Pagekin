**English** | [中文](models.zh.md)

[← Back to README](../../README_en.md)

# Models and services

## Supported models and services

Pagekin does not provide models or host quotas. In settings, enter your own service address, model name, and API key. Four request protocols are supported:

- **OpenAI-compatible**: any service compatible with the Chat Completions API.
- **OpenAI Responses**: services compatible with the OpenAI Responses API, for generation models only.
- **Native Gemini**: Google Gemini.
- **Anthropic**: services compatible with the Messages API, such as Zhipu's Anthropic endpoint.

Settings include presets for these providers:

| Provider | Protocol | Notes |
| --- | --- | --- |
| DeepSeek | OpenAI-compatible | Preset address `https://api.deepseek.com` |
| SiliconFlow | OpenAI-compatible | Preset address `https://api.siliconflow.cn/v1` |
| BigModel (Zhipu) | OpenAI-compatible | Preset address `https://open.bigmodel.cn/api/paas/v4` |
| BigModel (Zhipu Anthropic) | Anthropic | Preset address `https://open.bigmodel.cn/api/anthropic` |
| OpenAI | OpenAI-compatible | Preset address `https://api.openai.com` |
| xAI (Grok) | OpenAI-compatible | Preset address `https://api.x.ai/v1` |
| Google Gemini | Native Gemini | Preset address `https://generativelanguage.googleapis.com` |
| OpenCode Go | OpenAI-compatible | Preset address `https://opencode.ai/inference/go/openai/v1` |
| Ollama (local) | OpenAI-compatible | The model runs on your own computer, no API key needed |
| LM Studio (local) | OpenAI-compatible | Preset address `http://127.0.0.1:1234/v1`, no API key needed |
| NovelAI | OpenAI-compatible | Minimal compatibility, not fully verified with a real account |
| Custom | Any of the four | Any compatible service address |

"Custom" only changes the address, model name, and credentials within the four protocols above. It is not an arbitrary HTTP interface. Azure, native KoboldAI, and similar interfaces need dedicated adapters, and a URL swap does not make them work.

- **Model list**: after you enter the address and API key, Pagekin fetches the endpoint's model list. You can also type any model name, including a local model file path (for example with llama.cpp).
- **Context window**: when you select a model, the context window fills in with its source (from provider, built-in data, default, set by you, or measured). When you write a single chapter and the provider rejects it as too long, Pagekin writes it again once if it can read the real window from the error. It saves that window and trims reference material first.
- **Models by stage**: under Settings → Advanced → Models by stage, assign a model to planning, drafting, review, revision, and post-processing. Stages without one use the default model.
- **Retrieval model**: semantic search in the knowledge base needs a model that supports embeddings. You can set one under "Retrieval model" in settings. Without one, a default model marked for embeddings is used instead. If there is none either, the knowledge base searches by words. You can still write, but details from earlier chapters of a long novel are easier to miss, so setting one up is recommended. A reranking model is optional.

### Use an OpenCode Go subscription

1. Create a personal API key in the [OpenCode console](https://opencode.ai/console).
2. In Pagekin, go to Settings → AI models, click "Add model", and choose "OpenCode Go" as the provider.
3. Paste the key, pick a model from the list, and save.

You don't need to choose a protocol. If you already set up Go under "Custom", with either the old `zen/go` address or the new one, keep it as it is.

- A model list does not prove the key can write, because an ended subscription still returns one. Go by the connection test.
- If the test says the subscription has ended or the console does not allow the model, fix it in the OpenCode console. Some models need Global selected under Regions in Settings › Privacy there.
- Besides the region, the training setting on the same page, "Allow paid endpoints that train on request data", can also block a model. Turning it on lets providers train on the manuscript text you send. If you don't want that, choose another model.
- OpenCode says models with "Contributor" in the name use your requests for training. Don't enable them if you don't want your manuscript used that way.
- Free models at the regular address (`https://opencode.ai/inference/openai/v1`) only work in OpenCode. In Pagekin, use a paid model or Go.
- OpenCode says Go is designed for OpenCode and similar coding agents, asks clients to send typical coding agent traffic, and monitors for abuse. It does not say whether writing is allowed, so read the [official page](https://opencode.ai/docs/go/) before you subscribe.

### If you go online through a proxy app

Pagekin does not follow the system proxy. If your browser opens the provider's website but Pagekin times out, this is the likely cause:

1. Go to Settings > Network proxy and turn on "Use a proxy".
2. Choose HTTP or SOCKS5 as the proxy type. Both work, but it must match the type of that port in your proxy app.
3. Enter `127.0.0.1` as the host and the port shown in your proxy app, then press "Save proxy settings".

Enter only an IP address or host name, without `http://` in front. Pagekin cannot send a proxy user name and password, so if it says the proxy needs a login, switch to a proxy port without one.

### Run a local model with Ollama

```text
Provider:  Ollama (local) or Custom
Protocol:  OpenAI-compatible
Base URL:  http://127.0.0.1:11434/v1
API key:   leave blank
Model:     your Ollama model name, for example qwen3:14b
```

Embedding models also use the `/v1` address. Do not use `http://127.0.0.1:11434/api`, which is Ollama's native interface.

### Run a local model with LM Studio

1. Download a model in LM Studio, open the Developer tab, and turn on "Start server".
2. In Pagekin, go to Settings → AI models, click "Add model", and choose "LM Studio (local)" as the provider.
3. Keep the Base URL `http://127.0.0.1:1234/v1`, leave the API key blank, and pick a model from the list. If you changed the port in LM Studio, replace 1234 with your port.
4. Click "Save configuration". Pagekin tests the connection first.

If you turned on authentication under Server Settings in LM Studio, enter an API token created there as the API key.

### Use a model on another computer in your network

First let that computer accept connections from your network. By default it only accepts its own:

- **Ollama**: set the environment variable `OLLAMA_HOST` to `0.0.0.0:11434`, then restart Ollama. On Windows, quit Ollama from the taskbar, search for "environment variables" in system settings, add it for your account, and start Ollama again. On macOS, run `launchctl setenv OLLAMA_HOST "0.0.0.0:11434"` in a terminal, then restart Ollama.
- **LM Studio**: turn on "Serve on Local Network". LM Studio recommends turning on authentication as well.

Other devices on the same network can then reach it too, so only do this on a network you trust.

In Pagekin, choose the matching provider ("Ollama (local)" or "LM Studio (local)") and replace `localhost` or `127.0.0.1` in the Base URL with that computer's network address, for example `http://192.168.1.20:11434/v1`. Pagekin treats IP addresses starting with `10.`, `172.16.` to `172.31.`, or `192.168.`, and host names ending in `.local`, as local services: the API key can stay blank unless you turned on authentication, the connection test waits up to 120 seconds, and the connection skips your network proxy.

### When a local model is slow or forgets earlier text

- **Slow**: run `ollama ps` and check the `PROCESSOR` column. Anything other than `100% GPU` means part of the model runs on the CPU, so a smaller model will be faster. The first test has to wait for the model to load. If it times out, test again once loading is done.
- **Forgets earlier text**: Ollama picks its default context window from your video memory. Below 24 GB it is 4,096, which is too small for a long novel. Raise it in Ollama's settings or with the `OLLAMA_CONTEXT_LENGTH` environment variable, then check the `CONTEXT` column of `ollama ps`. A larger window uses more memory.
- **Window size in Pagekin**: With "Ollama (local)" or "LM Studio (local)" as the provider, Pagekin reads the actual window. If "Context Window" in the model settings is marked "Default", it could not be read, so enter the actual window there.

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
