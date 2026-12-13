---
version: alpha
name: 书童 Pagekin
description: 用 AI 写长篇小说的桌面应用。界面像一本排版讲究的书：纸、墨，加一种黛蓝。
# 下面两个标记之间由 scripts/brand/paper-ink-tokens.mjs 从 tokens.css 生成，不要手改
# paper-ink-tokens:start
colors:
  light:
    primary: '{colors.light.accent}'
    frame: '#EEEDE8'
    sunken: 'rgba(23, 23, 26, .05)'
    surface: '#F7F6F2'
    surface-2: '#F1F0EC'
    paper: '#FFFEFB'
    layer: '#FFFEFB'
    scrim: 'rgba(23, 23, 26, .35)'
    ink: '#17171A'
    ink-2: '#55555E'
    ink-3: '#696972'
    ink-4: '#A1A1A8'
    rule: 'rgba(23, 23, 26, .07)'
    rule-strong: 'rgba(23, 23, 26, .14)'
    track: 'rgba(23, 23, 26, .1)'
    edge: 'color-mix(in srgb, #17171A 49%, transparent)'
    edge-strong: 'color-mix(in srgb, #17171A 66%, transparent)'
    wash: 'color-mix(in srgb, #17171A 6%, transparent)'
    wash-strong: 'color-mix(in srgb, #17171A 11%, transparent)'
    paper-press: '#F1F0EC'
    accent: '#2C4A8C'
    accent-hover: '#1F3870'
    accent-press: 'color-mix(in srgb, #1F3870 82%, #17171A)'
    accent-ink: '#FFFFFF'
    accent-soft: 'rgba(44, 74, 140, .09)'
    accent-line: 'rgba(44, 74, 140, .35)'
    ok: '#2F6B4F'
    ok-soft: 'rgba(47, 107, 79, .1)'
    warn: '#B54708'
    warn-soft: 'rgba(181, 71, 8, .1)'
    danger: '#B42318'
    danger-hover: 'color-mix(in srgb, #B42318 86%, #17171A)'
    danger-press: 'color-mix(in srgb, #B42318 74%, #17171A)'
    danger-ink: '#FFFFFF'
    danger-soft: 'rgba(180, 35, 24, .08)'
    danger-line: 'rgba(180, 35, 24, .5)'
  dark:
    primary: '{colors.dark.accent}'
    frame: '#111113'
    sunken: 'rgba(0, 0, 0, .25)'
    surface: '#18181C'
    surface-2: '#222228'
    paper: '#1D1D22'
    layer: '#1D1D22'
    scrim: 'rgba(0, 0, 0, .55)'
    ink: '#E6E4DF'
    ink-2: '#A3A2AB'
    ink-3: '#8B8A93'
    ink-4: '#5E5D66'
    rule: 'rgba(255, 255, 255, .08)'
    rule-strong: 'rgba(255, 255, 255, .16)'
    track: 'rgba(255, 255, 255, .1)'
    edge: 'color-mix(in srgb, #E6E4DF 40%, transparent)'
    edge-strong: 'color-mix(in srgb, #E6E4DF 56%, transparent)'
    wash: 'color-mix(in srgb, #E6E4DF 7%, transparent)'
    wash-strong: 'color-mix(in srgb, #E6E4DF 12%, transparent)'
    paper-press: 'color-mix(in srgb, #1D1D22 55%, #111113)'
    accent: '#A9BEF0'
    accent-hover: '#C2D1F5'
    accent-press: 'color-mix(in srgb, #A9BEF0 84%, #111113)'
    accent-ink: '#111113'
    accent-soft: 'rgba(169, 190, 240, .14)'
    accent-line: 'rgba(169, 190, 240, .45)'
    ok: '#8CC3A2'
    ok-soft: 'rgba(140, 195, 162, .14)'
    warn: '#E7A869'
    warn-soft: 'rgba(231, 168, 105, .14)'
    danger: '#F08A7E'
    danger-hover: 'color-mix(in srgb, #F08A7E 86%, #E6E4DF)'
    danger-press: 'color-mix(in srgb, #F08A7E 80%, #111113)'
    danger-ink: '#111113'
    danger-soft: 'rgba(240, 138, 126, .14)'
    danger-line: 'rgba(240, 138, 126, .55)'
