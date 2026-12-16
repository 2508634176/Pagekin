## thinktail-scenarios.mjs 的场景（模型在一次回复里自己重写，#1327）

场景在 `scripts/redesign/thinktail-scenarios.mjs`，用夹具模型重放一条真实回复（`src/shared/__tests__/fixtures/draft-final-start.json` 的 old#42：先写一遍，接着自己盘算，再出现单独的 `</think>`，后面是定稿）。样例作品沿用 kbuse 的 `seed`，每章目标改成 2000 字，初稿不足下限，触发一次续写。回复按 7 个字一块发，在标记前和定稿写到一半时各停一次，好截图。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `thinktail-rewrite` | 标记前显示第一遍，没有说明；标记后换成定稿，出现「AI 重写过这一段，已用重写后的文字」；显示从不为空、只缩短一次；存下的草稿等于初稿加定稿，没有压缩请求；中英日三语点开都是被换掉的全文，能选中；1280、1024 宽不横向溢出 | 依次是 `-first-pass`、`-switched`、`-done`、`-open-<语言>`、`-open-<宽度>`，最后停在运行侧页 | #1327 |
| `thinktail-refine` | 直接修稿，重放 `revision-final-start.json` 的 rd-long#5：标记前没有说明；标记后显示换成重写后的文字；待合并的修稿等于标记后的文字，只发一次请求；中英日三语点开都是被换掉的全文；在对照页「全部用修稿」「完成合并」后，草稿就是重写后的文字 | 依次是 `-first-pass`、`-switched`、`-done`、`-merged`、`-open-<语言>` | #1327 |
| `thinktail-cut` | 定稿写过 300 字后断开：失败的步骤还留着「已用重写后的文字」那一行；恢复卡里这一段是原文全文，先写的一遍、盘算和半截定稿都在；重新载入后仍在（`thinktail-cut-card`、`thinktail-cut-reloaded`） | 运行侧页 | #1327 |
| `thinktail-kept` | 写完后历史页里那一行还在（`thinktail-history`）；重新载入后那一行随上一次运行一起没了，草稿不变；导出备份再恢复，草稿和定稿起点都在 | 运行侧页 | #1327 |
| `real-thinktail` | 真实模型（`--real-model`，环境变量 `EDITOR_CONTEXT_BOOK` 指向夹具书）：接着第 12 章写第 13 到 15 章，目标 2000 字，写一章定稿一章；合稿不报错，草稿里没有盘算；结果 JSON 列出每次回复的长度和定稿起点 | 每章写完停一次（`real-thinktail-<章号>`） | #1327 |
