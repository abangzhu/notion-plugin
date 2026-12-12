# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Project Overview

Notion2WeChat is a Manifest V3 Chrome extension for converting Notion, Feishu and Lark pages to WeChat HTML and Markdown. It uses plain TypeScript, esbuild and the OpenAI SDK for optional translation, formatting and illustration.

## Commands

```bash
npm run build       # Production build → dist/{background,content,feishu-bridge,options}.js
npm run dev         # Watch mode (rebuilds on file change)
npm run typecheck   # TypeScript type checking (tsc --noEmit)
npm test            # Bundle and run all tests with esbuild + Node's built-in test runner
npm run test:layout # Formatting/layout smoke tests
npm run test:coverage # Coverage for bundled tests, not source-level coverage
```

Tests use Node's built-in test runner; no additional test framework, linter, or formatter is configured.

Use `/Users/andrewwong/dev/ClaudeCode/Notion-Plugin` as the canonical working directory. The Documents copy is retained for reference only; do not iterate or load a second extension from it.

## Build Details

- esbuild targets Chrome 114 and emits ESM bundles under `dist/`.
- Entry points are `src/background.ts`, `src/content.ts`, `src/feishu-bridge.ts` and `src/options.ts`.
- The build and watch scripts import `src/prompts/*.md` and drawer CSS as strings. Their declarations live in `src/md.d.ts`.

## Architecture

### Extension Structure (Manifest V3)

- **Background service worker** (`background.ts`, `background-formatting.ts`, `background-illustration.ts`) — Runs model requests, checks document origins and persists per-tab job state in `chrome.storage.session`.
- **Content script** (`content.ts`) — Opens the drawer in response to extension icon messages. `site.ts` and `platform.ts` identify supported pages and select the extractor.
- **Extension settings** (`options.html`, `options.ts`) — Manages model settings outside the host page. `credentials.ts` reads credentials in trusted extension contexts. `background-storage.ts` serves public configuration, preferences and scoped result cache requests through `drawer-api.ts`.

### Data Pipeline

```
Notion / Feishu → extractor → Doc → original or translated draft
                                       ↓
                            formatting + illustrations
                                       ↓
                                HTML / Markdown
```

1. **`extractor.ts` and `feishu-extractor.ts`** collect titles and ordered blocks into `Doc`. The Feishu extractor combines structured data from `feishu-bridge.ts` with scrolling DOM samples when data is incomplete.
2. **`translation.ts` and `translation-service.ts`** detect language, serialize individual translation units, chunk requests, validate results and restore local inline attributes. Normal mode analyzes terminology before translation. Invalid units get one targeted retry. Transport failures have a separate two-attempt limit and a 90-second request timeout.
3. **`formatting.ts` and `illustration.ts`** validate suggestions against source block IDs. Apply formatting with an anchor map so illustrations stay attached when groups merge. Their service modules handle model calls. Illustration planning and confirmed generation are separate requests.
4. **`renderer.ts`** emits inline-styled WeChat HTML, plain text or Markdown. Keep title handling consistent across templates. Mobile table transformations and preview anchors apply only to HTML. Exclude preview anchors from copied output.

### Supporting Files

- **`types.ts`** — `Doc`/`Block`/`Inline` discriminated union types (the core data model)
- **`theme.ts` / `theme-presets.ts`** — Style tokens, font stacks, and 17 theme presets (8 modern + 9 legacy)
- **`theme-skins.ts` / `renderer-skin.ts`** — Structural variants for the 8 modern themes. Preserve text-leaf wrappers and safe line heights in all 17 exports. Avoid flex, box-shadow, SVG and positioning in article HTML. The drawer has its own CSS.
- **`render-helpers.ts`** — Shared inline rendering (escaping, leaf wrappers, strong/link styles, body paragraph style)
- **`persistent-cache.ts`** — `chrome.storage.local` result cache (translation / formatting / illustration) with an index, TTL and per-kind entry limits, so results survive extension reloads
- **`preferences.ts` / `publishing.ts`** — Preference key, legacy scale migration, typography, layout, locked edits and image readiness
- **`virtual-scroll.ts`** — Ordered accumulation of virtualized Notion blocks with original scroll-position restoration
- **`translation-config.ts`** — Model config, target language options, audience/style presets
- **`translation-models.json` / `image-models.json`** — Available language and image models (loaded at build time)
- **`clipboard.ts`** — Clipboard write utilities (HTML + plain text)
- **`src/prompts/*.md`** — Translation, formatting and illustration templates

### UI (`ui.ts`)

`ui.ts` coordinates preview, review and export. `drawer-view.ts` and `drawer.css` define the Shadow DOM interface. `style-panel.ts` manages templates and typography. `review-panel.ts` displays editable suggestions. `drafts.ts` holds separate edits and illustrations for original and translated versions. `jobs.ts` matches background progress and results to the current task and document. `image-loader.ts` tracks cancellable image preloading.

### Communication Pattern

Long-running jobs use named `chrome.runtime.connect()` ports. The drawer can query job state after reconnecting. Completed results can be restored from session state or the local cache. Interrupted requests may need to be restarted. Settings, cache and connection tests use `chrome.runtime.sendMessage()`.

### Key Conventions

- Store settings through Chrome Storage, without `.env` files. Keep credentials in the extension options page and background worker. Send only public configuration and task-specific data to content scripts.
- `structuredClone` used extensively for immutable document transformations
- Chinese (zh-CN) is the primary UI language
- Host permissions include Notion, Feishu, Lark, image hosts and the OpenAI API. Keep `manifest.json` and document URL checks in `site.ts` aligned.
