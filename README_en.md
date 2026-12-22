<div align="center">

**English** | [中文](README.md) | [日本語](README_ja.md)

<img src="docs/assets/brand/pagekin-icon-256.png" width="96" height="96" alt="Pagekin logo: a sheet of paper with a curled corner and two round eyes" />

# Pagekin

**Open-source AI software for long novels, where the author stays in charge: you write, Pagekin assists.**

Free · Windows / macOS / Linux (preview) · Your books stay on your computer · Bring your own model (DeepSeek, OpenAI, Gemini, or a local model with Ollama)

<a href="https://github.com/EthanYoQ/Pagekin/releases/latest"><img src="https://img.shields.io/badge/Free%20download-Windows%20%7C%20macOS%20%7C%20Linux%20(preview)-2b4c8c?style=for-the-badge" alt="Free download for Windows, macOS, and Linux (preview)" /></a>
<a href="https://github.com/EthanYoQ/Pagekin"><img src="https://img.shields.io/github/stars/EthanYoQ/Pagekin?style=for-the-badge&logo=github&label=Star&color=e3a008" alt="Star Pagekin on GitHub" /></a>

<p>
  <a href="https://trendshift.io/repositories/90923?utm_source=repository-badge&amp;utm_medium=badge&amp;utm_campaign=badge-repository-90923" target="_blank" rel="noopener noreferrer">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://trendshift.io/api/badge/repositories/90923?theme=dark" />
      <img src="https://trendshift.io/api/badge/repositories/90923" alt="EthanYoQ/Pagekin — GitHub Trending (TypeScript) #12 Repository of the Day | Trendshift" width="250" height="55" />
    </picture>
  </a>
</p>

<sub>Formerly “AI Novel Writer”. Chinese name: 书童, “the scholar’s page”.</sub>

</div>

<p align="center">
  <img src="docs/assets/readme/pagekin-hero-en.webp" alt="Pagekin interface: library, chapter view, character timeline, blueprint AI check, annotation revision, and run sheet" width="100%" />
</p>

> [!TIP]
> **Star Pagekin (top right) to save it for later.** Your star also helps other novelists find it on GitHub. For release notifications, choose Watch → Custom → Releases.

## Why Pagekin

**If you write fiction:**

- **You decide every step.** AI drafts, revisions are compared with your text paragraph by paragraph, and nothing overwrites your words without your OK.
- **At chapter 100, it still remembers chapter 3.** Character state is tracked chapter by chapter, story threads remind you when they are due, and chapter blueprints plan each chapter before drafting.
- **Install and write.** Download the installer, add a model (a cloud API key or a local Ollama address), and start a book. You can also import a manuscript and keep going.

**If you build AI tools:**

- **A product view:** AI for long fiction should not generate a book in one click. The author should lead every step.
- **Open-source long-form state management:** chapter blueprints, character state and relationships you can rewind by chapter, and story threads with due chapters. Each chapter gets the context it needs instead of one ever-growing chat.
- **Local-first, any model:** books live in your book folder and a local SQLite database. OpenAI-compatible, OpenAI Responses, Gemini, and Anthropic protocols are supported, and Ollama runs everything locally. GPL-3.0.

## Get started in three steps

