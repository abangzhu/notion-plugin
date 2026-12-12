import { DEFAULT_TRANSLATION_MODEL } from "./translation-config";
import type { Block, Doc, Inline, StepsBlock } from "./types";

export const FORMATTING_SETTINGS_KEY = "formattingSettings";
export const FORMATTING_PORT_NAME = "formatting";

export type FormattingState = "idle" | "formatting" | "success" | "error" | "stale";
export type FormattingStep = "prepare" | "plan" | "apply";
export type FormattingAggressiveness = "conservative" | "balanced" | "bold";

// 给 AI 的只读块摘要：仅含稳定 ID、类型与纯文本预览（供理解语义，禁止改写/复述）
export type FormattingBlockSummary = {
  blockId: string;
  type: Block["type"];
  level?: 1 | 2 | 3;
  text: string;
  title?: string;
  section?: string;
  hasEmphasis?: boolean;
  quoteCard?: boolean;
  needsContext?: boolean;
  emphasisCandidates?: { id: string; text: string; kind?: CandidateKind }[];
};

type CandidateKind = "metric" | "claim" | "action" | "sentence" | "clause";

// AI 只能输出"排版决策指令"，schema 中没有任何正文文字字段 → 构造性保证不改字
export type ConvertOperation =
  | { op: "convert"; blockId: string; to: "heading"; level: 1 | 2 | 3 }
  | { op: "convert"; blockId: string; to: "quote-card" }
  | { op: "convert"; blockId: string; to: "callout"; icon?: string }
  | { op: "convert"; blockId: string; to: "emphasis" };

export type FormattingOperation =
  | ConvertOperation
  | { op: "emphasize-inline"; blockId: string; candidateId: string }
  | { op: "insert-divider"; afterBlockId: string }
  | { op: "group-steps"; blockIds: string[]; ordered?: boolean };

export type FormattingSettings = {
  apiKey: string;
  baseURL: string;
  model: string;
  aggressiveness: FormattingAggressiveness;
  extraInstructions: string;
  chunkThreshold: number;
  chunkMaxUnits: number;
};

export type FormattingJobRequest = {
  jobId: string;
  sourceHash: string;
  doc: Doc;
  settings: Partial<FormattingSettings> & { signature?: string };
};

export type FormattingPortClientMessage =
  | { type: "formatting/start"; payload: FormattingJobRequest }
  | { type: "formatting/cancel"; jobId: string }
  | { type: "formatting/discard-result"; sourceHash: string; jobId?: string }
  | { type: "formatting/query-state" };

export type FormattingBackgroundState = {
  jobId: string;
  sourceHash: string;
  status: "formatting" | "success" | "error";
  step?: FormattingStep;
  label?: string;
  detail?: string;
  completed?: number;
  total?: number;
  operations?: FormattingOperation[];
  message?: string;
};

export type FormattingPortServerMessage =
  | { type: "formatting/state"; state: FormattingBackgroundState | null }
  | {
      type: "formatting/progress";
      jobId: string;
      step: FormattingStep;
      label: string;
      detail?: string;
      completed?: number;
      total?: number;
    }
  | { type: "formatting/result"; jobId: string; operations: FormattingOperation[] }
  | { type: "formatting/error"; jobId: string; message: string };

// 排版额外说明的默认值：用户留空时回退到它（设置面板会预填，可直接修改或一键恢复）
const PREVIOUS_DEFAULT_INSTRUCTIONS = [
  "面向手机端公众号读者，优先保证阅读节奏：每 3～5 段给读者一个视觉落点即可，不要堆砌卡片。",
  "优先用段内强调标出核心结论、关键数字和可执行建议；只有独立成段的观点总结才转为重点卡片。",
  "提示、注意事项、风险提醒用 Callout；明确的操作流程（第一步/然后/最后）合并为步骤卡。",
  "金句卡只留给真正适合被截图转发的一句话，全文不超过 2 张。"
].join("\n");

export const DEFAULT_FORMATTING_INSTRUCTIONS = [
  "先看文章体裁和已有层级。教程突出操作，报告突出结论及限制，访谈和随笔保留作者节奏。",
  "读者只扫标题和粗体也应理解原意。保留否定、转折、条件、单位和比较基准，避免孤立强调数字。",
  "优先段内加粗。已编号的步骤保留原样。金句卡全文最多 2 张，原文层次清晰时可以不做任何调整。"
].join("\n");

