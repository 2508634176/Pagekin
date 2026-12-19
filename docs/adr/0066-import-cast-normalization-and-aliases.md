# 导入全书角色归一化、别名持久化与派生连续性可信度收口

2026-12-19，#1370、#1371（PR #1378、#1381、#1383）。

状态：已接受。

## 背景

长篇小说导入同时承担提取全局事实（角色、设定）与生成分章蓝图。此前全局事实先于分章蓝图运行，模型只能看到截断片段，容易把同一人的本名、笔名、绰号拆成多张角色卡，或漏掉后半部登场人物。此外，重命名主名时会误关其他别名，参考书导入可能读到作者本体的蓝图表，且角色提案审批在特定情况下可能误覆写已更新的 `currentState`（#1371）。

## 决定

### 表单 2A 阶段顺序（`style -> blueprints -> global`）与零迁移台账

- **复用 `import_effect_ledger`**：不新增数据库迁移（`LATEST_SCHEMA_VERSION = 13`）。`electron/repositories/import-run-repository.ts` 在 `RUN_OPTION_LEDGERS` 中登记 `blueprintsBeforeGlobal = { stage: 'prepared', batchId: 'blueprints-before-global', effectKey: 'option:blueprints-before-global' }`，通过 `stage='prepared'` 的台账行冻结该运行是否启用 `blueprints-before-global`。
- **单一阶段序列来源**：`nextStageForRun` 与校验逻辑统一调用 `importStagesFor({ purpose, authorInference, blueprintsBeforeGlobal })`。新发起的表单 2A 导入按 `knowledge -> style -> blueprints -> global -> refresh -> completed` 推进；不含该台账行的旧运行仍按原有顺序恢复。
- **清空蓝图时回退未提交的全局运行**：`clearBlueprintFactsWithinTransaction`（`electron/repositories/blueprint-repository.ts`）通过 `retireImportBlueprintRunsWithinTransaction` 同时检查 `importBlueprintBatchCommitted` 和 `shouldRetireImportGlobalOnBlueprintClear`。仅当运行带有 `blueprintsBeforeGlobal` 台账选项且该批次 `stage='global'` 尚未提交时才退役；不含该台账选项的旧运行直接返回 `false`，不受影响。

### 全书 `ManuscriptCastIndex` 与批处理归一化

- **全书候选与章节摘要索引**：`src/shared/import-cast-index.ts` 定义 `ManuscriptCastIndex`（`candidates` 与 `chapterSummaries`），按规范键 `characterRosterIdentityKey` 聚合全书出现章号、事件摘录、关系提示与正文片段。匹配遵守 ASCII 词边界，证据文本按行预算截断并保留换行，同时预留末章摘录以防只采到开篇状态。
- **合并与恢复**：`src/services/workflows/commands/import-inference-contract.ts` 要求同一人的本名、笔名、艺名、绰号、称呼合并为单一记录，被合并项写入 `excludedCandidates`（`reason: 'alias-merged'`、`mergedInto`）。分批提取（批大小 5）保留有原文依据的恢复路径，并继续兼容多增量旧运行回放（`unbatchedLegacyReplay`）。

### `character_aliases` 次要别名持久化与定点重命名

- **主名变更只关闭旧主名行**：`electron/repositories/character-roster-repository.ts` 重命名角色时执行定点更新 `UPDATE character_aliases SET valid_through=? WHERE character_id=? AND name=? AND valid_through IS NULL`，仅关闭旧主名对应的在用行，不再连带关闭该角色的其他次要别名。
- **合并重复映射**：同一 `characterId` 出现多条 `map` 选择时合并处理，保留合法别名并维持身份修订号一致；角色退隐时才按 `character_id=? AND valid_through IS NULL` 统一关闭其全部在用别名。

### `purpose === 'reference'` 严格隔离

- **只读本链已提交收据**：`electron/services/import-generation-source.ts` 的 `collectCastBlueprints` 在 `purpose === 'reference'` 时绝不读取作者作品的 `blueprints` 表，而是调用 `committedBlueprintSnapshotsForRunChain` 只读取 `import_run_receipts` 中 `stage='blueprints' AND state='committed'` 的 `effect_receipt_json.characterSyncInput`。
- **fail-closed 校验**：缺失收据、JSON 解析失败、必填字段类型不合法，或条目带 `retainedByFillEmpty !== undefined` 时一律跳过该章快照；蓝图本身合法时，关系提示由 `readStructuredHints` 逐项过滤，仅保留合法的 `{ from, to, relation }`，忽略非法提示项。

### 派生连续性可信度与提案过期判断收口（#1371）

- **统一水位判断**：`electron/repositories/derived-continuity-trust.ts` 集中维护 `readGenerationTrustContext`、`readStrictContinuityTrustContext`、`isDerivedGenerationCurrent` 与 `isDerivedContinuityNodeCurrent`，校验事件代际不超过 `continuity_projection_meta.generation`、在 `eventGeneration` 与 `summary_snapshots.projection_generation` 均存在时要求两者一致，并在 `stale_from_chapter` 之后要求与最新水位对齐。
- **单调过期判定**：`electron/repositories/finalized-character-state-helpers.ts` 的 `isFinalizedProposalOutdated` 基于权威定稿水位单调判定角色提案是否已过期，供 `character-proposal-service.ts` 与 `finalization-generation.ts` 共用，防止过期提案覆盖已提交的 `currentState`。

## 后果

- 表单 2A 阶段顺序调整复用 `import_effect_ledger`，不引入 schema 变更，存量导入运行可无损续跑。
- 参考书导入与作者蓝图实现物理来源隔离；一旦收据缺失或损坏，宁可不提供该章索引也不串读作者数据。
- 重命名角色不会再丢失作者或导入已确认的次要别名。
- 派生连续性可信度与定稿提案过期判定收敛为单一真源，消除审批与定稿后处理之间的代际口径分歧。