typography:
  headline-lg:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '36px'
  headline-md:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '30px'
  headline-sm:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '24px'
  dialog-title:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '20px'
  popover-title:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '16px'
  notice-title:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '14px'
  prose:
    fontFamily: '"Noto Serif SC", "Songti SC", "SimSun", serif'
    fontSize: '18px'
    lineHeight: '2.05'
  ui:
    fontFamily: '"Noto Sans SC", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif'
    fontSize: '13px'
  ui-sm:
    fontFamily: '"Noto Sans SC", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif'
    fontSize: '12px'
  ui-xs:
    fontFamily: '"Noto Sans SC", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif'
    fontSize: '11px'
  stat:
    fontFamily: '"Instrument Serif", Georgia, serif'
    fontSize: '30px'
  mono:
    fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace'
    fontSize: '12px'
rounded:
  radius-sm: '4px'
  radius: '6px'
  radius-control: '9px'
  radius-lg: '10px'
  radius-panel: '14px'
  radius-pill: '999px'
spacing:
  prose-measure: '34em'
  s-1: '4px'
  s-2: '8px'
  s-3: '12px'
  s-4: '16px'
  s-5: '20px'
  s-6: '24px'
  s-8: '32px'
  s-10: '40px'
  s-12: '48px'
  s-16: '64px'
  sheet-w: '380px'
  sheet-w-wide: '620px'
  content-min-w: '600px'
motion:
  state-change:
    duration: '140ms'
    timingFunction: 'cubic-bezier(.2, .8, .2, 1)'
  surface-enter:
    duration: '220ms'
    timingFunction: 'cubic-bezier(.2, .8, .2, 1)'
  surface-exit:
    duration: '140ms'
    timingFunction: 'cubic-bezier(.2, .8, .2, 1)'
# paper-ink-tokens:end
---

# 书童的设计规则

做界面、组件、样式、文案、动效、设计稿或截图之前，先读本页，并照着做。设计与本页不符时改设计。确实要改规则，就在同一个 PR 里先改本页，再改样式和组件。

本页按 Google 的 [DESIGN.md 规范](docs/design/design-md/README.md)写成，只写软件现在的样子。相关文件这样分工：

| 文件 | 管什么 |
| --- | --- |
| `@src/styles/paper-ink/tokens.css` | 数值的唯一来源。要改颜色、字号、间距，改这里 |
| 本页 | 设计规则：风格、数值怎么用、动效、文案、组件、禁忌 |
| `@docs/brand/README.md` | 名称、Logo、图标文件、完整的令牌表 |
| `@docs/design/2026-10-11-frontend-redesign/design-system.md` | 各组件的细则和验收条目 |

页首的颜色、圆角和间距，键名就是去掉 `--` 的令牌名，例如 `{colors.light.accent}` 就是浅色的 `--accent`。`typography` 和 `motion` 的键名是用途，由几个令牌合成，例如 `headline-lg` 是 `--font-display` 加 `--fs-36`，代码里没有同名令牌。`primary` 是 `--accent` 的别名，规范要求有这个名字，代码里也没有。改了 `tokens.css` 后，运行 `node scripts/brand/paper-ink-tokens.mjs --write` 重新生成。

## Overview

书童是写小说的工具。它应该像一本排版讲究的书，不像控制台。很多作者是第一次配置 AI 模型，所以界面要安静、好认，卡住时说清去哪里处理。

- **正文是主角。** 正文印在纸面上，用衬线字体，每行约 34 字，两端留白。其余界面都退后。
- **墨与纸，加一种颜色。** 界面几乎只有墨色与纸色。黛蓝是唯一的强调色。
- **顺序看得见。** 主导航是设定、架构、蓝图、正文四个阶段，自上而下就是创作顺序，每一步都标出完成、进行中或未开始。
- **下一步只有一个。** 每个交互层最多一个主按钮，它是流程上的下一步。
- **按需出现。** 运行、审稿、版本对比和资料速查用侧页或浮层打开，用完就收起。

## Colors

浅色与深色是同一套令牌名，深色只改值。下文只写令牌名，两套主题都按各自的值取。

