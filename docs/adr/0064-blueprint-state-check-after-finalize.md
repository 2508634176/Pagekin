# 定稿后检查蓝图：独立操作、幂等触发、豁免去重与死因写入保护

2026-12-19，#1346（PR #1375、#1377、#1380、#1382、#1383）。

状态：已接受。

## 背景

定稿更新角色状态后，后面还没定稿的章的蓝图可能还按旧状态写（例如已死亡的角色仍出场，或关系、位置、境界与定稿后状态矛盾）。此前固定规则只能拦住明确死因与关系事件，语义层的状态偏差要靠作者手动发现。

本决定确立定稿后自动检查蓝图的运行边界、幂等与重试语义、去重与豁免口径、批量创作触发出口、跨界面同步以及死因写入保护。整条链路保持零数据库迁移（`LATEST_SCHEMA_VERSION = 13`）。

## 决定

### 隔离的 `blueprint-state-check` 操作与幂等点击号

- **复用 `graph-generation` 体系**：将定稿后蓝图检查注册为 `graph-generation` 下的独立 `state-check` 分支（模型用途 `blueprint-state-check`），不新增表或列。读取结果走 `graph-generation:state-findings`。
- **幂等点击号**：`triggerBlueprintStateCheck`（`src/services/blueprint-state-check.ts`）以 `uiActionNonce = "state-check:<finalizationId>"` 启动检查，使用 `routeModelId('blueprint-state-check')`，并受设置开关 `blueprintStateCheckAfterFinalize` 控制（未设置时默认开启，显式为 `false` 时跳过）。
- **同一次定稿失败不自动重试**：同一 `finalizationId` 触发失败后吞错返回，不在后台循环重试；下次定稿会以新的 `finalizationId` 重新触发 `state-check`，手动 AI 检查则独立走 `kind: 'continuity'`（`blueprint-continuity-check.ts`）。
- **读缓存按绑定替换失效**：`electron/repositories/generation-run-repository.ts` 用 `stateCheckChapterCache`（`WeakMap<Database.Database, ...>`）缓存解析结果；每次 `replaceFrozenBinding` 更新冻结绑定时驱逐对应缓存，避免返回旧绑定结果。

### 批量创作的三出口单次触发

- **只在 `character_cards` 成功后登记**：`src/stores/workflow-store.ts` 记录本批最后一章完成角色状态更新后的 `finalizationId`（`BATCH_STATE_CHECK_FINALIZATION_ID_KEY = 'batchStateCheckFinalizationId'`）。本批 0 章完成定稿时不触发检查。
- **三个退出分支统一收口**：无论是 `completed`、`failed` 还是 `cancelled` 退出批量循环，都在收尾处至多用该批最后一次成功定稿的 `finalizationId` 触发一次 `triggerBlueprintStateCheck`。

### 豁免去重、可见集合与跨界面同步

- **固定规则去重采用 fail-closed 判定**：`src/shared/blueprint-state-check.ts` 的 `coveredByFixedRules` 在判断一条 `StateFinding` 是否已被固定规则或对应豁免（`death:` / `relation:`）覆盖时，必须满足 `nodeById` 存在、`finding.eventIds` 非空且全部能在 `nodeById` 中找到；涉及 `physicalState` 时要求对应节点全部满足 `isDeathState(node.value, node.subjectName)`；涉及 `relation` 时要求对应关系事件全部命中 `fixedRelationEvents` 或 `relation:` 豁免。任一前提缺失则不按固定规则过滤（fail-closed）。此外，`filterStateFindingsForPreflight` 会单独按 `state:` 豁免过滤 `stableFactKeys` 全部命中的发现，即使 `nodeById` 缺失也会生效。
- **区分预检与可见覆盖集合**：`src/components/stage/blueprint/use-blueprint-continuity-notice.ts` 分别暴露 `preflightByChapter`（经 `toPreflightStateFinding` 转换，供预检与行内提示）和 `stateCoverage.visibleByChapter`（直接使用未豁免的 `unexempted` 集合，供 `use-blueprint-ai-check.ts` 的 `isAiFindingCoveredByStateFindings` 判断手动 AI 检查是否与自动检查重复）。
- **跨界面即时同步**：`STATE_CHECK_UPDATED` 事件由检查完成及豁免保存/撤销处发出（`triggerBlueprintStateCheck`、`WriteChapterPopover.tsx`、`use-batch-chapter-form.ts`），同时刷新蓝图页提示与定稿章摘要。

### 定稿章汇总提示与跳转

- **汇总与跳转入口**：`FinalizedStateCheckNotice.tsx`（`src/components/stage/chapter/FinalizedStateCheckNotice.tsx`）调用 `filterStateFindingsForPreflight` 与 `summarizeStateFindingsAfterChapter`，筛选 `chapterNumber > 当前章` 且 `sourceChapter <= 当前章` 的未豁免发现，展示「`后面 ${count} 章还按旧状态写。`」，并提供「`看第 ${first} 章`」按钮跳转到 `navigate({ kind: 'stage', stage: 'blueprint', chapterNumber: first })`。
- **豁免未加载时不闪烁**：只有 `exemptionsLoaded` 为真且会话租约仍匹配当前项目时才渲染汇总提示，避免把已豁免条目短暂误报出来。

### 死因写入保护

- **集中维护否定/假设/存疑边界**：`src/shared/character-death-state.ts` 新增 `writesCausedDeath(value, ownName)`，与 `isDeathState` / `isAliveState` 同处一地，用来保护作者手写的「死因 + 死亡」结果不被派生状态覆写。
- **固定语料回归，不做开放域正则打地鼠**：否定、假设、传闻、临床/险些/恢复与非事实子句（如 `DOUBTED_DEATH_SOURCE`、`NON_FACTUAL_CLAUSE`、`CAUSE_WORDS`）由 `character-death-state.test.ts` 的冻结语料校验；后续仅在真实漏拦或误拦样本补入语料后按需调整。

## 后果

- 定稿与批量创作后的蓝图一致性检查不引入数据库 schema 变更，旧版作品可直接读写。
- 同一 `finalizationId` 不会因后台重试造成重复计费；检查失败也不阻塞定稿主流程。
- `coveredByFixedRules` fail-closed 保证在节点缺失或旧数据不完整时，不按固定规则静默吞掉发现（显式命中的 `state:` 豁免仍按 `stableFactKeys` 独立生效）。
- `writesCausedDeath` 明确以冻结语料为边界，不承诺覆盖所有开放域自然语言变体。
