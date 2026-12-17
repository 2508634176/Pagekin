# 实现说明

代码里不写说明性注释。读代码看不出来的原因记在这里：为什么这么写，改了会出什么事。
不可逆的设计决定在 [`docs/adr/`](../adr/)，这里只放实现层面的原因。改一处代码前，先按文件名在本文和 ADR 里搜一下。
`node scripts/check-comments.mjs` 列出仓库里残留的说明性注释，有一处就退出 1。扫 `.ps1` 要用 PowerShell 7（`pwsh`），没装会报错，不会当作没有注释。PR 检查里也跑这一步。

新写的原因按子系统放进对应一节，写文件名和符号名，不写行号。

## 纸墨令牌与原语

### `src/styles/paper-ink/tokens.css`

- `.paper-ink`：令牌挂在这个作用域，不挂 `:root`。深浅两套跟着作用域的 `data-theme` 切换；`src/index.css` 的 `:root` 还有同名的 `--radius-sm`、`--radius-lg`、`--font-mono` 给沿用的旧组件用，上移会互相覆盖。色值最初取自 `claude-design/Language.dc.html`，后来的调整见 design-system.md「视觉基准」。除它以外，组件与纸墨样式里不许有颜色字面量，`scripts/check-color-literals.mjs` 会拦。
- `--content-min-w`：侧页与内容区并排时，内容区至少留这么宽。`stage-panel.css` 的容器查询写死了 980px，即 `--content-min-w`（600）加 `--sheet-w`（380）。容器查询读不到变量，改其中一个要同步改那个数，否则侧页在不该浮起的宽度浮起。
- `--z-scrim`、`--z-dialog` 远高于外壳内容：沿用的旧对话框开着时关窗，退出确认必须看得见、点得到。弹层与菜单只需高过外壳内容，所以 `--z-popover` 很低。
- `--z-prompt`：退出确认与 `alertError()`、`confirm()` 再高一级，旧对话框盖不住它们。每一层的遮罩和对话框包在一个 `.pi-prompt-layer` 层叠上下文里，后挂载的整层压住先挂载的，与 Radix 把焦点交给最新一层一致。拆掉这个上下文，上层遮罩会盖不住下层对话框。
- `--z-toast` 高过模态：对话框开着时到达的结果也要看得见。
- `--accent-edge` 等派生色一律用 `color-mix` 从基础令牌算出，换主色时不漂移。浅色的按下色从 `--accent-hover` 派生；从 `--accent` 派生会比悬停色还浅，按下去反而变亮。深色的 `--ink` 是浅色，外沿与按下要往 `--frame` 压暗。
- `--paper-press`：次按钮按下要比纸面（也是悬停底色）更深。深色的 `--surface-2` 比纸面亮，不能直接用，改往 `--frame` 压。
- `--edge` 在外框、面板、纸面上都刚过 3:1，再调浅就不合非文字对比度的要求。`--edge-strong` 只用于底沿与悬停。

### `src/styles/paper-ink/primitives.css`

- 类名统一用 `pi-` 前缀，避免撞上沿用旧组件的全局类。选择器不依赖元素位置和本地化文字，换语言、调顺序都不该改变样式。材质规则见 design-system.md「材质：按钮、浮层与提示」。
- `.pi-btn` 的 `box-shadow` 由 `--pi-ring`（键盘焦点）和 `--pi-shadow`（材质）合成，所以任何状态都不会盖掉焦点环。`.pi-focusable` 的通用焦点环因此不管按钮和菜单项。
- `--pi-top`、`--pi-foot` 用 `@property` 注册成颜色：`background-image` 不能插值，只有换两端颜色，受光渐变才能和底色、投影一起过渡。
- `:lang(en) .pi-btn`：按钮默认字距是给汉字留的气口，拉丁字母这么排会散，英文单独收窄。
- `.paper-ink ::placeholder`：占位提示只在这里定色，各页不要再写自己的。写在作用域上，没套 `.pi-input` 的输入框也跟着走，不会落到浏览器或 Tailwind 的默认灰。正文编辑器的占位是 CodeMirror 自己的元素，颜色在 `CodeMirrorEditor.tsx` 的 `cmTheme` 里；下拉框没选时的提示不是 `::placeholder`，颜色在 `stage-forms.css` 的 `.stage-select[data-placeholder]`，删了会像已经选好。
- 带图标的按钮在图标一侧少 2px，图标加文字看起来才居中。
- `.pi-btn:focus-visible`：聚焦期间 `box-shadow` 不参与过渡，键盘焦点环才会立即出现。书房的 `.stage-start` 同理。
- 次按钮的选中态：强调色边线加淡底，`aria-pressed` 的再带对勾，标签页在底边加一道线，都不只靠颜色区分。不下沉，免得与同组按钮错开一像素。对勾顶替功能图标，两个图标不挤在一起。
- `.pi-btn--danger`：方肩、单线框、不投影，去掉颜色也和主按钮分得开；单线框也不会被看成焦点环。
- 禁用态撤掉材质，外形保留，不用 `opacity`。开关开着时也撤掉强调色，状态只由滑块位置说出。见 design-system.md「材质：按钮、浮层与提示」。
- `.pi-btn[aria-busy="true"]`：调用方要同时给 `disabled`。悬停样式只给可用的按钮，所以加载中外观不变；底沿的墨线画在 `::before` 上。
- `.pi-split`：投影挂在组上，两半只各自受光。主体禁用时由调用方在根上加 `.pi-split--main-off`，箭头仍能打开选项。中间的刻痕占用 `.pi-split-toggle::before`，加载墨线也用 `::before`，所以箭头半边不能带 `aria-busy`。
- `.pi-input`：整圈用 `--edge`，底沿不加深，才与次按钮的纸片分得开。
- `.pi-popover`、`.pi-menu` 经 Portal 挂到 `.paper-ink` 根，位置与 `max-height` 由 `use-anchored-layer` 按触发按钮写入。样式里再写死高度会和它打架。
- 弹层偶尔出现，所以 140ms 浮现；菜单每天几十次、常由键盘打开，不做进场动画。向上展开的弹层用 `pi-drop`，起点总在离触发按钮远的一侧。
- `.pi-popover > *` 不收缩：弹层到了 `max-height` 时内容要在里面滚动，不能被 flex 压扁。
- 菜单项的焦点环画在内侧，画在外圈会压到相邻项。
- `.pi-seg-item`：整组只有选中项能拿到焦点，焦点环要叠在选中项自己的阴影上，少写一个另一个就没了。
- `.pi-check-box` 边线用 `--edge`。`--rule-strong` 只有约 1.3:1，在对话框里看不清。
- `.pi-check-list`：每个 `<Check>` 外包 `div.pi-check-row`。行向左让出 12px、标签再留 12px 内边距，勾选框正好落在正文左边线上，悬停底色向左溢出 12px。两个数要一起改。
- 提示条、就地确认、通知、对话框的版式与语气规则见 design-system.md「材质：按钮、浮层与提示」。`.pi-dialog-recover` 是语气色排正文的白名单之一，新增一处要先改那条规则。
- `.pi-notice > svg` 下移 3px：标题 14px、行高 1.6，首行高 22.4px，16px 的符号这样才落在首行中线。
- `.pi-dialog-message` 用 `pre-line`：`alertError()`、`confirm()` 的消息是纯字符串，常带两个换行。
- `pi-vanish`：命令式弹窗关掉时淡出 140ms，Radix 等动画走完才卸载，调用方随后拿到结果。动画名不能含 `pi-fade`，因为 Radix Presence 用子串比对动画名，进场被打断时的 `animationcancel` 会被当成退场结束，弹窗提前卸载。
- `.pi-overlay-host` 带 `.paper-ink` 与 `data-theme`，挂在 body 下也取得到令牌和深色。`display: contents` 让它不画外框底色、不建层叠上下文，里面的 `fixed` 元素各自定位。
- `.pi-toast-stack` 显式写 `pointer-events: auto`：模态会给 body 设 `none`，栈会继承。栈本身接指针，卡片之间的空隙也算在栈上，鼠标经过时悬停暂停不会断。
- 常驻与出错的通知不受条数上限约束，栈最高到顶栏以下，上沿留 48px，窗口按钮仍点得到；再高就在栈内滚动。`ToastStack` 量出溢出才加 `data-overflow`，平时不裁卡片投影。
- 溢出时的淡出带盖在卡片上，颜色是卡片底色。不用 `mask`，因为 `mask` 会让页面文字从卡片里透出来。它粘在滚动区顶上，滚到顶时消失，最早一条能整张露出。
- 减少动态效果时关掉所有动画，只留淡出带：它跟着滚动位置走，不随时间动。按下的下沉也算位移，一并关掉，反馈留给颜色与内凹投影。

### `src/styles/paper-ink/fonts.css`

- 全部字体随安装包内置，不联网加载。`Inter` 与霞鹜文楷没有用在纸墨令牌里，是给外观设置的界面字体与写作字体选的，不要当成没用的字体删掉。
- `Noto SC` 的弯引号码位默认全角，用 `pwid` 换成比例字形，`unicode-range` 只覆盖这四个码位。
- `Noto SC` 的 `…`、`·`、`•` 是全角，又没有比例变体，英文界面改用拉丁字体的这三个字形。

### `src/index.css`

- 自定义样式都放进 `@layer`，否则无层样式会盖过 Tailwind 工具类。
- CodeMirror 搜索面板的覆盖故意不进层，要压过它自带的样式。面板可能在 `.cm-panels-top`，也可能在 `.cm-panels-bottom`，两处一起写。面板容器自带上边框，要去掉。
- 查找框是自建面板（`src/components/editor/FindPanel.tsx`），外层类名是 `cm-find`，`cm-search` 放在里层：CodeMirror 给 `.cm-panel.cm-search` 自带了样式，两个类在同一元素上就会被它盖住。
- `source(none)`：Tailwind 只扫 `src` 里列出的源码，测试与组件故事里的类名不进产物。
- `--font-sans` 只是兜底，`theme-store` 的 `applyUiFont` 会内联覆盖它。
- `--radius-*`：Tailwind 的 `rounded-sm` 到 `rounded-2xl` 读这些变量，改值会影响全部旧组件。
- 关系图按角色定位取 `--color-role-*`，两套主题用同一组值。

