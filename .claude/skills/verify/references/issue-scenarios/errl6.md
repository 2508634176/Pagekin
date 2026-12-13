## 打开作品失败时说真正的原因（#702，err-l6）

场景在 `scripts/redesign/errl6-scenarios.mjs`。先建《灯塔》，退出应用，冷启动前把作品弄坏或占住，再从书房点「打开《灯塔》」。`-en` 的场景点打开前切到英文界面。修复前三类都弹「打开项目失败」，正文是「发生错误：」加原文：坏库是 `SqliteError: database disk image is malformed`，占用是带作品路径的 `EBUSY: resource busy or locked`，没有权限是带作品路径的 `EPERM: operation not permitted`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `errl6-damaged` | `project.db` 尾部截掉一半（worker 报 `SQLITE_CORRUPT`）：弹「打开作品失败」，正文是「作品文件坏了。有存档可到「设置 → 项目备份」恢复。」，不露码和英文。点「确定」后从书房进设置的「项目备份」，「从本地存档恢复副本」能点。另存 `errl6-damaged-dialog` 截弹窗 | 设置「项目备份」 | #702 |
| `errl6-damaged-en` | 同上，英文界面：标题 Couldn’t open the book，正文指向 Settings > Project backup | 书房上的失败提示（英文） | #702 |
| `errl6-locked`、`errl6-locked-en` | 只在 Windows 上跑。PowerShell 以不共享方式打开 `project.db`（worker 读快照报 `EBUSY`）：正文说作品文件正被别的程序占用，下一步是过几秒再打开《灯塔》（英文 Open “灯塔”） | 书房上的失败提示 | #702 |
| `errl6-denied`、`errl6-denied-en` | 只在 Windows 上跑。`icacls` 拒绝当前用户读写 `project.db`（worker 报 `EPERM`），收尾还原：正文说没有权限读作品文件，检查文件夹权限 | 书房上的失败提示 | #702 |
