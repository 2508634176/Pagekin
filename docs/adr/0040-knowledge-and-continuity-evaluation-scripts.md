# 检索重排与连续性校准评估脚本的约定

2026-11-26，注释清理（#852）第 1 个 PR（scripts）。

## 背景

`scripts/eval/knowledge-rerank.mjs` 比较知识库检索的重排效果，`scripts/lib/continuity-calibration*.mjs` 给连续性审稿校准提供模型消息与机械校验。两者都是离线评估工具，不属于产品运行路径，其设计取舍原先写在注释里。

## 决定

### 一、检索重排评估

1. 块 id 每次导入都随机，跨运行比较会混入召回差异，所以重排只和**同一次运行、同一组候选的原序**比较；全文组平分段的顺序也会因块 id 随机而变，需要在比较结果里单独标出。
2. 评估显式打开自动复用，借检索档案的同一端点与 Key；生产默认关闭。
3. 查询由 `src/shared/knowledge-query.ts` 构造，评估脚本与 `generate-draft.command.ts` 共用同一个函数，不再各写一份；取词也只在这个文件里（`knowledgeTerms`）。主进程和评估脚本拿到的都是按字段分开的检索词：标题、关键事件、人物名和作者填的检索词轮流取词，去重后取到上限 48 为止，长蓝图挤不掉短字段。作者填的检索词先保底 24 个名额，超出的部分和其他字段一起轮流。作者填的词除了相邻二字，还保留整词，原样命中的段落排前面。人物名只切相邻二字：整词不会多搜到段落，只会让同一个名字重复计分。2026-12-16 量过两份语料：冻结语料是 40 章 200 段约 7.2 万字，20 条查询里 12 条带三字人名，加整词后 5 条的 nDCG@5 变差、没有一条变好（均值 0.347 降到 0.288），原因是只提到全名的段落被顶到前面，该找的段落常常只写「千户」这样的称呼；另造 38 份创作资料（16 份三字人名的人物卡、16 份提到人名的地点、6 份只有称呼的常识）、48 条查询，人物卡进前 5 的次数不变（都是 87/96），平均倒数名次由 0.36 升到 0.38，蓝图点到的地点由 0.86 降到 0.69。查询嵌入和重排用 `knowledgeQueryText` 拼成的一条文本，字段之间是空格。上限是保护性参数，原因是 LanceDB 的长 OR 条件链有原生栈风险，没有实测过的值不调大。2026-12-16 用 40 份合成创作资料和 40 份约 12 句的长蓝图量过：蓝图里提到的资料进前 16 段的，24 词 45/120，48 词 73/120，72 词 90/120，96 词 80/120。语料是合成的，长条件链在 macOS 上的原生栈也没有验证过，所以仍用 48。嵌入空间的命名要与 `knowledge-base.ts` 的 `embeddingSpaceFor` 一致，否则生产代码只按字词检索，不走向量。
4. 生产源码在模块顶层用 `import.meta.url` 建 `require`；打成 CJS 后要换成本文件的 URL（脚本用 esbuild banner 注入）。

### 二、连续性校准

1. 解析与机械校验模型响应时，定位到引文只证明该引用存在于输入包里，从不证明发现在语义上是对的；汇总只统计格式与引用有效性，人工金标评分刻意缺席。
2. 测试文件用 `.node-test` 后缀避开 Vitest 的自动发现，须显式 `node --test` 运行；子进程的 fetch 在 runner 加载之前就被替换，测试不发任何网络请求；失败的一对消耗其两次 attempt、停止后续用例且不能重试。

## 测试与实现注记

以下是注释清理（M30）时从脚本、测试与工作流里迁入的注释，按文件归并。

### lib/continuity-calibration-runner.node-test.mjs

- Child-process fetch is replaced before the runner loads: no network request.
- A failed pair consumes its two attempts, stops later cases and cannot retry.

### lib/continuity-calibration.mjs

- Build model messages for one calibration packet. packet.originalChapter is optional and is used only when comparing a repair candidate.