## 外壳、标签条与侧页

### `src/components/stage/styles/`

- 视觉基准：外壳看 `claude-design/Main.dc.html`，书房看 `Library.dc.html`，设置页看 `prototype/settings*.html`。画板里令牌之间的过渡色用 `color-mix` 从令牌调出，不写颜色字面量。
- `.stage-content` 自成层叠上下文：关系图谱工具条、选区工具条的层级只在内容区内部比较，浮起的侧页总在它们上面。去掉后这些工具条会压在侧页上。
- `.stage-content[hidden]`：设置页盖在内容区上时，标签内容保持挂载。卸载会丢编辑器的撤销历史和滚动位置（ADR-0051 `showTabs`）。
- 外壳的重置和焦点环只管外壳自己的按钮。纸墨按钮把焦点环合成进 `box-shadow`，内容区的旧按钮有自己的字号字重，选择器放宽会盖掉它们。
- `.stage-row[data-state='todo']` 的名称用 `--ink-2`，不照画板的 `--ink-3`：后者在外框上只有 3.16:1，不到 4.5:1。
- `.stage-row-meta` 放到名称下一行：未开始时说明较长，设定进行中时写「还差 N 项」。
- `.stage-tabbar` 分两格，左边的标签横向滚动，右边的标签菜单不动，标签再多也不会滚到菜单底下。底线与底色画在整条上。菜单按钮比标签高出 1px，压在底线上。
- `scroll-padding-inline`：激活标签滚进来时，两端也留出与平时一样的空。
- 标签的焦点环画在内侧：激活标签的 `clip-path` 会裁掉外圈。
- `.stage-brand::before` 的眼睛是镂空，透出底色，所以图形颜色跟令牌走，深浅主题自动反转。
- 顶栏的作品名要能收成省略号，否则长书名会把右侧窗口按钮挤出无边框窗口。
- `.stage-library .stage-start`：导入卡是菜单触发的纸墨文字按钮，另两张是原生按钮。悬停、按下、展开、聚焦都要写全，漏一种，导入卡就露出文字按钮的灰底。
- `.stage-book[data-tone]` 的封面色从令牌调出，随主题翻转。深色下封面仍是深色布面，文字用墨色。
- 选中的书自带一圈强调色，聚焦时在外面再套一圈，键盘停在哪本上才看得出。减少动态效果时书封不动，悬停改投影、按下改内凹，强调圈与焦点环都保留。
- `.stage-set-required` 平时是淡墨签，没配好时换提醒色，导航里一眼看出差哪一步。
- 它的文字在提醒色里掺了墨色：11px 小字用纯提醒色只有 4.4:1，不到 4.5:1。
- `.stage-set-head-text`、`.stage-setup-foot` 给文字留了最小宽度。中文的最小内容宽度只有一个字，不给底线，窄窗口下文字会被按钮挤成一字一行；现在改由按钮换行。
- 设定页的设定级内容排在核心大纲之上，不收进标签按钮。
- `.stage-setup-mark` 用图标加文字两条通道，不只靠颜色。
- 设定页的两处断点：1024 宽、缩放 150% 时三列放不下；1280×720 的矮窗口首屏要放得下「基本设定」。

### `src/components/stage/run/run-sheet.css`

- 视觉基准是 `claude-design/Run.dc.html` 的侧页；实时输出框、诊断的日志与调用表按 `prototype/run.html`、`run-diagnostics.html` 补齐。
- 等待中的卡片只换一圈强调色细边，深度不靠发光；`.run-badge` 是一行语气色的字，不是胶囊。
- 已取消的步骤不用危险色：它只交代停在哪里、保住了什么，不是错误。

### 写完一章后的刷新（#1307）

- 流程脊什么时候重读，见 ADR-0050 的 `workflowRefreshKey`。
- `src/services/project-service.ts` 的 `WORKFLOW_COMPLETE` 不再为 `chapter_creation` 重读草稿和角色。草稿由运行结束时的流程脊刷新重读。这类工作流里只有定稿后处理会改角色，它在 `character_cards` 成功时发 `characterCards` 刷新。以后新加的写章类命令如果改了角色，要自己发这个刷新。
- `GenerateDraftCommand.publishSavedDraft` 里的 `loadAllDrafts` 要留：新稿要在运行标为完成之前进 store。去掉的话，从运行结束到流程脊刷新读完这段时间里，这一章会闪回「写作此章」。

## 各阶段页面样式

### 共同口径

- 视觉基准：蓝图与写作弹层看 `claude-design/Blueprint.dc.html`，架构与角色没有专属画板，版式取 `prototype/architecture*.html`、`prototype/characters.html`，外观按 design-system.md 外推。所有页面只引用纸墨令牌。
- 窄宽度一律用容器查询，按页面自己的宽度判断，不按窗口宽度。运行侧页并排时内容区变窄，按窗口判断会漏掉这种情况。
- 历史、知识库、剧情页的断点就是为运行侧页开着时定的：1440 宽时内容区约 770px，1280 宽时约 610px。改断点要在这两种宽度下看对比、原文是否仍读得下去。`history.css` 的窄宽度规则必须放在文件末尾，才盖得过基础样式。

### `src/components/stage/architecture/architecture.css`

- `.arch-header`：标题旁留不出 240px 时动作换到下一行，标题才不会被挤断。
- `.arch-notes-collapsible:not(:has(…))`：旧角色修复面板与大纲提示多数时候什么也不渲染，空容器不能占位。
- `.arch-page[data-status-unread] .arch-section-actions`：第一次读到状态之前只占位、不画按钮。否则动作先闪成「自己写 / AI 生成此节」再变「编辑」，而且那一帧的次按钮描边会让 GPU 现编着色器，冷启动约 20ms，排在首帧之前。之后刷新状态时不隐藏。

### `src/components/stage/blueprint/blueprint.css`

- `.stage-bp-plan-list > li` 用 `content-visibility: auto`：几百章时只排版看得见的行，换章和打开蓝图才不卡。
- 因此选中边与焦点环必须画在行内。`content-visibility` 带绘制包含，画在行外的部分会被裁得只剩四角。
- `.stage-bp-card-bar`：状态与按钮放不下时按钮换行，状态文字不被挤成一字一行。它吸在卡片顶上，长卡片往下读时「保存此章」一直够得到。
- `.stage-bp-recovery .pi-notice-text`：恢复稿页的提示条横跨整页，文字跟着用满宽度，不在半页处折行。

### `src/components/stage/chapter/chapter.css`

- 视觉基准是 `claude-design/Main.dc.html` 与 `Focus.dc.html`，其余状态按 `prototype/chapter-*.html`。审稿侧页与运行侧页同时只开一个；审稿侧页总与纸面并排，从不覆盖正文。
- `.stage-ch-page` 的宽度等于版心加左右留白，1280 宽时一行正好 34 字。
- `.stage-ch-actions-sticky` 把 12px 外边距挪进内边距，吸顶时按钮才不贴视区顶边。
- 动作条里的元素要抵消外层的 `scroll-padding`：吸顶时条本来就在让出的那一段里，不抵消，Tab 聚焦条里的按钮会把纸面滚回去。
- `.stage-ch-merge` 下的动作条左右各补一条纸色：合并卡片的描边比条宽，滚到条下会从两侧露出来。
- `.cm-panels-top:has(.cm-search)`：单章视图里正文随外层滚动，搜索面板要吸住，这里盖过 `src/index.css` 的 `static`。两处要一起看。
- 首行缩进两字只作用于以文字开头的行（`paragraph-indent`）；画板没有首字下沉，所以去掉编辑器的下沉样式。
- 沉浸写作在深色下直接用应用底色当纸面，与画板一致（design-system.md「字体」的例外）。
- `each-line`：预排文本里每个换行后的行首都要缩进，只读稿才与编辑器一致。

### `src/components/stage/characters/characters.css`

- `.cast-search` 用 `:has(:focus-visible)` 画与 `.pi-input` 相同的焦点环，因为焦点在里面的输入框上。
- `.cast-roster-actions`：窄档名单栏只有 200px，英文按钮放不下时换行（#465）。
- 选中行的底色比面板深，`--ink-3` 在上面不到 4.5:1，身份、序号与说明改用 `--ink-2`。
- `.stage-hist-chapter[data-empty]` 章名仍用 `--ink-2`，淡一级也要够 4.5:1。
- `.cast-profile-head` 按内容换行（#440）。标题以名字那一行的完整宽度为基准：放不下时先让操作区换行，名字最后才省略。名字下面的说明用 `contain: inline-size` 把固有宽度记为 0，否则一句长说明就会让操作区换行。`max-width` 让长名字和头像留在第一行；没有头像的空档案头不扣这段宽度。
- `.cast-save-state:empty` 不占位，但留在无障碍树里，状态出现时才会播报。用 `display: none` 会丢掉播报。
- `.cast` 档案四栏里「定位」按最长的选项取宽：原生下拉框按选中项截断，英文 `Supporting character` 会显示不全（#465）。窄到放不下四栏时，姓名与定位各占一行，性别、年龄并排。

### `src/components/stage/knowledge/knowledge.css`

- 资料栏窄到 200 至 240px 时英文文案放不下：导入和清空按钮折成两行，分段控件两项各占一行。都不截断，也不伸出框外。

### `src/components/stage/plot/plot.css`

