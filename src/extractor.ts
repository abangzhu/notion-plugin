import type { Block, Doc, Inline, ListBlock, ListItem, TableBlock, TableRow } from "./types";
import { collectVirtualizedItems } from "./virtual-scroll";

const isElement = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE;

const textNodeToInline = (text: string, accent = false): Inline[] =>
  text ? [{ type: "text", content: text, ...(accent ? { color: "accent" } : {}) }] : [];

const COLOR_CLASS_PATTERN =
  /(notion-|color-)(red|orange|yellow|green|blue|purple|pink|brown|gray|grey)/i;

const parseRgb = (value: string): { r: number; g: number; b: number } | null => {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!match) return null;
  return {
    r: Number.parseInt(match[1], 10),
    g: Number.parseInt(match[2], 10),
    b: Number.parseInt(match[3], 10)
  };
};

const isAccentColor = (value: string): boolean => {
  const rgb = parseRgb(value);
  if (!rgb) return false;
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);
  if (max - min < 20) return false; // grayscale / default
  return true;
};

const hasAccentColor = (node: Node): boolean => {
  const el = isElement(node) ? node : node.parentElement;
  if (!el) return false;
  const className = el.className?.toString() ?? "";
  if (COLOR_CLASS_PATTERN.test(className)) return true;
  const color = getComputedStyle(el).color ?? "";
  return isAccentColor(color);
};

const extractHighlightColor = (el: HTMLElement): string | null => {
  const bg = getComputedStyle(el).backgroundColor ?? "";
  if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") return null;
  const rgb = parseRgb(bg);
  if (!rgb) return null;
  if (rgb.r >= 250 && rgb.g >= 250 && rgb.b >= 250) return null;
  return bg;
};

const isStrikethroughEl = (el: HTMLElement): boolean => {
  const tag = el.tagName;
  if (tag === "S" || tag === "DEL" || tag === "STRIKE") return true;
  return (getComputedStyle(el).textDecorationLine ?? "").includes("line-through");
};

const isUnderlineEl = (el: HTMLElement): boolean => {
  if (el.tagName === "A") return false;
  if (el.tagName === "U") return true;
  return (getComputedStyle(el).textDecorationLine ?? "").includes("underline");
};

const isBoldEl = (el: HTMLElement): boolean => {
  const weight = parseInt(getComputedStyle(el).fontWeight || "0", 10);
  return el.tagName === "STRONG" || weight >= 600;
};

const isItalicEl = (el: HTMLElement): boolean =>
  el.tagName === "EM" || getComputedStyle(el).fontStyle === "italic";

const isInlineCodeEl = (el: HTMLElement): boolean => {
  if (el.tagName === "CODE") return true;
  const family = getComputedStyle(el).fontFamily?.toLowerCase() ?? "";
  const className = el.className?.toString().toLowerCase() ?? "";
  return family.includes("monospace") || className.includes("inline-code");
};

const extractInlinesFromNode = (node: Node): Inline[] => {
  if (node.nodeType === Node.TEXT_NODE) {
    const accent = hasAccentColor(node);
    return textNodeToInline(node.textContent ?? "", accent);
  }

  if (!isElement(node)) return [];

  if (node.tagName === "BR") return [{ type: "text", content: "\n" }];

  if (node.tagName === "A") {
    const href = (node as HTMLAnchorElement).href;
    const text = node.textContent ?? "";
    return text ? [{ type: "link", content: text, href }] : [];
  }

  // A formatting wrapper around a link or code span must not flatten its
  // interactive or verbatim content into text.
  if (node.querySelector("a[href], code, .inline-code")) {
    return extractInlinesFromNodes(Array.from(node.childNodes));
  }

  if (isInlineCodeEl(node)) {
    const text = node.textContent ?? "";
    return text ? [{ type: "code", content: text }] : [];
  }

  const highlightColor = extractHighlightColor(node);
  if (highlightColor) {
    const text = node.textContent ?? "";
    return text ? [{ type: "highlight", content: text, highlightColor }] : [];
  }

  if (isStrikethroughEl(node)) {
    const text = node.textContent ?? "";
    const accent = hasAccentColor(node);
    return text ? [{ type: "strikethrough", content: text, ...(accent ? { color: "accent" } : {}) }] : [];
  }

  if (isUnderlineEl(node)) {
    const text = node.textContent ?? "";
    const accent = hasAccentColor(node);
    return text ? [{ type: "underline", content: text, ...(accent ? { color: "accent" } : {}) }] : [];
  }

  if (isBoldEl(node)) {
    const text = node.textContent ?? "";
    const accent = hasAccentColor(node);
    return text ? [{ type: "bold", content: text, ...(accent ? { color: "accent" } : {}) }] : [];
  }

  if (isItalicEl(node)) {
    const text = node.textContent ?? "";
    const accent = hasAccentColor(node);
    return text ? [{ type: "italic", content: text, ...(accent ? { color: "accent" } : {}) }] : [];
  }

  const inlines: Inline[] = [];
  node.childNodes.forEach((child) => {
    inlines.push(...extractInlinesFromNode(child));
  });
  return inlines;
};

