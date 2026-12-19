# 服务商目录、推理策略与分工路由的共享规则

2026-11-26，注释清理（#852）第 3 个 PR（src/shared）。

## 背景

`provider-presets.ts`、`reasoning-policy.ts`、`reasoning-types.ts`、`model-profile-draft.ts`、`model-stage-routing.ts`、`rerank-config.ts` 等文件决定每个服务商与模型能声明什么、请求怎么映射、阶段用哪个模型。注释里有大量文档出处、实测结论与取舍理由。

## 决定

服务商能力只信应用维护的内置目录与精确端点、协议、模型 slug 的匹配；用户填的能力标志与输出上限只是运行策略，不是协议证据。预算规划用的容量证据与请求特性相互独立。推理策略集中在一个接缝里，调用方只给产品意图。阶段路由只存模型 id，不复制含明文 Key 的档案，也不退到第一个模型，以免把正文发给作者没选过的端点。下面按文件列出各条口径与文档出处。

## 共享层口径（注释清理 #852 第 3 个 PR，src/shared）

### `src/shared/__tests__/model-stage-registry.test.ts`

- `SOURCES`：源码在模块加载时只读一遍，各条用例只做内存匹配：并行套件里同一批读取会从约 200ms 拉长到 9 秒，放在用例里会撞 5 秒超时。
- `notGeneration`：不是生成 operation：source-draft-changed.ts 用它们区分提示文案。
- 接缝在工作流首次开跑时钉住模型，同一工作流后面的步骤沿用它。 所以一个工作流定义里只能有一个环节的 operation，否则后面的环节会悄悄用前一个环节的模型。

### `src/shared/__tests__/provider-presets.test.ts`

- `levels`：思考等级取自 https://ai.google.dev/gemini-api/docs/generate-content/thinking 。

### `src/shared/__tests__/rerank-config.test.ts`

- 默认关闭自动复用的原因见 src/shared/rerank-config.ts 的 AUTO_REUSE_EMBEDDING（#632）。

### `src/shared/embedding-options.ts`

- `EmbeddingModel`：知识库调用检索模型所需的字段。provider 和 baseUrl 一起决定是否需要 Key，见 hasRequiredApiKey。
- `LOW_VRAM_EMBEDDING_OPTIONS`：适合低显存本地 OpenAI 兼容 Embedding 服务的保守起点。
- `normalizeEmbeddingOptions`：将历史配置和手动编辑收敛为 API 可安全执行的范围。
- `embeddingBatchSize`：没存批量的旧配置一律每批 50 段，和设置页显示的一致。Gemini 原来按 100，是开源首个提交带来的，没有留下理由。

### `src/shared/ipc-channels.ts`

- `model-provider-resource:open`：只接受受信任资源 ID，由主进程映射为固定 HTTPS URL。
- `defaultRerankModelId`：显式选定的重排档案；缺省时按检索档案自动复用。
- `id`：服务商自有的模型标识，原样取自列表 API（原文：Provider-owned model identifier exactly as returned by the list API.）
- `name`：服务商自有的显示名，缺省回落到标识（原文：Provider-owned display name, falling back to the identifier.）
- `value`：可保存到 ModelProfile.modelName 的值（原文：Value that can be saved in ModelProfile.modelName.）
- `capabilities`：仅端点响应里明确无歧义的声明（原文：Only explicit, unambiguous declarations from the endpoint response.）
- `ModelDiscoveryRequest`：请求服务商模型列表所需的未保存端点字段，用途决定哪些模型适合（原文：Unsaved endpoint fields required to request a provider's model list; purposes decide which models fit.）
- `args`：发现用当前设置表单，不先持久化（原文：Discovery uses the current settings form without persisting it first.）
- `creativeStrategy`：项目级写作意图，与所选模型无关（原文：Project-scoped writing intent; independent from the selected model.）
- `modelExecutionLeaseId`：可选的冻结主进程模型快照，存在时具有权威（原文：Optional frozen main-process model snapshot; when present it is authoritative.）
- `purpose`：按项目调用历史的稳定归因（原文：Stable attribution for per-project call history.）
- `creativeStrategy`：渲染端为这次请求捕获的项目级产品意图（原文：Project-scoped product intent captured by the renderer for this request.）
- `reasoningStage`：受控的语义阶段，绝不从诊断用的 purpose 标签推断（原文：Controlled semantic stage; never inferred from the diagnostic purpose label.）
- `projectSession`：冻结的项目租约，缺失或过期的租约绝不写入项目统计（原文：Frozen project lease. Missing/stale leases are never written to project statistics.）
- `ModelExecutionLeaseReceipt`：完整 ModelProfile 快照的非密钥证据，只保留在主进程（原文：Non-secret evidence for a complete ModelProfile snapshot retained only in the main process.）
- `LLMResponse`：每个非流式响应都带明确的终止证据（原文：Every non-stream response carries explicit terminal evidence.）
- `LLMFinishReason`：与服务商无关的生成文本终态，只有 stop 才可被下游工作流与 Agent 当作完整响应（原文：Provider-neutral end state for generated text. `stop` is the only state that downstream workflows and the Agent may treat as a complete response.）
- `capabilities`：新配置使用的端点能力；旧配置缺失时继续使用 maxTokens。
- `capabilitySources`：配置来源记录，绝不授予已验证的服务商上限（原文：Configuration provenance only; never grants verified provider bounds.）
- `maxTokens`：旧配置和当前执行路径使用的输出 token 上限，保持兼容。
- `reasoningOverride`：档案级高级请求，auto 交给项目策略与用途（原文：Profile-scoped advanced request; `auto` defers to project strategy and purpose.）
- `reasoningMapping`：显式高级线上映射，省略时用端点元数据（原文：Explicit advanced wire mapping; omitted profiles use endpoint metadata.）
- `embeddingOptions`：仅用于 Embedding 模型；旧配置省略时沿用原有默认行为。
- `kb:get-vector-rebuild-status`：本地状态读取：绝不向嵌入服务商发文本，渲染端据此决定能否提供重建（原文：This is a local status read only. It never sends text to an embedding provider; the renderer uses it to decide whether it may offer a rebuild.）

### `src/shared/knowledge-ranking.ts`

- `RERANK_CANDIDATE_COUNT`：产品判断第 9 条：召回 40 段，写稿取 5 段，固定不做配置项。
- `KnowledgeRanking`：一次检索的排序方式。不记端点和 Key。