- `.stage-plot-frame` 是查询容器。容器查询只作用于后代，放在页面本身上，页边距就没法随内容区收窄。
- `.stage-plot-actions` 把模型、生成、更多操作当一组，窄宽度下整组换行，不把「更多」单独挤下去。
- 时间轴按固定列宽排，章节多了横向滚动。起止章之间画线：主线实线，支线虚线。

## 失败说明与错误码

总的契约见 [ADR-0042](../adr/0042-shared-failure-and-error-code-contract.md)。这里只记单个码和函数的原因。

### `src/i18n/app-errors.ts`：登记哪些码

- `ERROR_KEYS`：新增一个可读的错误码，就在这里登记一行，并给各语言资源补文案。代码里出现的每个 `GENERATION_*` 码，以及 `generation-error-codes.test.ts` 的 `COVERED_PREFIXES` 所列前缀的码，要么登记，要么在那个测试里写明不登记的理由，否则测试失败。
- `ARCHIVE_FAILURE_KEYS`：同一个码在导出和恢复里指不同的文件。导出时是作品里的资料，恢复时是所选的存档，所以界面按操作选文案。`ERROR_KEYS` 里也登记，只为让 `handle()` 放行。
- `UNEXPLAINED_FAILURE_KEYS`：渲染端要按这些码分支（续跑大纲、定稿后处理的重试、剧情树与蓝图检查），所以码必须能过 `handle()`。别处抛出时原因不确定，只说「说不清原因」。删掉登记，码会变成 `IPC_HANDLER_FAILED`，专用说明和重试都失效。
- `SOURCE_CHANGED_SINCE_PROBE`：正式打开时看到的库和刚校验过的快照字节不一致，说明校验之后有别的程序改了文件。
- `PROJECT_OPEN_FILES_BUSY`：主进程重试后文件仍被占用（#702）。`PROJECT_OPEN_EMPTY`：库文件是空的或不在，来自中断的新建，或删除时库文件先删掉了。
- `PORTABLE_UNSAFE_PROJECTION`：有一列登记为脱敏投影却没有投影办法（#611）。整次打包中止，作品不动。
- `CLOUD_BACKUP_ARCHIVE_FAILED`、`CLOUD_BACKUP_RESTORE_FAILED` 各把多种失败收成一个码，具体原因没带回来。文案因此指向「导出本地存档」，那里会报出具体原因。
- `EXTERNAL_FILE_GRANT_*`：授权过期、用尽、被撤销，或所选文件夹在选择之后被移动、替换，都请作者重新选。
- `GENERATION_REVIEW_SOURCE_DELETED`：源稿所在章节进了回收站（#564），恢复稿里的原文不再显示。
- 生成期间依据变了的码，如 `GENERATION_SOURCE_CHANGED_DURING_SNAPSHOT`、`FINALIZED_CHARACTER_ID_RETIRED`、`PROJECT_CORE_SYNOPSIS_CHANGED`，都按「依据变了」解释。作者改了设定、删了角色、动了项目数据都算，主进程拒绝覆盖。
- `GENERATION_MATERIAL_DECISION_INVALID` 有三种来源，文案不猜是哪一种。`GENERATION_PROMPT_INVALID` 过 IPC 后说不出是哪个文件，所以只指到「提示词模板」页。
- `GENERATION_MODEL_CHANGED` 由续跑大纲抛出，`GENERATION_SOURCE_CHANGED_MODEL` 由分派复核抛出，对作者是同一件事：途中改了模型设置（#441、#453）。
- 不以 `GENERATION_` 开头的码也会进工作流失败面板（#471）。`TASK_BUDGET_CAPACITY_CONFLICT` 是旧版本留下的码，ADR-0023 之后不再产生，但旧运行记录读回时要用，不能删。
- `ROOT_BUDGET_EXHAUSTED` 等：面板先按结构化失败原因说明，这里只是没带原因时的兜底。
- 定稿后处理提交角色状态的三种失败：字段已由更晚章节写过或来源对不上（#491）、回答连续几次不合格式（#552）、身份对不上。最后一种章节要点也会抛，文案不能只讲角色卡。
- `CHAPTER_DELETE_CLEANUP_INCOMPLETE` 的文案会拼进一句更长的话，所以不带句末标点。加了句号会出现两个标点。
- `CONNECTION_REFUSED` 等连接失败码由 `src/shared/connection-failure.ts` 分类，测试连接与重建检索共用。`GENERATION_KIMI_TEMPERATURE_INVALID` 在发请求前就拒绝，生成和连接测试都会碰到。

- 其余各组按抛出的地方归类：作品会话、供应商请求、角色建议页、名单与蓝图、删除章节、回收站、定稿与修订、恢复稿与豁免、知识库、模型设置、MCP 服务器、导入（#474、#564）。收录标准相同：作者能照着处理的才写专用文案；参照导入的收据码只说检查没通过，不露码。

### `src/i18n/app-errors.ts`：认码与显示

- `WRAPPED_CODE`、`DISPLAY_PREFIX`：Electron 会在错误前加调用通道，`String(error)` 再加类名，带名字的错误类加的是自己的类名。前缀要先去掉，才认得出码。
- `COUNTED_CODES`：码后面能跟「:数字」。渲染端按这个数字拆批，所以数字要和码一起过 IPC。只有 `readCode` 与 `registeredErrorMessage` 认数字后缀，别处把「码:数字」当作不是码；提示词文件名后缀总认。
- `IPC_HANDLER_FAILED`：`electron/ipc/handle.ts` 把没登记的失败换成它，原文不出主进程。
- `CODE_SHAPE` 要求至少一个下划线，`ENOENT` 这类平台码因此不算稳定码。
- `projectOpenFailureMessage`、`projectDeleteFailureMessage` 在原因后面接下一步。书架上有书名就指向「打开《书名》」。删除没删完时，作品还开着就请作者再删一次，已关闭就请作者自己删文件夹。
- `importStopFailure`：发送前次数用完和时长用完是同一个码，文案不区分；请求进行中用完（`inFlight`）才单说时长，之后这个根被阻断，「继续导入」会另开一个根，接着跑没提交的批次。作者原稿的正文在反推前已提交，不能重新开始，所以用另一套 `AUTHOR_STOP_KEYS`。其余码返回 `undefined`，交给共用说明。
- `damagedReviewCycleMessage`：指不出章节时，说「有一项数据无法安全打包」。
- `logUnregisteredCode`、`warnOnce` 同一件事只记一次日志。显示函数在渲染时反复调用，每次都记会刷屏。
- `noteText`：不是受控入口造的、目录里没有这个键、缺参数、渲染出空串的说明都当作没写。旧版本存下的说明可能用改名前的参数，硬读会把占位符显示给作者。
- `failureText` 是失败的唯一显示函数。`FailureJoin` 只管本层说明与原因之间那一处怎么接；`authorErrorOr` 选兜底句的办法与它相同。
- `writtenNote`：只放本应用拼出的句子，不能放 `error.message`。放了，异常原文就会显示给作者。
- `caughtFailure` 认不出就不造码也不造说明；`reasonOf` 会把没登记的码照样留着。两者的原文都只进控制台。
- `NoAnyObject`：`P` 是 `any` 时，`P & NoAny<P>` 也会塌成 `any`，挡不住。改用一个造不出来的必填参数来拒绝。
- `failureRecord`：存下的记录是 JSON，不能像旧实现那样按字数截断，说明超长时只留码。没登记的码换成通用码并去掉说明（#942）。`importFailureRecord` 读到不是失败形状的内容返回 `undefined`。
- `importFailureRecordOf`：只交码和目录键，不交句子，显示时才能按当时的界面语言说明。外层常是只有中英两句的阶段说明，存不下，所以沿 `because` 取最外层的目录键。
- `wireFailure`：渲染端不信任过 IPC 的形状，码和目录键在入口再认一次。
- `displayedErrorMessage` 依次看：`AuthorError` 的说明、登记过的码、该处的兜底句。原文只进控制台。
- `errorMessageForModel`：回给模型的工具结果按作品的写作语言说明，没登记的码原样保留。给作者看的报错不走它。

### 调用点上的取舍