const extractInlinesFromNodes = (nodes: Node[]): Inline[] => {
  const inlines: Inline[] = [];
  nodes.forEach((node) => {
    inlines.push(...extractInlinesFromNode(node));
  });
  return inlines;
};

const LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  rb: "ruby",
  sh: "bash",
  shell: "bash",
  yml: "yaml",
  md: "markdown",
  objc: "objective-c",
  cs: "csharp",
  "c++": "cpp"
};

const normalizeLanguageName = (raw: string): string => {
  const trimmed = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[trimmed] ?? trimmed;
};

const stripInvisibleChars = (text: string): string =>
  text.replace(/[\u200B\u200C\u200D\uFEFF]/g, "").replace(/\u00a0/g, " ").replace(/\t/g, "    ");

const PRISM_CLASS_HINTS: Record<string, string> = {
  environment: "bash",
  shebang: "bash",
  "assign-left": "bash",
  "file-descriptor": "bash",
  decorator: "python",
  "f-string": "python",
  "triple-quoted-string": "python",
};

const detectLanguageFromPrismTokens = (containerEl: HTMLElement): string | undefined => {
  const tokenSpans = containerEl.querySelectorAll<HTMLElement>("span.token");
  const limit = Math.min(tokenSpans.length, 20);
  for (let i = 0; i < limit; i++) {
    const classes = tokenSpans[i].className.split(/\s+/);
    for (const cls of classes) {
      const hint = PRISM_CLASS_HINTS[cls];
      if (hint) return hint;
    }
  }
  return undefined;
};