- **纸。** 由远到近是外框 `--frame`、面板 `--surface`、纸面 `--paper`。外框铺满窗口，面板浮在外框上，正文和浮层用纸面。`--surface-2` 是悬停与选中的底，`--sunken` 是输入框这类凹槽的底。
- **墨。** `--ink` 写正文与标题，`--ink-2` 写次要文字，`--ink-3` 写说明、时间和字段注释。`--ink-4` 对比度不够，只用于占位图标、分隔与装饰，不用来写字。输入框的占位提示用 `--ink-3`；设定、蓝图和命令面板的占位提示现在还用 `--ink-4`，低于下面的对比度要求，新界面不要照抄。
- **黛蓝 `--accent`。** 只标记三件事：主操作、当前位置或选中项、键盘焦点。`--accent-soft` 是选中项的淡底，落在它上面的说明文字改用 `--ink-2`。
- **语义色。** `--ok` 完成，`--warn` 提醒，`--danger` 危险或失败。三者与黛蓝色相不同，同时配不同形状的图标，不单靠颜色区分。
- **线。** `--rule` 是分隔线，`--rule-strong` 是卡片和选项的边框，`--edge` 是按钮与输入框的边线。

普通字号的文字与背景对比度不低于 4.5:1。24px 以上的大字、表达含义的图标和控件边线不低于 3:1。占位图标、分隔线这类装饰不受此限。两套主题都要核对。

按钮的受光色 `--accent-top`、`--accent-hover-top`、`--paper-top`、`--paper-foot` 从上面的颜色派生，只给按钮用。其中用到 oklab 混色，`designmd` 0.5.0 会判为错误，所以页首没有列。取值见 `@src/styles/paper-ink/tokens.css`。

## Typography

标题和正文用衬线，像书；控件用无衬线，像工具；章节号和统计数字用斜体旧式数字。

- **标题。** Noto Serif SC，字重 600。页面标题用 `{typography.headline-lg}` 或 `{typography.headline-md}`，页内大标题用 `{typography.headline-sm}`。蓝图、设置和书架的页面标题现在不在字号阶梯上，新界面不要照抄。
- **正文。** `{typography.prose}`，首行缩进两字，每行不宽于 `{spacing.prose-measure}`。缩进由样式完成，不改作者的正文。
- **界面。** Noto Sans SC，以 `{typography.ui}` 为基准。说明文字用 `{typography.ui-sm}`，最小到 `{typography.ui-xs}`。
- **数字。** Instrument Serif 斜体，用于章节号与统计数字，见 `{typography.stat}`。
- **诊断。** `{typography.mono}` 只用于日志和诊断。JetBrains Mono 没有随安装包内置，电脑上没装时用系统等宽字体。

新界面的字号从 9 级阶梯 `--fs-11` 到 `--fs-36` 里取。单章视图的章节号和章名更大，是登记过的例外，见 `@docs/design/2026-10-11-frontend-redesign/design-system.md`。

英文界面换用带拉丁标点的字体序列，取值在 `@docs/brand/README.md` 的「英文界面」表。除 JetBrains Mono 外，字体都随安装包分发，不联网加载。

## Layout

窗口左侧是流程脊，直接放在外框上。右侧内容区是一块圆角悬浮面板。两者靠底色和投影分开，不画分隔线。

- 间距只取 4px 的倍数，即 `--s-1` 到 `--s-16`。并排的按钮隔 `{spacing.s-2}`，侧页里的各块隔 `{spacing.s-3}`，对话框里的各块隔 `{spacing.s-4}`。
- 侧页从右侧滑入，默认宽 `{spacing.sheet-w}`。
- 运行侧页的诊断页会加宽：先给内容区留够 `{spacing.content-min-w}`，余下的宽度才给侧页，最宽 `{spacing.sheet-w-wide}`。放不下默认宽的侧页和 `{spacing.content-min-w}` 的内容时，运行侧页盖在内容上，不再挤窄内容。
- 单章的批注栏同宽，但不超过单章宽度的四成。
- 窄宽度用容器查询处理，按页面自己的宽度换版式，不按窗口宽度。侧页打开会让页面变窄，窗口宽度看不出来。
- 多个页面同时打开时才出现标签条。

## Elevation & Depth

深度来自纸的叠放。越靠上的纸越亮，投影越大。

| 层 | 底色 | 投影 |
| --- | --- | --- |
| 外框 | `--frame` | 无 |
| 内容区、审稿侧页 | `--surface` | `--shadow-panel` |
| 运行侧页 | `--surface` 与 `--paper` 的混色 | 无；盖在内容上时用 `--shadow-pop` |
| 菜单、弹层、通知 | `--layer` | `--shadow-pop` |
| 对话框 | `--layer` | `--shadow-dialog`，背后垫 `--scrim` |