### `src/shared/model-profile-draft.ts`

- `applyModelProfileSelection`：唯一的显式模型选择接缝，刷新列表从不调用它（原文：One explicit model selection seam; refreshing a list never calls it.）。身份判定（`sameIdentity`）同时比较 `provider`、`protocol`、去首尾空白的 `modelName` 以及去掉末尾斜杠并去首尾空白的 `baseUrl`。
- `preset`：运行限制与目录的服务商最大值分开持久化，新模型不能覆盖作者设的更小输出上限（原文：Persist operational limits separately from the catalog's provider maxima. In particular, a new model cannot overwrite a smaller author output limit.）
- `CreateModelProfileDraftOptions`：创建新模型配置时的输入；不会读取或修改已保存的配置。
- `createModelProfileDraft`：为设置界面创建完整的新模型草稿。 生成模型的起点跟界面语言走：中文是 DeepSeek，预填 `deepseek-v4-flash`；英文、日文是 OpenAI，模型名留空，等作者从端点拉到的列表里选（#1250）。 向量模型默认使用 SiliconFlow 的免费 BAAI/bge-m3，检索模型页的引导文案按「填上密钥就能用」写；重排模型同样从 SiliconFlow 起步。

### `src/shared/model-provider-resources.ts`

- `MODEL_PROVIDER_RESOURCE_URLS`：模型服务商设置里展示的固定外部目的地（原文：Fixed external destinations shown in model-provider settings.）
- `isModelProviderResourceId`：拒绝渲染端提供的任意 URL，只接受固定资源 ID（原文：Reject arbitrary renderer-supplied URLs; only fixed resource IDs are accepted.）

### `src/shared/model-stage-routing.ts`

- `StageModelIds`：只存 id，不复制模型档案：档案含明文 API Key（#518）。
- `routeStageModel`：不退到「第一个模型」：那会把正文发给作者从没选过的端点。

### `src/shared/provider-presets.ts`

