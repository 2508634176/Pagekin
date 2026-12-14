# Contribute to Pagekin

## Report a problem

Search the [open and closed issues](https://github.com/EthanYoQ/Pagekin/issues) first. If someone already reported the same behavior, add new evidence to that issue. Ask general setup questions in [Discussions](https://github.com/EthanYoQ/Pagekin/discussions/categories/q-a).

For a new issue, use the [bug or feature form](https://github.com/EthanYoQ/Pagekin/issues/new/choose). Include your version, platform, shortest steps and expected result. Mark unknown settings as unknown. Use an invented sample if the problem involves a book. Remove API keys, tokens, unpublished manuscript text, private paths, personal details, project databases and full logs.

## Make a change

1. Choose an existing issue, or agree on the scope in a new issue before starting. Link it in your pull request.
2. Keep the pull request focused on one problem. Update the same pull request when addressing review feedback.
3. Install Node.js 22.15 or later and the pnpm version in package.json. If pnpm is unavailable, use Corepack or install the version in `packageManager` with npm. For example, run `npm install --global pnpm@11.11.0` for the currently pinned version. Then run `pnpm install --frozen-lockfile`. Follow [Build from source](#build-from-source) below to run the desktop app.
4. Run the checks that cover your change. Use `pnpm run typecheck` for TypeScript, `pnpm test` for the relevant behavior, `pnpm run lint` for code changes, and `pnpm run check:i18n` when editing UI strings. Do not write explanatory comments in code, scripts, styles, workflows, or configuration files. Keep directives that tools read, such as `eslint-disable`, `@ts-expect-error`, and `i18n-exempt`, and license headers. Record the reason in `docs/agents/implementation-notes.md`, or in `docs/adr/` for an irreversible design decision (both in Chinese). PR checks run `node scripts/check-comments.mjs`. Record the exact checks you ran and their results.

Describe what changed for users. Record manual verification steps and their results. If a relevant check was skipped, explain why. If you use AI assistance, read the proposed changes and verify them yourself before submitting. Use `Closes #number` if merging the pull request will resolve the whole issue.

## AI-assisted contributions

If you used AI or an agent on a pull request, its description must state:

- **Model**: name and version.
- **Model provider**: the service you actually called.
- **Harness**: the tool that ran the model, such as Claude Code, Codex CLI or Cursor.

If you used more than one, list each of them.

## Build from source

You need Node.js 22.15 or later and the pnpm version pinned in the repository.

```sh
git clone https://github.com/EthanYoQ/Pagekin.git
cd Pagekin
pnpm install --frozen-lockfile
pnpm dev
```

Official installers are built in GitHub Actions. The Windows x64, macOS Apple Silicon, and macOS Intel installers each pass their own qualification before they are listed in one GitHub Release. The Linux x64 preview deb is built and verified separately, then added to the latest published release. Its source commit can be later than the tag, but it must be on the default branch and stated in the release notes. See [ADR-0016](docs/adr/0016-three-target-release-and-platform-update-actions.md) (in Chinese).

See [`docs/README.md`](docs/README.md) for documentation authority, ADRs, and development rules. Changes to the interface, styles, copy, or motion must follow [`DESIGN.md`](DESIGN.md) (in Chinese). The logo, full token tables, and design files are indexed in the [brand kit](docs/brand/README.md) (in Chinese).

[中文贡献指南](CONTRIBUTING.md)
