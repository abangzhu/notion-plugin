import { applyFormattingWithAnchors, type FormattingBlockSummary, type FormattingOperation } from "./formatting";
import { DEFAULT_IMAGE_MODEL, DEFAULT_TRANSLATION_MODEL, IMAGE_MODELS } from "./translation-config";
import type { Block, Doc, ImageBlock } from "./types";

export const ILLUSTRATION_SETTINGS_KEY = "illustrationSettings";
export const ILLUSTRATION_PORT_NAME = "illustration";

export const MAX_ILLUSTRATIONS_LIMIT = 4;

export type IllustrationState = "idle" | "illustrating" | "planned" | "success" | "error" | "stale";
export type IllustrationStep = "prepare" | "plan" | "generate" | "apply";

// AI 规划阶段输出：在某块后配一张图 + 英文图像描述（不含正文文字）
export type IllustrationPlanItem = {
  afterBlockId: string;
  prompt: string;
  alt?: string;
  purpose?: string;
};

// 生图完成后的配图项：data URI + 替代文本
export type IllustrationItem = {
  afterBlockId: string;
  dataUri: string;
  alt: string;
  prompt?: string;
};

export type IllustrationSettings = {
  apiKey: string;
  baseURL: string;
  planningModel: string;  // 规划阶段：分析文章、决定配图位置，需要语言模型
  model: string;          // 生图阶段：调用图片生成接口（如 gpt-image-2）
  maxImages: number;
  // 默认风格跟随文章主题。用户指定风格时以用户为准。
  stylePrompt: string;
};

export type IllustrationJobRequest = {
  jobId: string;
  sourceHash: string;
  doc: Doc;
  settings: Partial<IllustrationSettings> & { signature?: string };
  themeId?: string;
  // 缺省时仅规划。生成时只传用户确认过的条目，单图重生也走此路径。
  plan?: IllustrationPlanItem[];
};

export type IllustrationPortClientMessage =
  | { type: "illustration/start"; payload: IllustrationJobRequest }
  | { type: "illustration/cancel"; jobId: string }
  | { type: "illustration/discard-result"; sourceHash: string; jobId?: string }
  | { type: "illustration/query-state" };

export type IllustrationBackgroundState = {
  jobId: string;
  sourceHash: string;
  status: "illustrating" | "planned" | "success" | "error";
  plan?: IllustrationPlanItem[];
  step?: IllustrationStep;
  label?: string;
  detail?: string;
  completed?: number;
  total?: number;
  items?: IllustrationItem[];
  requested?: number;
  message?: string;
};

export type IllustrationPortServerMessage =
  | { type: "illustration/state"; state: IllustrationBackgroundState | null }
  | { type: "illustration/plan"; jobId: string; plan: IllustrationPlanItem[] }
  | {
      type: "illustration/progress";
      jobId: string;
      step: IllustrationStep;
      label: string;
      detail?: string;
      completed?: number;
      total?: number;
    }
  | {
      type: "illustration/result";
      jobId: string;
      items: IllustrationItem[];
      requested?: number;
    }
  | { type: "illustration/error"; jobId: string; message: string };

// 保留历史默认值，已保存的默认设置也可随文章主题调整风格。
export const DEFAULT_ILLUSTRATION_STYLE_PROMPT =
  "editorial magazine illustration, soft gradient lighting, " +
  "subtle paper grain texture, harmonious palette of two or three colors, " +
  "one clear focal subject, modern and calm mood";

const themeStyles = new Map([
  ["apple", "Clean editorial still life, airy white space, soft daylight, quiet neutral tones"],
  ["magazine", "Editorial print collage, expressive cut paper shapes, rich tonal contrast, subtle halftone grain"],
  ["tech", "Precise technical illustration, fine blue lines, white ground, clear spatial relationships"],
  ["paper", "Restrained ink and watercolor on warm ivory paper, delicate brushwork, natural daylight"],
  ["vivid", "Playful hand-drawn editorial illustration with expressive dark lines and bright marker accents"],
  ["mist", "Calm editorial illustration, layered mist blue shapes, muted slate details, diffuse light"],
  ["bauhaus", "Geometric screen print, simple primary shapes, bold red, yellow and deep blue accents"],
  ["swiss", "Asymmetric Swiss editorial composition, black and white with one red accent, generous margins"]
]);