- 服务商预设配置 — 共享类型定义 渲染进程与主进程共同使用，持久化在 ~/.vela/provider-presets.json
- `capabilities`：单个模型的能力元数据，maxTokens 保持旧的输出上限（原文：Model-specific capability metadata. `maxTokens` remains the legacy output limit.）
- `structuredOutput`：独立验证过的 JSON 模式支持，不蕴含其他特性或容量事实（原文：Independently verified JSON-mode support; does not imply other feature or capacity facts.）
- `budgetCapabilities`：已验证的容量事实，只用于预算规划，独立于特性标志（原文：Verified capacity facts used only for budget planning, independent of feature flags.）
- `reasoningMapping`：对照官方模型文档验证过的服务商请求映射（原文：Provider request mapping verified against the official model documentation.）
- `ModelBudgetCapabilities`：服务商文档给出的容量事实，不蕴含请求特性支持（原文：Provider-documented capacity facts that do not imply request-feature support.）
- `calibration`：目录有意记录不高于服务商取整声明的安全值（原文：The catalog deliberately records a safe value at or below the rounded provider claim.）
- `contextWindowTokens`：null 表示端点没有声明上下文窗口（原文：`null` means the endpoint has not declared a context window.）
- `ModelCapabilityProfile`：解析有效内置能力所需的持久档案字段（原文：Persisted profile fields needed to resolve effective built-in capabilities.）
- `provider`：服务商唯一标识（内置值如 openai/deepseek，用户可自定义如 my-proxy）
- `displayName`：界面显示名称，缺省时使用 provider ID
- `budgetCapabilityBaseUrls`：额外允许提供预算能力证据的精确官方端点（原文：Additional exact official endpoints allowed to supply budget capability evidence.）
- `budgetProviderAliases`：仅对这条预算证据的精确匹配接受的持久服务商标签（原文：Persisted provider labels accepted only for this exact budget evidence match.）
- `protocol`：默认调用协议：openai 兼容 或 gemini 原生
- `embeddingModels`：支持的向量模型列表（embedding 模型不需要 maxTokens）
- `embeddingModelCapabilities`：向量模型的能力元数据，按模型 ID 索引以保持旧的 string[] 配置兼容。
- `rerankModels`：重排模型，第一个是默认值。
- `createProviderCatalog`：创建内置服务商目录。 每次调用均返回新的对象，方便调用方安全地派生 UI 状态而不污染全局预设。
- `budgetCapabilityBaseUrls`：档案持久化带版本的端点，两种写法是同一官方主机，所以只允许预算证据经它匹配（原文：Profiles persist the versioned endpoint; both spellings are the same official host, so only budget evidence may match through it.）
- `maxTokens`：保留旧运行默认；预算证据独立，不当作请求特性支持宣传（原文：Preserve the legacy operational default; budget evidence is separate and never advertised as request-feature support.）
- `maxTokens`：保留 maxTokens 给现有执行路径，同时暴露新设置表单使用的精确能力名（原文：Retain `maxTokens` for existing execution paths while exposing the precise capability names used by new settings forms.）
- `reasoningMapping`：xAI 推理映射的官方文档出处（原文：https://docs.x.ai/developers/model-capabilities/text/reasoning）
- `structuredOutput`：硅基流动 JSON 模式的官方文档出处（原文：JSON mode: https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `reasoningMapping`：硅基流动推理映射的官方文档出处（原文：https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `maxTokens`：保留现有运行默认，单独验证的容量只是规划证据，不扩大用户设置（原文：Preserve the existing operational default. The separately verified capacity is evidence for planning and does not enlarge user settings.）
- `contextWindowTokens`：服务商页面发布取整的 1049K 与 393K，用保守十进制上界而不自造二进制上限（原文：The provider page publishes rounded 1049K / 393K values. Use conservative decimal bounds rather than inventing binary limits.）
- `reasoningMapping`：只登记推理参数；JSON 模式与容量未核实，不登记。
- `structuredOutput`：硅基流动 JSON 模式指南出处（原文：JSON mode: https://docs.siliconflow.cn/docs/userguide/guides/json-mode）
- `reasoningMapping`：硅基流动推理映射文档出处（原文：https://docs.siliconflow.cn/docs/api/chat-completions-post）
- `structuredOutput`：硅基流动 JSON 模式指南出处（原文：JSON mode: https://docs.siliconflow.cn/docs/userguide/guides/json-mode）
- `reasoningMapping`：应用选定的预算，不是服务商定义的 medium 档，附推理文档出处（原文：Application-selected budget, not a provider-defined medium effort. https://docs.siliconflow.cn/docs/userguide/capabilities/reasoning）
- `maxOutputTokens`：保守的受支持输出，不声称模型最大值（原文：Conservative supported output, not a claim of the model's maximum.）
- `rerankModels`：硅基流动重排接口文档出处（原文：https://docs.siliconflow.com/en/api-reference/rerank/create-rerank）
- `reasoningMapping`：DeepSeek 思考模式文档出处（原文：https://api-docs.deepseek.com/guides/thinking_mode/）
- `reasoningMapping`：DeepSeek 思考模式文档出处（原文：https://api-docs.deepseek.com/guides/thinking_mode/）
- `provider`：智谱 BigModel — OpenAI 兼容协议，API 路径为 /v4
- `rerankModels`：https://docs.bigmodel.cn/api-reference/模型-api/文本重排序
- `provider`：智谱 BigModel — Anthropic Messages 兼容协议，API 前缀为 /api/anthropic。 模型 ID 与 OpenAI 兼容端点一致；该协议没有嵌入接口，也不声明 JSON 模式与推理映射。
- `models`：容量见各模型页 https://ai.google.dev/gemini-api/docs/models/<模型 ID>（输入 1,048,576、输出 65,536， 均支持 Thinking 与 Structured outputs）；思考等级见 https://ai.google.dev/gemini-api/docs/generate-content/thinking 。
- `retiredModels`：2.5 Flash-Lite 已不对新用户开放（调用返回 404），老用户已保存的配置仍按原映射调用。
- `reasoningMapping`：Gemini 思考文档出处（原文：https://ai.google.dev/gemini-api/docs/generate-content/thinking）
- `embeddingModels`：text-embedding-004 已不在 models 列表里；gemini-embedding-001 默认返回 3072 维。
- `BUILTIN_PRESETS`：内置默认预设（首次启动时写入持久化文件）
- `isLocalModelEndpoint`：Ollama、LM Studio，以及本机、局域网地址上的模型服务：不需要 API Key，连接测试也按本机放宽超时。
- `localHostOf`（`src/shared/local-host.ts`）：一个主机算不算本机或局域网只在这里判断，Key、测试超时、默认窗口、Ollama 地址提示和绕过代理都调它。收的是 `URL.hostname`，`0x0a.1` 这类写法到这里已经是点分十进制。没收 IPv6 私有地址、169.254、100.64 和解析到私网的普通域名。云备份允不允许明文 HTTP 是另一条规则，仍只放行回环地址。
- 局域网绕过代理不写进 `NO_PROXY`（那里仍只有三个本机主机名）：Electron 44 的 undici 不认网段、区间和 `10.*`（实测仍走代理），只认域名后缀。`network-proxy.ts` 在全局 dispatcher 外包一层，每次连接按主机选直连或代理，跳转后的地址也重新判断。`.local` 末尾多一个点的写法不认。两个全局槽位都要换，内置 `fetch` 读的是 `undici.globalDispatcher.1`。
- 检索请求 30 分钟没有动静才断，不像生成那样一直等：知识库的几处调用没有取消入口，服务死掉时要能自己结束。
- `hasRequiredApiKey`：设置页保存、拉取列表和知识库嵌入共用的 Key 规则：填了 Key，或者是不需要 Key 的本地服务（`isLocalModelEndpoint`）。
- `resolveModelProfileBudgetCapabilities`：解析预算规划用的容量证据，不对推理、结构化输出、用量上报等请求特性作任何声明（原文：Resolve capacity evidence for budget planning without making claims about reasoning, structured output, usage reporting, or other request features.）
- Qwen 证据只限定在发布的国内端点，不适用于 V4 别名（原文：Qwen evidence is scoped to the published CN endpoint, not the V4 alias.）
- `resolveModelProfileCapabilities`：解析已验证的内置服务商事实而不改持久数据；用户存的能力与输出上限是运行策略，不是服务商支持什么的证明，从不覆盖结果（原文：Resolve verified built-in provider facts without mutating persisted data. User-stored capabilities and output limits are operational policy, not proof of what a provider endpoint supports, so they never override this result.）
- `resolveModelProfileStructuredOutput`：在精确的目录端点、协议与模型上解析一个声明的特性（原文：Resolve one declared feature on the exact catalog endpoint, protocol and model.）
- `resolveModelProfileReasoningMapping`：只解析端点与精确模型 slug 匹配应用维护的内置预设的服务商请求映射；用户填的能力标志只是运行提示，从不成为协议证据（原文：Resolve only provider request mappings whose endpoint and exact model slug match an app-maintained built-in preset. User-entered capability flags are operational hints and never become protocol evidence.）
- `preset`：显示标签不定义端点能力；预算别名没有精确端点映射也不授予请求特性（原文：Display labels do not define endpoint capabilities. Budget aliases still do not grant request features without an exact endpoint mapping.）

### `src/shared/reasoning-policy.ts`

- `STAGE_REQUESTS`：extraction 是定稿后从正文整理要点和角色状态。思考 token 占这两步九成以上的耗时，作者要等它们完成才能写下一章。
- Gemini 3 关不掉思考，也有型号拒收 minimal；不发参数会落到服务商的默认档（常是 medium 或 high），所以取最低档。
- `resolveReasoningPolicy`：唯一的推理策略接缝：调用方给产品意图，本模块拥有档案优先级、已验证能力查找、服务商级封顶与用户可见的解析收据（原文：The single reasoning-policy seam. Callers provide product intent; this module owns profile precedence, verified capability lookup, provider-level capping and the user-visible resolution receipt.）
- `closestEffectiveEffort`：禁止高于请求强度的自动升档；所有受支持档位都高于请求强度时返回 `unsupported`（不发送参数），而不是自动抬升到最高或最低高档。`requestAliases` 在 `extraction` 阶段不得将强度升到 `low` 以上。
- 提取阶段（`extraction`，策略默认请求 `off`）不再回退到 `review`/`high`：有 `off`/`minimal` 映射时发 `off`/`minimal`，最低受支持档不高于 `low` 时按 `low` 强制发送（`forced`），只有高档位时返回 `unsupported`。
- 对这个 Qwen 集成只定义显式选定的应用预算（原文：Only explicitly selected application budgets are defined for this Qwen integration.）
- 只支持显式、有文档的硅基流动选择，保留自动请求，绝不把 off、low、medium 抬到 high（原文：Only explicit, documented SiliconFlow choices are supported. Preserve automatic requests and never force off/low/medium up to high.）
- 只有提取阶段关思考（`siliconflow-v4-thinking` 的 `off` 特例保留，`enable_thinking:false` 在硅基流动 `DeepSeek-V4.1-Flash` 上实测可用）；其余阶段交给服务商默认。