- `src/i18n/update-failure.ts` 的 `REASON_KEYS`：这些原因有更具体的说明，先于码的说明。
- `src/services/draft-write-failure.ts`、`specific-write-failure.ts`：通用写失败码的说明太笼统，遇到它就让给调用点自己的句子，其余码照传。
- `src/services/ipc-client.ts` 的 `invokeWithSession`：定稿通道走 `finalization-client`，不经这里。在这里加的统一处理对定稿不生效。
- `src/services/ipc-result.ts` 的 `ActionName`：三种语言各写一份，因为接法不同。中文接在「没能」后，英文接在 `Could not` 后（小写动词短语），日文接在「に失敗しました」前（名词短语）。
- `requireIpcSuccess`：IPC 写操作用返回值报告业务失败，不会 reject。不经它转成异常，工作流会在保存失败后继续跑。抛出的错误带着这次失败，冻结了界面语言的调用方才能按自己的语言重新说明。
- `src/services/knowledge-service.ts` 不用主进程的旧 `error` 字段：它按系统语言写，可能和界面语言不一致。
- `src/services/prompt-catalog.ts`：`FILE_READ_CODES` 是单个文件读不出的码，和内容损坏一样列进文件名。只有对所有文件都成立的原因（会话已换、租约过期）才单独说明。
- `src/services/update-presentation.ts`、`src/shared/ipc-channels.ts` 的 `UpdateIpcResult`：能否重试由主进程判定，用 `retryable` 单独带，不从码推断。
- `src/services/consistency-preflight.ts`：回执和关系节点读不出来时只少一类提示，不挡其他提示，也不挡写作。
- `summary-repository.ts` 的 `finalizedRelationLines`：角色页「正文里」那几行在读取时推导，旧书不用重新定稿就看得到。没有作者设定的不放进关系建议列表，因为写作前的一致性检查也读那份列表。作者采用过又删掉的不再列出：同一条采用的操作编号固定，再点只会重放收据，什么也不写。
- `use-blueprint-continuity-notice.ts`：自动预检失败不出声。提示读不出来时，保存已经成功了，报错会让作者以为没存上。
- `ChapterView.tsx`：审稿报告原文读不出时按空报告处理，动作条照常出现，作者可以重新审稿。
- `src/stores/editor-unsaved.ts`：账本损坏时保留一个阻断项。当成「没有未保存内容」会放行更新，丢稿。
- `src/stores/locale-store.ts`：抛 `AuthorError` 而不是字符串，界面回退语言之后才能按新语言说明原因。
- `src/services/project-service.ts` 的 `onProjectOpened`：读提示词出错一般不提示，用到时才说。只有文件助手出错例外：AI 写作、导入和导出都要用它，打开时就要说。手写的设定和正文不经过它，照常保存。
- `src/stores/project-store.ts`：`project-service` 交回的警告已经按界面语言写好，原样显示。
- `src/shared/failure.ts`：`WireNoteKey` 只有 `wireNote()` 造得出。`PROMPT_FILE_NAME` 只认提示词文件的命名，别的后缀不当作文件名，以免异常原文混进说明。
- `src/shared/finalization-step-error.ts` 的 `POST_PROCESS_STEP_FAILED`：步骤失败但报错没有码时，库里只写这个标记。它不在步骤表里，重试规则与任意未知失败相同。
- `src/services/generation/prompt-budget-failure.ts`：`GENERATION_INPUT_CAPACITY_EXCEEDED` 是 ADR-0023 之前的码，读旧记录要用。`classifyGenerationFailure` 用 `includes` 比对，因为 IPC 会给码加前缀，预算一侧会在冒号后附原因；主进程发的是 `TASK_BUDGET_SCOPE_SPLIT_REQUIRED`，批次执行器只认这个拼写，两种写法都要收。
- `networkFailureNote`：主进程把没连上和读流中断都记成 `NETWORK_ERROR`，只能靠 `diagnostics.phase` 分辨。旧记录没有诊断，用合并的说明。
- `formatGenerationBudgetDiagnostic`、`formatPromptBudgetFailure` 只排计数字段。提示词原文、接口地址、密钥不在参数类型里，不要加进来。

## 写作 Skill 的解析

规则的来历见 [ADR-0015](../adr/0015-writing-skills-are-stage-scoped-guidance.md)。下面都在 `src/shared/writing-skills.ts`。

- `bundleReferencedFiles`：运行时只把 Skill 当一段提示词注入，读不到旁边的文件，所以被引用的附带文本在检查时按引用顺序并入正文末尾。并不进来的引用若是拦截型，Skill 不兼容；其余列给用户看（`unbundledReferences`），不影响兼容。
- `InstalledWritingSkillBundle` 为 `none` 时（GitHub 导入、本机导入出现之前装的 Skill）只看 `SKILL.md`，结果必须与旧版逐字节一致，也不用 `fallbackName`。有清单时只并入清单里的文件、按清单顺序；引用只用来判断拦截型引用是否都落在清单里。
- `parseFrontmatter` 的 `blockScalars`：只对本机导入和带清单的 Skill 打开，读回时才与导入时显示的一致。`>` 折成一行，`|` 保留换行。对没有清单的 Skill 打开会改变旧 Skill 的元数据。
- `LINK_DEFINITION`：引用式链接的目标写在定义行里，与行内链接同样处理；脚注定义不是链接。
- `DIRECTORY_REFERENCE`、`blocking`、`citesSkillDirectory`：只有明确要求模型去读 Skill 目录的写法才拦。普通相对链接和尖括号链接以前就放行，收紧会让已装的 Skill 变成不兼容；尖括号里只有 `${SKILL_DIR}` 才拦。
- `resolveReference`：结果是根目录内的规范 POSIX 路径，越出根目录或含不安全片段返回 `null`。只取开头的 ASCII 路径字符，中文句读、锚点、查询串在此截断。`WritingSkillFileReader` 因此只会收到规范化过的路径。
- 已并入的路径和清单都按小写比对：Windows 与 macOS 上大小写不同的写法是同一个文件。根 `SKILL.md` 就是正文，回链它不算附带文件。
- 显式的 `./`、`../` 只相对引用文件所在目录解析，其余写法读不到时再试根目录。先定下实际目标再去重：根目录的同名文件已并入，不代表当前目录那份也并入了。
- `bundle-damaged`：清单里的文件缺失、被改动或不再是普通文件。
- `LocalWritingSkillInspection`：渲染层只拿到候选 id、文件名和不安装的文件清单，拿不到路径，也没有读文件的能力。
- `GitHubSkillUrlProblem` 只给原因，说明由调用方按界面语言写。

## 其余共享层与数据解析

- `src/shared/chapter-role.ts`：库里的章节定位是自由文本。`CHAPTER_ROLES` 只是下拉选项，选项之外的旧值原样保留，不改写。
- `src/shared/character-proposal-parser.ts` 的 `parseArchitectureCharacterProposal` 只证明内容来自这段回答。账本归属与是否最新由调用方证明。
- `extractSingleCompleteJsonObject` 的 `excludeArrayRoots`：审稿生成要跳过整个数组，不从里面挑一个对象；角色提议保持默认行为。
- `updatedAtChapter: 0`：架构生成描述的是第一章之前的基线。采用模型给的未来章号，会把还没发生的事写成事实。
- `src/shared/import-fill-empty.ts` 的 `projectDefault` 是 `project_core` 的列默认值。项目里仍是它，就当作者没设过，导入可以补上。改列默认值要同步改这里。
- `src/shared/import-run.ts` 的 `lastFailure`：没有失败，或旧记录存的是句子时，都没有这一项（#942）。
- `src/shared/ipc-channels.ts` 导入参数的 `locale`：续上未完成的导入时沿用原运行的语言。
- `src/shared/run-step-names.ts`：运行只存键和参数，显示时按当前界面语言取文案，这里是唯一来源。`RunStepName` 的类型让漏传、写错占位符在编译期报错。`postProcessStepName` 遇到旧版本落库、现已不存在的键，显示存下的原文。
- `src/services/knowledge-service.ts`：`finalizedChapter` 只有关联上章号的定稿才有；资料属于哪个书架看 `role`，不看它（ADR-0063）。`getVectorRebuildStatus` 不调用服务商，`embeddingConfigured` 为真时界面才给「重建」按钮。`importPlanningMaterial` 只写进当前冻结的作品。

## 设置页

### 第一次加模型（#1250 F2）

- `src/components/settings/ModelForm.tsx` 的 `handleSave`：
  - 先问「这个模型正在生成」，再测连接。反过来的话，本机模型正忙着生成，测试请求会一直排队，作者看不到那句提示。
  - 保存用测试结束那一刻的 `latestModel`，不用点保存时的。测试期间后台可能刚填好上下文窗口，用旧值会把它冲掉。作者自己改字段则走 `clearTest`，这次保存作废，不自动重测：Key 只发往点保存时表单里的那个地址。
  - 「放弃未保存的修改？」开着时测通过也不存，作者可能正要放弃。
- `addModelRequested`（`src/stores/layout-store.ts`）只用一次：`use-model-section.ts` 初次渲染按它建草稿，挂载后清掉。不清的话，下次进设置页又会弹出新建表单。
- 列表上的 Star 条跟着「刚保存过」走，「已连通」只在测通过时写。设置页开着时左栏的 `star-ch3` 让位，也不计次数，免得同一屏两条。这时也不换成排在后面的问卷。
- 「仍然保存」不再问一次「这个模型正在生成」：同一次保存开头已经问过。
- 列表请求和连接测试因同一个原因失败时，只显示测试那一处（`SAME_CAUSE_IN_TEST`）；测试失败之后又取了一次列表，新的失败照样显示。比的是说明的键，没有说明时比错误码；列表那句只是看不见，读屏在模型名称输入框上照样读得到。
- 检索模型标「必需」只是标签，不拦写作。没配时，默认模型标了向量用途就顶替，否则知识库按字词查找（`kb-controller.ts` 的 `getEmbeddingConfig`）。
- 加一个服务商的 Key 页面要改两处：`src/shared/model-provider-resources.ts` 加地址，照官方文档里的链接写；`ModelForm.tsx` 的 `KEY_PAGES` 把服务商对上。NovelAI、Ollama、LM Studio、自定义没有入口，不显示链接。
- 「改一下再试」按失败说明的键决定光标去哪（`ModelForm.tsx` 的 `NEXT_STEP_BY_NOTE` 和 `nextStep`）。说明的键优先于状态码：服务商用 503 说没有这个模型，光标仍去模型名称。键没对上时，402、407、429 和 5xx 当作表单没填错，改给「再试一次」，直接重测；余额不足、没放行和请求太频繁的说明也给「再试一次」；免费模型只能在 OpenCode 里用时，光标去模型名称。失败说明有两个来源：`connection-advice.ts` 按服务商的回应给，`electron/controllers/llm-controller.ts` 给空回复、超时、Ollama 地址和检索、重排模型的说明。在哪边加了新说明，这里都要看一遍该不该对上，没对上的按状态码猜。检索和重排模型的结果不带请求信息，状态码从说明的 `status` 参数里取。重排模型报 HTTP 错误时也走 `connection-advice.ts`，没有专门说明的状态码才用 `error.rerankTestHttpError`。

## 主进程