- 能按的从纸面凸起，能写的凹进纸面。主按钮与次按钮有顶沿受光和贴地投影，按下时投影收成内凹。输入框是凹槽，四边同一条线。
- 叠放顺序由 `--z-*` 令牌决定：侧页、弹层、遮罩、对话框、命令式弹窗、提示栈。
- 键盘焦点统一用 `--focus-ring`，输入框改用黛蓝边线加淡蓝外圈。

## Shapes

- 按钮与输入框用 `{rounded.radius-control}`，小按钮用 `{rounded.radius}`，大按钮用 `{rounded.radius-lg}`。
- 面板、审稿侧页、弹层和对话框用 `{rounded.radius-panel}`。卡片和通知用 `{rounded.radius-lg}`。
- 运行侧页嵌在内容区里，没有圆角，左边用一条 `--rule` 与内容分开。
- 危险按钮用 `{rounded.radius-sm}`，近似方角。外形与主按钮不同，去掉颜色也认得出。
- 流程脊的阶段标记是圆形：完成是实心勾选圆，进行中是按比例填充的进度环，未开始是虚线圆。
- 图标用 lucide 的线描图标，颜色跟随文字。按钮、通知和对话框标记的线宽是 1.75，其余多用 lucide 的默认线宽。

## Motion & Micro-interaction

只在状态变化时动，动完就停。

- 悬停、按下、展开用 `{motion.state-change}`。按钮按下时下沉 1px，图标按钮略微缩小。
- 侧页滑入、对话框与通知出现用 `{motion.surface-enter}`，通知和命令式弹窗收起用 `{motion.surface-exit}`。弹层离按钮很近，出现时也用 `{motion.state-change}`。菜单直接出现，不做进场。
- 纸墨组件的状态变化和进出场都用同一条曲线 `--ease`，起步快，收尾慢。加载图标匀速旋转。
- 循环动画只用来表示「还在进行」，例如加载图标和忙碌按钮底沿的墨线。设置里点星提示的星会一直慢转，是现有的唯一例外，新界面不要照做。
- 系统开启「减少动态效果」时，去掉动画、过渡和按下的位移，只留颜色变化。

## Voice & Content Strategy

文字一多，作者就不看了。能让界面自己说明的，就不写字。

- **语气。** 平实、具体、不责怪。不写原理，不写「赋能」「一键」这类宣传话。
- **提示与报错。** 一条只说一件事加一个动作：什么不对，怎么办。目标 20 字以内，中文不超过 30 字，英文和日文是一到两个短句。会丢数据、重复收费或无法恢复的后果不能省，用最短的说法写。
  - 中文报错的上限由 `node scripts/check-i18n-coverage.mjs` 检查，标点也计字，`{变量}` 按 1 字计，超长就失败。
  - 好：「API Key 不可用，请检查或换一个。」
  - 不好：「服务商拒绝了这个 API Key。请确认 Key 复制完整、没有多余空格，并且是这个服务商的 Key。」
- **要去设置处理的。** 写明入口，例如「请到「设置 → AI 模型」添加」。能放按钮就放「去设置」。
- **技术细节。** 状态码、服务商原文和路径放进折叠区，不塞进主句。
- **用词。** 同一个对象全应用只有一个名字，例如备份只叫「项目备份」。阶段叫设定、架构、蓝图、正文。名词以 `@docs/product-domain.md` 为准。
- **不写实现术语。** 创作界面不出现向量、Embedding、query、MCP。token 只在模型设置的「最大输出 Tokens」和相关提示里出现。
- **按钮。** 用动词说清结果，例如「保存此章」「AI 审稿」。会再弹出对话框的按钮以「…」结尾。进行中改成「保存中…」。
- **空状态。** 一句标题、一句说明、一个动作。
- **数字与时间。** 按界面语言的习惯显示，用 `toLocaleString`，不自己拼格式。
- **三种语言。** 文案走 `text(zh, en, ja)` 或消息表，中、英、日一起写。英文用句首大写。

## Components

每种组件只用一个实现。下面的值按浅色写，深色把 `light` 换成 `dark`。高度、边线和投影写在 `@src/styles/paper-ink/primitives.css`，这里只列颜色、圆角、内边距和字体。

`padding` 只能写一个值，读的时候按下面理解。例外以 `primitives.css` 为准。

