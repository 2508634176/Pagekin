**English** | [中文](faq.zh.md)

[← Back to README](../../README_en.md)

# Data, privacy, and FAQ

## Data and privacy

| Data or behavior | Location or destination |
| --- | --- |
| Books, characters, blueprints, drafts, and final chapters | Your book folder and a local SQLite database. |
| Finalized chapters deleted with "Delete manuscript…" | The current book's trash. You can restore them until you delete them permanently. |
| Recovery cards from failed runs | Only in the current book's local database. They never become drafts or final chapters on their own. |
| Imported reference material | Stored in the local book. When you import material on the knowledge-base page, all its passages go to the embedding model for indexing if one is available (including the default model as a fallback). Without one, or if the book's current index does not match that model, the material gets only a local full-text index and is not sent. When AI later uses the knowledge base, such as to draft, review, or revise a chapter or break down an imported novel, the passages found and their file names go to the model in use. If you select "Send and extract" in the character-card dialog, the selected material and its file names go to the model named in that dialog. When a reference novel is imported for breakdown and imitation, its passages go to the embedding model if one is available (including the default model as a fallback). If you select "Check and rebuild vector index" under Settings → Retrieval model, one passage goes to the embedding model for the check. If the index needs a rebuild, every passage in the knowledge base follows. |
| Local model requests | Sent to the local or LAN inference service you configure. |
| Cloud model requests | Prompts and context go to the provider you choose. |
| Knowledge-base import and search | With an embedding model (including the default model as a fallback), passages from material imported on the knowledge-base page, from final chapters, and from reference novels imported for breakdown and imitation, and search queries (taken from the chapter blueprint and any search terms you enter; when revising, also your instructions and the review notes you selected), go to that model. Rebuilding the vector index sends it every passage in the knowledge base. With a reranking model, queries and the retrieved passages go to the reranking model. Without either, search stays local. |
| Model settings and API keys | Stored in the `ai-novel-writer-data` folder of your app data directory (`%APPDATA%\ai-novel-writer-data` on Windows, `~/Library/Application Support/ai-novel-writer-data` on macOS, `~/.config/ai-novel-writer-data` on Linux). Protect your OS account and do not share this folder. |
| Unsaved edits | While you edit, a copy is kept in `unsaved-edits` in the same folder and returned to you when you reopen the book after a power cut or crash. The file is deleted once nothing is left unsaved. |
| App preferences | Stored in the same folder as the model settings. |
| Software Improvement Program | After you join, unsent records are kept in `usage-stats.json` in the same folder and sent to a receiver that runs on Cloudflare. |

Earlier versions kept settings in `~/.vela`. The current version copies them to the folder above at startup and leaves the original untouched.

