import { DEFAULT_TRANSLATION_MODEL } from "./translation-config";
import type { Block, Doc, Inline } from "./types";

export const TRANSLATION_SETTINGS_KEY = "translationSettings";
export const TRANSLATION_PORT_NAME = "translation";

export type TranslationMode = "quick" | "normal";
export type TranslationState = "idle" | "translating" | "success" | "error" | "stale";
export type PreviewContentMode = "original" | "translated";
export type PreviewFormatMode = "wechat" | "markdown";
export type TranslationStep = "prepare" | "analyze" | "translate" | "apply";
export type DetectedLanguage = "zh-CN" | "en" | "unknown";

export type TranslationSettings = {
  apiKey: string;
  baseURL: string;
  model: string;
  targetLanguage: string;
  mode: TranslationMode;
  audience: string;
  stylePreset: string;
  glossary: string;
  preserveTerms: string;
  extraInstructions: string;
  chunkThreshold: number;
  chunkMaxUnits: number;
};

export type TranslationInput = {
  id: string;
  kind: "rich_text" | "image_alt" | "title";
  content: string;
};

export type TranslationOutput = {
  id: string;
  content: string;
};

export type TranslationJobRequest = {
  jobId: string;
  sourceHash: string;
  doc: Doc;
  settings: Partial<TranslationSettings> & { signature?: string };
};

export type TranslationPortClientMessage =
  | { type: "translation/start"; payload: TranslationJobRequest }
  | { type: "translation/cancel"; jobId: string }
  | { type: "translation/query-state" };

export type TranslationBackgroundState = {
  jobId: string;
  sourceHash: string;
  status: "translating" | "success" | "error";
  step?: TranslationStep;
  label?: string;
  detail?: string;
  completed?: number;
  total?: number;
  outputs?: TranslationOutput[];
  message?: string;
};

export type TranslationPortServerMessage =
  | {
      type: "translation/state";
      state: TranslationBackgroundState | null;
    }
  | {
      type: "translation/progress";
      jobId: string;
      step: TranslationStep;
      label: string;
      detail?: string;
      completed?: number;
      total?: number;
    }
  | {
      type: "translation/result";
      jobId: string;
      outputs: TranslationOutput[];
    }
  | {
      type: "translation/error";
      jobId: string;
      message: string;
    };

export const DEFAULT_TRANSLATION_SETTINGS: TranslationSettings = {
  apiKey: "",
  baseURL: "",
  model: DEFAULT_TRANSLATION_MODEL,
  targetLanguage: "zh-CN",
  mode: "normal",
  audience: "general",
  stylePreset: "storytelling",
  glossary: "",
  preserveTerms: "",
  extraInstructions: "",
  chunkThreshold: 8000,
  chunkMaxUnits: 12
};

const escapeXmlText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Keep the metadata in the source document. A stable slot number distinguishes
// adjacent links even when their labels match, without sending their URLs.
const serializeInlines = (inlines: Inline[]): string =>
  inlines.map(({ type, content }, index) =>
    `<${type} n="${index}">${escapeXmlText(content)}</${type}>`
  ).join("");

const xmlEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };
const unescapeXmlText = (value: string): string =>
  value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, entity) => xmlEntities[entity]);

// The service worker has no DOMParser. This deliberately accepts only our flat
// sequence of text leaves. HTML parsers also treat <link> as a void element.
const readLeaves = (markup: string) => {
  const tag = /<([a-z]+) n="(\d+)">([^<>]*)<\/\1>/gy;
  const leaves: { type: string; content: string }[] = [];
  while (tag.lastIndex < markup.length) {
    const match = tag.exec(markup);
    if (!match || match[2] !== String(leaves.length)) return null;
    leaves.push({ type: match[1], content: unescapeXmlText(match[3]) });
  }
  return leaves;
};

