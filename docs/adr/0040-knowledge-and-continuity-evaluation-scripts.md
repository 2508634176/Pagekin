# 检索重排与连续性校准评估脚本的约定

2026-11-26，注释清理（#852）第 1 个 PR（scripts）。

## 背景

`scripts/eval/knowledge-rerank.mjs` 比较知识库检索的重排效果，`scripts/lib/continuity-calibration*.mjs` 给连续性审稿校准提供模型消息与机械校验。两者都是离线评估工具，不属于产品运行路径，其设计取舍原先写在注释里。

## 决定

### 一、检索重排评估

1. 块 id 每次导入都随机，跨运行比较会混入召回差异，所以重排只和**同一次运行、同一组候选的原序**比较；全文组平分段的顺序也会因块 id 随机而变，需要在比较结果里单独标出。
2. 评估显式打开自动复用，借检索档案的同一端点与 Key；生产默认关闭。
3. 查询由 `src/shared/knowledge-query.ts` 构造，评估脚本与 `generate-draft.command.ts` 共用同一个函数，不再各写一份；取词也只在这个文件里（`full-text-search.ts` 的 `fullTextTerms` 委托给它）。主进程和评估脚本拿到的都是拼平的一条文本，取词按词段（汉字连续段、英文整词）轮流，去重后取到上限 48 为止；标题、关键事件、人物名在这条路上不分字段。`knowledgeTerms` 支持按字段轮流，但要等主进程收到结构化查询（#1312 的 PR7）才生效，在那之前评估结果不能当作字段轮流的验证。作者填的检索词例外：`knowledgeQueryText` 在它后面放一个段落分隔符 U+2029，取词先给它保底 24 个名额，超出的部分和蓝图的词段一起轮流，这样作者主动填的词不会被长蓝图挤掉，很长的检索词也不会占满名额。检索词和蓝图里粘贴进来的 U+2029 会先换成空格。所以作者填了检索词时，查询串在检索词后面是 U+2029 而不是空格，查询嵌入、重排和快照的 `query` 用的也是这个串；没填时没有分隔符。这是过渡做法，PR7 改用结构化查询时删掉。上限是保护性参数，原因是 LanceDB 的长 OR 条件链有原生栈风险，没有实测过的值不调大。嵌入空间的命名要与 `knowledge-base.ts` 的 `embeddingSpaceFor` 一致，否则生产代码抛 `SPACE_NOT_MATCHED`。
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