const detectCodeLanguage = (preEl: HTMLElement, blockEl: HTMLElement): string | undefined => {
  const dataLang = preEl.getAttribute("data-language");
  if (dataLang?.trim()) return normalizeLanguageName(dataLang);

  const codeEl = preEl.querySelector("code");
  if (codeEl) {
    const classNames = codeEl.className?.toString() ?? "";
    const langMatch = classNames.match(/(?:language|lang|hljs)-(\S+)/i);
    if (langMatch?.[1]) return normalizeLanguageName(langMatch[1]);
  }

  // Method 3: language selector button — try strict class-based selector first,
  // then fall back to any [role="button"] in the block (Notion may not wrap the
  // button inside an element whose class contains "code-block").
  const strictBtn = blockEl.querySelector<HTMLElement>(
    '[class*="notion-code-block"] [role="button"], [class*="code-block"] [role="button"]'
  );
  const langBtn =
    strictBtn ??
    Array.from(blockEl.querySelectorAll<HTMLElement>('[role="button"]')).find((btn) => {
      const t = btn.textContent?.trim() ?? "";
      return (
        t.length > 0 &&
        t.length < 30 &&
        /^[a-zA-Z][a-zA-Z0-9#+\-. ]*$/.test(t) &&
        !/^(copy|open|close|expand|collapse|more|options)$/i.test(t)
      );
    }) ??
    null;
  const langText = langBtn?.textContent?.trim();
  if (langText && langText.length < 30 && /^[a-zA-Z][a-zA-Z0-9#+\-. ]*$/.test(langText)) {
    return normalizeLanguageName(langText);
  }

  // Method 4: search for data-language attribute on any descendant of blockEl.
  // An empty data-language attribute means the user explicitly chose "Plain Text".
  const langAttrEl = blockEl.querySelector<HTMLElement>("[data-language]");
  if (langAttrEl) {
    const lang = langAttrEl.getAttribute("data-language")?.trim();
    if (lang !== undefined) {
      return lang ? normalizeLanguageName(lang) : "plaintext";
    }
  }

  // Method 5: look for language label text near the figure element
  const figureEl = blockEl.querySelector("[role=\"figure\"]");
  if (figureEl) {
    const siblings = figureEl.parentElement?.children ?? [];
    for (const sibling of Array.from(siblings)) {
      if (sibling === figureEl) continue;
      const text = (sibling as HTMLElement).textContent?.trim() ?? "";
      if (text && text.length < 30 && /^[a-zA-Z][a-zA-Z0-9#+\-. ]*$/.test(text)) {
        return normalizeLanguageName(text);
      }
    }
  }

  // Method 6: infer language from Notion's Prism token classes
  const contentEl = blockEl.querySelector<HTMLElement>('[data-content-editable-leaf="true"]') ?? preEl;
  const prismLang = detectLanguageFromPrismTokens(contentEl);
  if (prismLang) return prismLang;

  return undefined;
};

const CALLOUT_SELECTOR = '[class*="notion-callout"], [data-block-type="callout"]';

const normalizeInlineContent = (inlines: Inline[]): Inline[] => {
  const hasVisibleText = inlines.some((inline) => inline.content.trim().length > 0);
  return hasVisibleText ? inlines : [];
};

const extractCalloutBlock = (blockEl: HTMLElement): Block | null => {
  const calloutEl = blockEl.matches(CALLOUT_SELECTOR)
    ? blockEl
    : blockEl.querySelector<HTMLElement>(CALLOUT_SELECTOR);
  if (!calloutEl) return null;
  const ownerBlock = calloutEl.closest<HTMLElement>("[data-block-id]");
  if (ownerBlock && ownerBlock !== blockEl) return null;

  const iconEl = calloutEl.querySelector<HTMLElement>('[class*="notion-page-icon"], [role="img"]');
  const icon = iconEl?.textContent?.trim() || undefined;
  const textEl =
    calloutEl.querySelector<HTMLElement>('[class*="notion-callout-text"]') ??
    calloutEl.querySelector<HTMLElement>('[class*="notion-semantic-string"]') ??
    calloutEl;
  const children = normalizeInlineContent(extractInlinesFromNode(textEl));
  if (!children.length && !icon) return null;
  return {
    type: "callout",
    icon,
    children
  };
};

const getBlockElements = (root: Element): HTMLElement[] => {
  const allBlocks = Array.from(root.querySelectorAll<HTMLElement>("[data-block-id]"));
  return allBlocks.filter((block) => {
    const parentBlock = block.parentElement?.closest("[data-block-id]");
    const nested = parentBlock && parentBlock !== root && root.contains(parentBlock);
    return !nested && !block.matches("h1.notion-page-block, .notion-page-title");
  });
};

const findScrollContainer = (root: Element): HTMLElement | null => {
  let current: Element | null = root;
  while (current) {
    const { overflowY } = getComputedStyle(current);
    if (/auto|scroll|overlay/.test(overflowY) && current.clientHeight > 0 &&
        current.scrollHeight > current.clientHeight + 1) {
      return current as HTMLElement;
    }
    current = current.parentElement;
  }

  const documentScroller = document.scrollingElement as HTMLElement | null;
  return documentScroller && documentScroller.scrollHeight > documentScroller.clientHeight + 1
    ? documentScroller
    : null;
};

const CONTENT_POLL_INTERVAL_MS = 50;
const CONTENT_QUIET_TIME_MS = 150;
const CONTENT_TIMEOUT_MS = 4_000;

const getScrollViewport = (container: HTMLElement): { top: number; bottom: number } => {
  const top = container === document.scrollingElement
    ? 0
    : container.getBoundingClientRect().top + container.clientTop;
  return { top, bottom: top + container.clientHeight };
};

const getVisibleBlockElements = (root: Element, container: HTMLElement): HTMLElement[] => {
  const viewport = getScrollViewport(container);
  return getBlockElements(root).filter((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
  });
};

const isViewportMounted = (root: Element, container: HTMLElement, blocks: HTMLElement[]): boolean => {
  const viewport = getScrollViewport(container);
  const bounds = root.getBoundingClientRect();
  const style = getComputedStyle(root);
  const contentTop = bounds.top + (Number.parseFloat(style.paddingTop) || 0);
  const contentBottom = bounds.bottom - (Number.parseFloat(style.paddingBottom) || 0);
  if (contentBottom <= viewport.top || contentTop >= viewport.bottom) return true;
  if (!blocks.length) return false;

  const mountedBounds = blocks.map((block) => {
    const rectangle = block.getBoundingClientRect();
    const blockStyle = getComputedStyle(block);
    return {
      top: rectangle.top - (Number.parseFloat(blockStyle.marginTop) || 0),
      bottom: rectangle.bottom + (Number.parseFloat(blockStyle.marginBottom) || 0)
    };
  });
  return Math.min(...mountedBounds.map(({ top }) => top)) <= Math.max(contentTop, viewport.top) + 1 &&
    Math.max(...mountedBounds.map(({ bottom }) => bottom)) >= Math.min(contentBottom, viewport.bottom) - 1;
};

const waitForVirtualizedContent = async (
  root: Element,
  container: HTMLElement,
  assertCurrentPage: () => void
): Promise<void> => {
  const startedAt = Date.now();
  let stableSince = startedAt;
  let previousSignature = "";

  while (Date.now() - startedAt < CONTENT_TIMEOUT_MS) {
    assertCurrentPage();
    const visibleBlocks = getVisibleBlockElements(root, container);
    const signature = JSON.stringify([container.scrollHeight, ...visibleBlocks.map((element) =>
      [element.dataset.blockId, element.innerHTML ?? element.textContent])]);
    if (signature !== previousSignature) {
      previousSignature = signature;
      stableSince = Date.now();
    }

    if (isViewportMounted(root, container, visibleBlocks) && Date.now() - stableSince >= CONTENT_QUIET_TIME_MS) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, CONTENT_POLL_INTERVAL_MS));
  }

  throw new Error("Notion 正文尚未加载稳定，请等待页面加载完成后重试");
};

const extractListBlock = (listEl: HTMLOListElement | HTMLUListElement): ListBlock => {
  const ordered = listEl.tagName === "OL";
  const items: ListItem[] = Array.from(listEl.children)
    .filter((child): child is HTMLLIElement => child.tagName === "LI")
    .map((li) => {
      const childNodes = Array.from(li.childNodes).filter((node) => {
        return !(isElement(node) && (node.tagName === "UL" || node.tagName === "OL"));
      });
      const children = extractInlinesFromNodes(childNodes);
      const nestedLists = Array.from(li.children)
        .filter((child): child is HTMLOListElement | HTMLUListElement =>
          child.tagName === "UL" || child.tagName === "OL"
        )
        .map(extractListBlock);
      return {
        children,
        nested: nestedLists.length ? nestedLists : undefined
      };
    });

  return {
    type: "list",
    ordered,
    items
  };
};

const toSingleItemListBlock = (blockEl: HTMLElement, ordered: boolean): ListBlock | null => {
  const children = extractInlinesFromNode(blockEl).filter((inline) => inline.content.trim().length > 0);
  if (!children.length) return null;
  return {
    type: "list",
    ordered,
    items: [{ children }]
  };
};

const extractListItemBlockFromHint = (blockEl: HTMLElement): ListBlock | null => {
  const blockType = (blockEl.getAttribute("data-block-type") ?? "").toLowerCase();
  const className = blockEl.className?.toString().toLowerCase() ?? "";
  const hint = `${blockType} ${className}`;

  if (
    hint.includes("numbered_list_item") ||
    hint.includes("numbered-list-item") ||
    hint.includes("notion-numbered")
  ) {
    return toSingleItemListBlock(blockEl, true);
  }

  if (
    hint.includes("bulleted_list_item") ||
    hint.includes("bulleted-list-item") ||
    hint.includes("notion-bulleted")
  ) {
    return toSingleItemListBlock(blockEl, false);
  }

  return null;
};

const mergeAdjacentLists = (blocks: Block[]): Block[] => {
  const merged: Block[] = [];

  blocks.forEach((block) => {
    if (block.type !== "list") {
      merged.push(block);
      return;
    }

    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.type === "list" &&
      prev.ordered === block.ordered &&
      prev.items.every((item) => !item.nested?.length) &&
      block.items.every((item) => !item.nested?.length)
    ) {
      prev.items.push(...block.items);
      return;
    }

    merged.push(block);
  });

  return merged;
};