export const resolveIllustrationStyle = (stylePrompt: string, themeId?: string): string => {
  const style = stylePrompt.trim();
  if (style && style !== DEFAULT_ILLUSTRATION_STYLE_PROMPT) return style;
  return themeStyles.get(themeId ?? "") ?? DEFAULT_ILLUSTRATION_STYLE_PROMPT;
};

export const canIllustrate = (inputs: FormattingBlockSummary[], index: number): boolean => {
  const block = inputs[index];
  return (block?.type === "paragraph" || block?.type === "heading") && Boolean(block.text.trim()) &&
    inputs[index - 1]?.type !== "image" && inputs[index + 1]?.type !== "image";
};

const briefText = (value: unknown, limit: number) => typeof value === "string"
  ? Array.from(value.trim().replace(/\s+/g, " ")).slice(0, limit).join("")
  : "";

// 规划结果和用户确认后的生成请求都先校验，再占用生图额度。
export const normalizeIllustrationPlan = (
  value: unknown,
  inputs: FormattingBlockSummary[],
  maxImages: number
): IllustrationPlanItem[] => {
  if (!Array.isArray(value) || !Number.isFinite(maxImages)) return [];
  const positions = new Map(inputs.map(({ blockId }, index) => [blockId, index]));
  const used = new Set<number>();
  const scenes = new Set<string>();
  const plan: IllustrationPlanItem[] = [];
  for (const item of value) {
    if (plan.length >= Math.min(MAX_ILLUSTRATIONS_LIMIT, Math.floor(maxImages))) break;
    if (!item || typeof item.prompt !== "string") continue;
    const index = positions.get(item.afterBlockId);
    if (index === undefined || !canIllustrate(inputs, index)) continue;
    if (used.has(index) || used.has(index - 1) || used.has(index + 1)) continue;
    const prompt = item.prompt.trim();
    const scene = prompt.toLowerCase().replace(/\s+/g, " ");
    if (!prompt || scenes.has(scene)) continue;
    used.add(index);
    scenes.add(scene);
    const alt = typeof item.alt === "string" && item.alt.trim() !== prompt ? briefText(item.alt, 48) : "";
    const purpose = briefText(item.purpose, 60);
    plan.push({ afterBlockId: item.afterBlockId, prompt, alt: alt || "配图", ...(purpose ? { purpose } : {}) });
  }
  return plan.sort((a, b) => positions.get(a.afterBlockId)! - positions.get(b.afterBlockId)!);
};

export const DEFAULT_ILLUSTRATION_SETTINGS: IllustrationSettings = {
  apiKey: "",
  baseURL: "",
  planningModel: DEFAULT_TRANSLATION_MODEL,
  model: DEFAULT_IMAGE_MODEL,
  maxImages: 4,
  stylePrompt: DEFAULT_ILLUSTRATION_STYLE_PROMPT
};

export const normalizeIllustrationSettings = (
  value?: Partial<IllustrationSettings> | null
): IllustrationSettings => {
  const merged = { ...DEFAULT_ILLUSTRATION_SETTINGS, ...(value ?? {}) };
  const maxImages = Number.isFinite(merged.maxImages)
    ? Math.min(MAX_ILLUSTRATIONS_LIMIT, Math.max(1, Math.round(Number(merged.maxImages))))
    : DEFAULT_ILLUSTRATION_SETTINGS.maxImages;

  return {
    apiKey: String(merged.apiKey ?? "").trim(),
    baseURL: String(merged.baseURL ?? "").trim(),
    planningModel:
      String(merged.planningModel ?? DEFAULT_TRANSLATION_MODEL).trim() ||
      DEFAULT_TRANSLATION_MODEL,
    model: (() => {
      const stored = String(merged.model ?? "").trim();
      if (!stored) return DEFAULT_IMAGE_MODEL;
      // 迁移：旧版本会把语言模型 ID 同步到此字段。若不含 "image" 且不在已知图片模型列表中，视为旧数据重置
      const isKnownImageModel = IMAGE_MODELS.some((m) => m.id === stored);
      const looksLikeImageModel = /image/i.test(stored);
      return isKnownImageModel || looksLikeImageModel ? stored : DEFAULT_IMAGE_MODEL;
    })(),
    maxImages,
    // 留空即使用默认风格（旧版本存的空字符串也会迁移到默认值）
    stylePrompt: String(merged.stylePrompt ?? "").trim() || DEFAULT_ILLUSTRATION_STYLE_PROMPT
  };
};

