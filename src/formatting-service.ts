import formattingPromptTemplate from "./prompts/formatting-plan.md";
import { callResponsesApi, formatUserFriendlyError, renderPromptTemplate, ServiceError } from "./translation-service";
import { normalizeFormattingOperations } from "./formatting";
import type { FormattingBlockSummary, FormattingOperation, FormattingSettings } from "./formatting";

// 连续段落也要遵守分块上限。优先在靠近末尾的章节边界切分，避免拆开同一小节。
export const chunkSummaries = (
  inputs: FormattingBlockSummary[],
  settings: FormattingSettings
): FormattingBlockSummary[][] => {
  const chunks: FormattingBlockSummary[][] = [];
  const lengths = inputs.map(input => JSON.stringify(input).length);
  const maxUnits = Math.max(1, Math.floor(settings.chunkMaxUnits));
  for (let start = 0; start < inputs.length;) {
    let end = start + 1;
    let chars = lengths[start] + 2; // []
    while (end < inputs.length && end - start < maxUnits &&
        chars + 1 + lengths[end] <= settings.chunkThreshold) {
      chars += 1 + lengths[end++];
    }
    if (end < inputs.length) {
      const earliest = start + Math.ceil((end - start) * 0.65);
      for (let i = end; i >= earliest; i--) {
        if (inputs[i].type === "heading" || inputs[i - 1].type === "divider") {
          end = i;
          break;
        }
      }
    }
    chunks.push(inputs.slice(start, end));
    start = end;
  }
  return chunks;
};

const buildExtraInstructionsBlock = (settings: FormattingSettings): string => {
  const extra = settings.extraInstructions.trim();
  return extra ? `\nExtra requirements (still obey all hard constraints):\n${extra}` : "";
};

export const planFormatting = async (params: {
  inputs: FormattingBlockSummary[];
  settings: FormattingSettings;
  signal: AbortSignal;
  onChunkProgress?: (current: number, total: number) => void;
}): Promise<FormattingOperation[]> => {
  const chunks = chunkSummaries(params.inputs, params.settings);
  const operations: FormattingOperation[] = [];
  const context = ({ type, text }: FormattingBlockSummary) => ({ type, text: text.slice(0, 80) });
  let quoteSlots = Math.max(0, 2 - params.inputs.filter(block => block.quoteCard).length);
  let start = 0;

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    params.onChunkProgress?.(index + 1, chunks.length);

    const input = renderPromptTemplate(formattingPromptTemplate, {
      AGGRESSIVENESS: params.settings.aggressiveness,
      EXTRA_INSTRUCTIONS_BLOCK: buildExtraInstructionsBlock(params.settings),
      BLOCKS_JSON: JSON.stringify({
        title: params.inputs[0].title,
        part: index + 1,
        totalParts: chunks.length,
        quoteSlots,
        before: params.inputs.slice(Math.max(0, start - 2), start).map(context),
        blocks: chunk,
        after: params.inputs.slice(start + chunk.length, start + chunk.length + 2).map(context)
      })
    });

    let payload: { operations: FormattingOperation[] };
    try {
      payload = await callResponsesApi<{ operations: FormattingOperation[] }>({
        settings: params.settings,
        input,
        signal: params.signal
      });
    } catch (error) {
      const detail = formatUserFriendlyError(error);
      throw new ServiceError(`排版第 ${index + 1}/${chunks.length} 部分失败，${detail}`);
    }

    if (!Array.isArray(payload?.operations)) throw new Error("排版方案格式不正确，请重试");
    const local = normalizeFormattingOperations(payload.operations, chunk);
    operations.push(...local);
    start += chunk.length;
    quoteSlots = Math.max(0, quoteSlots - local.filter(op => op.op === "convert" && op.to === "quote-card").length);
  }

  return normalizeFormattingOperations(operations, params.inputs);
};