### `src/shared/reasoning-types.ts`

- `REASONING_STAGES`：受控语义阶段，产品调用方使用，绝不从诊断名推断（原文：Controlled semantic stage used by product callers; never inferred from a diagnostic name.）
- `GEMINI_THINKING_LEVELS`：generateContent 的 thinkingConfig.thinkingLevel 取值。minimal 是官方给的「不思考」档，但不保证完全不思考， 所以只用来承接产品里的「关闭」。https://ai.google.dev/gemini-api/docs/generate-content/thinking
- 没写协议的旧配置由 `electron/utils/model-profiles.ts` 的 `normalizeModelProfiles` 在读取 models.json 时补成 openai；anthropic 协议暂无经验证的推理参数映射。
- `adapter`：Gemini 3 起用 thinkingLevel 代替 thinkingBudget。
- `thinkingBudget`：0 关闭思考，正数与回答分开预算思考（原文：Zero disables thinking; positive values budget thinking separately from the answer.）
- `requestAliases`：文档记载的从请求产品强度到服务商实际强度的兼容别名（原文：Documented compatibility aliases from a requested product effort to the provider's actual effort.）
- `isReasoningMapping`：校验既有的有限适配器形状，含手动提供的映射（原文：Validate the existing finite adapter shape, including manually supplied mappings.）

### `src/shared/rerank-config.ts`

- `AUTO_REUSE_EMBEDDING`：参考评估没证明重排能提升写作质量（#632），暂不自动借检索档案重排；正式评估通过后再改为 true。
- `isSiliconflowEndpoint`：只看 provider 不够：作者可能把硅基流动档案的地址改成了代理、http 或别的端口，Key 不能跟着去那里。 URL 会把 https 的 :443 规范成空端口。
- `resolveRerankConfig`：显式选了重排档案就只用它；否则只有硅基流动检索档案可以把同一端点和 Key 借给重排。

## 渲染端其余口径（注释清理 #852 第 4 个 PR，src 其余）

### `src/stores/llm-store.ts`

- `discoverModels`：以当前表单中的端点和凭据主动发现 provider 模型。

## 主进程口径（注释清理 #852 第 6 个 PR，electron）

### `electron/controllers/__tests__/kb-controller-project-context.test.ts`

- `useDefaultGenerationModel`：#520: 没显式配置检索模型时，只有声明了 embedding 用途的模型才允许被回退选中。 纯生成模型（例如只配了 DeepSeek 官方）没有嵌入接口，回退只会让每次写作前多一次注定失败的请求。

### `electron/controllers/__tests__/llm-controller-proxy.test.ts`

- 代理端口确实没人听：说明只能来自这次失败本身，不能来自代理此刻通不通。

### `electron/controllers/kb-controller.ts`

- `getEmbeddingConfig`：解析知识库要用的检索（embedding）模型配置。 优先使用设置里显式配置的检索模型；没有显式配置时，只有 `purposes` 声明了 `embedding` 的默认模型才可以顶替（#520）——纯生成模型没有嵌入接口，顶替只会 让每次写作前多发一次注定失败的请求。
- #520：没显式配置检索模型时，只有声明了 embedding 用途的模型才可以被回退选中。 纯生成模型（例如 DeepSeek 官方）没有嵌入接口，回退只会让每次写作前多一次注定失败的请求。

### `electron/controllers/llm-controller.ts`

- `connectionTestTimeoutMs`：本机模型冷启动要先把权重载入显存，常常超过 30 秒；云端卡住多是网络或代理问题，早点报出来。
- 先清除引用，再删除被引用对象。若第二个文件写入失败，回滚配置； 即使回滚也失败，配置中只会缺少默认值，不会悬空指向已删除模型。
- `timeoutMs`：网络卡住时 undici 默认要等 300 秒才报 fetch failed；连接测试自己的截止时间会真正取消请求。
- `maxTokens`：推理模型可能先消耗 reasoning tokens；预算过小会把可用连接误判为截断失败。

### `electron/embedding.ts`

- 用户指定的 /api 路径不能推断为标准 OpenAI 根。（原文：A user-provided /api path is not an inferred OpenAI-compatible root.）

### `electron/llm/__tests__/anthropic-provider.test.ts`

- `full`：第一个事件用 CRLF 行终止符，正文里带多字节 UTF-8 字符，专门打解析边界。
- `cutCr`：切点一：第一处 \r 与 \n 之间。
- `cutText`：切点二：「正」的 UTF-8 字节中间（E6 AD A3 的第二个字节后）。
- `cutLine`：切点三：其后 message_delta 的 data 行 JSON 中间。
- `oversized`：一条不换行、超过上限的 data 行：解析器必须按无效流终止，而不是继续累积。
- `lines`：合并后的事件 = 各 data 行 + 行间换行；空 data 行不占字符，却同样让事件变大、数组变长。

### `electron/llm/__tests__/gemini-provider.test.ts`

- Gemini 流式要和 OpenAI 一样经 onDiagnostics 上报 HTTP 状态、阶段与结束原因（#484）。
- 作者取消后读流可能以非 AbortError 结束；取消要按调用方的 signal 判断，不能报成可重试的网络失败（PR #493 审计）。
- 实测 gemini-3.8-flash 流式：总量 910 = 输入 20 + 正文 60 + 思考 830（#484）。
- 预算按这份证据结算：思考单独计费，实际用量就是 Google 报的总量。
- usageMetadata 是未校验的 JSON；网关改写出的非数字不能拼成字符串或 NaN 流进调用记录（PR #493 审计）。

### `electron/llm/__tests__/openai-provider.test.ts`

- 读流被传输层拒绝交出网络失败码，主进程据此按网络失败重试与提示（#484）。