The app does not provide model accounts, cloud generation, or promotional messages. Update checks read public GitHub Releases. If you join the Software Improvement Program in the Chinese interface, Pagekin also sends your feature usage once a week. See [What does the Software Improvement Program send?](#what-does-the-software-improvement-program-send)

## FAQ

### I installed Pagekin, but it won't open. What should I do?

Find the message you see, and follow the steps in the installation guide:

- Windows says "Windows protected your PC": see [how to continue the installation](install.en.md#windows-protected-your-pc).
- Windows 11 says that Smart App Control blocked Pagekin: see [Smart App Control](install.en.md#smart-app-control-on-windows-11-blocked-pagekin).
- On Windows, you see "Pagekin is missing a file" or "Pagekin’s file helper won’t run", or your antivirus software reports a Pagekin file: the antivirus software may have blocked or deleted a file that Pagekin needs. See [Antivirus software blocked or deleted a file](install.en.md#antivirus-software-blocked-or-deleted-a-file).
- macOS says that the app can't be opened or verified: see the steps for [macOS 15 and later](install.en.md#open-pagekin-on-macos-15-and-later) or [macOS 14 and earlier](install.en.md#open-pagekin-on-macos-14-and-earlier).
- On macOS, you see "Pagekin is missing a file" or "Pagekin’s file helper won’t run": your books are safe. Reinstall Pagekin by following the [macOS steps](install.en.md#macos-apple-silicon-and-intel).
- macOS says that the app is damaged: see [macOS says the app is damaged](install.en.md#macos-says-the-app-is-damaged).

If you see something else, [open an issue on GitHub](https://github.com/EthanYoQ/Pagekin/issues) with your system version, your Pagekin version, and the exact message.

### Is Pagekin free?

Yes. It is open source under the GPL-3.0 license. Any cost of calling a cloud model is between you and the model provider. A local model through Ollama needs no provider at all.

### Which AI models can I use to write a novel?

Any model behind an OpenAI-compatible Chat Completions API works, such as DeepSeek, Qwen (through SiliconFlow), Zhipu GLM, OpenAI, and xAI Grok. Google Gemini uses its native protocol, and Zhipu's Anthropic endpoint uses the Anthropic protocol. For local models, use Ollama. Output quality depends on the model you choose. The app makes no promise about model output.

### Where is my data stored? Is it uploaded?

On your own computer: the book folder plus a local SQLite database. Operations that use a model, such as drafting, review, and the breakdown and post-processing after a novel import, send the relevant text, setup, and context to the model service you configured. With an embedding model (including the default model as a fallback), material imported on the knowledge-base page, final chapters added to the knowledge base, and reference novels imported for breakdown and imitation send their passages to it, and search sends the query. With a reranking model, search sends the query and the retrieved passages to it. To keep private material local, before you import, switch every model the import uses to a local one: the default model, any models under Models by stage, and the retrieval and reranking models. If no retrieval model is set, the default model fills in only if it is marked for embeddings; otherwise search is local full-text search. WebDAV backup uploads only after you connect WebDAV and start a backup.

### What does the Software Improvement Program send?

We want to know which features people use often and which they rarely use, so that we can improve the popular ones and remove the bloat. Joining is voluntary, and only the Chinese interface asks. Since 1.5.6, a notice explains this when you open the app, and it appears again at the next launch until you choose. The program starts only after you select "参与" (Join) or turn on the switch yourself under "设置 → 关于与更新 → 参与软件改进计划" (Settings → About & updates). Until then, nothing is recorded or sent. In 1.5.6 for Windows and macOS, this item is called "匿名使用统计" (Anonymous usage statistics), and its buttons are "知道了" (Got it) and "关闭统计" (Turn off).

| What is sent | Contents |
| --- | --- |
| Once a week | Which week, the Pagekin version, whether you use Windows, macOS, or Linux, how long you have taken part, how many days you opened the app that week, how many finalized chapters your longest book has, and whether your models are in the cloud or local. Also a set of yes-or-no values: whether you used single-chapter writing, batch writing, AI on a selection, annotation rewriting, review, revision, knowledge-base search and import, the plot tree, export, reopening a finalized chapter, and cloud backup; whether a book you opened has an architecture, blueprints, imitation, or an imported manuscript; and whether you set up models by stage, prompts, or writing skills. Days, chapters, and durations are sent as ranges, such as 10–49 chapters. |
| New user progress | Only for people with no model and no book yet: joining, saving the first generation model, the first successful connection test of a generation model, the first chapter draft, and the first finalized chapter, each sent once. The first failed connection test also sends the kind of failure once, such as a credential problem or a timeout. |

It does not send your writing, book titles, chapter titles, character names, prompts, file paths, API keys, model names, or model addresses, and it carries no device ID. Each report has only a one-time random number, used to remove duplicates and discarded once the report is delivered.

Pagekin's receiver does not read or store IP addresses. It runs on Cloudflare, outside mainland China, and Cloudflare keeps its own connection records, including IP addresses, for about 30 days. Raw reports are deleted after 90 days, and only totals are kept.

You can leave at any time by turning off the switch under "设置 → 关于与更新 → 参与软件改进计划" (Settings → About & updates), and "查看详细内容" (View details) shows exactly what will be sent next. After you leave, Pagekin stops recording and sending and deletes the records on this computer right away. If another program is using the file and it cannot be deleted, Pagekin tells you and deletes it automatically later. Being offline or a failed send does not affect your writing.

To check this yourself, read the public source code. The fields are defined in [`src/shared/usage-report.ts`](../../src/shared/usage-report.ts), recording and sending are in [`electron/services/usage-stats/`](../../electron/services/usage-stats), and the receiver is in [`workers/usage-stats/`](../../workers/usage-stats).

### Can I write offline?

Yes, if every model you use is on your computer or LAN, including the default model, any models under Models by stage, and the retrieval and reranking models. If you set no retrieval or reranking model and the default model is not marked for embeddings, the knowledge base uses local full-text search, which needs no network. Update checks, the Software Improvement Program, importing skills from GitHub, WebDAV backup, and cloud models need a network connection.

### How long can a novel be? Will it stay consistent?

You set the total number of chapters, with no fixed limit. For each chapter, AI receives the chapter's blueprint, the related characters, the worldbuilding, summaries of earlier chapters, the full previous chapter, the threads it should handle, and related passages found in the knowledge base, so the whole book never has to fit in one conversation. Character states follow the chapter, and the blueprint AI check compares blueprints with the character timeline. Batch write handles up to 10 chapters per run, and you can keep going run after run.

### Can I edit a finalized chapter? What if I delete the wrong chapter?

Yes. Select "Reopen to edit" on a finalized chapter. When you finalize it again, it replaces the old final, which stays in version history. Finalized chapters deleted with "Delete manuscript…" go to the trash, and you can restore them.

### Can I import a novel I already started and continue it?

Yes. In the library, open "Novel breakdown & imitation", import a .txt, .md, or .epub file, and choose "My manuscript". Your chapters are imported as finals, settings, architecture, characters, and blueprints can be inferred from them, and you continue from the next chapter. [Try both chapter-heading formats with a sample manuscript](../examples/grayglass-import/README.md).

### Does it support writing in English or Japanese?

A book's writing language can be Chinese or English. Japanese writing is not supported yet. The interface is available in Chinese, English, and Japanese. In the Japanese interface, run logs and some generation diagnostics are still in English.

### Can I import skills, such as one that removes the AI tone?

Yes. On the "Writing skills" settings page, choose a local skill folder or SKILL.md, or enter the skill's GitHub address, review its content, install it, and bind it to a stage such as drafting or revision. Only prompt-only SKILL.md files are supported. No scripts are installed or run.

### Where did the assistant chat go?

The interface introduced in 1.3.0 hides the assistant chat entry for now. It will return separately. Drafting, review, revision, and the rest of the workflow are unaffected.

## Current limits

- A URL and key alone do not guarantee that any third-party API works. Only the four implemented protocols and the presets are supported.
- The writing language is Chinese or English. In the Japanese interface, run logs and some generation diagnostics are still in English.
- The app does not replace your creative judgment, fact checking, or copyright decisions. Review everything AI writes.
- It does not offer online publishing, a reading community, or cloud model accounts.

## DeepSeek Harness plugin (frozen)

The repository also keeps the `@ethanyoq/dsh-ai-novel-writer` `0.1.0` developer preview, a Web plugin for DeepSeek Harness. The plugin is frozen, with no short-term feature work planned. It has less than 10% of the desktop application's capabilities, does not read desktop projects, and does not replace the desktop app. It is published separately on [npm](https://www.npmjs.com/package/@ethanyoq/dsh-ai-novel-writer) under the MIT license. See the [plugin README](../../plugins/dsh-ai-novel-writer/README.md) for installation and use.

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
