# 按意见修稿改用段落级补丁协议

2026-12-19，#1351（PR #1374、#1379）。

状态：已接受。

## 背景

此前 `refine-from-review` 要求模型整章重写。章节一长，未提及的段落容易被顺手改写、丢失原有缩进或排版，也无法区分「模型确实改动了哪些意见」与「模型认为某条意见不应改」。合并后自动复查（#1374）又需要准确知道哪些意见这次没改及原因，并支持对没改好的问题再修一轮。

## 决定

### 结构化段落级补丁契约（`outputContract: 'structured-data'`）

- **按段落编号局部改写**：`src/shared/paragraph-revision.ts` 定义段落级补丁协议（设计代号 `paragraph-patch-v1`，仓库内以 `outputContract: 'structured-data'` 与 `buildParagraphRevisionFromSnapshot` 标识）。正文按 `blank-line` 或 `single-line` 切分为 `P1..Pn`（`IndexedParagraph`），模型输出 `{ edits, skipped? }` JSON，仅支持 `replace`、`insert_after`（允许 `p = 0` 插在开头）和 `delete`。
- **未修改段字节级保留与缩进还原**：未命中的段落原样拼接，原有行尾（`\r\n` / `\n`）、分隔符及前导/尾随空白字节级不变；`stripEchoedParagraphPrefix` 在模型回显 `[p]` 编号时保留 `[ \t\u3000]*` 缩进（包括全角空格 `U+3000`）。
- **`edits[].for` 可选，且实际生效编辑的 `for` 与 `skipped[].id` 互斥**：`edits[].for` 用于关联本次处理的意见编号，可省略；`skipped` 记录未改意见的 `{ id, reason }`。`buildParagraphRevision` 只把实际生效编辑（`effective`）的 `for` 编号收集进 `effectiveForIds`；若同一编号同时出现在 `effectiveForIds` 与 `skipped[].id`，抛出 `ParagraphRevisionError('CONTRADICTORY_SKIP', ...)`；非对象、非法操作、越界段号、重复冲突编辑、删段带文本或结果为空均按对应 `ParagraphRevisionErrorCode` 拒绝。

### `skipped` 保护与 `all-skipped` 确认

- **作者意见与重开意见不可跳过**：`buildParagraphRevisionFromSnapshot` 禁止将 `origin === 'author'` 或 `authorReopened === true` 的意见放进 `skipped`，否则抛 `AUTHOR_NOTE_SKIPPED`。
- **无作者指导且全部意见均跳过**：当 `appliedEditCount === 0`、`!hasAuthorGuidance`、`appliedNotes.length > 0` 且 `skipped.length === appliedNotes.length` 时，返回 `{ kind: 'all-skipped', skipped }`。`electron/services/review-revision-generation.ts` 的 `acknowledgeNoop` 在写入确认标记前依次校验：`operation === 'refine-from-review'` 且 `outputContract === 'structured-data'`、`assertMutable`（可写未锁定）、`assertSources`（来源仍新鲜）、artifact 证明合法且重新构建确为 `all-skipped`，通过后才调用 `recordRevisionNoopAcknowledged`。

### `RevisionRepository.getFull` 保持纯读与跳过原因展示

- **按需从证明材料重建跳过原因**：`RevisionRepository.getFull` 保持纯读，不额外写入或篡改修订行；跳过原因由 `electron/services/revision-skipped-notes.ts` 的 `readRevisionSkippedNotes` 在读取时结合 `review_cycles`、`readPatchRevisionProofSource`、`readReviewProof` 与 `buildParagraphRevisionFromSnapshot` 重建。
- **合并视图披露**：`src/components/stage/chapter/MergeView.tsx` 在存在 `data.skippedNotes` 时渲染可折叠明细（「`有 N 条意见这次没改`」），条数 ≤ 2 时默认展开，超过 2 条默认收起。

### 旧版 `visible-append-v1` 回放兼容

- **保留旧协议回放**：`src/shared/draft-visible-text.ts` 与 `src/shared/generation-owner-contract.ts` 继续保留 `visible-append-v1`。升级前已经产出的旧运行仍走原有可见文本回放、完整度校验与 `isNoopRevision` 判定，不被新的段落补丁校验阻断。

## 后果

- 局部修稿不再意外改动无关段落，全角缩进和原始换行得以保留。
- 作者显式提出或重新打开的意见不会被模型静默跳过；全部跳过时必须经 `acknowledgeNoop` 的新鲜度与证明校验后才能收口。
- `readRevisionSkippedNotes` 依赖仍存在的运行证明记录；证明缺失或无法重建时安全降级为 `undefined`，不影响作者查看或采纳已保存的修订正文。
- 旧版 `visible-append-v1` 运行在迁移过渡期内仍可正常恢复和提交。
