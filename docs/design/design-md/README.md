# DESIGN.md 规范的原文

书童的设计规则写在仓库根目录的 [`DESIGN.md`](../../../DESIGN.md)。它的写法遵守 Google 开源的 DESIGN.md 规范。规范只规定这份文件怎么写，不规定界面用什么风格。本目录留一份规范原文，查格式时不用联网。

| 文件 | 内容 |
| --- | --- |
| [`spec.md`](spec.md) | 规范全文，原样复制，不改。文件头的 `bun run spec:gen` 是上游仓库的命令，这里用不到 |
| [`LICENSE`](LICENSE) | 规范的许可证，Apache-2.0，原样复制。只管本目录的 `spec.md`，不改变书童自己的许可证 |

- 来源：<https://github.com/google-labs-code/design.md>，文件是 `docs/spec.md` 和 `LICENSE`。
- 提交：`326ec860e51fce0241ce4d750df0fe880a374759`。
- `spec.md` 的 SHA-256：`8cb9671805be22b27ab12e4613312682716115fd40d6b17b5152dc11e9c99f7a`。
- `LICENSE` 的 SHA-256：`1bdd03995456d191707e379eb06ceac20cf30d520bec90c97c2b6d220906c66e`。
- 规范版本 alpha，对应 npm 包 `@google/design.md` 0.5.0。

## 检查 DESIGN.md

改过 `DESIGN.md` 就跑这两条。第二条也在 `pnpm lint` 里，第一条要手工跑。

```sh
npx -p @google/design.md@0.5.0 designmd lint DESIGN.md
node scripts/brand/paper-ink-tokens.mjs --check
```

第一条不能有 error。下面三类 warning 是工具的限制，可以留：

- `orphaned-tokens` 报 `colors.dark.*`。规范的组件只能写一套颜色，不分深浅。本项目的组件按浅色写，深色的同名值就显得没人引用。
- `orphaned-tokens` 报 `edge`、`edge-strong`、`accent-line`、`danger-line`。它们是边线颜色，规范的组件没有边线这一项。
- `contrast-ratio` 报带透明度的底色，例如输入框、悬停、选中和禁用。工具把半透明色当成不透明色来算。叠到外框、面板、纸面上重算后，除禁用按钮外，两套主题都不低于 4.5:1。禁用控件不受这条要求约束。

出现别的 warning，就按提示改。

## 更新规范

1. 选定上游的一个提交，用它的 `docs/spec.md` 和 `LICENSE` 覆盖本目录的同名文件。上游若新增 `NOTICE`，一并复制。
2. 改上面的提交号、两个 SHA-256、规范版本和 npm 包版本，并把检查命令里的版本号改成一样。
3. 跑一遍检查命令，按新规范改 `DESIGN.md`。