### `electron/llm/__tests__/owner-visible-stream.test.ts`

- 交给调用记录的输出含思考 7；预算证据仍按正文 20、思考 7 分开报（#484）。

### `electron/llm/anthropic-provider.ts`

- `MAX_STREAM_EVENT_CHARS`：单个 SSE 事件允许保留的最大字符数（半行缓冲与 data 行合计共用此上限）。 正常事件远小于该值；超过即视为异常或恶意端点，按无效流终止，避免内存被无限占住。
- `anthropicInputTokens`：input_tokens 不含提示缓存的写入与命中，三者之和才是本次输入；缓存栏缺省按 0 计。
- `anthropicTokenUsage`：输出栏已含思考块，总量按输入与输出之和回填。
- `toAnthropicTurns`：Anthropic Messages 要求 user/assistant 交替出现；相邻同角色的消息按段落合并， system 消息抽出来走顶层 system 字段。空消息一律丢弃，端点不接受空 content。
- 剥离网关在正文里内联输出的 <think> 段，与 OpenAI 兼容协议保持一致。
- x-api-key 是 Anthropic Messages 的标准鉴权头；同时带 Bearer 以兼容 只认 Authorization 的 Anthropic 兼容网关，两者都取同一把 Key。
- `max_tokens`：Anthropic 要求 max_tokens 必填，且不接受 0。
- Anthropic Messages 没有 response_format 等价参数；JSON 输出依赖提示词约束。
- `reasoningTokens`：Anthropic 不单列思考 token；output_tokens 已含思考块。
- 与 OpenAI 兼容协议一致：坏事件在两种模式下都终止流，不能丢掉中间的正文后仍报完成。
- 每行多计一个字符：合并时的换行符，也让空 data 行同样计入上限。

### `electron/llm/gemini-provider.ts`

- `geminiTokenUsage`：交给调用记录的用量与 OpenAI 一致：输出含思考消耗（OpenAI 的 completion_tokens 本就含 reasoning_tokens）。 Gemini 的 candidatesTokenCount 只算正文，思考在 thoughtsTokenCount 里另报。
- `count`：usageMetadata 是未校验的 JSON，只认非负整数；没报的分项按 0 计，报了却不是数字就整项不记。
- 非 data 行与异常保活可忽略，要求有效流的所有者须按更严格口径处理。（原文：Ignore non-data SSE lines and malformed keepalives unless the owner needs a valid stream.）
- 预算结算按 Gemini 的计费方式：正文与思考分开报，总量含思考。

### `electron/llm/generation-parameter-policy.ts`

- `temperature`：temperature 为 undefined 时服务商请求须省略该字段。（原文：`undefined` means the provider must omit this request field.）
- `CLAUDE_NO_SAMPLING_MODEL_PREFIXES`：这些模型对非默认 temperature/top_p/top_k 回 400（官方 Thinking 文档「Sampling parameters」一节）。
- `resolveGenerationParameters`：只有模型档案能提供采样温度，工作流调用方只选功能和输出预算。（原文：Resolves the effective provider request parameters from one model profile. Model-profile temperature is the only user-visible sampling input; callers may select workflow features and output budget but cannot override it.）
- Anthropic Messages 的 temperature 文档范围是 0–1，设置页允许到 2。

### `electron/llm/model-fetch.ts`

- `modelFetch`：生成和检索请求都不跟随跳转（#1340）。跳转后的主机作者没有确认过，正文、资料和 Key 都不能跟过去；跨源跳转只剥掉 Authorization，不剥 x-api-key 和正文。只在这里写一次 `redirect: 'error'`，参数类型不收 redirect，新接口漏不掉。重排（`electron/rerank.ts`）和取模型列表（`model-discovery-service.ts`）不经过它，各自带 `redirect: 'error'`。
- 代价：同一主机内的 307、308 原来能用，现在要作者改成最终地址。

### `electron/llm/openai-provider.ts`

- `OutputTokenField`：opencode Go 用会话标识做路由及缓存，缺失时每次请求独立，避免与创作运行共用。（原文：opencode Go requires a stable per-conversation session id for routing and prompt caching. The caller supplies that conversation scope; a missing scope degrades to a per-request id so one-off operations never share session affinity with creative runs.）
- `namesSentField`：拒收文案常把两个字段都写上（Use 'x' instead），排在前面的才是被拒的那个。
- 采样策略已解析温度，undefined 表示刻意省略，服务商层不得回填模型默认值。（原文：Temperature has already been resolved by generation-parameter-policy. Never fall back to model.temperature here: undefined is an intentional instruction to omit the field for provider/model combinations that own it.）
- 禁用思考时省略数值字段，服务商可能拒绝零预算。（原文：A disabled request omits the numeric field: zero need not be a legal provider budget.）
- OpenAI 流需显式请求尾部用量，NovelAI 沿用自身较窄的载荷。（原文：The OpenAI streaming API only sends the final usage chunk when this is explicitly requested. Keep NovelAI's narrower compatibility payload.）
- `cancellation`：本地取消应立即释放任务，无须等待远端流收尾。（原文：Do not wait for a remote stream to settle before releasing the local task.）

### `electron/llm/opencode-go.ts`

- 认 OpenCode Go 的地址只在这里写一次（#1275）：`https://opencode.ai` 下的 `/inference/go`（现用）和 `/zen/go`（旧址）。按地址认，不按服务商认，所以早先按「自定义」填好的配置不用改。
- `opencodeGoHeaders`：对方的写作接口缺 `x-opencode-session` 就回 400，四种协议都带。值用这次创作的 conversationId，同一章的几次请求共用一个；测试连接没有会话，每次各给一个。向量请求不用带。对方还要求客户端报自己的 User-Agent。
- 预设只用 Chat Completions：对方文档说每种接口都能调用每个文字模型，由它转换，所以不按模型选协议，也不存模型名单。2026-12-16 用无效 Key 核对过四种协议都能走到鉴权；转换之后的真实生成没有验证。

### `electron/llm/provider.interface.ts`