export const DEFAULT_FORMATTING_SETTINGS: FormattingSettings = {
  apiKey: "",
  baseURL: "",
  model: DEFAULT_TRANSLATION_MODEL,
  aggressiveness: "balanced",
  extraInstructions: DEFAULT_FORMATTING_INSTRUCTIONS,
  chunkThreshold: 12000,
  chunkMaxUnits: 60
};

const AGGRESSIVENESS_VALUES: FormattingAggressiveness[] = ["conservative", "balanced", "bold"];

export const normalizeFormattingSettings = (
  value?: Partial<FormattingSettings> | null
): FormattingSettings => {
  const merged = { ...DEFAULT_FORMATTING_SETTINGS, ...(value ?? {}) };
  const extra = String(merged.extraInstructions ?? "").trim();
  const aggressiveness = AGGRESSIVENESS_VALUES.includes(merged.aggressiveness as FormattingAggressiveness)
    ? (merged.aggressiveness as FormattingAggressiveness)
    : DEFAULT_FORMATTING_SETTINGS.aggressiveness;

  return {
    apiKey: String(merged.apiKey ?? "").trim(),
    baseURL: String(merged.baseURL ?? "").trim(),
    model:
      String(merged.model ?? DEFAULT_FORMATTING_SETTINGS.model).trim() ||
      DEFAULT_FORMATTING_SETTINGS.model,
    aggressiveness,
    // 设置页曾将旧版默认说明直接写入配置。只迁移完全匹配的文本，保留自定义要求。
    extraInstructions: !extra || extra === PREVIOUS_DEFAULT_INSTRUCTIONS ? DEFAULT_FORMATTING_INSTRUCTIONS : extra,
    chunkThreshold: Number.isFinite(merged.chunkThreshold)
      ? Math.max(2000, Number(merged.chunkThreshold))
      : DEFAULT_FORMATTING_SETTINGS.chunkThreshold,
    chunkMaxUnits: Number.isFinite(merged.chunkMaxUnits)
      ? Math.max(1, Number(merged.chunkMaxUnits))
      : DEFAULT_FORMATTING_SETTINGS.chunkMaxUnits
  };
};

const djb2 = (input: string): string => {
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }
  return (hash >>> 0).toString(16);
};

// 排版设置 hash（剔除 apiKey），用于缓存键，避免敏感信息进入存储键
export const hashFormatting = (settings: FormattingSettings): string =>
  `fmt_v3_${djb2(JSON.stringify({ ...settings, apiKey: "" }))}`;

// === 纯文本提取（仅用于摘要与不改字校验，不含渲染层附加的 icon/序号） ===

const inlineText = (inlines: Inline[]): string => inlines.map((inline) => inline.content).join("");

const blockInlineText = (block: Block): string => {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
    case "callout":
    case "emphasis":
      return inlineText(block.children);
    case "steps":
      return block.items.map((item) => inlineText(item.children)).join("\n");
    case "list":
      return block.items
        .map((item) => {
          const nested = item.nested?.map((n) => n.items.map((i) => inlineText(i.children)).join("\n")) ?? [];
          return [inlineText(item.children), ...nested].join("\n");
        })
        .join("\n");
    case "table":
      return block.rows
        .map((row) => row.cells.map((cell) => inlineText(cell.children)).join(""))
        .join("");
    case "image":
      return block.alt ?? "";
    case "code":
      return block.code;
    default:
      return "";
  }
};

const MAX_SUMMARY_LEN = 200;

