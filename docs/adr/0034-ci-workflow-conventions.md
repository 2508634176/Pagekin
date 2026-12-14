# CI 工作流的约定

2026-11-26，注释清理（#852）第 1 个 PR（.github）。

## 背景

`.github/workflows/pr-ci.yml`、`macos-daily-tests.yml`、`dsh-plugin-ci.yml` 里原有一批解释「这个步骤为什么这样写」的注释。本 ADR 把它们迁到一处，工作流里不再留注释。发布资格与晋升工作流另见 ADR-0033。

## 决定

### 一、PR CI

1. 分支保护要求每个 PR 都有桌面检查，所以纯文档改动不跳过整个工作流，只跳过其中的 Windows 分片和 `linux-tests`。
2. 变更分类器在 PR 合并提交上取 base 分支的副本：`HEAD` 是 PR 合并提交，其第一个父提交是 base 分支顶端；改动分类器本身的 PR 不能被它自己的副本裁决。
3. 权限最小化：不可信的 PR 代码在没有仓库写权限、没有模型凭据的情况下测试。
4. 工具链（pnpm 等）与既有 Windows 发布工作流保持一致，避免两处漂移。
5. 下载 Electron 二进制的步骤跳过安装脚本：GitHub 的发布文件下载偶发 5xx，这样重试只包这一次下载，lockfile 错误不被重试。
6. 编译步骤只编译，不为 Electron 重新构建、不打安装包、不发布。
7. 每日门禁刻意不上传产物、不做依赖缓存，使它与保留的、经发布资格的 Windows/macOS 包分开。
8. `master-guards`：两个各自绿的 PR 合并后可能让守卫测试变红，PR 检查看不到，所以只在合并后报警，不拦 PR。
9. `linux-tests`（2026-12-13，#1222）：Linux 的文件层只在 Linux 上执行，Windows 分片会跳过它的用例，所以另开一个 Ubuntu 作业，跑 `electron/security`、`electron/controllers` 和提示词规整的测试。这个作业读测试报告，Linux 专项用例有一条没通过或被跳过就失败。它并进 `Desktop PR CI (Windows)` 一起拦 PR；分支保护按名字认这项检查，所以名字不改。Linux 不跑全量测试，也不打包。

### 二、macOS 每日测试

1. PR CI 的全量测试只跑 Windows；这里每天在 master 上跑一次 macOS，让 macOS 特有的失败不必等到发版前的打包资格构建才暴露。
2. 定时取 UTC 18:17（北京时间 02:17），维护者早上能看到结果；避开整点，因为整点的定时任务扎堆会排队延迟。`schedule` 只在默认分支触发。
3. 运行在 `macos-15`（arm64），与 `macos-arm64-cloud-build.yml` 同一镜像，这里复现的失败与发版打包的环境一致。
4. 超时 45 分钟：该 runner 上全量 vitest 约 446 秒（实测一次），再加安装与 helper 编译，45 分钟留足余量。
5. 下载 Electron 二进制重试只包这一次下载，免得每天出假红。
6. `/var` 是 `/private/var` 的别名，安全文件层按真实路径比对，所以测试临时目录要先解析为真实路径。
7. `report` 对每个测试作业各判一次。测试未通过时，仅当本次尝试的 jobs API 显示该作业的 `runner_id` 为 0（未分到 arm64 runner），`report` 才只发警告。其余未通过的情况一律将工作流标为失败。job 级 `continue-on-error` 可能掩盖失败，因此 `report` 用 `passed` 输出判断测试是否通过，不读取 `needs.*.result`。GitHub 是否对从未分到 runner 的 job 套用 job 级 `continue-on-error` 未实测：首次出现 runner_id 为 0 的日测时核对该 run 的结论，仍是失败就说明这条前提不成立，要改做法（Refs #843）。
8. 浏览器测试是独立作业 `macOS browser tests`，命令和 30 分钟时限与 `macos-arm64-cloud-build.yml` 一致，让 macOS 特有的浏览器测试失败在发版前暴露（#1231）。发版前置检查只看 `macOS node tests`，所以两者不合并，该作业名也不改。

### 三、dsh 插件 CI

测试步骤不重新构建：前一步已经构建并验证了同一份字节。

### 四、Linux deb 构建（2026-12-13，#1241、#1246）

1. `linux-x64-cloud-build.yml` 只能手动触发，只有读权限，产物只留在 Actions 里。它不属于 `.release/` 的三平台发版流程，不写资格凭据。要把 deb 放到发布页，用 `append-linux-release.yml`（ADR-0016），它只认这个工作流成功跑出的产物。
2. 只打 deb，不打 AppImage。Ubuntu 24.04 默认没有 `libfuse2t64`，双击 AppImage 没有反应；补装后，启动脚本因为系统限制非特权用户命名空间，会自动加 `--no-sandbox`。deb 的安装脚本会装上 AppArmor 配置，沙箱能正常启用。
3. 冒烟先核对 runner 的 `apparmor_restrict_unprivileged_userns` 是 1，不是就失败，不去改它。这一项关着时，不装 AppArmor 配置沙箱也能启动，验不出问题。
4. 沙箱用「不带任何参数启动安装后的程序」来验，渲染进程的 Seccomp 必须是 2，主进程必须套上包里的 AppArmor 配置。Playwright 在 Linux 上启动 Electron 时默认加 `--no-sandbox`，所以走流程的那次启动要写 `chromiumSandbox: true`。
5. 冒烟用默认的用户目录，不用隔离目录，否则「卸载后数据还在」永远成立。因此脚本只在 GitHub Actions 的一次性机器上运行，在别处直接拒绝；机器上已有书童数据时也拒绝。
6. 先冒烟再上传 deb：能下载到的 deb 都验过。产物名带 `run_attempt`，重跑失败的作业时不会和上一次重名。
7. 打包用 `pnpm exec electron-builder`。直接调 `node_modules/.bin/electron-builder` 会漏掉 LanceDB 的 Linux 组件，包能打出来，但知识库不能用。
8. 冒烟装的是正式安装包，默认会连正式统计地址，所以每次启动都设 `AI_NOVEL_USAGE_STATS_TEST_ENDPOINT`：留空就是停用，写作那次指向本机假服务，顺便验证「作者同意前不发，同意后系统一项报 `linux`」。
9. 关闭应用最多等 30 秒，超时就强行结束并判失败。生成超时的时候，关闭会被「还在生成」的确认拦住，不设上限会一直等到作业超时，写不出 `smoke.json`。

## 测试与实现注记

以下是注释清理（M30）时从脚本、测试与工作流里迁入的注释，按文件归并。

### __tests__/macos-cloud-build-workflow.test.ts

- Windows os.tmpdir uses TEMP/TMP; macOS consumes the exported TMPDIR directly.

### workflows/pr-ci.yml

- Default PR checkout tests the proposed merge, not an unrelated branch.
- Compile only: do not rebuild for Electron, package installers, or publish.