- 按钮写的是中号的左右内边距，上下是 0，高度由控件高度定。小按钮用 `{spacing.s-3}`，大按钮用 `{spacing.s-5}`。文字按钮不分大小都是 `{spacing.s-3}`，图标按钮没有内边距。
- 输入框只有左右内边距，上下是 0。
- 对话框写的是左右内边距，上下各段不同。标题带警示图标时，正文左边加宽，与标题文字对齐。
- 侧页写的是正文四边。分段式侧页（运行侧页）的正文上边是 0。
- 通知的右边是 `{spacing.s-2}`，其余三边是所列的值。选项卡片四边相同。

```yaml
components:
  app:
    backgroundColor: '{colors.light.frame}'
    textColor: '{colors.light.ink}'
    typography: '{typography.ui}'
  manuscript:
    backgroundColor: '{colors.light.paper}'
    textColor: '{colors.light.ink}'
    typography: '{typography.prose}'
  caption:
    backgroundColor: '{colors.light.surface}'
    textColor: '{colors.light.ink-3}'
    typography: '{typography.ui-sm}'
  button-primary:
    backgroundColor: '{colors.light.accent}'
    textColor: '{colors.light.accent-ink}'
    rounded: '{rounded.radius-control}'
    padding: '{spacing.s-4}'
    typography: '{typography.ui}'
  button-primary-hover:
    backgroundColor: '{colors.light.accent-hover}'
    textColor: '{colors.light.accent-ink}'
  button-primary-active:
    backgroundColor: '{colors.light.accent-press}'
    textColor: '{colors.light.accent-ink}'
  button-secondary:
    backgroundColor: '{colors.light.paper}'
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-control}'
    padding: '{spacing.s-4}'
    typography: '{typography.ui}'
  button-secondary-active:
    backgroundColor: '{colors.light.paper-press}'
    textColor: '{colors.light.ink}'
  button-text:
    textColor: '{colors.light.ink-2}'
    rounded: '{rounded.radius-control}'
    padding: '{spacing.s-3}'
  button-text-hover:
    backgroundColor: '{colors.light.wash}'
    textColor: '{colors.light.ink}'
  button-text-active:
    backgroundColor: '{colors.light.wash-strong}'
    textColor: '{colors.light.ink}'
  button-danger:
    textColor: '{colors.light.danger}'
    rounded: '{rounded.radius-sm}'
    padding: '{spacing.s-4}'
  button-danger-hover:
    backgroundColor: '{colors.light.danger-soft}'
    textColor: '{colors.light.danger}'
  button-danger-solid:
    backgroundColor: '{colors.light.danger}'
    textColor: '{colors.light.danger-ink}'
    rounded: '{rounded.radius-sm}'
    padding: '{spacing.s-4}'
  button-danger-solid-hover:
    backgroundColor: '{colors.light.danger-hover}'
    textColor: '{colors.light.danger-ink}'
  button-danger-solid-active:
    backgroundColor: '{colors.light.danger-press}'
    textColor: '{colors.light.danger-ink}'
  button-disabled:
    backgroundColor: '{colors.light.wash}'
    textColor: '{colors.light.ink-3}'
  input:
    backgroundColor: '{colors.light.sunken}'
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-control}'
    padding: '{spacing.s-3}'
    typography: '{typography.ui}'
  panel:
    backgroundColor: '{colors.light.surface}'
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-panel}'
  sheet:
    textColor: '{colors.light.ink}'
    padding: '{spacing.s-4}'
    width: '{spacing.sheet-w}'
  dialog:
    backgroundColor: '{colors.light.layer}'
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-panel}'
    padding: '{spacing.s-6}'
  dialog-scrim:
    backgroundColor: '{colors.light.scrim}'
  toast:
    backgroundColor: '{colors.light.layer}'
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-lg}'
    padding: '{spacing.s-3}'
  notice-icon-ok:
    textColor: '{colors.light.ok}'
  notice-icon-warn:
    textColor: '{colors.light.warn}'
  notice-icon-danger:
    textColor: '{colors.light.danger}'
  option-card:
    textColor: '{colors.light.ink}'
    rounded: '{rounded.radius-lg}'
    padding: '{spacing.s-3}'
  option-card-selected:
    backgroundColor: '{colors.light.accent-soft}'
    textColor: '{colors.light.ink}'
  option-card-selected-warn:
    backgroundColor: '{colors.light.warn-soft}'
    textColor: '{colors.light.ink}'
  row-hover:
    backgroundColor: '{colors.light.surface-2}'
    textColor: '{colors.light.ink}'
  divider:
    backgroundColor: '{colors.light.rule}'
  progress-track:
    backgroundColor: '{colors.light.track}'
  switch-off:
    backgroundColor: '{colors.light.rule-strong}'
  empty-state-icon:
    textColor: '{colors.light.ink-4}'
  diff-added:
    backgroundColor: '{colors.light.ok-soft}'
    textColor: '{colors.light.ok}'
```

