
## 未保存内容的留存与恢复（#1252）

场景在 `scripts/redesign/autosave-scenarios.mjs`。除重载和放弃并退出外，都真的强杀进程再重开。不读写系统剪贴板。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `autosave-reopen` | 强杀后重开，正文逐字相同（含全角空格和空行），标未保存；保存后留存删除 | 重开后的第 4 章（另存一张） | #1252 |
| `autosave-killed-between-writes` | 两次写入之间被杀，至多少最后一次输入 | 重开后的第 4 章 | #1252 |
| `autosave-composition` | 组词超过 4 秒不被打断，上屏不重复；组词中被杀，重开后是当时的文字 | 重开后的第 4 章 | #1252 |
| `autosave-two-books` | 两部作品各自接回，互不影响 | 另一部作品的设定 | #1252 |
| `autosave-discarded-tab` | 关标签并放弃后强杀，内容不再出现 | 第 4 章 | #1252 |
| `autosave-discarded-exit` | 放弃并退出后文件已删，内容不再出现 | 第 4 章 | #1252 |
| `autosave-reload-then-exit` | 重载后没打开作品就退出，留存还在，下次接回 | 重开后的第 4 章 | #1252 |
| `autosave-changed-elsewhere` | 正文和角色在别处改过：已保存的不动，各给一份只读副本 | 第 4 章；两份副本各另存一张 | #1252 |
| `autosave-every-page` | 角色、蓝图、设定、架构四处都接回并标未保存 | 角色名单 | #1252 |
| `autosave-write-cost` | 约两万字的章节连续输入 30 秒，量主进程单次写入耗时 | 第 4 章 | #1252 |