- `LLMResponse`：服务商只有拿到明确的语义停止证据才能报告成功。（原文：A provider may report success only with explicit semantic stop evidence.）
- `temperature`：temperature 缺省要求服务商从载荷中省略温度。（原文：`undefined` means the provider must omit temperature from its payload.）
- `outputTokenParameter`：经主进程核验的 OpenAI 输出总上限包括推理消耗。（原文：Main-owner verified OpenAI total output cap, including reasoning.）
- `conversationId`：网关按调用方会话保持亲和性，缺少标识时只绑定单次请求。（原文：Caller-scoped logical session identity, forwarded verbatim to gateways that require per-conversation routing affinity (opencode Go). Providers must treat a missing value as a single-request scope, never a shared process default.）
- `InBandReasoningStream`：内联推理解析须与可见流使用相同标签边界，以免跨块泄露。（原文：Mirrors the visible filter's tag boundary so split in-band thoughts remain private.）

### `electron/llm/transport-diagnostics.ts`

- `StreamTransportDiagnostics`：一次流式请求的传输诊断：各 provider 共用同一份形状与上报节奏。 只记阶段、计时、HTTP 状态和稳定码，不记任何报错原文。
- 请求或读流被传输层拒绝；provider 据此交出 LLM_STREAM_NETWORK_FAILED，而不是笼统的失败。
- undici 把连接、DNS、TLS 失败统一报成「fetch failed」；请求头或地址不合法另有报错，那是请求本身的问题。
- 记下稳定码，随后由 interrupted 一并上报。
- 不经异常就结束的失败，例如 HTTP 错误或没有响应体。

### `electron/llm/visible-stream.ts`

- `VisibleStreamFilter`：可见流只处理内联标签，保留待判定的半截标签以免暴露推理前缀。（原文：Incremental filtering for the main owner's visible-only stream. Protocol reasoning fields never enter this filter. A partial tag is held until it can be classified, so a split opening tag cannot leak a reasoning prefix.）
- 未完成的标签和思考段不得进入已公开正文。（原文：Pending partial markup and an unfinished thought stay undisclosed.）

### `electron/network-proxy.ts`

- `applyNetworkProxy`：主进程的 fetch 不读 HTTP(S)_PROXY 环境变量，要装成全局代理才生效。新地址非法时装回原来的再抛；返回的函数撤销这次更换。
- `proxyFailureCode`：代理要求登录时 fetch 不给出 407 状态码，只在 `cause.cause.message` 里留一句话（HTTP 代理），或在 `cause.code` 里给一个错误码（SOCKS5）。HTTP 代理只能按那句话认，`scripts/network-proxy-journey.mjs` 在真实 Electron 里核对它没变（#1250 F7）。
- `failedAtProxy`：fetch 失败时，连不上的端点在 cause 里（主机名解析出多个地址时在 cause.errors）；只有它正是当前代理，才是代理连不上。

### `electron/services/__tests__/finalization-generation.test.ts`

- `byId`：「synthetic-b」是作者换上的第二个分工模型，其余 id 都按原夹具模型处理。

### `electron/services/__tests__/main-generation-model-change.test.ts`

- `model`：与用户现场一致：硅基流动的同一个模型条目，途中只改了模型名。

### `electron/services/__tests__/main-generation-owner.test.ts`

- 断网时真实 OpenAI provider 也要让回执记成网络失败；ENETUNREACH 不在诊断的安全码表里，不能靠诊断兜底（#484）。
- 实测 gemini-3.8-flash：输入 20、正文 60、思考 830、总量 910。调用记录的「输出」要和 OpenAI 一样含思考（#484）。
- 预算证据是供应商原样报的字段；不是整数时「输出」记为未知，不能拼成 60830（PR #493 复验）。
- llama-server 不加 --alias 时模型列表里的 id 就是 -m 给的模型文件路径（#594）。

### `electron/services/__tests__/model-discovery-service.test.ts`

- `geminiCatalog`：节选自 2026-10-24 真实 Gemini models 接口：TTS、图像、转写、音乐与实时模型同样声明 generateContent。

### `electron/services/__tests__/provider-stream-failure.test.ts`

- `classify`：用真实 provider 跑一次流式请求，把它交出的报错按主进程生成的分类判一次。
- `connectFailure`：undici 的真实报错形状：连接、DNS、TLS 失败是带 cause 的「fetch failed」，读流中途断开是带 cause 的「terminated」（#484）。

### `electron/services/generation-run-service.ts`

- `trusted`：trusted 只能由已知协议的可信服务商适配器设置。（原文：Set only by the trusted provider adapter for a known protocol.）
- `reasoning`：这次请求实际发给服务商的推理参数；null 表示没发，用服务商默认。
- 只信服务商报告且算术一致的总量，协议名称不足以证明未知供应商的计费口径。（原文：Trust only a reported, arithmetically consistent total. The adapter's protocol label cannot establish an unknown supplier's billing rules.）

### `electron/services/generation-source-binding.ts`

- `recordedModelName`：llama-server 不加 --alias 时，模型 id 就是模型文件路径。

### `electron/services/main-generation-owner.ts`

- `providerStreamFailureCode`：Provider 流式失败的分类：上下文超长单列；请求或读流被传输层拒绝、拿不到响应流、流在完成标记前断开与原生网络错误都算网络失败，其余算供应商失败。
- `count`：调用记录的「输出」与 OpenAI 一致含思考消耗；思考分开计费的协议（Gemini）在这里加回来。 证据字段是供应商原样报的，不是非负整数就记为未知。

### `electron/services/model-discovery-service.ts`

- `resolveAnthropicModelsUrl`：Anthropic Models API：GET {base}/v1/models，默认每页 20 条，显式放宽到接口上限。
- `GEMINI_NON_WRITING_MODEL`：TTS、图像（Nano Banana）、转写、音乐（Lyria）、音频模型，以及电脑操作、深度研究、Antigravity 与机器人这类代理模型， 在 models 接口里同样声明 generateContent，只能按 Google 的命名区分；它们不是用来写正文的。
- 自建网关可能不返回方法字段，这时无法判断用途，保留给作者自己选。
- `parseGeminiModels`：listed 是端点列出的模型数，用来区分「端点没有模型」和「没有适合当前用途的模型」。
- `parseAnthropicModels`：Anthropic Models 的返回形如 {data: [{id, display_name}]}；只认声明过的文本字段。
- `ModelDiscoveryService`：主进程可用未保存的表单做模型发现，服务商细节归约为固定结果再返回。（原文：Main-process model discovery boundary. The current form reaches this trusted boundary without being saved, and provider details are reduced to a fixed result.）
- `x-api-key`：与 AnthropicProvider 的生成请求同一套鉴权，只认 Bearer 的网关也能拉到列表。
- Anthropic Messages 协议没有嵌入端点；列出的都是对话模型。
- OpenCode Go 的列表给每个模型标了 `type`：写作只列 `chat`，检索只列 `embedding`，没标的照列。列表里还有各协议的地址，一律不用，Key 只发往作者填的地址。
- `capabilities.temperature`：OpenCode Go 用它声明模型收不收温度，随选中的模型存进档案；为 false 时请求里省略温度。
- `fitsPurpose`：OpenAI 兼容接口不说明模型用途，只能按名字把合用途的模型排前面。