const mergeAdjacentCodeBlocks = (blocks: Block[]): Block[] => {
  const merged: Block[] = [];

  blocks.forEach((block) => {
    if (block.type !== "code") {
      merged.push(block);
      return;
    }

    const prev = merged[merged.length - 1];
    if (prev && prev.type === "code") {
      merged[merged.length - 1] = {
        ...prev,
        code: prev.code + "\n" + block.code,
        language: prev.language ?? block.language,
      };
      return;
    }

    merged.push(block);
  });

  return merged;
};

const extractBlock = (blockEl: HTMLElement): Block | null => {
  const tableEl = blockEl.querySelector("table");
  if (tableEl) {
    const trElements = Array.from(tableEl.querySelectorAll("tr"));
    const rows: TableRow[] = trElements.map((row, rowIndex) => {
      const cellElements = Array.from(row.querySelectorAll("td, th"));
      const cells = cellElements.map((cell) => ({
        children: extractInlinesFromNodes(Array.from(cell.childNodes))
      }));
      const inThead = row.closest("thead") !== null;
      const allTh = cellElements.length > 0 && cellElements.every((c) => c.tagName === "TH");
      const isHeader = inThead || (rowIndex === 0 && allTh);
      return { cells, ...(isHeader ? { isHeader: true } : {}) };
    });
    const hasContent = rows.some((row) => row.cells.some((cell) => cell.children.length > 0));
    if (hasContent) {
      const tableBlock: TableBlock = { type: "table", rows };
      return tableBlock;
    }
  }

  const heading = blockEl.querySelector("h1, h2, h3");
  if (heading && isElement(heading)) {
    const level = heading.tagName === "H1" ? 1 : heading.tagName === "H2" ? 2 : 3;
    return {
      type: "heading",
      level,
      children: extractInlinesFromNode(heading)
    };
  }

  const codeEl = blockEl.querySelector("pre");
  if (codeEl) {
    const language = detectCodeLanguage(codeEl, blockEl);
    return {
      type: "code",
      code: stripInvisibleChars(codeEl.textContent ?? ""),
      ...(language ? { language } : {})
    };
  }

  // Notion code blocks: no <pre>, uses class "notion-code-block"
  if (blockEl.classList.contains("notion-code-block")) {
    const contentEl = blockEl.querySelector<HTMLElement>(
      '[data-content-editable-leaf="true"]'
    );
    if (contentEl) {
      const language = detectCodeLanguage(contentEl, blockEl);
      const code = stripInvisibleChars(contentEl.textContent ?? "").replace(/\n+$/, "");
      return {
        type: "code",
        code,
        ...(language ? { language } : {}),
      };
    }
  }

  const quoteEl = blockEl.querySelector("blockquote");
  if (quoteEl && isElement(quoteEl)) {
    return {
      type: "quote",
      children: extractInlinesFromNode(quoteEl)
    };
  }

  const dividerEl = blockEl.querySelector("hr");
  if (dividerEl) {
    return {
      type: "divider"
    };
  }

  const listEl = blockEl.querySelector("ul, ol");
  if (listEl && (listEl.tagName === "UL" || listEl.tagName === "OL")) {
    return extractListBlock(listEl as HTMLOListElement | HTMLUListElement);
  }

  const hintedListBlock = extractListItemBlockFromHint(blockEl);
  if (hintedListBlock) return hintedListBlock;

  const calloutBlock = extractCalloutBlock(blockEl);
  if (calloutBlock) return calloutBlock;

  const imgEl = blockEl.querySelector("img");
  if (imgEl && imgEl.getAttribute("src")) {
    return {
      type: "image",
      src: imgEl.getAttribute("src") ?? "",
      alt: imgEl.getAttribute("alt") ?? undefined
    };
  }

  const text = blockEl.textContent ?? "";
  if (!text.trim()) return null;

  return {
    type: "paragraph",
    children: extractInlinesFromNode(blockEl)
  };
};