const djb2 = (input: string): string => {
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }
  return (hash >>> 0).toString(16);
};

// 缓存键用（剔除 apiKey）
export const hashIllustration = (settings: IllustrationSettings): string =>
  `ill_v2_${djb2(JSON.stringify({ ...settings, apiKey: "" }))}`;

const indexOfBlockId = (id: string, length: number): number => {
  const match = /^blk_(\d+)$/.exec(id);
  if (!match) return -1;
  const index = Number(match[1]);
  return index >= 0 && index < length ? index : -1;
};

// 不可变地把生成的配图插入到对应块之后。blockId 规则同 collectFormattingInputs（blk_i）。
export const applyIllustrationsToDoc = (doc: Doc, items: IllustrationItem[]): Doc => {
  const clone = structuredClone(doc);
  const blocks = clone.blocks;

  // 按目标块索引分组（同一 afterBlockId 的多张按给定顺序插入）
  const byIndex = new Map<number, ImageBlock[]>();
  items.forEach((item) => {
    const index = indexOfBlockId(item.afterBlockId, blocks.length);
    if (index < 0) {
      // 越界/非法 id 忽略；打点便于诊断"生成了但没插入"的少图问题
      console.warn(`配图位置 ${item.afterBlockId} 不在当前文档（共 ${blocks.length} 块），已跳过`);
      return;
    }
    const image: ImageBlock = { type: "image", src: item.dataUri, alt: item.alt };
    const list = byIndex.get(index) ?? [];
    list.push(image);
    byIndex.set(index, list);
  });

  if (byIndex.size === 0) return clone;

  const out: Block[] = [];
  blocks.forEach((block, index) => {
    out.push(block);
    const images = byIndex.get(index);
    if (images) out.push(...images);
  });

  return { ...clone, blocks: out };
};

// 统一增强：排版 + 配图都锚定 base 块索引，组合应用使两者顺序无关。
// formatOps 转换/合并/插分隔符 → 产出 anchorOf 映射 → 配图按映射插到排版后对应输出位置。
// 先配图后排版、先排版后配图，结果一致，配图不会因重新排版而错位或消失。
export const applyEnhancementsToDoc = (
  base: Doc,
  operations: FormattingOperation[],
  items: IllustrationItem[]
): Doc => {
  const { doc: formatted, anchorOf } = applyFormattingWithAnchors(base, operations);
  if (items.length === 0) return formatted;

  const baseLength = base.blocks.length;
  const byOutIndex = new Map<number, ImageBlock[]>();
  items.forEach((item) => {
    const baseIndex = indexOfBlockId(item.afterBlockId, baseLength);
    if (baseIndex < 0) {
      console.warn(`配图位置 ${item.afterBlockId} 不在当前文档（共 ${baseLength} 块），已跳过`);
      return;
    }
    const outIndex = anchorOf.get(baseIndex);
    if (outIndex == null) return; // 理论上每个 base 索引都有锚点；防御性跳过
    const image: ImageBlock = { type: "image", src: item.dataUri, alt: item.alt };
    const list = byOutIndex.get(outIndex) ?? [];
    list.push(image);
    byOutIndex.set(outIndex, list);
  });

  if (byOutIndex.size === 0) return formatted;

  const out: Block[] = [];
  formatted.blocks.forEach((block, index) => {
    out.push(block);
    const images = byOutIndex.get(index);
    if (images) out.push(...images);
  });

  return { ...formatted, blocks: out };
};