- `no-empty` 用默认设置，新写的空代码块过不了 lint。`.eslintrc.cjs` 的 `EMPTY_CATCH_ALLOWED_FILES` 只放行已有空 `catch` 的文件，不往里加：失败该往上抛，或用 `src/shared/ignore-failure.ts` 的 `ignoreFailure` 记一行日志。
- `electron/controllers/fs-controller.ts` 的 `withFileMutex`：前一个任务失败不挡后一个。它的错误由它自己的调用方处理，在这里抛出，排在后面的写入会跟着失败。
- `electron/security/windows-safe-file-system.ts`：文件助手的说明和码在 `src/shared/file-helper.ts`。macOS 缺助手单独用一个码，因为从 `fs:check-exists` 这类通道抛出的错误只带得了码，带不了说明，共用一个码就会让 Mac 用户看到杀毒软件的提示。`SECURE_FS_HELPER_UNAVAILABLE` 也包括文件在、但系统不让启动，所以文案说「用不了」；启动页查过文件，才说「不见了」。
- `missingFileHelper`：只看文件在不在，每次询问都重查。只在打包好的 Windows 和 macOS 版里查，开发版和 Linux 版不查。安全文件层也是每次调用才找助手，文件恢复后不用重启。
- `electron/repositories/generation-run-repository.ts` 的 `plotOutlineFrom`：来源无效时 `confirmedPrefix` 留空，照样读出进度，不让整次读取失败。
- `electron/services/ipc-slow-call-log.ts`：日志写不出去，也不能改变这次 IPC 的结果。
- `electron/services/portable-project-archive.ts` 的 `sameFile`（#1332）：判断文件有没有被改过，只比 dev、ino、大小和 mtime，不比 ctime。
  - 导出和云端下载都先写临时名，再建硬链接到正式名，然后删临时名。别的程序这时还开着临时名，Windows 要等它关掉才移除这个名字，并更新 ctime。内容没变，比 ctime 就会误报「存档被改动」。
  - 大小不变、mtime 又被改回的改写：恢复时由前后两次整份存档的哈希发现，不会恢复。打包时，放进存档的字节必须对上导出开始时记下的 SHA-256；拷完之后才发生的这种改写不报错，存档里是导出开始时的内容。应用自己不改回文件时间。
- `electron/services/webdav-backup-service.ts` 删临时文件失败时不抛：在 `finally` 里抛会盖掉原来的报错。
- `electron/security/windows-safe-file-system.cs` 的 `Main` 里写回失败时的空 `catch (Exception)`：父进程先关了 stdout，写不回去。父进程自己会报告缺少响应，这里再报就是重复。
- `electron/vector-store.ts` 的 `staleCopyDocuments`（#1307）：每次检索都要判断查到的资料里，原文副本和索引是否对得上。
  - 结论按副本文件的 lstat 签名（mtime、ctime、size、ino）缓存，签名没变就不读文件。外部程序改了副本，签名一变下次就重读；保留了修改时间的改写，ctime 照样会变。同一毫秒内大小不变的原地改写发现不了，不在保护范围。
  - `writeKnowledgeCopy` 先删缓存条目，不只靠签名：FAT、exFAT 上时间精度粗、ino 不可靠，应用自己改副本时签名可能不变。
  - 未命中时异步读，每批 8 个。新写出的文件第一次打开可能慢到每个几毫秒（本机实测，原因未查明，疑似杀毒扫描），同步读会整段堵住主进程。不一次全发出去，是因为作者可能导入整本书当参考资料，一次把所有副本读进内存会占很多。
  - 读失败不记结论，下次重试；读到了但内容坏了才记成过期。
- `electron/vector-store.ts` 的 `currentCopyHits`（#1312）：知识库页查找先查，再只核对查到的那几份副本；写章取资料在 `generation-knowledge-source.ts` 的 `currentHits` 里照同样的做法，两道合起来一次查找里每份副本只核对一次。一千万字的测试库有 3160 份副本，副本写入后第一次被打开时，全部核对一遍让第一次查多等约 6 秒（2026-12-16 本机实测，首次 8.7 秒，接着再查 2.5 秒）；只核对查到的几份后，第一次和接着再查一样快。
  - 字词和意思两路各自剔除过期、补足到要的条数，再融合。融合之后才剔除会改变名次，字词第一名可能掉出去。
  - 不够时多取一倍再核对，已知过期的不再取，已核对过的不重复核对。结论只用在这一次查找里，下次查会重新核对，作者在外面改了副本才发现得了。整库都过期时，查询次数也只随资料份数按对数增长。
  - 字词打分的总段数和词频不扣除过期资料，有过期资料时名次可能和扣除后的略有出入。
  - 知识库页按「文件名加正文」去重，必须在剔除过期之后做，否则过期的那份会把同名同文、没过期的那份挤掉。
- `electron/services/knowledge-tidy.ts`（#1312）：写入后整理知识库，步骤、分步的原因和版本号的处理见 ADR-0004「满 50 份就整理」一段。每次写入多做一次片段数检查，每张表开一次。
  - 2026-12-16 本机实测，改前改后交替各 15 次取中位，单位毫秒。一千万字：写章查资料 2774 变 519（打开作品后第一次 2553 变 634），复核 507 变 17，知识库页查找 1457 变 193，存一份资料 1302 变 94。二百万字对应 534 变 150、104 变 14、327 变 69、302 变 90。
  - 老库第一次整理，一千万字：存资料那次多等约 8.5 秒（第一步持锁，最慢 10.9 秒），其余 4 步在后台共约 36 秒，每步约 9 秒；主进程单次停顿中位 23 毫秒。二百万字共约 3 秒，多数不显示进度。
  - 进度从第一步之前开始计时（2026-12-16 重测 5 轮）：一千万字，存资料中位 11.0 秒，从开始存算起 5.1 到 6.3 秒时显示第 1 步，后台共约 32 秒，每步约 8 秒；二百万字 5 轮里有 1 轮超过 3 秒，显示了 0.1 秒。
  - 单步耗时随处理器占用变长：另补 6 轮逐步记录占用，60% 以内都不到 11 秒，80% 时 15 秒。前 15 轮的 75 步里有 6 步超过 13 秒，最长 19 秒，都在其他程序占满处理器的相邻两轮里。这段时间要写章查资料的，最多等手上这一步做完。
  - 日常整理：一千万字的库每存 50 份整理一次，那一次多花约 0.47 秒，一次做完。
  - 取材比对：34 组查询 680 段，整理前后段落、顺序、分数逐项相同；合并和清理途中强杀 7 次，重开后行数和取材都不变。
- `electron/services/generation-knowledge-source.ts`（#1312）：写章取资料、重排后冻结、两种复核都先批量取回，再逐段核对。库里每份文档一个数据片段，按 id 查一次要扫遍所有片段，逐段单独查，等待就随段数和章数一起涨。
  - 取回时不检查行内容。坏行由后面的逐段核对按原顺序报错，所以报错码和逐段单独查时一样。`generation-knowledge-batch-reads.test.ts` 守着查库次数、顺序和报错码。
  - 资料副本的过期检查不批量做，也不缓存结论，核对到哪一段就查那一段所属的副本；缓存的只是文档行和完整性核对。一次全查完，最后一份从检查到用上就隔得更久，外部程序在这中间改副本会漏掉；几份大资料的核对也会连成一段，主进程停顿变长。
  - 选中的几份资料要同时留在内存里，量随选中的份数涨，不随章数涨。5 段落在 5 份各 200 万字的资料里，重排后冻结的峰值增量由 89 MB 变成 140 MB。
  - 列表用 `IN`，不用 OR 链（ADR-0040 记了 OR 链的原生栈风险）。version 1 的 `topK` 最大 100；version 2 写章快照最多 21 段（创作资料 16 段、定稿章节 5 段）。200 万字的库上，100 个 id 的 `IN` 约 40 毫秒，10 万个也没有崩溃，但要 39 秒。

### 模型在一次回复里自己重写（#1327）

- 现象：DeepSeek V4.1 Flash 有时在一次回复里先写一遍，自己盘算字数和改法，再给一个单独的 `</think>`，后面才是定稿。540 条真实回复里有 14 条，标记后都是完整定稿。过滤器只删标签，前面那些就进了草稿。修稿 240 条里有 3 条，都是直接修稿；不处理时两条因「明显重复段落」整稿作废，一条存下两遍。
- 设定、架构、大纲、文风分析和短细纲也会。中文 780 条里有 3 条，英文 180 条里 0 条：单项生成写作风格 1/60、大纲 1/60、短细纲 1/60，标记后都是完整的一遍；其余五项设定单项生成（含全局写作要求）各 60 条、故事前提和世界观各 120 条、文风分析 60 条都是 0 条，走同一个清洗入口，一起接上。大纲那条的定稿和盘算粘在一行，格式校验认不出，会整段存进大纲。没有标记的盘算只见到 1 条，也是大纲，被格式校验挡下重写，没有规则去猜。
- `VisibleStreamFilter` 记下第一个单独的 `</think>` 在可见文字里的位置，叫定稿起点。之前出现过 `<think>` 就不记：那时前面的文字没有证据是草稿。
- 起点存在产物的 `finalStart` 上，和其后的文字在同一次快照里落盘，写过不能改。产物原文不删不改短。只有 `draft-visible-text.ts` 的 `MIN_FINAL_UNITS` 列出的用途记它，其他生成的产物不多这一项。
- 产物上加字段时，要同时改 `project-archive-service.ts` 的 `projectArtifact`：它只认列出的键，多一个就导不出备份。
- 合稿算法 `draft-visible-v3` 按起点取定稿，v1、v2 不取。算法名记在合稿收据里，恢复时沿用，所以升级前写的稿子文本和哈希都不变。
- 哪些合稿算法按起点取，只看 `draft-visible-text.ts` 的 `SPLITS_REPLY`。它按类型列全所有算法，加新版本漏写一行会编译不过。
- 修稿的算法名仍是 `visible-append-v1`，没有升版：
  - 升级前的修稿产物没有起点，取出来逐字不变。写到一半的修稿升级后接着写，旧的那段不变，新的一段才按起点取，算法名也不会对不上。
  - v1.5.6 打开新版写的作品（实测）：能打开，正文和修稿照常读。作品里有带起点的产物时，导出整部作品会被拒，写章产物按代码也一样；升回新版再导出。升版会让旧版连没重写过的按意见修稿也验不过，所以不升。