1. Download the installer for your system from [Releases](https://github.com/EthanYoQ/Pagekin/releases/latest) (on Windows you can also run `winget install --id EthanYoQ.Pagekin --exact --source winget`). If the app won't open, see the [installation guide](docs/guide/install.en.md).
2. In Settings, add a model: provider, model name, and API key, or your local Ollama address.
3. Start a book and work through Setup → Architecture → Blueprint → Manuscript.

<details>
<summary><b>Installers and system warnings</b></summary>

| System | Installer |
| --- | --- |
| Windows x64 | `ai-novel-writer-setup-<version>.exe` |
| macOS Apple Silicon (M1 to M4 and later) | `ai-novel-writer-mac-arm64-<version>-installer.dmg` |
| macOS Intel | `ai-novel-writer-mac-x64-<version>-installer.dmg` |
| Ubuntu 24.04 (preview, x64) | `ai-novel-writer-linux-x64-<version>.deb` |

The Windows installer is not code-signed, so Windows may warn about an unknown publisher. Mac installers are ad-hoc signed, with no Developer ID signature, and not notarized, so Gatekeeper may block them. Check that the installer came from this project's official GitHub Release before you allow it. Steps are in [Download and install](docs/guide/install.en.md). The Linux deb is also unsigned and has no in-app updates.

</details>

No model yet? [Try a two-chapter manuscript](https://www.orz.md/en/ai-novel-writer/#manuscript-import) or [watch the Grayglass demo](https://www.orz.md/en/ai-novel-writer/watch/grayglass/).

## Docs

| To learn about | Go to |
| --- | --- |
| Every feature (library, breakdown and imitation, blueprints, character timeline, story threads, review and revision, annotations, trash, knowledge base, writing skills) | [Feature guide](docs/guide/features.en.md) |
| Supported models and running Ollama locally | [Models and services](docs/guide/models.en.md) |
| Installing, updating, and unsigned-installer warnings | [Download and install](docs/guide/install.en.md) |
| Where your data lives, what is sent where, and offline use | [Data, privacy, and FAQ](docs/guide/faq.en.md) |
| Website and video tutorials | [Pagekin website](https://www.orz.md/en/ai-novel-writer/) |

<details>
<summary><b>FAQ</b></summary>

**Is Pagekin free?** Yes, it is open source under GPL-3.0. You pay your model provider directly for cloud models; local models with Ollama cost nothing.

**Is my writing uploaded?** Your books are stored on your computer. Steps that need a model, such as drafting and review, send the relevant text to the model service you configured. When you import material into the knowledge base, import a reference novel for breakdown and imitation, finalize a chapter, or check or rebuild the vector index, the passages involved go to the retrieval model. When it searches, the query (taken from the chapter blueprint and any search terms you enter; when revising, also your instructions and the review notes you selected) goes to the retrieval model, and the query and the passages found go to the reranking model if you set one. Without a retrieval model, a default model marked for embeddings is used instead. WebDAV backup uploads an archive of your book when you connect WebDAV and start a backup. To write offline, keep the default, stage, retrieval, and reranking models on your computer or LAN. If you set no retrieval or reranking model and the default model is not marked for embeddings, search uses local full-text search and needs no network. Pagekin has a voluntary Software Improvement Program. Only the Chinese interface asks, and it starts only after you select "参与" (Join) or turn it on yourself in Settings. After you join, Pagekin sends your feature usage anonymously once a week, with a few general facts such as the version and the system, plus a few progress reports for new users. It does not send your writing, book titles, prompts, file paths, or API keys, and you can leave in Settings at any time. For the full list, see [What does the Software Improvement Program send?](docs/guide/faq.en.md#what-does-the-software-improvement-program-send) For everything else, see [Data and privacy](docs/guide/faq.en.md).

**How long can a novel be? Will it contradict itself?** You set the chapter count; there is no fixed limit. For each chapter, AI gets its blueprint, characters, worldbuilding, earlier summaries, the previous chapter, due story threads, and related passages found in the knowledge base, not the whole book. Character state is read for that chapter. Once a character timeline exists, "AI check" compares saved, unfinalized blueprints with it.

**Can I import a novel I already started?** Yes. In the library, open "Novel breakdown & imitation", import a .txt, .md, or .epub file as "My manuscript", and continue from the next chapter.

</details>

## Community

[GitHub Discussions](https://github.com/EthanYoQ/Pagekin/discussions) · [Report a bug or request a feature](https://github.com/EthanYoQ/Pagekin/issues) · [Release notes](https://github.com/EthanYoQ/Pagekin/releases)

To contribute, read [the contribution guide](CONTRIBUTING_en.md), which covers building from source.

## Star history

If Pagekin is useful to you, a star (top right) adds one more point to this curve.

<a href="https://star-history.com/#EthanYoQ/Pagekin&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date&theme=dark" />
    <img alt="Pagekin star history" src="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date" />
  </picture>
</a>

## License

The desktop app is open source under [GPL-3.0](LICENSE) and maintained by EthanYoQ. The frozen DeepSeek Harness plugin (MIT) is described in [its README](plugins/dsh-ai-novel-writer/README.md).
