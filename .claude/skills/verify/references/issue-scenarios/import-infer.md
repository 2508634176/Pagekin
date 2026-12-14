## 导入作者原稿并反推（#516 第 4 块）

场景在 `scripts/redesign/import-infer-scenarios.mjs`。假模型用 `fake.replyReview(fn)` 认三类反推请求：全局设定（模板里的「逆向推演出这部小说的完整设定体系」）返回一份格式合法的设定、三个架构文件和三张角色卡，文风分析（「【风格档案】与【仿写指南】」）回一段文风，蓝图（「本批必须且只能完整返回以下 chapterNumber」）按本批章号回蓝图。驱动包一层主进程的 `project:open` 记下界面打开作品的会话，用它读库核对。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `import-progress` | 关闭反推仍显示「新增 3 章通常需 6 次 AI 请求」；暂停第 1 章的要点和角色状态请求，当前子步骤行依次显示两步；完成后这一行消失，实际对话请求为 6 次 | 当前子步骤与完成运行 | #609 |
| `import-infer-empty` | 新建空作品「雨城」，作品菜单「小说拆解与仿写…」选「我的原稿」导入 3 章，反推默认勾选、显示连续性处理工作量（中途拍 `import-infer-dialog`）；跑完后类型、故事前提、文风是反推值，每章都有蓝图，每章字数更新为按原稿算出的 56，空项目的运行卡片没有要作者取舍的反推建议（`import-infer-empty-run`）；再拍设定、架构与角色名单（角色以待处理建议出现） | 第 2 章蓝图 | #516 |
| `import-infer-titles` | 同 `import-infer-empty`，导入 5 章，第 4 章只写章号，第 5 章的章名只是「5」：先让蓝图反推停下，记下左侧章名与定稿文件名，再「继续导入」。反推后蓝图、左侧、章头、版本历史（逐章点开看右侧章名）里前 3 章仍是原稿章名，第 4、5 章是模型拟的；定稿文件名不变；请求里第 4、5 章的章号只写一次 | 第 2 章蓝图 | #1298 |
| `import-infer-existing` | 示例作品「灯塔」先删第 4、5 章蓝图，从第 3 章接着导入 3 章：已有的类型、大纲、前提、世界观、情节大纲不变，空的文风与金手指补上；第 3、6 章蓝图不变，第 4、5 章补上、用原稿章名；运行卡片列出建议（`import-infer-existing-suggestions`），采用「类型」后写入反推值；再拍设定页 | 第 4 章蓝图 | #516 |
| `import-infer-dangling` | 同 `import-infer-empty` 导入 3 章，但全局设定回 7 张角色卡，关系引用了两个名单外的人（林探两次、白先生一次）：补卡请求只要林探，周探长→白先生这条关系丢弃，诊断日志有一行写明丢了哪条、这是内部限制、可在「角色名单」里手补（`import-infer-dangling-log`）；导入完成，角色名单提示条是「从导入原稿反推的角色（8 位）」 | 角色名单 | #558 |
| `import-infer-two-cast` | 同 `import-infer-empty` 导入 3 章，但全局设定只回两张角色卡（沈默、顾三）：导入完成，类型是反推值，每章都有蓝图，角色名单提示条是「从导入原稿反推的角色（2 位）」 | 角色名单 | #1006 |
| `import-infer-invalid-continue` | 同 `import-infer-empty` 导入 3 章，全局设定第一次回没有主角的角色卡：失败步骤显示「原稿已保存……」，不含 code、path（`import-infer-invalid-card`）；诊断页有 `code=missing_item path=characterCards.protagonist`（`import-infer-invalid-diagnostics`）；改回合法输出后在「导入作者原稿」对话框点「继续导入」（`import-infer-invalid-resume-dialog`），反推重新请求一次（共 2 次）后导入完成 | 继续导入完成 | #1006 |
| `import-infer-blueprint-invalid` | 同 `import-infer-empty` 导入 7 章，第 1–5 章蓝图正常，第 6–7 章那一批回空的蓝图列表：失败步骤只显示「原稿已保存，还差蓝图……」，不带「蓝图推演失败：」也不露机制句（`import-infer-blueprint-invalid-card`）；此时设定已是反推值、蓝图只有第 1–5 章；诊断页有「蓝图推演没完成」一行（`import-infer-blueprint-invalid-diagnostics`）；重开导入对话框，「上次失败」是同一句（`import-infer-blueprint-invalid-resume-dialog`）；改回合法输出后点「继续导入」，只重新请求第 6–7 章，没有重新反推设定，蓝图补齐 7 章（`import-infer-blueprint-invalid-continued`） | 继续导入完成 | #1025 |
