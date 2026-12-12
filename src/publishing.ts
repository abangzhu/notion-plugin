import type { Doc } from "./types";
import { THEME_PRESETS } from "./theme-presets";
import { DEFAULT_TYPO, FONT_STACK_HELVETICA, FONT_STACK_PINGFANG, type RenderOptions } from "./theme";
import type { FormattingOperation } from "./formatting";

export type Style = {
  themeId: string;
  density: "compact" | "normal" | "loose";
  size?: number;
  fontId: "native" | "helvetica" | "pingfang";
  emphasisStyle: NonNullable<RenderOptions["emphasisStyle"]>;
  headingFont: NonNullable<RenderOptions["headingFont"]>;
  tableLayout: NonNullable<RenderOptions["tableLayout"]>;
  includeTitle: boolean;
};

export const preset = (id: string) => THEME_PRESETS.find(theme => theme.id === id) ?? THEME_PRESETS[0];
const bodySize = (id: string) => parseFloat(preset(id).typography?.bodySize ?? DEFAULT_TYPO.bodySize);
export const clampSize = (size: number) => Math.max(14, Math.min(18, Math.round(size)));

export function readStyle(value: unknown): Style {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<Style> & { fontScale?: number };
  const themeId = preset(raw.themeId ?? "").id;
  const size = raw.size ?? (raw.fontScale && raw.fontScale !== 1 ? bodySize(themeId) * raw.fontScale : undefined);
  return {
    themeId,
    size: typeof size === "number" && Number.isFinite(size) ? clampSize(size) : undefined,
    density: raw.density === "compact" || raw.density === "loose" ? raw.density : "normal",
    fontId: raw.fontId === "helvetica" || raw.fontId === "pingfang" ? raw.fontId : "native",
    emphasisStyle: raw.emphasisStyle === "weight" || raw.emphasisStyle === "marker" ? raw.emphasisStyle : "theme",
    headingFont: raw.headingFont === "theme" || raw.headingFont === "serif" ? raw.headingFont : "native",
    tableLayout: raw.tableLayout === "original" || raw.tableLayout === "transpose" || raw.tableLayout === "records" ? raw.tableLayout : "auto",
    includeTitle: raw.includeTitle === true
  };
}

export function renderOptions(style: Style) {
  const { themeId, headingFont, includeTitle, tableLayout, density, fontId } = style;
  const typography = { ...DEFAULT_TYPO, ...preset(themeId).typography };
  const size = style.size ?? bodySize(themeId);
  typography.bodySize = size + "px";
  if (typography.bodyLineHeight.endsWith("px")) {
    typography.bodyLineHeight = String(Math.max(1.6, parseFloat(typography.bodyLineHeight) / bodySize(themeId)));
  }
  if (density !== "normal") {
    typography.bodyLineHeight = density === "compact" ? "1.65" : "1.95";
    typography.bodyMarginBottom = density === "compact" ? "12px" : "22px";
  }
  const fontStack = fontId === "helvetica" ? FONT_STACK_HELVETICA : fontId === "pingfang" ? FONT_STACK_PINGFANG : "";
  return { themeId, fontStack, emphasisStyle: style.emphasisStyle, headingFont, includeTitle, tableLayout, typography };
}

export const affected = (op: FormattingOperation) => op.op === "group-steps" ? op.blockIds :
  [op.op === "insert-divider" ? op.afterBlockId : op.blockId];

export function mergePlan(locked: FormattingOperation[], fresh: FormattingOperation[]) {
  const ids = new Set(locked.flatMap(affected));
  return [...locked, ...fresh.filter(op => !affected(op).some(id => ids.has(id)))];
}

export function publishStatus(doc: Doc, images: Map<string, string>) {
  const missing = new Set<string>();
  let count = 0;
  let ready = 0;
  for (const block of doc.blocks) {
    if (block.type !== "image") continue;
    count++;
    if (images.has(block.src) || block.src.startsWith("data:image/")) ready++;
    else missing.add(block.src);
  }
  return { count, ready, missing: Array.from(missing) };
}