- 大纲和架构同理（v1.5.6 源码实测）：带起点的作品能打开，设定和大纲照常读，导出整部作品会被拒；写到一半又带起点的大纲，旧版的可恢复列表里没有它，升回新版就有、能接着写完，列表里其他大纲照常。写到一半的章节，不管有没有起点，v1.5.6 都续不了：写章带的是第 2 版知识快照，旧版点「沿原细纲继续写稿」直接报意外错误，不发请求；升回新版能接着写，用的仍是细纲定稿（新旧应用实机接力）。已存的草稿不受影响。例外只在 #1345 合并前的开发版：短细纲写完、正文没开始时拿它接着写，再换回新版，这次任务接不上；恢复卡里能复制已写的正文，点「写作此章」能重新生成（实机）。没有起点的作品，旧版导出和恢复都不变。
- 合稿文字有三处各自重算并比对，必须同一条规则（流式显示和恢复卡也调 `splitDraftReply`，只影响显示，不参与比对）：渲染端 `base-command.ts` 合稿（先按起点取，再去标签和首尾空白，顺序反了下标会错位）、主进程 `generation-run-repository.ts` 核对、`m03-review-cycle.ts` 验审稿循环。
- 起点后太短就留全文：多半不是一份完整的定稿，留着多余的字比丢正文好。被截断的回复用同一条规则。下限按用途写在 `MIN_FINAL_UNITS`，英文按词数：
  - 300：写章、修稿、故事前提（提示词要 300 到 500 字）、世界观（实测最短 1394 字）。
  - 100：设定单项生成里除全局写作要求外的五项，和文风分析（提示词要 100 到 150 字以上，中文实测最短 221 字，英文 127 词）、大纲的一章、短细纲（实测最短 237 字）。
  - 40：全局写作要求。它限 600 字符以内，英文实测 75 到 151 词、中位 92，用 100 多半换不了。
- 章节要点、审稿和各种 JSON 输出不在表里：章节要点请求时关了思考，240 条里 0 条；JSON 只取唯一一个完整对象，前面夹着的文字本来就进不去。
- 大纲逐章取定稿：判断这一章合不合格（`plotOutlineFrom`）和合稿（`visibleComposition`）都按起点取。短细纲没有合稿，主进程给正文请求用的那份和渲染端写进提示词的那份都按起点取，对不上就不让写正文。
- 恢复卡分两种：能勾选续接的片段显示合稿会用的文字，和勾选后的结果一致；不能勾选的（写到一半断开、草稿保存后又改过）显示原文全文，因为那时没有运行卡片那一行，作者只能从这里找回先写的一遍。
- 「已用重写后的文字」那一行和显示的文字同进同退：失败或取消时卡片留着最后显示的文字，那一行也留着。点停止后两者一起冻结（`workflow-store.ts`），迟到的快照都不收。断流在应用里是返回一份没写完的结果，不是抛错，单测要按这个形状写。没通过检查或取消过的，恢复卡给原文全文；保存失败但还能恢复的，恢复卡只给重写后的文字，存成后在运行侧页能点开原文。
- 收据的 `replacedReplies` 是读取时从原文算出来的，不落库，只给运行卡片显示。

### 内容被模型服务拦截（#1349）

- 定稿后处理把流里的 `finish_reason` 和 HTTP 400 的拦截码归成同一个 `content_filter` 结束原因。写稿等其他生成遇到 400 拦截仍记 `GENERATION_PROVIDER_FAILED`：批量写稿靠这个码判断停下的批次能不能接着写，改了就接不上。
- 400 只认服务商公开文档里写明的码，按 JSON 字段相等判断，不在正文里找关键词：Azure `error.code` 和 Kimi `error.type` 的 `content_filter`，阿里云百炼的 `data_inspection_failed` 与 `DataInspectionFailed`（这三个码也认没有 `error` 包裹的顶层 `code`），智谱的 `1301`。智谱的是数字码，别家可能撞号，所以还要求说明里有「敏感内容」。
- DeepSeek 的 `Content Exists Risk`、硅基流动的拦截没有公开的码，维持原来的失败说明。查到文档再加。
- 定稿后处理遇到拦截不自动重做：同一个模型再发一次只会再花一次钱。第二次进入时读的是上次的记录，所以拦截要从记录里原样报出来，否则会变成「没拿到结果」。

### 定稿后没完成的步骤（#1349）

- 判断只在 `src/shared/finalization-gap.ts` 的 `finalizationGap`。系统通知、完成提示、右上角和运行侧页都用它。
- 结果记在 `WorkflowRun.finalizeOutcome`。同一章修复后处理之后，原来有缺口的那条历史也换成最新结果，免得一直挂着警告。

### 连接测试的失败说明（#1250 F1）

- `electron/llm/connection-advice.ts` 的 `RULES` 从上到下取第一条命中的，顺序有意义：
  - 明说没钱、明说没有这个模型的返回体排在状态码前面。有的服务商用 403 报余额不足，用 400 报模型不存在，按状态码会让人去查 Key。
  - 429 只含 quota 算太频繁，含 insufficient、balance、余额才算余额。
  - 429 里只有 OpenCode 那句「Free models work in OpenCode」排在太频繁前面：等多久都没用，要换模型。按这句话认，不按 `FreeUsageLimitError` 认，只说额度用完的仍算太频繁。重建索引遇到它立刻停下，不当限额等。
  - OpenCode Go 用 400 说模型被控制台的训练设置挡住，归到「没放行」。
  - 429 以外，只含 `insufficient` 不算余额。它也出现在 `insufficient permissions`（权限）和 `insufficient capacity`（服务商容量）里。
  - 返回体是网页时不看文字规则，网页样式里常有 `text-wrap: balance`。5xx 的网页是网关报错页，不说「填成了官网首页」。
  - 407 排最前，一律用通用说明。代理的认证页也是网页，跟 Base URL 无关。
  - `balance` 前后不能再接字母，免得把 `load balancer` 当成余额。`model` 落在以 `/` 开头的一段里不算，那是服务把请求路径抄了回来。
- 上一条的 407 只在服务自己返回时出现。代理要求登录时拿不到状态码，由 `electron/network-proxy.ts` 的 `proxyFailureCode` 单独认出来。HTTP 代理只能按 undici 报错里的一句话认，所以升级 Electron 或 undici 的 PR 要跑 `scripts/network-proxy-journey.mjs`。
- 建议去填代理只由主进程的 `proxySuggestion` 判断，提示句只看 `suggestProxy`；「设置代理」按钮在代理连不上、代理要求登录时也有。判断用实际装上的代理，开关开着但没填地址也算没用代理。证书错误不提示，因为那时已经连到了对方。
- `src/shared/model-url.ts` 的 `parseModelUrl`：`new URL()` 和 `fetch` 的报错里都带完整地址，里面可能有令牌，会进控制台日志，所以换成不带地址的报错。
- 说明都带 `status` 参数，模板里没用到也要带：`electron/services/usage-stats/events.ts` 的 `connectionFailureOf` 靠它分类。
- `electron/llm/provider-http-failure.ts` 的 `configuredSecrets`：有人把 Key 写在 Base URL 的查询串或账号密码里，服务又会把请求地址抄进报错，所以返回体也要按这些值脱敏。只认名字像 Key 的参数，`api-version` 这类照原样留。
- `src/components/settings/ModelForm.tsx`：只有用户改字段才清掉测试结果。后台读到上下文窗口时走 `applyChange`，不清，否则刚出来的失败会被自动填表冲掉。

## 构建、打包与仓库配置

### `vite.config.ts`

- `base: './'`：成品用 `BrowserWindow.loadFile()` 经 `file://` 加载页面，资源地址必须相对 `dist/`。改成 `/` 会指到磁盘根目录，打包后白屏。
- 主进程的 `entry` 把每个 worker 单列一个入口：worker 线程只能按文件路径加载，并进 `main` 就找不到文件。
- 主进程产物固定 CommonJS，`better-sqlite3` 这类原生模块才能正常加载。
- 预加载脚本用 `rollupOptions.input` 而不是 `lib.entry`，因为它可能带网页资源。
- `__APP_VERSION__` 从 `package.json` 注入，界面里不写死版本号。
- `test.setupFiles` 固定测试文案的语言，不跟 CI 机器的系统语言走。
- `test.globalSetup` 先编译 Windows 安全文件层的 helper，用到真实文件层的测试才跑得起来。
- `testTimeout`、`hookTimeout` 为 60 秒：托管 Windows 机器偶发 15 到 25 秒的磁盘卡顿（#582、#592），时限取约两倍。
- `test.exclude`：本地旧工作树和 pnpm 缓存里有旧版本测试，不是当前源码。`docs/plans/**` 的冻结脚本保留自己的 Node 入口，由 `quality-modernization-run.test.mjs` 显式执行。

### `vitest.browser.config.ts`、`vitest.settings-browser.config.ts`

- `freeLoopbackPort`：Vitest 把端口 0 当作没设，退回固定的 63315；Windows 的 HNS 又可能占住任何固定高端口。所以先向系统要一个空闲端口。
- `browserLocale` 固定中文，不跟机器的系统语言走。设 `AI_NOVEL_VITEST_LOCALE=en-US` 可以在本机复现英文机器上的失败，此时断言中文文案的用例会失败，属于预期。
- 设置页的少数用例需要真实浏览器，单独一份配置，常规 Node 测试才不会启动 Playwright。

### 打包与依赖