**按钮**，`@src/components/ui/Button.tsx`。六种外观：主按钮、次按钮、文字按钮、图标按钮、危险描边、危险实心。三种大小，默认中号。

- 危险实心用在确认这一步：危险确认对话框，以及备份页的「确认清除本机凭据」。备份页的「取消当前云操作」没有确认步骤，也直接用它。别处用危险描边，包括就地确认 `@src/components/ui/InlineConfirm.tsx`。
- 禁用时撤掉受光和投影，只剩一块淡墨底，不用透明度。文字按钮和图标按钮禁用时没有底色。
- 加载时禁用并加 `aria-busy`，外观不变，底沿画一道墨线。
- 图标按钮必须写 `aria-label`。

**输入框**，`.pi-input`。灰色凹槽，聚焦时边线变黛蓝。标签写在框上方，用 `.pi-field`。`@src/components/ui/Input.tsx` 是沿用的旧组件，设置和导入还在用，新界面不要用。

**面板与侧页**，`@src/components/ui/Sheet.tsx`。标题衬线。运行侧页和审稿侧页的底色、圆角、投影不同，见 Elevation & Depth 与 Shapes。

**对话框**，`@src/components/ui/Dialog.tsx` 与 `@src/components/ui/DangerConfirm.tsx`。标题衬线、墨色。底栏放动作，确认在最右。`DangerConfirm` 写清后果，并单独用一句朱色衬线字说明能否恢复。删除整部作品还要输入作品名。代码里用 `confirm({ danger: true })` 弹出的确认没有单独那一句，焦点先落在取消上。

**通知与提示条**。`@src/components/ui/Toast.tsx` 在右下角弹出，到时自动消失，鼠标停在上面时暂停计时。出错和带动作的通知不会被后来的挤掉。`@src/components/ui/Notice.tsx` 写在页面里，没有底色和边框，只有一枚图标、一句衬线标题和可选的动作。圆 i 是信息，圆勾是完成，三角是提醒，八角是危险或失败。

**单选项**。选项少、说明短时用分段切换 `@src/components/ui/SegmentedControl.tsx`。每项要带说明时用选项卡片：选中时黛蓝描边，会跳过作者确认的那一项用提醒色。现有两处写法，见 `@src/components/stage/blueprint/BatchWriteDialog.tsx` 和 `@src/components/stage/settings/AppearanceSection.tsx`。

**勾选与开关**，`@src/components/ui/Check.tsx`。开启用黛蓝，禁用时撤掉颜色。

## Do's and Don'ts

- **要** 只引用纸墨令牌。`tokens.css` 是唯一能写颜色值的文件，`pnpm lint` 会拦下组件里的颜色字面量。
- **要** 让危险操作与主操作外形不同，并在确认里写明后果和能否恢复。
- **要** 让键盘能到达每个控件，焦点环看得见。
- **要** 在浅色、深色和窄宽度下各看一遍再交。
- **要** 先找现成组件，没有再加。
- **不要** 用第二种强调色，也不要拿黛蓝做装饰或标危险。
- **不要** 用 emoji 或文字符号当图标，也不要手画 SVG。图标只用 lucide。
- **不要** 加彩色渐变、光泽、毛玻璃、水印数字、彩带或分区色条。按钮的轻微受光只给主按钮和次按钮，沉浸写作纸面顶端的淡黛蓝是登记过的例外。
- **不要** 在一个交互层里放两个主按钮。
- **不要** 把语义色用在整段正文上。允许的几处见 `@docs/design/2026-10-11-frontend-redesign/design-system.md`。
- **不要** 用透明度表示禁用，也不要再加装饰性的循环动画。
- **不要** 用元素位置、工具类名或界面文字当样式选择器。