const urlPattern = /(?:https?:\/\/|www\.)[^\s<>"，。！？；、）】]+/gi;
const withoutUrls = (value: string): string => value.replace(urlPattern, " ");
const urls = (text:string) => (text.match(urlPattern) ?? []).map(url=>url.replace(/[.,;!?]+$/, "")).join("\n");

const isTranslatable = (value: string): boolean => Boolean(withoutUrls(value).trim());

const validatedLeaves = (source: string, markup: string) => {
  const original = readLeaves(source);
  const translated = readLeaves(markup);
  if (!original || !translated || original.length !== translated.length) return null;
  return original.every(({ type, content }, index) => {
    const leaf = translated[index];
    if (leaf.type !== type) return false;
    if (type === "code" || !isTranslatable(content)) return leaf.content === content;
    return Boolean(leaf.content.trim()) && urls(content) === urls(leaf.content);
  }) ? translated : null;
};

export const parseTranslatedInlines = (markup: string, fallback: Inline[]): Inline[] => {
  const leaves = validatedLeaves(serializeInlines(fallback), markup);
  if (!leaves) return fallback;
  return fallback.map((inline, i) => ({ ...inline, content: leaves[i].content }));
};

// Validate in both the worker (before persisting success) and the UI (before
// applying restored results). A duplicate invalidates that ID even when equal.
export const validTranslationOutputs = (
  inputs: TranslationInput[],
  outputs: unknown
): Map<string, string> => {
  if (!Array.isArray(outputs)) throw new Error("翻译结果缺少 items 数组");
  const expected = new Map(inputs.map((input) => [input.id, input]));
  const seen = new Set<string>();
  const valid = new Map<string, string>();
  for (const item of outputs) {
    const input = expected.get(item?.id);
    if (!input) throw new Error("翻译结果包含未知编号");
    if (seen.has(input.id)) {
      valid.delete(input.id);
      continue;
    }
    seen.add(input.id);
    if (typeof item.content !== "string" || !item.content.trim()) continue;
    if (input.kind === "rich_text") {
      if (!validatedLeaves(input.content, item.content)) continue;
    } else if (urls(input.content) !== urls(item.content)) continue;
    valid.set(input.id, item.content);
  }
  return valid;
};

export const normalizeTranslationSettings = (
  value?: Partial<TranslationSettings> | null
): TranslationSettings => {
  const merged = { ...DEFAULT_TRANSLATION_SETTINGS, ...(value ?? {}) };

  return {
    ...merged,
    apiKey: String(merged.apiKey ?? "").trim(),
    baseURL: String(merged.baseURL ?? "").trim(),
    model: String(merged.model ?? DEFAULT_TRANSLATION_SETTINGS.model).trim() || DEFAULT_TRANSLATION_SETTINGS.model,
    targetLanguage:
      String(merged.targetLanguage ?? DEFAULT_TRANSLATION_SETTINGS.targetLanguage).trim() === "en"
        ? "en"
        : "zh-CN",
    mode: merged.mode === "quick" ? "quick" : "normal",
    audience: String(merged.audience ?? DEFAULT_TRANSLATION_SETTINGS.audience).trim(),
    stylePreset: String(merged.stylePreset ?? DEFAULT_TRANSLATION_SETTINGS.stylePreset).trim(),
    glossary: String(merged.glossary ?? "").trim(),
    preserveTerms: String(merged.preserveTerms ?? "").trim(),
    extraInstructions: String(merged.extraInstructions ?? "").trim(),
    chunkThreshold: Number.isFinite(merged.chunkThreshold) ? Math.max(2000, Number(merged.chunkThreshold)) : DEFAULT_TRANSLATION_SETTINGS.chunkThreshold,
    chunkMaxUnits: Number.isFinite(merged.chunkMaxUnits) ? Math.max(1, Number(merged.chunkMaxUnits)) : DEFAULT_TRANSLATION_SETTINGS.chunkMaxUnits
  };
};

export const hashDoc = (doc: Doc): string => {
  const input = JSON.stringify(doc);
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }
  return `doc_${(hash >>> 0).toString(16)}`;
};

