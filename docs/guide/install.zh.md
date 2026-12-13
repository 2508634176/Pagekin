[English](install.en.md) | **中文**

[← 回到 README](../../README.md)

# 下载与安装

请只从 [GitHub Releases](https://github.com/EthanYoQ/Pagekin/releases/latest) 下载正式安装包。

系统要求：Windows x64、macOS（Apple 芯片与 Intel 各有安装包），或 Ubuntu 24.04 桌面版 x64（预览）。另需一个模型服务：云端 API Key，或本机的 Ollama 等推理服务。

## 下载哪个文件

在下载页的 Assets 里，按你的电脑选一个文件：

| 你的电脑 | 下载这个文件 |
| --- | --- |
| Windows x64 | `ai-novel-writer-setup-<版本号>.exe` |
| Apple 芯片的 Mac（M1、M2 等） | `ai-novel-writer-mac-arm64-<版本号>-installer.dmg` |
| Intel 处理器的 Mac | `ai-novel-writer-mac-x64-<版本号>-installer.dmg` |
| Ubuntu 24.04 桌面版 x64（预览） | `ai-novel-writer-linux-x64-<版本号>.deb` |

不知道 Mac 是哪一种时，点屏幕左上角的苹果菜单，选「关于本机」。有「芯片」一行的是 Apple 芯片，有「处理器」一行并写着 Intel 的是 Intel 处理器。

其余文件不用下载。`.blockmap` 和 `latest.yml` 给自动更新用，`.sha256` 用来校验安装包，Source code 是源代码。

## Windows x64

1. 运行安装程序。升级时安装程序只更新应用本身，不会删除作品、角色卡或设置。重要作品仍建议先备份。
2. 安装后，应用可以在「设置 → 关于与更新」里检查更新。发现新版本时先提示你，你点「下载更新」后才开始下载，下载完再选择立即重启更新或稍后。
3. 旧版便携 ZIP 不能自动获得更新器，需要手动安装一次正式安装包。

也可通过 Windows 程序包管理器（WinGet）安装。WinGet 从 Pagekin 的 GitHub Releases 下载正式的 Windows x64 安装包。

```powershell
winget install --id EthanYoQ.Pagekin --exact --source winget
```

### Windows 已保护你的电脑

安装程序没有代码签名，所以 Windows 可能弹出「Windows 已保护你的电脑」。先确认安装包来自本项目的官方 GitHub Release，再这样继续：

1. 点「更多信息」。
2. 点「仍要运行」。

### Windows 11 的「智能应用控制」挡住了书童

有些 Windows 11 电脑开着「智能应用控制」。它会直接阻止没有签名的程序，不给「仍要运行」。书童没有代码签名，在这样的电脑上可能装不上或打不开。微软说明，[目前不能单独放行某一个应用](https://support.microsoft.com/zh-cn/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003)。

想知道是不是它，打开「Windows 安全中心 → 应用和浏览器控制」，看「智能应用控制」是不是「开」。它保护的是整台电脑，我们不建议为了装书童关掉它，可以换一台没有开启它的电脑使用。

### 杀毒软件拦截或删掉了文件

书童靠安装目录里的 `resources\security\windows-safe-file-system.exe`（文件助手）读写文件。Microsoft Defender、火绒、360 等杀毒软件可能误删它，或拦着不让它运行。启动时看到「书童少了一个文件」，或用的时候提示「书童的文件助手用不了」，多半就是这个原因。作品还在，手写的设定和正文照常保存。把这个文件恢复，或设为信任，AI 写作、导入文件和导出小说就能用了。

先看文件在不在：右键点桌面上的「书童 Pagekin」图标，选「打开文件所在的位置」，再进 `resources\security` 文件夹。文件还在，可能是杀毒软件不让它运行：在杀毒软件里把它设为信任，再重新打开书童。还不行，就到 [GitHub 提 issue](https://github.com/EthanYoQ/Pagekin/issues)。

文件不在时，先确认安装包来自本项目的官方 GitHub Release，再这样恢复：

1. 在杀毒软件的隔离区里找到 `windows-safe-file-system.exe`，恢复它并设为信任。用 Microsoft Defender 时，打开「Windows 安全中心 → 病毒和威胁防护 → 保护历史记录」，展开这一项，在「操作」里选「还原」。如果它再次被报告，选「在设备上允许」。
2. 重新打开书童。

隔离区里没有这个文件时，重新运行安装程序，装到原来的文件夹。作品和设置会保留。如果文件又被拦，这时隔离区里会有它，回到上面第 1 步恢复。还不行，就到 [GitHub 提 issue](https://github.com/EthanYoQ/Pagekin/issues)。

## macOS（Apple Silicon 与 Intel）

1. 打开 DMG，把「书童」拖进「应用程序」文件夹，再从那里启动。
2. 应用会提示新版本，但不会在 macOS 上自动下载或替换程序。更新时打开官方 Release 页面，手动下载对应架构的安装包。

两个安装包均为 ad-hoc 签名，没有 Developer ID 签名，也没有经过 Apple 公证，所以第一次打开时 macOS 会拦住。先确认安装包来自本项目的官方 GitHub Release，再按你的 macOS 版本操作。版本号在苹果菜单的「关于本机」里看。

### macOS 15 及以后怎么打开

1. 双击「书童」。macOS 提示无法打开时，关掉提示，不要移到废纸篓。
2. 打开「系统设置 → 隐私与安全性」，向下滚动到「安全性」，点「仍要打开」。这个按钮只在你双击后约一小时内出现，没看到就再双击一次。
3. 确认打开，并输入 Mac 的登录密码。

以后直接双击就能打开。

### macOS 14 及更早怎么打开

1. 在「访达」里打开「应用程序」文件夹。不要用启动台，那里没有需要的菜单。
2. 按住 Control 点按「书童」，选「打开」。
3. 在弹出的提示里再点「打开」。

以后直接双击就能打开。

### 提示书童已损坏

macOS 提示「已损坏，无法打开」时，先删掉应用和安装包，从官方 GitHub Release 重新下载安装。还是这样提示，就打开「终端」，运行：

```bash
xattr -dr com.apple.quarantine /Applications/书童.app
```

然后再双击「书童」。这条命令只去掉 macOS 给下载文件加的标记，不改应用本身。去掉以后 macOS 不再拦它，所以只对官方 GitHub Release 的安装包这样做。

## Ubuntu（预览，x64）

Linux 版还在预览，从 1.5.6 起可以在上面的下载页下载。最新版还没有 deb 时，到[全部版本页](https://github.com/EthanYoQ/Pagekin/releases)找最近一个带 deb 的版本。只在 Ubuntu 24.04 桌面版上测过，没有 AppImage。

1. 安装：在下载目录打开终端，运行下面的命令，文件名换成你下载的那个。`./` 不能省，依赖会自动装好。装好后在应用列表里打开「书童 Pagekin」。

   ```bash
   sudo apt install ./ai-novel-writer-linux-x64-1.5.6.deb
   ```

2. 更新：Linux 版没有应用内更新。下载新版 deb，先退出书童，再用同样的命令装新文件，直接覆盖。作品和设置会保留。
3. 卸载：运行 `sudo apt remove ai-novel-writer`。卸载不会删除作品和设置。
4. 注销、重启或关机前先保存（Ctrl+S）。有未保存的修改时，Ubuntu 自带的 GNOME 桌面会在确认框里提醒，其他桌面不会。点了继续，或 60 秒倒计时走完，修改就不会存进作品；重新打开作品时，书童一般会交还没保存的内容，最后几秒打的字可能找不回来。
5. 中文输入：系统自带的 ibus 正常。用 fcitx5 时，组词中直接按标点，正在打的词会丢。可以先按空格上屏再打标点，或者在终端用 `ai-novel-writer --ozone-platform=x11` 启动书童。
6. 密钥保存：模型的 API Key 以明文写在你用户目录下的配置文件里，只有你的系统账户能读。云备份密码用系统钥匙串加密保存；设了自动登录时，系统会先要你解锁钥匙串。不解锁，以前存的密码用不了，要重新填；新填的密码只在本次运行有效。

## 常见问题

### 怎么升级到 1.5.x？

已经装了 1.1.0 或更新版本的用户，会在应用内收到更新提示（macOS 需要手动下载新安装包）。1.1.0 及更早版本的项目，在书房点「导入」，选择「导入旧项目副本」，导入会生成一份新副本，原项目保持不动。有些太旧的项目导入不了，请继续用原来的版本打开。

**升级到 1.5.6 前，先备份重要的作品。** 从 1.2.x 或更新版本升级时，在现在的版本里打开作品，到「设置」的「项目备份」点「导出本地存档」。1.5.6 打开作品时会升级作品数据，之后 1.5.5 及更早版本打不开它，也恢复不了 1.5.6 导出的存档。如果你在几台电脑上写同一部作品，把每台都升级到 1.5.6。

1.5.0 和 1.5.3 也升级过作品数据。用 1.5.0 打开过的作品，1.4.x 及更早版本打不开，也恢复不了 1.5.0 导出的存档。用 1.5.3 打开过的作品，1.5.0 及更早版本打不开，也恢复不了 1.5.3 导出的存档。

### Windows 或 macOS 提示安装包不安全怎么办？

Windows 安装包未签名，Mac 安装包只有 ad-hoc 签名、没有经过 Apple 公证，所以系统会提示。确认安装包来自本项目的官方 GitHub Release 后，按上面的 [Windows](#windows-已保护你的电脑)、[macOS 15 及以后](#macos-15-及以后怎么打开)或 [macOS 14 及更早](#macos-14-及更早怎么打开)的步骤打开。

书童对你有用的话，去[仓库首页](https://github.com/EthanYoQ/Pagekin)点右上角的 ⭐ Star。