- `electron-builder.json5` 的 `npmRebuild: false`：`better-sqlite3` 13 从 `prebuilds/` 加载 Node-API 二进制。默认的重建会按 `binding.gyp` 再编一遍，编出的文件不会被加载。
- `pnpm-workspace.yaml` 把 `better-sqlite3` 的构建设为不允许：允许时 pnpm 不看 `gypfile: false`，照样跑 `node-gyp rebuild`。
- `productName` 与 `shortcutName` 只改显示名。安装目录、注册表键、设置目录、更新缓存都不随它变，见 [ADR-0022](../adr/0022-product-name-shutong-keeps-legacy-identity.md)。从旧名升级时，旧卸载程序按注册表里的旧快捷方式名删掉旧的，新安装程序再按新名建，不会多出一份（按 app-builder-lib 26.15.3 的 NSIS 模板核实，升级它时要重新核）。
- `.npmrc`：默认用官方 registry，国内镜像在本机或 CI 自己覆盖，不写进仓库。Electron 与 electron-builder 的二进制也用官方源。`shamefully-hoist` 与 `auto-install-peers` 是给 electron-builder 收集依赖用的。
- `.gitattributes`：源码和发布契约在各平台逐字节一致，只有 Windows 命令脚本用 CRLF。`docs/plans/` 下几个冻结的规划包带逐字节清单，保留原换行，规范化会让审计失效。
- `.gitignore`：内部代理指令、本地审查输出、编译状态不发布；浏览器测试失败时的截图不入库。
- `.coderabbit.yaml` 只排除纯文档路径。代理指令（`.claude`、`.agents`、`SKILL.md`）与 `.release/**` 照常审查。
- `index.html` 的内联脚本在样式加载前给 `html` 加主题 class，并写入 `--loader-bg` 给启动加载器用，全局变量才立刻生效。它同步读取主题，挪到打包后的模块里，加载页和主界面的背景色会闪跳。

### `.github/workflows/pr-ci.yml`

- 基线检查用基准提交上的脚本，PR 不能用自己改过的检查脚本判自己。只有引入脚本的那个 PR，基准上还没有它，才用自己的。
- `pnpm_config_package_import_method: copy`：CI 的 D 盘是 ReFS，原生 `realpath` 会把硬链接解析回 pnpm store，`tsc` 就找不到相邻依赖（#1009）。

## 发版、评估与检查脚本

### 发版

- `.release/scripts/release-artifact-retention.mjs` 只在发布之后清理产物，从不创建或修改 Release。记录过的产物已经不在时直接跳过，重跑才安全。
- `.release/scripts/validate-release-profile.mjs` 的 `PLATFORM_NAMES`：一个平台键就是一个资格单位，不只是操作系统。两种 macOS 架构要分开验收，合并后运行号、产物和签名收据会互相顶替。
- `scripts/smoke-win-installer.ps1` 的任务目录用非递归 `mkdir` 建：已存在就失败，不会复用或覆盖别人的目录。
- 同文件按字节读 JSON 再转 UTF-8：Windows PowerShell 5.1 的 `Get-Content` 把没有 BOM 的 UTF-8 当作系统代码页，中文会乱码，`ConvertFrom-Json` 可能失败。
- `[void]$process.Handle`：子进程退出后 PowerShell 可能丢掉原生句柄，`WaitForExit()` 之后 `ExitCode` 仍是空的。要在它活着时先取一次句柄。
- 静默期结束后再调用一次 `Assert-NoNewInstallerErrorWindow`，才接受安装程序的退出。少了这一次，最后一刻弹出的错误窗口会漏掉。
- 打包后的探针只收一个现生成的一次性令牌，环境变量里也要有同一个，不收任何路径，不是通用命令。主进程在探针里替换了 `shell.openExternal`，不会真的打开浏览器，也不依赖网络。
- v0.2.5 夹具与它的收据含义不要改：`{project}\.vela\vela.db`，11 张旧表加代表性记录。
- 升级验证时旧根目录仍要被 `project:open` 拒绝，只能导入成新副本（[ADR-0020](../adr/0020-legacy-project-copy-import.md)）。
- 卸载时从产品名推出卸载程序与 exe：安装没完成时，留下的可能是升级前的旧版本，文件还是旧名。
- `scripts/windows-in-app-update-e2e.ps1` 由 `windows-in-app-update-e2e.mjs` 启动。后者先开 `monitor-win-release-gate.ps1`，再放行这个进程，安装助手的判定才保持「查不清就失败」。单独运行 ps1 没有这层保护。
- `scripts/monitor-win-release-gate.ps1` 的判定原则见 [ADR-0039](../adr/0039-windows-release-gate-process-monitor.md)，下面只记实现：
  - 改一个字节就要同步改 `electron/__tests__/package-contract.test.ts` 里的 sha256（换行归一后算）。它由 Windows PowerShell 5.1 运行，文件要留着 BOM。
  - `JobProcessEvent`：启动事件要么 `Retained`（键、启动时间、镜像、父 PID 齐全），要么 `Unretained` 并写明失败在哪一步，没有只认出一半的。
  - `ProcessReader.Read` 先读命令行：进程退出后，启动时间、父 PID、镜像名还能从句柄读到，命令行读不到。重试用 `Thread.Yield`，把核让给还在填 PEB 的普通优先级进程。换成 `Sleep(1)`，最高优先级的泵线程会停一个时钟周期。
  - 泵线程用 `ThreadPriority.Highest`：抢不到 CPU，短命的 NSIS 探测进程要到退出后才被打开。`members` 只有泵线程读写，它停下时关掉全部句柄。
  - 泵线程里的异常转成 `MonitorError` 事件：从后台线程抛出去会直接结束 PowerShell 宿主，留不下失败状态。
  - 绑定父进程：留着句柄的父进程，PID 不会被复用，它的启动事件也先于子进程出队。启动时间晚于子进程的「父进程」是复用的 PID，不绑定。
  - 根进程的 `RetainLatencyMicroseconds` 留空：它在 Job 之前就启动了，算出来的延迟没有意义。
  - `Get-AiNovelGateControl` 读失败就返回空：Node 可能正写到一半，下一轮再读。
  - `Stop-AiNovelGateAtomicJob` 失败不报：监视器出错后 Job 可能已空或已关，后面还会按 PID 清理一次。
  - 升级时新旧两个产品名都要认（[ADR-0022](../adr/0022-product-name-shutong-keeps-legacy-identity.md)）：新安装程序会调起旧卸载程序，两者各查自己的 exe 名。
  - `Get-AiNovelGateNsisCmdProcessCheckVariant` 返回新对象：变体表由所有调用方共用，不能改。
  - `Get-AiNovelGateNsisFilterNoMatchVerdict`：过滤进程没读到自己的命令行时，按父 `cmd.exe` 已验证的命令行判。它的命令行本来就由 `cmd.exe` 重建，只有几毫秒就退出的才会漏读。
  - `Get-AiNovelGateUnobservableNsisProcessCheckReason`：探测进程起的 `cmd.exe` 以 1 退出、命令行又没读到时，和正常的否定分不开，所以算「不可观测」并阻断。它的 `find`、`findstr` 子进程同理。
  - 延后的进程失败有期限：启动器读过结果才发 `step-complete`，坏掉的启动器可能一直不发，到期就判失败。
- `scripts/__tests__/release-win-verify.test.ts` 的等待（#1295）：
  - 等监视器状态时，只要它还在运行、没到别的终态就继续等；它退出或到了别的终态就立刻抛错，附状态和 stderr。90 秒上限只防挂死。满载时见过就绪超过 30 秒。
  - 两条前置失败用例的进程上限取编排脚本等就绪的 30 秒，超时只能抓到「一直等不到」。标记写失败那条已经启动了监视器，编排脚本若先等到就绪再停，几秒就结束，不会超时，所以另外断言 `status.json` 没出现、失败记录里 `monitorStatus` 是 `null`。
  - 清理时的进程快照要起 PowerShell 查 CIM，CPU 满载时实测 17 次，中位 12.5 秒、最长 19.6 秒。它一失败夹具目录就留下，所以断言清理没有报错，失败原因会直接写出来。
  - 子孙进程先写就绪文件，等根进程退出后才放行，退出了才发 `step-complete`。监视器从这一刻起只给遗留进程 5 秒。等就绪文件由测试计时，到 90 秒报错并进入清理。
  - 立刻退出的子孙进程另有一条用例：根进程用 `[Process]::Start` 起它，一直握着句柄，又共用控制台，不会多出一个没人握句柄的 `conhost.exe`，所以监视器晚 2 秒才打开也能读到退出码。等事件记录里出现 37 才放行根进程。换成 `Start-Process` 开新窗口，监视器慢时会因为打不开 `conhost.exe` 报 `unobservable-member`，用例就会误报。
  - 终止 Job 的用例在清理后立即断言子孙进程不在。它的工作目录就是夹具目录，目录能删掉就说明它已退出（实测 150 次，目录删掉时进程都已不在）。
  - 清理遗留监视器的两条用例不量墙钟：已是 `failed` 的目录断言没有登记任何定时器；只有控制文件的目录冻结时钟，499 毫秒时仍在等，500 毫秒判未解决。
  - 监视器的 Job 没有「关句柄就终止」的标志。先等它处理 `stop` 自己退出，直接杀它会留下 Job 里的进程。
- `scripts/redesign/__tests__/drive-kill.test.mjs` 冻结 `Date` 来验上限：应用被杀后推进到 1999 毫秒仍在等，到 2000 毫秒才报错。`kill()` 强杀前要起 PowerShell 查一遍进程，这一步不受 `timeoutMs` 约束，满载时要十几秒，量墙钟就会误报。这一步抛错时用例立刻写出原始错误，不再等到超时。

### 检查脚本

- `scripts/check-baseline-shrink.mjs`：名单只减不增，与基准提交比较，拿不到基准提交就失败。按每个文件的合计比较，种类互换不算新增。
- `scripts/vitest-worker-diagnostics.cjs` 的空 `catch`：不能再往 `process.stderr` 报。断管时它会异步抛出没人接的 `EPIPE`，vitest 以 1 退出。
- `test/guards.ts` 的 `NAMED_GUARD_TESTS`：这些测试不经 `repoSourceFiles()` 扫源码，按 import 推断不出来，但守着跨模块的不变式，要手工列进来。
- `test/helpers/legacy-failure-scan.ts` 防止旧失败约定回来（#845，见 ADR-0042）：删掉的名字、目录键再出现就失败。带 `legacy` 键的对象写在哪都算，只豁免还带别的具名键的对照表。`failureRewrites` 找的是造完错误之后再改 `code`、`message` 的写法。