// Collection, language detection and application share a walk so their IDs
// cannot drift when a new block kind is introduced.
const visitTranslationUnits = (
  doc: Doc,
  visit: (input: TranslationInput, text: string, apply: (value: string) => void) => void
) => {
  let richTextIndex = 0;
  let imageAltIndex = 0;
  const first = doc.blocks[0];
  const sameHeading = first?.type === "heading" && doc.title?.trim() ===
    first.children.map((inline) => inline.content).join("").trim();

  if (doc.title && isTranslatable(doc.title) && !sameHeading) {
    visit({ id: "title", kind: "title", content: doc.title }, doc.title, (text) => { doc.title = text; });
  }

  const rich = (owner: { children: Inline[] }) => {
    const text = owner.children.map((inline) => inline.type === "code" ? " " : withoutUrls(inline.content)).join("");
    if (!text.trim()) return;
    visit({
      id: `rich_text_${richTextIndex++}`,
      kind: "rich_text",
      content: serializeInlines(owner.children)
    }, text, (value) => {
      owner.children = parseTranslatedInlines(value, owner.children);
      if (sameHeading && owner === first) doc.title = owner.children.map((inline) => inline.content).join("");
    });
  };

  const walk = (block: Block): void => {
    switch (block.type) {
      case "paragraph":
      case "heading":
      case "quote":
      case "callout":
      case "emphasis":
        rich(block);
        break;
      case "list":
        block.items.forEach((item) => {
          rich(item);
          item.nested?.forEach(walk);
        });
        break;
      case "steps":
        block.items.forEach(rich);
        break;
      case "table":
        block.rows.forEach((row) => row.cells.forEach(rich));
        break;
      case "image":
        if (block.alt && isTranslatable(block.alt)) {
          visit({ id: `image_alt_${imageAltIndex++}`, kind: "image_alt", content: block.alt },
            block.alt, (value) => { block.alt = value; });
        }
        break;
    }
  };

  doc.blocks.forEach(walk);
};

export const collectTranslationInputs = (doc: Doc): TranslationInput[] => {
  const inputs: TranslationInput[] = [];
  visitTranslationUnits(doc, (input) => inputs.push(input));
  return inputs;
};

export const applyTranslationOutputsToDoc = (doc: Doc, translatedOutputs: TranslationOutput[]): Doc => {
  const inputs = collectTranslationInputs(doc);
  const valid = validTranslationOutputs(inputs, translatedOutputs);
  if (valid.size !== inputs.length) throw new Error("译文不完整或富文本格式已改变，请重新翻译");
  const result = structuredClone(doc);
  visitTranslationUnits(result, ({ id }, _, apply) => apply(valid.get(id)!));
  return result;
};

export const getTranslationSourceText = (doc: Doc): string => {
  const lines: string[] = [];
  visitTranslationUnits(doc, (_, text) => lines.push(withoutUrls(text)));
  return lines.join("\n");
};

export const detectDocLanguage = (doc: Doc): DetectedLanguage => {
  const text = getTranslationSourceText(doc).trim();
  if (!text) return "unknown";

  const cjkMatches = text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  const englishWordMatches = text.match(/\b[A-Za-z][A-Za-z'-]*\b/g) ?? [];

  const cjkCount = cjkMatches.length;
  const latinCount = latinMatches.length;
  const englishWordCount = englishWordMatches.length;

  if (cjkCount >= 12 && cjkCount >= latinCount * 0.6) {
    return "zh-CN";
  }

  if (englishWordCount >= 8 && latinCount > cjkCount * 1.5) {
    return "en";
  }

  if (cjkCount >= 6 && cjkCount > latinCount) {
    return "zh-CN";
  }

  if (englishWordCount >= 4 && latinCount > cjkCount) {
    return "en";
  }

  return "unknown";
};