### `electron/services/model-execution-lease.ts`

- `featureFlags`：单独声明支持 JSON 不能证明整组功能均已经验证。（原文：A separately declared JSON feature does not verify the whole feature group.）
- `createModelExecutionLeaseReceipt`：注册表与验证适配器共用同一不可变档案工厂，生成无密钥执行收据以保持容量规划一致。（原文：Build the authoritative, secret-free execution receipt from one immutable profile snapshot. The registry and in-process qualification adapter both use this factory so capability planning cannot drift between execution seams.）
- `ModelExecutionLeaseRegistry`：不可变模型执行快照只由主进程持有。（原文：Main-process-only store for immutable model execution snapshots.）

## 工作流与组件余下口径（注释清理 #852 第 7 个 PR，src/services/workflows 与 src/components 余下文件）

### `src/components/settings/ModelForm.tsx`

- `AUTO_DISCOVERY_DELAY_MS`：停止输入 Base URL 或 API Key 这么久之后自动获取模型列表。
- `presets`：服务商预设（来自 BUILTIN_PRESETS 常量）
- `invalidateDiscovery`：端点配置一改，旧列表作废；停止输入后用新配置自动再取一次。
- `handleProviderChange`：切换服务商：从预设填 baseUrl 与协议；模型名与 Key 清空，旧服务商的 Key 不会被自动拉取发给新端点。
- `requestConfig`：自动获取从定时器里调用，这次渲染的 model 可能已经落后于表单，请求参数只读 ref。

### `src/components/settings/use-model-section.ts`

- `confirmSaveWhileGenerating`：每次请求前主进程都拿当前模型设置比对运行开跑时冻结的那份，不一致就停下（GENERATION_SOURCE_CHANGED）， 所以有生成正在用这个模型时先问作者：等它结束再保存，或者仍然保存。没选模型的运行用的是默认模型。
- `useModelSection`：一类模型（生成、向量或重排）的列表与编辑：按用途过滤、新增草稿、保存（该类第一个自动设为默认）、删除、设为默认。 设置页的「AI 模型」「检索模型」及其「重排模型」分区用它。
- `startEditing`：向量和重排模型由工厂选择完整的 SiliconFlow 默认值。

### `src/services/workflows/batch-chapter-workflow.ts`

- `generationModelId`：由批量创作入口选择，开批时必须非空；批量任务禁止回退到运行时默认模型。续批时是批次现在的写稿模型。
- 冻结的单位是运行，不是整个批次。批次停下时，作者点写着新模型名的按钮，才把停下的那个环节（写稿或定稿后处理）换成那个模型，记在批次根上（ADR-0029「批量写作换模型」）。已开出的运行仍用各自冻结的模型。

### `src/services/workflows/chapter-workflow.ts`

- `generationModelId`：渲染端选择的模型冻结在工作流定义上，不混进提示词输入。（原文：Renderer-owned selection, frozen onto this workflow rather than LLM input.）

### `src/services/chapter-write-launch.ts`

- `generationModelId`：作者选的本次模型；为空时取默认生成模型。

### `src/services/workflows/commands/finalize-chapter.command.ts`

- 冻结在 data 而不是 generationModelId：同一运行后面的规划阶段（作者原稿反推）要按规划环节选模型。

### `src/services/workflows/commands/review-revision-command.ts`

- 新确认的修稿可另选模型，恢复则必须复用该阶段冻结的模型。（原文：A new confirmed revision may select its own model; recovery keeps the stage's frozen model.）

## 通用 OpenAI 兼容思考控制探测与来源优先级（PR 2）

- **兄弟字段 `reasoningMappingProvenance`**：在不改动 `reasoningMapping` 结构的前提下，为 `ModelProfile` 增加可选的兄弟字段 `reasoningMappingProvenance`（`{ source: 'manual' }` 或 `{ source: 'probed', probedFor: { protocol, requestUrl, modelName }, probedAt }`）。旧 `models.json` 没有该字段时一律视为 `manual`，保持完全兼容；`llm:save-model` 会校验来源形状并在 `reasoningMapping` 为空时剥离悬空来源字段。
- **解析优先级 `manual > preset > probed`**：
  1. `manual`：显式 `reasoningMapping` 且来源缺省或为 `'manual'`（无效手动映射直接返回未支持，不回落预设）。
  2. `preset`：内置目录精确匹配，优先级高于 `probed`。
  3. `probed`：必须同时通过映射校验、协议适配校验、来源形状校验和读时指纹校验（`protocol`、`modelName.trim()` 及由共享纯函数 `src/shared/openai-compatible-endpoint.ts#resolveReasoningRequestFingerprint` 对规范化 `requestUrl` 计算的 `sha256:` 摘要三者完全一致，避免把查询串凭据或路径密钥写入回执和 `models.json`，同时仍区分查询串差异）。任一不一致即视为无效（`none`）；`reasoningMappingProvenance` 损坏或为 `null` 时安全返回 `none`，不抛异常。