### 评估与生成验收

- `draft-generation-startup-acceptance.mjs`、`generation-owner-startup-acceptance.mjs` 的 `rejectsWithMainCode`：作者端只收到通用码，原码要从主进程日志核对。
- `scripts/fixtures/quality-modernization-production.fixture.mjs`：长设定只在预注册语义源里存在的场景才带，作为作者资料进入受预算的必需材料。场景 `revision` 登记的附加行只加到作者世界设定，其余字节不变，否则与预注册的输入对不上。
- 同文件：`accepted` 是实验终点，不是定稿，每次使用前都重读真实行。开发用的传输只走产品已有的恢复分支，真实与冻结的请求不进去。恢复案要在副本里重新定稿后才登记后处理，否则只会读回恢复前冻结的旧效果。
- `scripts/real-provider-generation-qualification.mjs`：先用 `--dry-run` 准备，不花钱。真实执行还要求环境变量里的确认值和 Gemini 密钥；密钥来自父进程环境或剪贴板（`--gemini-key-source=clipboard`），不接受命令行参数。脚本不往磁盘写证据。

## 脚本用法

### 品牌资产

做法见 [ADR-0036](../adr/0036-brand-asset-generation-scripts.md)。

- `npx electron scripts/brand/build-app-icons.mjs`：从 `docs/assets/brand/pagekin-icon.svg` 生成 `build/` 下的 `icon.ico`、`icon.icns`、`icon.png`。失败时退出 1，一个图标也不写。
- `node scripts/brand/paper-ink-tokens.mjs [--write|--check]`：不带参数打印令牌表；`--write` 写进 `docs/brand/README.md` 和根目录 `DESIGN.md` 的标记之间；`--check` 在任一处与源码不一致、链接或 `@` 引用失效、`DESIGN.md` 引用了不存在的令牌时退出 1，`pnpm lint` 和纯文档 PR 的检查都会跑它。`tokens.css` 只接受浅色、可选的英文 `:lang(en)`、深色三条规则，按这个顺序写；文档链接只接受行内链接与 HTML 的 `src`、`href`，其余写法都报错。

### 知识库检索评估

- `node scripts/eval/knowledge-rerank.mjs run --group <fts|vector> [--rerank <identity|bge-reranker-v2-m3>] --out <收据.json>`：跑一组。`vector` 和真实重排要环境变量 `SILICONFLOW_API_KEY`；`--rerank` 在同一组候选上比较重排与原序。
- `… compare <基准.json> <对照.json> --out <比较.json>` 比两份收据；`… aggregate <重复1.json> <重复2.json> … --out <汇总.json>` 汇总同一条件的重复，给出均值、波动和逐条判定。背景见 [ADR-0040](../adr/0040-knowledge-and-continuity-evaluation-scripts.md)。

### 定稿与大部头计时

- `scripts/redesign/fspeed-scenarios.mjs`（#702）的环境变量：`FSPEED_CHAPTERS` 只定稿这些章（`3-10` 或 `3,5,7`；默认假模型 3-6，真实模型 3-23）；`FSPEED_LOG` 每章追加一行 JSON，中途失败也不丢；`FSPEED_TEXT` 换一份正文，模块导出 `CHAPTERS` 或 `PROBE_CHAPTERS`。夹具每章只有两三百字，比真实章节短得多；换了正文就不按预埋项初筛。修改前的对照用 `--app-root` 指向旧构建，场景文件仍用当前的。
- `scripts/redesign/perf702-scenarios.mjs`：N 章已定稿正文（每章约 3000 字）、200 章蓝图、12 位角色。`perf702-review-cycle` 每章走完审稿、修稿、合并、复核、定稿。
- 它的环境变量：
  `PERF702_PROFILE_DIR` 是 CPU profile 的目录，`PERF702_PROFILE` 是标签的正则，只录匹配的操作，报出的耗时只取不录 profile 的会话；
  `PERF702_LOG` 每个操作追加一行 JSON；
  `PERF702_SAVE` 在 `PERF702_CHECKPOINTS`（默认 10,50,112）章处退出应用，把作品存到 `<SAVE>/<章数>/projects/盐湖`；
  `PERF702_FIXTURE` 是夹具的上层目录，`perf702-reuse` 从 `<FIXTURE>/projects/盐湖` 复制作品，所以要用上面存下的一份就填 `<SAVE>/112`，不要填作品目录本身；`PERF702_FINALIZED` 是它的定稿章数（默认 112）；
  `PERF702_BLUEPRINTS` 是新造作品的蓝图条数；
  `PERF702_SQL=0` 不包 SQL 账本，用来量账本本身的开销。
- `node scripts/redesign/perf702-aggregate.mjs <timing.jsonl> …`：按「章数-操作」给出中位数、范围、次数和主进程账本的中位数。分组键去掉轮次和争用记录末尾的序号，批次的章号范围是不同的操作，不去。
- `node scripts/redesign/perf702-profile-summary.mjs <a.cpuprofile> … [--top 25]`：按函数汇总自耗时与含子调用耗时。
- `bash scripts/redesign/perf702-run.sh <快照目录> <输出目录> [轮数，默认 2]`：10、50、112 章快照交替计时，再按蓝图条数计时，最后各录一份 profile。
- `bash scripts/redesign/perf702-run2.sh <手动快照目录> <批量快照目录> <输出目录>`：手动写法快照交替计时，证明主进程阻塞（先不录、再录 profile），并量 AI 生成 50、200 章蓝图。

### README 截图

- `node scripts/redesign/drive.mjs --scenario <场景> [--theme dark] --out <目录>`，场景是 `readme-<zh|en>`、`readme-hero-<zh|en>` 或 `readme-<timeline|check|annotate|trash>-<zh|en>`。数据用公开 IPC 预置，模型走本机假服务，英文界面配英文作品。

## 测试与实机场景的夹具

### 实机场景（`scripts/redesign/`）

- 几个场景守的行为：`err914` 看运行步骤名跟着当前界面语言走（#914）；`errd` 看英文界面下大纲途中改模型，失败卡给出「去架构页重新生成」，不露码；`errf` 看导入停下的说明按运行开始时的语言写，之后切语言不变；`prh2ja` 看日文界面三处失败不露码、不夹中文。`prh2ja` 的失败是夹具造的：更新检查与清空靠替换主进程处理函数，蓝图保存靠样书库里的触发器。
- `f555` 预置的作品去掉了蓝图：导入当前项目只补没有蓝图的章（#855），留着蓝图，这些章会被跳过。
- `i897` 直接回 `IPC_HANDLER_FAILED`：`handle()` 会把主进程原文换成它，这才是作者实际收到的失败。
- `m33chap`、`m33gen1` 的触发器要等作品打开后再加。打开作品时会核对库结构，先加就打不开。
- `m33gen2a`、`m33gen2b` 只伪造入参，让主进程真的拒绝，失败仍走 `handle()`。用完要还原 `generation:execute`，同一轮后面的场景才能照常生成。
- `prh1` 的夹具用缺字段而不是坏 JSON：坏 JSON 在主进程先失败，到不了渲染端的诊断。
- `rdx3` 撑高失败说明区：说明只有一句，不撑高，提示的上下沿就被退出确认挡住，看不出谁在上面。

### 单元与浏览器测试

- `scripts/__tests__/smoke-win-installer.test.ts`：`deleteWithLegacySemantics` 模拟不支持 POSIX 删除的卷，句柄没关时文件名仍留在目录里（#996）。`removeFixtureTree` 要重试：ReFS 上刚执行过的 `electron.exe` 过几秒才删得掉（#1010）。`Node` 26 的 `rmSync` 只报根目录，所以看 `electron.exe` 还在不在，不看错误里的路径。
- 失败说明的几处测试都断言「原文不显示」：续导入面板的 `last_error`、运行只存 `failure`（#845）、旧版本记下的中文原因、回收站结果里的 `error`。认不出的失败与没有原因一样，给通用说明。
- `src/i18n/__tests__/ja-copied-english.test.ts` 的 `PROPER_NOUNS`：日文界面本来就照写英文的品牌名、文件格式、模型参数名。普通句子不要加进来。
- `src/services/__tests__/export-failure-copy.test.ts`：`db:draft-export-snapshot` 的读通道原样重抛主进程的异常，所以用带通道前缀的原文造失败。
- `context-length-failure.test.ts` 的 `failedDraft` 照 `workflow-store` 造运行：失败后只存认得出的码。
- 夹具里故意吞掉的失败：`import-generation-fixture.ts` 里已模拟崩溃的 owner 不再收尾；`main-generation-owner.test.ts` 注入的磁盘错误会留下没写完的尾巴；`vector-migration-snapshot.test.ts` 的诊断输出写不出去，不能改变测试结果。
- `src/stores/__tests__/workflow-store-pause.test.ts` 显式提供桌面桥接，未知调用仍拒绝。给默认返回值会掩盖漏接的 IPC。
- 同文件：作者取消时，停下的那一步和整次运行都记已取消，不记失败。批量创作、写作、审稿、修稿、定稿走同一个步骤循环，执行器照常返回或抛出「已取消」都要覆盖。
- 同文件的卡点：`holdSkillSnapshot` 卡在运行已出现、上下文未就绪的时刻；`heldCancellationRequest` 由测试决定取消何时落盘；`projectSwitchWait` 等活动列表清空，它每 50ms 轮询一次，过几轮还没返回就是还在等（`afterSeveralPolls`）。