const getNotionRoot = (): Element => document.querySelector(".notion-page-content") ??
  document.querySelector('[class*="notion-page-content"]') ?? document.body;

// The page title normally lives above .notion-page-content, outside the
// virtualized article. Do not promote a generic body H1 or a linked page.
const readNotionTitle = (root: Element): string | undefined => {
  const page = root.closest(".notion-page-content-container, .notion-frame") ?? document;
  const title = page.querySelector(
    'h1.notion-page-block, .notion-page-block h1, .notion-page-title, .notion-page-block [data-content-editable-leaf="true"]:not(.notion-page-content *)'
  );
  return title ? stripInvisibleChars(title.textContent ?? "").trim() || undefined : undefined;
};

const extractNotionRoot = async (root: Element, url: string): Promise<Doc> => {
  const assertCurrentPage = () => {
    if (!root.isConnected || getNotionRoot() !== root || window.location.href !== url) {
      throw new Error("Notion 页面已切换，请在当前页面重新刷新预览");
    }
  };
  assertCurrentPage();
  let title = readNotionTitle(root);
  const scrollContainer = findScrollContainer(root);
  let blocks: Block[];

  if (scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight + 1) {
    const items = await collectVirtualizedItems({
      getScrollTop: () => scrollContainer.scrollTop,
      getViewportSize: () => scrollContainer.clientHeight,
      getTotalSize: () => scrollContainer.scrollHeight,
      scrollTo: (position) => {
        scrollContainer.scrollTop = position;
      },
      waitForContent: () => waitForVirtualizedContent(root, scrollContainer, assertCurrentPage),
      readItems: () => {
        assertCurrentPage();
        title ??= readNotionTitle(root);
        return getVisibleBlockElements(root, scrollContainer).flatMap((element) => {
          const id = element.dataset.blockId;
          const block = extractBlock(element);
          return id && block ? [{ id, block }] : [];
        });
      }
    });
    blocks = items.map(({ block }) => block);
  } else {
    blocks = getBlockElements(root).map(extractBlock).filter((block): block is Block => Boolean(block));
  }

  assertCurrentPage();
  const mergedBlocks = mergeAdjacentCodeBlocks(mergeAdjacentLists(blocks));

  return {
    ...(title ? { title } : {}),
    blocks: mergedBlocks
  };
};

let activeExtraction: { root: Element; url: string; promise: Promise<Doc> } | null = null;

export const extractDocFromNotion = (): Promise<Doc> => {
  const root = getNotionRoot();
  const url = window.location.href;
  if (activeExtraction) {
    if (activeExtraction.root === root && activeExtraction.url === url) return activeExtraction.promise;
    // Let a previous page finish restoring its scroller before starting the new page.
    return activeExtraction.promise.catch(() => undefined).then(() => extractDocFromNotion());
  }

  const promise = extractNotionRoot(root, url).finally(() => {
    if (activeExtraction?.promise === promise) activeExtraction = null;
  });
  activeExtraction = { root, url, promise };
  return promise;
};