// Keep qualifiers and the claim they qualify together. If the complete span would be too
// long or would cross a link, code or other styled run, leave the source untouched.
const qualification = /不|没|无|未|并非|无法|却|但|然而|只是|除非|如果|若|仅|才可能|尽管|虽然|也许|可能|尚|前提|取决于|假如|否则|\b(?:but|however|unless|if|only|except|although|yet|might|may|could|no|not|never|without|despite|provided|cannot)\b|n['’]t\b/iu;
const continuesClaim = /^\s*(?:但|不过|然而|只是|反之|相反|前提是|除非|这并不|这不|仅限|仍需|尚未|需要注意|值得注意|事实上|实际[上是]|(?:but|however|yet|unless|except|in fact|that said|this (?:does not|may not|is limited))\b)/iu;
const metric = /\d[\d,.]{0,24}\s{0,4}(?:[%％‰]|个?百分点|倍|万|亿|元|毫秒|小时|分钟|人次|秒|天|年内|(?:ms|seconds?|hours?|days?|percent|million)\b)|(?:增长|减少|下降|降低|提高|升至|降至|节省|翻倍|提升|从).{0,12}\d/iu;
const claim = /关键|本质|结论|核心|才是|意味着|因此|由此可见|结果表明|\b(?:therefore|conclusion|means|finding|key)\b/iu;
const action = /建议|务必|切记|优先|确保|应当|需要|请先|\b(?:must|should|ensure|recommend)\b/iu;
const hasAuthorEmphasis = (children: Inline[]) => children.some(child =>
  child.type === "bold" || child.type === "highlight" || child.type === "underline" ||
  ("color" in child && Boolean(child.color)));

const emphasisCandidates = (block: Block) => {
  if (block.type !== "paragraph" || hasAuthorEmphasis(block.children)) return [];
  const text = inlineText(block.children);
  const candidates: { id: string; text: string; start: number; end: number; kind: CandidateKind }[] = [];
  const add = (raw: string, at: number, wholeSentence: boolean) => {
    const trimmed = raw.trim();
    if (trimmed.length < 4 || trimmed.length > 64 || !/\p{L}/u.test(trimmed)) return;
    const kind: CandidateKind = metric.test(trimmed) ? "metric" : claim.test(trimmed) ? "claim" :
      action.test(trimmed) ? "action" : wholeSentence ? "sentence" : "clause";
    // A concise standalone metric needs its baseline and unit, even in a short paragraph.
    if (trimmed.length > text.length * 0.4 && !(wholeSentence && kind === "metric" && trimmed.length <= 32)) return;
    const start = at + raw.indexOf(trimmed);
    const end = start + trimmed.length;
    let offset = 0;
    const plain = block.children.every((child) => {
      const overlaps = offset < end && offset + child.content.length > start;
      offset += child.content.length;
      return !overlaps || (child.type === "text" && !child.color);
    });
    if (plain) candidates.push({ id: `span_${start}_${end}`, text: trimmed, start, end, kind });
  };

  const sentences = [...text.matchAll(/[^\n]+?(?:[。！？][”’」』]*|[.!?]["”’]*(?=\s|$)|(?=\n|$))/gu)];
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i][0];
    const at = sentences[i].index!;
    if (continuesClaim.test(sentence) || continuesClaim.test(sentences[i + 1]?.[0] ?? "")) continue;
    add(sentence, at, true);
    if (qualification.test(sentence) || metric.test(sentence)) continue;
    // Retain exact offsets and punctuation across multiple plain inline runs.
    for (const part of sentence.matchAll(/.+?(?:[，；]|[,;](?=\s)|$)/gu)) {
      if (part[0] !== sentence) add(part[0], at + part.index!, false);
    }
  }
  const priority = { metric: 0, claim: 1, action: 2, sentence: 3, clause: 4 };
  return candidates.sort((a, b) => priority[a.kind] - priority[b.kind]).slice(0, 8);
};

export const collectFormattingInputs = (doc: Doc): FormattingBlockSummary[] => {
  const headings: string[] = [];
  const title = doc.title?.trim().slice(0, 100);
  const previews = doc.blocks.map(block => blockInlineText(block).slice(0, MAX_SUMMARY_LEN));
  return doc.blocks.map((block, index) => {
    const text = previews[index];
    if (block.type === "heading") {
      headings.length = block.level - 1;
      headings.push(text);
    }
    const section = headings.filter(Boolean).join(" / ").slice(-100);
    const summary: FormattingBlockSummary = {
      blockId: `blk_${index}`,
      type: block.type,
      ...(block.type === "heading" ? { level: block.level } : {}),
      ...(block.type === "quote" && block.variant === "card" ? { quoteCard: true } : {}),
      ...(index === 0 && title ? { title } : {}),
      ...(section ? { section } : {}),
      text
    };
    if (block.type === "paragraph") {
      if (hasAuthorEmphasis(block.children)) summary.hasEmphasis = true;
      if (continuesClaim.test(text) || continuesClaim.test(previews[index + 1] ?? "")) summary.needsContext = true;
      summary.emphasisCandidates = summary.needsContext ? [] :
        emphasisCandidates(block).map(({ id, text, kind }) => ({ id, text, kind }));
    }
    return summary;
  });
};

const emphasizeInline = (block: Block, candidateId: string): Block => {
  const candidate = emphasisCandidates(block).find((span) => span.id === candidateId);
  if (!candidate || block.type !== "paragraph") return block;
  let offset = 0;
  const children = block.children.flatMap((child): Inline[] => {
    const start = offset;
    offset += child.content.length;
    const left = Math.max(0, candidate.start - start);
    const right = Math.min(child.content.length, candidate.end - start);
    if (left >= right) return [child];
    return [
      ...(left > 0 ? [{ ...child, content: child.content.slice(0, left) }] : []),
      { type: "bold", content: child.content.slice(left, right) },
      ...(right < child.content.length ? [{ ...child, content: child.content.slice(right) }] : [])
    ];
  });
  return { ...block, children };
};

// === 回填：把排版指令不可变地应用到 Doc，正文文字始终从原块搬运 ===

const HAS_INLINE_CHILDREN = new Set(["paragraph", "heading", "quote", "callout", "emphasis"]);

const childrenOf = (block: Block): Inline[] =>
  HAS_INLINE_CHILDREN.has(block.type) ? (block as Extract<Block, { children: Inline[] }>).children : [];

// callout icon 是唯一的自由字符串：限制为短 emoji，异常则回退默认，绝不让正文混入
const sanitizeEmoji = (icon?: string): string | undefined => {
  if (!icon) return undefined;
  const trimmed = icon.trim();
  if (!trimmed) return undefined;
  return ["💡", "⚠️", "📌", "✅", "ℹ️"].includes(trimmed) ? trimmed : "💡";
};

const convertBlock = (block: Block, op: ConvertOperation): Block => {
  const kids = childrenOf(block);
  // list/table/image/code/divider 无 inline children → 拒绝转换，原样返回（防丢字）
  if (kids.length === 0) return block;
  switch (op.to) {
    case "heading":
      return { type: "heading", level: op.level, children: kids };
    case "quote-card":
      return { type: "quote", children: kids, variant: "card" };
    case "callout":
      return { type: "callout", icon: sanitizeEmoji(op.icon), children: kids };
    case "emphasis":
      return { type: "emphasis", children: kids };
  }
};

const buildStepsBlock = (blocks: Block[], ordered: boolean): StepsBlock => ({
  type: "steps",
  ordered,
  items: blocks.map((block) => ({ children: childrenOf(block) }))
});

const splitIntoConsecutiveRuns = (sorted: number[]): number[][] => {
  const runs: number[][] = [];
  let current: number[] = [];
  sorted.forEach((value) => {
    if (current.length === 0 || value === current[current.length - 1] + 1) {
      current.push(value);
    } else {
      runs.push(current);
      current = [value];
    }
  });
  if (current.length > 0) runs.push(current);
  return runs;
};

// 排版应用 + 锚点映射：返回排版后的 doc，以及 base 块索引 → 输出块索引 的映射。
// 映射用于把"锚定到 base 块"的配图插到排版后对应的输出位置（被合并进 steps 的多块都映射到该 steps 块）。
export const applyFormattingWithAnchors = (
  doc: Doc,
  operations: FormattingOperation[]
): { doc: Doc; anchorOf: Map<number, number> } => {
  const clone = structuredClone(doc);
  const blocks = clone.blocks;

  const indexOf = (id: string): number => {
    const match = /^blk_(\d+)$/.exec(id);
    if (!match) return -1;
    const index = Number(match[1]);
    return index >= 0 && index < blocks.length ? index : -1;
  };

  type GroupPlan = { start: number; end: number; ordered: boolean };
  const groups: GroupPlan[] = [];
  const convertAt = new Map<number, ConvertOperation>();
  const dividerAfter = new Set<number>();
  const consumed = new Set<number>();

  const inlineAt = new Map<number, string>();
  normalizeFormattingOperations(operations, collectFormattingInputs(doc)).forEach((op) => {
    if (op.op === "group-steps") {
      const sorted = Array.from(
        new Set(op.blockIds.map(indexOf).filter((index) => index >= 0))
      ).sort((a, b) => a - b);
      splitIntoConsecutiveRuns(sorted).forEach((run) => {
        if (run.length < 2) return;
        // 区间内任一块无 inline children（list/table/image/code）→ 拒绝整组（防丢字）
        if (run.some((index) => childrenOf(blocks[index]).length === 0)) return;
        if (run.some((index) => consumed.has(index))) return;
        run.forEach((index) => consumed.add(index));
        groups.push({ start: run[0], end: run[run.length - 1], ordered: op.ordered ?? true });
      });
    } else if (op.op === "insert-divider") {
      const index = indexOf(op.afterBlockId);
      if (index >= 0) dividerAfter.add(index);
    } else if (op.op === "emphasize-inline") {
      inlineAt.set(indexOf(op.blockId), op.candidateId);
    } else if (op.op === "convert") {
      const index = indexOf(op.blockId);
      if (index >= 0) convertAt.set(index, op);
    }
  });

  const out: Block[] = [];
  const anchorOf = new Map<number, number>();
  for (let index = 0; index < blocks.length; ) {
    const group = groups.find((plan) => plan.start === index);
    if (group) {
      const outIndex = out.length;
      out.push(buildStepsBlock(blocks.slice(group.start, group.end + 1), group.ordered));
      // 组内每个 base 块都映射到这个 steps 输出块
      for (let inner = group.start; inner <= group.end; inner += 1) {
        anchorOf.set(inner, outIndex);
      }
      index = group.end + 1;
      continue;
    }
    if (consumed.has(index)) {
      index += 1;
      continue;
    }
    const conversion = convertAt.get(index);
    const outIndex = out.length;
    const candidateId = inlineAt.get(index);
    const block = candidateId ? emphasizeInline(blocks[index], candidateId) : blocks[index];
    out.push(conversion ? convertBlock(block, conversion) : block);
    anchorOf.set(index, outIndex);
    if (dividerAfter.has(index)) out.push({ type: "divider" });
    index += 1;
  }

  return { doc: { ...clone, blocks: out }, anchorOf };
};

export const applyFormattingOperationsToDoc = (doc: Doc, operations: FormattingOperation[]): Doc =>
  applyFormattingWithAnchors(doc, operations).doc;

const numberedStep = /^\s*(?:第\s*[一二三四五六七八九十百\d]+\s*步|步骤\s*[一二三四五六七八九十\d]+|step\s*\d+|[（(][一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十\d]+[、．:：)）.\s]|[①-⑳])/iu;

// Validate model output and cached plans before rendering. One structural change per block,
// at most one visual card/group per four source blocks; inline emphasis has a separate budget.
export const normalizeFormattingOperations = (
  value: unknown,
  inputs?: FormattingBlockSummary[]
): FormattingOperation[] => {
  if (!Array.isArray(value)) return [];
  const byId = new Map(inputs?.map((input) => [input.blockId, input]));
  const validId = (id: unknown): id is string =>
    typeof id === "string" && /^blk_(?:0|[1-9]\d*)$/.test(id) &&
    Number.isSafeInteger(Number(id.slice(4))) && (!inputs || byId.has(id));
  const indexOf = (id: string) => Number(id.slice(4));
  const valid: FormattingOperation[] = [];
  for (const op of value) {
    if (!op || typeof op !== "object") continue;
    if (op.op === "convert" && validId(op.blockId)) {
      const input = byId.get(op.blockId);
      if (input && (input.type !== "paragraph" || !input.text.trim() || input.needsContext || input.hasEmphasis)) continue;
      if (op.to === "heading") {
        if (![1, 2, 3].includes(op.level) || (input && (input.text.length > 48 || /[。！？\n]/u.test(input.text)))) continue;
        valid.push({ op: "convert", blockId: op.blockId, to: "heading", level: op.level });
      } else if (["quote-card", "callout", "emphasis"].includes(op.to)) {
        if (input && input.text.length > (op.to === "quote-card" ? 90 : 180)) continue;
        if (input && op.to === "quote-card" &&
            /[。！？\n]|[.!?]\s/u.test(input.text.trim().replace(/["”’」』]+$/u, "").slice(0, -1))) continue;
        valid.push({ op: "convert", blockId: op.blockId, to: op.to,
          ...(op.to === "callout" && typeof op.icon === "string" ? { icon: sanitizeEmoji(op.icon) ?? "💡" } : {}) });
      }
    } else if (op.op === "emphasize-inline" && validId(op.blockId) && typeof op.candidateId === "string") {
      if (!byId.get(op.blockId)?.emphasisCandidates?.some((candidate) => candidate.id === op.candidateId)) continue;
      valid.push({ op: "emphasize-inline", blockId: op.blockId, candidateId: op.candidateId });
    } else if (op.op === "group-steps" && Array.isArray(op.blockIds)) {
      if (op.blockIds.length < 2 || op.blockIds.length > 6 || !Array.from(op.blockIds).every(validId)) continue;
      const ids = op.blockIds as string[];
      if (ids.some((id, i) => {
        const block = byId.get(id);
        return (block && (block.type !== "paragraph" || !block.text.trim() || block.hasEmphasis ||
                          block.needsContext || numberedStep.test(block.text))) ||
          (i > 0 && indexOf(id) !== indexOf(ids[i - 1]) + 1);
      })) continue;
      if (op.ordered !== undefined && typeof op.ordered !== "boolean") continue;
      valid.push({ op: "group-steps", blockIds: ids, ordered: op.ordered ?? true });
    } else if (op.op === "insert-divider" && validId(op.afterBlockId)) {
      const i = indexOf(op.afterBlockId);
      if (inputs && (!byId.has(`blk_${i + 1}`) || [byId.get(op.afterBlockId), byId.get(`blk_${i + 1}`)].some((b) => b?.type === "heading" || b?.type === "divider"))) continue;
      valid.push({ op: "insert-divider", afterBlockId: op.afterBlockId });
    }
  }
  const position = (op: FormattingOperation) => indexOf(op.op === "group-steps" ? op.blockIds[0] : op.op === "insert-divider" ? op.afterBlockId : op.blockId);
  const priority = (op: FormattingOperation) => op.op === "emphasize-inline" ? 0 : op.op === "insert-divider" ? 2 : 1;
  valid.sort((a, b) => priority(a) - priority(b) || position(a) - position(b));
  const occupied = new Set<number>();
  const positions = (test: (block: FormattingBlockSummary) => boolean) =>
    new Set((inputs ?? []).filter(test).map(b => indexOf(b.blockId)));
  const decorations = positions(b => ["quote", "callout", "emphasis", "steps"].includes(b.type));
  const bold = positions(b => Boolean(b.hasEmphasis));
  const dividers = positions(b => b.type === "divider");
  const boundaries = positions(b => b.type === "image" || b.type === "heading");
  const nearby = (items: Set<number>, index: number, distance: number): boolean => {
    for (let offset = -distance; offset <= distance; offset++) {
      if (items.has(index + offset)) return true;
    }
    return false;
  };
  const result: FormattingOperation[] = [];
  const total = inputs?.length ?? valid.reduce((max, op) => Math.max(max, position(op) + 1), 0);
  const cardLimit = Math.ceil(total / 4);
  let cardCount = decorations.size;
  let quoteCount = positions(b => Boolean(b.quoteCard)).size;
  for (const op of valid) {
    const index = position(op);
    if (op.op === "insert-divider") {
      if (index === 0 || occupied.has(index) || boundaries.has(index) || boundaries.has(index + 1) ||
          nearby(decorations, index, 1) || nearby(dividers, index, 5)) continue;
      dividers.add(index);
      result.push(op);
      continue;
    }
    const indices = op.op === "group-steps" ? op.blockIds.map(indexOf) : [index];
    if (indices.some((i) => occupied.has(i))) continue;
    const card = op.op === "group-steps" || (op.op === "convert" && op.to !== "heading");
    if (card && (cardCount >= cardLimit || indices.some(i => nearby(decorations, i, 3)))) continue;
    if (card && op.op === "convert" && nearby(bold, index, 1)) continue;
    if (op.op === "emphasize-inline") {
      if (bold.size >= Math.ceil(total / 3) || nearby(bold, index, 2) || nearby(decorations, index, 1)) continue;
      bold.add(index);
    }
    if (op.op === "convert" && op.to === "heading") boundaries.add(index);
    if (op.op === "convert" && op.to === "quote-card") {
      if (quoteCount >= 2) continue;
      quoteCount++;
    }
    if (card) {
      indices.forEach(i => decorations.add(i));
      cardCount++;
    }
    indices.forEach((i) => occupied.add(i));
    result.push(op);
  }
  return result.sort((a, b) => position(a) - position(b));
};

// dev/测试护栏：校验排版前后正文 inline 文本逐字一致（顺序也一致）。
// 过滤无文字的块（如插入的分隔符），它们不携带正文，只影响结构。
export const collectDocText = (doc: Doc): string =>
  doc.blocks
    .map((block) => blockInlineText(block))
    .filter((text) => text.length > 0)
    .join("\n");

export const assertTextPreserved = (source: Doc, formatted: Doc): boolean =>
  collectDocText(source) === collectDocText(formatted);