- **部分实测映射不降档**：`resolveModelProfileReasoningSource` 为 `'probed'` 时，若请求强度（非 `off`）严格高于 `supportedEfforts` 的最高档位，直接返回 `unsupported`（交由服务商默认），绝不把 `planning: medium` 或 `review: high` 静默压低到仅实测通过的 `low`。高级参数映射面板在 JSON 未实质修改时保留原来源，不会把 `probed` 静默变成 `manual`。
- **身份变更清理**：`applyModelProfileSelection` 在 `!sameIdentity` 时同时清空 `reasoningMapping` 与 `reasoningMappingProvenance`；设置页恢复默认值也会同步清空两者。
- **共享请求体序列化与发送**：`electron/llm/openai-provider.ts` 抽出 `serializeOpenAIChatRequestBody`、`buildOpenAIRequestHeaders` 与 `postOpenAIChatCompletion`（含 `max_tokens`/`max_completion_tokens` 协商重试），正常调用与主进程探测共用同一套线上格式；`openai-provider` 仅传入已验证映射，探测只在主进程内部传入候选映射且跳过未实际序列化进请求体的参数（如 NovelAI），绝不接受渲染端任意 HTTP 参数。
- **双轴只读回执探测（`llm:probe-reasoning`）**：仅支持 `openai` 协议（不含 NovelAI）。通过流式微章节连续性冲突 prompt 先测基线（思考字符 >= 1200 早停），再依次探测 `off` 轴（`openai-reasoning-effort: none` → `openai-thinking-budget: 0` → `deepseek-v4-thinking: disabled`）与 `low` 轴（`openai-reasoning-effort: low`，仅当无 `off` 且 `effort: low` 未通过时再试 `openai-thinking-budget: 512`；`low` 通过需同时满足相对基线真实下降与绝对阈值）。全部候选因请求出错失败时返回 `error`，被截止时间或取消打断时返回 `inconclusive`，仅在完整取得负面证据时返回 `uncontrollable`。接口只返回脱敏后的回执，绝不直接写 `models.json`；渲染端在身份未变化且作者点击「应用实测映射」后才写入草稿，随后由既有「保存配置」落盘。

## 保存连通后自动探测与思考控制生效（PR 3）

- **主进程独占写 `reasoningAutoProbe`**：为 `ModelProfile` 增加可选字段 `reasoningAutoProbe`（仅含 3 种失败终态 `'non-reasoning' | 'uncontrollable' | 'unobservable'`、`probedFor` 摘要指纹与 `probedAt` 时间戳）。刻意不包含 `'probed'`，避免与 `reasoningMapping` + `reasoningMappingProvenance(source: 'probed')` 形成双真相源。`llm:save-model` 一律忽略渲染端传入的 `reasoningAutoProbe`；`normalizeModelProfiles` 与保存合并逻辑对损坏或过期的 `reasoningAutoProbe` 一律静默剥离，不抛错、不阻塞保存。
- **共享资格判定与终态去重**：`src/shared/reasoning-auto-probe.ts` 复用 `isGenerationModel` 并排除 `embedding`/`rerank`，要求 `protocol === 'openai'` 且 `provider !== 'novelai'`，复用 `hasRequiredApiKey` 放行本地无 Key 端点（Ollama / LM Studio）。保守跳过任何 `reasoningMapping !== undefined` 或 `reasoningMappingProvenance !== undefined`（含损坏 provenance）、有内置 preset 映射，或已有同指纹终态 `reasoningAutoProbe` 的档案，确保同一指纹不会重复发付费探测。
- **单写者协调器与确定性事件生命周期**：`electron/llm/auto-reasoning-probe.ts` 按 `modelId` 维护递增 `runId`、`AbortController` 与略大于 `probeOpenAIReasoning` 自身超时的总安全超时定时器。写盘临界区 `loadModelsForUpdate() -> applyAutoProbeResultToStoredModel() -> saveModels()` 保持完全同步且中间零 `await`，配合 `writeJsonFile` 原子 rename 与 `idx < 0` 检查避免被删模型复活。每次发出 `'running'` 的运行在任何退出路径（写盘成功、返回 `null`、`error`/`inconclusive`、异常、`cancel`、`cancelAll`）且仍为当前 `runId` 时恰好发一次收尾事件（非终态发 `'settled'`，渲染端收到 `'settled'` 清除条目而不触发多余 `loadModels()`）。异常与写盘失败日志只记录错误名/错误码并经过 `withoutKeys` 脱敏，不输出 `model` 对象或原始 URL。活跃生成运行使用该模型期间（`hasActiveGenerationForModel`），`'probed'` 映射先暂存于协调器内存并发送 `'settled'`，待运行结束或关库时经同一套 CAS 写盘刷新，避免改变 `modelRevision` 触发 `GENERATION_SOURCE_CHANGED`。负面终态仅写 `reasoningAutoProbe`、不参与 `modelRevision` 哈希，因此仍即时落盘。
- **`llm:save-model` 显式清空信号与旧草稿保护**：新增可选第 2 参数 `options?: { clearReasoningMapping?: boolean }`，不污染 `ModelProfile` 磁盘结构。身份变更时清空三项（新建模型显式携带有效映射除外）；同身份且未传新映射且未显式清空时，保留磁盘上同指纹合法 `probed` 映射（含 provenance）与同指纹 `reasoningAutoProbe`，且不取消在途自动探测（仅改显示名/`temperature` 不打断已发出的请求）。仅在点击「恢复默认值」或清空映射 JSON 后保存时传 `clearReasoningMapping: true`，清空三项且本次保存不立即重新触发自动探测。
- **触发时机、启动不探测与选项 A 文案口径**：仅在设置页连通并保存（`connected === true`）、未显式清空且符合资格时 fire-and-forget 调用 `llm:auto-probe-reasoning`，应用启动时不主动探测。选项 A 保持部分实测映射不静默降档：`ModelConnectedNotice` 保持 `.pi-notice-title` 恒为 `「${name}」已连通`，将探测中与完成状态放入 `<Notice>` 副文案并按 `drafting`/`planning`/`review`/`extraction` 四环节实际覆盖度区分全覆盖与部分覆盖；高级设置保留「`实测匹配`」标签，在 `planning` 或 `review` 仍为 `unsupported` 时补充一行克制的三语说明。
- **兼容既有测试边界**：`registerLLMController` 支持可选注入 `emitAutoProbe`/`probe`，默认广播安全调用 `BrowserWindow.getAllWindows?.() ?? []`；`cancelAllAutoProbes` 由 `ipc-handlers.ts` 返回并在 `electron/main.ts` 挂载 `app.on('before-quit', cancelAllAutoProbes)`，避免破坏主进程单测的 `electron` mock。渲染端采用独立 `followAutoReasoningProbe()` 在 `src/App.tsx` 的 `useEffect` 对称注册与卸载，不改动 `useLLMStore.init()`；无清空选项时 `saveModel` 保持单参 IPC 调用。
