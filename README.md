# VIVID Desk

A desktop studio for e-commerce content, built on [VIVID](https://vividai.tv). You chat with an AI agent that works inside a project folder on your computer: it generates product photos, videos, voiceovers and music with VIVID, keeps every result in the folder, and lets you review and approve it without leaving the app.

It works like a coding agent in an editor, except that the tools make content instead of code. The interface and the folder names are in Italian for now.

## What it does

- **One folder per project**, with a ready-made structure: brief, brand kit, sources, previz, work in progress, finals, edit.
- **Every result lands in the folder by itself** (`05-lavorazione/`). Press **★ Definitivo** in the viewer to move a version to `06-definitivi/`.
- **File browser and viewer**: thumbnails for images and videos, arrow-key navigation, size and duration, reveal in Finder.
- **Three.js previz**: `04-previz/shots.js` describes the shots (camera path, lens, duration, aspect ratio). The agent writes it and the page plays it.
- **Your approval for anything that spends credits or runs a shell command.** Reading and writing inside the project folder needs no approval.

## Models

| Engine | Models | How it is paid |
|---|---|---|
| **VIVID** (default) | GPT-5.6, Grok, Gemini, Kimi and others served by VIVID | VIVID credits, per token |
| **Claude** | Opus, Sonnet, Haiku, Fable via the Claude Agent SDK | Your Anthropic API key |

On the VIVID engine a cheap model does the work and asks a stronger one only for decisions: with **Consulente** (Settings, default Opus 5.5) the working model consults it before creative or costly choices and after repeated failures. Waiting for jobs costs nothing, and Claude models on VIVID reuse the prompt cache between steps.

Every turn has a **credit cap** (Settings, default 20 credits): model steps and generations count together, on both engines, and past the cap the app asks before going on, automatic mode included. Yes grants another 20; no stops the turn, and "continua" picks it up.

Image, video and audio generation is always billed in VIVID credits; prices are listed in the app before you spend.

## Get started

Requirements to build from source: macOS or Windows, Node.js 20+, a VIVID account (the API key is in vividai.tv → Settings).

```bash
git clone https://github.com/loopotv/vivid-desk.git
cd vivid-desk
npm install
npm run app
```

The first launch opens Settings: paste your VIVID API key (`vk_…`), and an Anthropic API key if you want Claude models. You can also export `VIVID_API_KEY` in the shell you launch from.

## How it works

- `src/main/vivid-engine.ts` runs the agent loop on VIVID's `/api/ai/chat` with tool calling; `src/main/agent.ts` runs Claude through the Agent SDK.
- VIVID tools come from [vivid-mcp](https://github.com/loopotv/vivid-mcp) over stdio; file and shell tools are local (`src/main/local-tools.ts`).
- To keep each turn cheap, rarely used tools and the long guides are loaded only when the agent asks for them, and older turns are summarized as the conversation grows.

Developer notes (Italian): [docs/SVILUPPO.md](docs/SVILUPPO.md).

## Download

Installers for Apple silicon Macs (`.dmg`) and Windows x64 (`.exe`) are on the [Releases](https://github.com/loopotv/vivid-desk/releases) page. Early builds are not signed yet:

- **macOS** blocks the app the first time: open System Settings → Privacy & Security and click **Open Anyway**.
- **macOS says the app "is damaged and can't be opened"**: the download is fine, macOS quarantines unsigned apps. Open the `.dmg`, drag VIVID Desk into Applications, then in Terminal:

  ```bash
  xattr -cr "/Applications/VIVID Desk.app"
  ```

  If it still does not open, sign it locally (ad hoc, no certificate) and launch it:

  ```bash
  codesign --force --deep --sign - "/Applications/VIVID Desk.app"
  open "/Applications/VIVID Desk.app"
  ```

  Repeat after every update: each new download is quarantined again.
- **Windows** shows "Windows protected your PC": click **More info** → **Run anyway**.

On Windows the Claude engine needs [Git for Windows](https://git-scm.com/download/win) for its shell tool; the VIVID engine uses PowerShell and needs nothing else.

## Status

Early. Issues and pull requests are welcome.

## License and trademark

The code is released under the [Apache License 2.0](LICENSE).

"VIVID", "VIVID Desk" and the VIVID logo are trademarks of VIVID and are not covered by the license (see [NOTICE](NOTICE)). If you distribute a modified version, give it a different name and logo.
