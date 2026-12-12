# Notion2WeChat

Preview a Notion, Feishu or Lark document and copy it into the WeChat Official Accounts editor or export Markdown. Themes, typography, previews and copying work without an API key. Connect a model service for optional translation, formatting suggestions and illustrations.

[中文](./README.md)

## Installation and updates

1. Run `npm install` and `npm run build` in the project root.
2. Visit `chrome://extensions`, enable Developer mode, click **Load unpacked** and select the project root containing `manifest.json`.
3. After rebuilding, reload the extension in Chrome and refresh any open Notion, Feishu or Lark tabs.

On this development machine, use `/Users/andrewwong/dev/ClaudeCode/Notion-Plugin` only. Keep `/Users/andrewwong/Documents/ClaudeCode/Notion-Plugin` for reference and leave it unloaded. On other machines, select your own project directory.

## From document to WeChat draft

1. Open a Notion page or a Feishu or Lark document under `/docx/` or `/wiki/`. Click the extension icon to open the drawer.
2. Choose 公众号 for the **375px mobile preview**. Its 16px side margins leave 343px for text. Switch to a wide preview for proofreading.
3. Use 复制标题 to fill in the WeChat title field. The body omits the separate page title by default. You can include it in the body instead. A matching first heading is deduplicated.
4. Check the draft and image counts in the footer. Click 复制公众号正文 and paste into the WeChat body editor. For Markdown, switch output formats and click 复制 Markdown. Markdown includes the title by default, retains the original tables and hides the WeChat styling controls.
5. Save and reopen the draft. Check heading wraps, images, references, code and tables on a phone. WeChat may adjust pasted styles or images, and device fonts can affect line breaks.

### Images and links

The drawer attempts to embed each source image as a Base64 data URI and displays progress. Retry failed images or explicitly keep the original URLs when copying. Remote links may expire or require authentication, so check the images after pasting. Markdown keeps the original image URLs. WeChat output uses numbered references such as `[1]` with the addresses at the end of the article.

### Templates and typography

Version 1.3 includes 17 templates, recent choices, favorites and a reusable personal style. Switching templates incurs no model requests.

| Article | Suggested template | Default size, line height and paragraph gap |
| --- | --- | --- |
| Everyday writing | 简约白 | 16px, 1.8, 16px |
| Long reads | 杂志 | 17px, 1.85, 20px |
| Technical tutorials | 极客蓝 | 16px, 1.75, 16px |
| Reports | 雾蓝 | 16px, 1.8, 18px |

Other modern templates include 暖纸文艺, 荧光笔, 包豪斯 and 瑞士网格. The classic collection includes 经典素排, Notion 白, 抹茶计划, 学院档案, Bento OS, 活力橙, 海蓝色, 科技黑 and 魔力红.

- Body text and headings inherit the reader's fonts by default. Code uses monospace. Adjust the body size from 14 to 18px in 1px increments and change paragraph spacing and line height. Headings can independently use a template font or a Song-style serif. Missing fonts fall back to those available on the device. For emphasis, follow the template, use bold alone or highlight short phrases.
- WeChat tables support automatic layout, original layout, transposition and individual records. Automatic layout estimates width from column count and cell contents. It can transpose a wide, regular table with headers or list the records separately. Tables with uneven rows or missing headers keep their original layout.

## Optional AI features

Open the extension settings page from the drawer, enter an API key, choose language and image models, then save. Leave the endpoint blank for OpenAI or use a compatible gateway such as LiteLLM. Language tasks require the Responses API. Image generation requires the Images API. Use HTTPS for custom gateways. HTTP is also accepted on loopback addresses. Omit credentials, query strings and fragments from the URL.

- **Translation** supports Chinese and English. Override the suggested direction in the drawer. Normal mode analyzes terminology and tone first. Quick mode translates directly. Configure the audience, style, glossary, terms to preserve, additional instructions and chunk limits. The translator includes the page title and preserves link destinations locally. It retries missing, duplicate, blank or malformed items once and reports an error if the translation is still incomplete.
- **Formatting** suggests emphasis, headings, highlights and grouped steps at specific source positions. Locate, undo or lock each suggestion. Locked edits survive reformatting. The original and translation keep separate edits. Clearing formatting preserves illustrations.
- **Illustrations** start with a language model proposing locations, purposes and scene descriptions. Edit the prompts and select the proposed images. Generation calls the image model only after confirmation. Each draft can have up to four generated images. Regenerate or remove them individually. Custom style instructions take precedence over the template's default style. Changing templates keeps existing images.

### Privacy and cost

- The key is stored locally by the extension and managed in its settings page. The background worker makes requests. The document drawer never receives the key. Save an empty key to disable AI. Use only trusted gateways, as they receive your key.
- AI commands send relevant article content, terminology or prompts to the configured service. A connection test sends a short request. Tests, translation, formatting, illustration planning, generation and retries may incur charges.
- Translations, formatting and illustrations are cached locally with a 14-day expiry. Per-category limits may evict older entries sooner. Reopening a document can restore matching results. Regenerating sends a new request.

## Extraction and troubleshooting

Supported blocks include paragraphs, three heading levels, ordered and unordered lists, images, highlighted code blocks, quotes, callouts, dividers and tables. Inline styles include links, bold, italics, strikethrough, underline, highlights and inline code.

- **Notion** mounts long pages in sections. The extension scans overlapping windows from the top, merges blocks using `data-block-id` and restores your scroll position. The page may scroll briefly when the drawer opens or refreshes.
- **Feishu and Lark** provide structured blocks on some pages. When data is missing, the extension collects visible blocks while scrolling and reconciles text and images by block ID and source position. Without stable IDs it falls back to ordered matching, which can be affected by dynamic reordering.

If content is missing, check the loaded directory, reload the extension and refresh the document. Inspect repeated paragraphs, images between paragraphs, tables sharing headers and the end of long documents. See the [historical troubleshooting notes](./docs/version-consolidation.md).

The first preview may use a snapshot from the initial Feishu page load. After editing, use the refresh control to read the current document. Blocks that never load may be missing.

## Development and verification

```bash
npm run dev            # Rebuild on changes
npm test               # All regression tests
npm run test:layout    # Formatting rule tests
npm run test:coverage  # Compiled test bundle coverage
npm run typecheck      # TypeScript type checking
npm run build          # Production build
```

Model lists live in [translation-models.json](./src/translation-models.json) and [image-models.json](./src/image-models.json). Find the translation, formatting and illustration templates in [src/prompts](./src/prompts/). Rebuild and reload after editing them.

[scripts/test.mjs](./scripts/test.mjs) bundles tests with esbuild and runs them with Node's built-in test runner. Coverage measures the compiled test bundles. Automated checks use synthetic documents and simulated model responses. The complete 1.3 workflow has yet to be verified with real Notion or Feishu accounts, paid models or a saved WeChat draft. Before publishing, check light mode, dark mode and enlarged text in WeChat on iOS and Android.
