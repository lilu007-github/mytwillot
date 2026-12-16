# XMark

> Search, organize and export your X/Twitter bookmarks, likes and posts — locally, with optional AI sorting and agent access. No X Premium, no backend, no limits.

XMark is a fork of [Twillot](https://github.com/twillot-app/twillot) (MPL-2.0), reworked to run entirely on your machine: there is no XMark server, AI features call your own LLM provider with your own key, and every feature is free.

## Features

- **Captures as you browse**: bookmarks, likes, posts, replies and media are saved from X's own traffic while you use x.com, plus an active sync for bookmarks — no ~800-bookmark cap.
- **Folders and tags without Premium**: nested folders, colored tags, unsorted view, multi-account.
- **Search**: keywords, `from:author`, `since:` / `until:`.
- **AI organizing** (optional, your own API key): auto-sort into folders, one-line summaries and keyword tags.
- **Export**: CSV, Excel, JSON, Markdown/Obsidian (vault sync or Local REST API), media files.
- **Agent access**: mirror your data to a local folder and query it from the `xmark` CLI or Claude (MCP) — search, SQL, trends, weekly AI digests, and organizing proposals you review before they apply. 中文指南：[docs/agent-access.md](docs/agent-access.md)。

## Install (from source)

```bash
pnpm install
cd x-bookmarks && pnpm build
```

Open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick `x-bookmarks/build`. Click the XMark icon in the toolbar to open it.

The workspace also contains `exporter` (one-click export of followers / bookmarks), `x-bookmarks-automation` (engagement automation and webhooks) and `packages/cli` (the `xmark` CLI / MCP server). See `CLAUDE.md` for the architecture and development commands.

## Acknowledgments

- [Twillot](https://github.com/twillot-app/twillot), the original project this is forked from
- [Solid](https://www.solidjs.com/)
- [Flowbite](https://flowbite.com/)
- [create-chrome-ext](https://github.com/guocaoyi/create-chrome-ext)
- [twitter-web-exporter](https://github.com/prinsss/twitter-web-exporter)
