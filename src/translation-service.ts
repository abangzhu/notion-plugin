import OpenAI from "openai";

import analysisPromptTemplate from "./prompts/translation-analysis.md";
import commonRulesTemplate from "./prompts/translation-common-rules.md";
import translationPromptTemplate from "./prompts/translation-structured.md";
import { getTranslationSourceText, validTranslationOutputs } from "./translation";
import type { Doc } from "./types";
import type { TranslationInput, TranslationOutput, TranslationSettings } from "./translation";

type AnalysisResult = {
  summary: string;
};

const OPENAI_REQUEST_TIMEOUT_MS = 90_000;
const OPENAI_REQUEST_MAX_ATTEMPTS = 2;
const RETRYABLE_ERROR_PATTERNS = [
  "timeout",
  "timed out",
  "network",
  "fetch",
  "connection",
  "socket",
  "reset",
  "429",
  "500",
  "502",
  "503",
  "504"
];

const parseJsonPayload = <T>(raw: string): T => {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  const candidate = fenced?.[1] ?? trimmed;
  return JSON.parse(candidate) as T;
};

// 通用 LLM 调用所需的最小设置：任何携带 apiKey + baseURL + model 的设置对象都可复用 callResponsesApi
export type LlmCallSettings = Pick<TranslationSettings, "apiKey" | "baseURL" | "model">;

const createOpenAIClient = (settings: LlmCallSettings) =>
  new OpenAI({
    apiKey: settings.apiKey,
    ...(settings.baseURL ? { baseURL: settings.baseURL } : {}),
    maxRetries: 0,
    dangerouslyAllowBrowser: true
  });

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });

export const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  return String(error || "未知错误");
};

// Only fixed text and a verified HTTP status may cross the SDK boundary.
// Some gateways echo the prompt, authorization fragments or full request URL.
export class ServiceError extends Error {}

const getHttpStatus = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : undefined;
};

const isRetryableError = (error: unknown): boolean => {
  const status = getHttpStatus(error);
  if (status) return status === 408 || status === 429 || status >= 500;
  if (error instanceof SyntaxError || error instanceof ServiceError) return false;
  const normalizedMessage = getErrorMessage(error).toLowerCase();
  return RETRYABLE_ERROR_PATTERNS.some((pattern) => normalizedMessage.includes(pattern));
};

export const formatUserFriendlyError = (error: unknown): string => {
  if (error instanceof ServiceError) return error.message;
  const status = getHttpStatus(error);
  const prefix = status ? `HTTP ${status} · ` : "";
  const message = getErrorMessage(error).toLowerCase();
  if (status === 401 || status === 403 || /unauthorized|invalid api key/.test(message)) {
    return prefix + "认证失败，请检查 API Key 和访问权限。";
  }
  if (status === 429 || /rate[ _]limit|quota/.test(message)) {
    return prefix + "请求过于频繁或额度不足，请稍后重试。";
  }
  if (status === 408 || status === 504 || /timeout|timed out/.test(message)) {
    return prefix + "模型服务请求超时，请稍后重试。";
  }
  if (status && status >= 500) return prefix + "模型服务暂时不可用，请稍后重试。";
  if (status === 404 || /model.*(not found|not exist)/.test(message)) {
    return prefix + "模型或接口不可用，请检查设置。";
  }
  if (status) return prefix + "模型服务拒绝了请求，请检查接口和模型设置。";
  if (error instanceof SyntaxError) return "模型服务返回的内容无法解析，请重试。";
  if (/network|fetch|connection|socket/.test(message)) return "网络连接失败，请检查网络后重试。";
  return "模型服务请求失败，请检查设置后重试。";
};

export const renderPromptTemplate = (
  template: string,
  variables: Record<string, string>
): string =>
  template.replace(/\{\{([A-Z_0-9]+)\}\}/g, (placeholder, key) => variables[key] ?? placeholder);

const styleGuidance: Record<string, string> = {
  storytelling: "Follow the author's narrative sequence, perspective and changes of pace. Do not invent a hook.",
  formal: "Use precise, neutral phrasing and complete sentences without bureaucratic filler.",
  technical: "Use idiomatic domain terminology. Keep API names, parameter names, versions and units exact.",
  literal: "Stay close to the original wording and clause order wherever the target grammar permits.",
  academic: "Retain definitions, citations, qualifications and the distinction between association and causality.",
  business: "Convey decisions, actors, amounts, timeframes and conditions succinctly, without sales language.",
  humorous: "Recreate existing wordplay and timing where possible. Never add jokes to factual statements.",
  conversational: "Use natural spoken phrasing and short clauses. Preserve the author's level of familiarity.",
  elegant: "Vary sentence length with restraint. Keep imagery grounded in the original."
};

const buildCommonTranslationRules = (settings: TranslationSettings): string => {
  const glossary = settings.glossary.trim();
  const preserveTerms = settings.preserveTerms.trim();
  const extraInstructions = settings.extraInstructions.trim();

  return renderPromptTemplate(commonRulesTemplate, {
    TARGET_LANGUAGE: settings.targetLanguage,
    AUDIENCE: settings.audience,
    STYLE: styleGuidance[settings.stylePreset] ?? settings.stylePreset,
    GLOSSARY_BLOCK: glossary ? `\n\nGlossary:\n${glossary}` : "",
    PRESERVE_TERMS_BLOCK: preserveTerms
      ? `\n\nPreserve these terms verbatim (takes precedence over the glossary):\n${preserveTerms}`
      : "",
    EXTRA_INSTRUCTIONS_BLOCK: extraInstructions
      ? `\n\nExtra instructions:\n${extraInstructions}`
      : ""
  });
};

const chunkInputs = (
  inputs: TranslationInput[],
  settings: TranslationSettings
): TranslationInput[][] => {
  const chunks: TranslationInput[][] = [];
  let currentChunk: TranslationInput[] = [];
  let currentLength = 0;

  inputs.forEach((input) => {
    const nextLength = currentLength + input.content.length;
    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= settings.chunkMaxUnits || nextLength >= settings.chunkThreshold)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentLength = 0;
    }

    currentChunk.push(input);
    currentLength += input.content.length;
  });

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks.length > 0 ? chunks : [inputs];
};

export const callResponsesApi = async <T>(params: {
  settings: LlmCallSettings;
  input: string;
  signal: AbortSignal;
}): Promise<T> => {
  for (let attempt = 1; attempt <= OPENAI_REQUEST_MAX_ATTEMPTS; attempt += 1) {
    let timedOut = false;
    const requestController = new AbortController();
    const abortFromParent = () => {
      requestController.abort();
    };

    if (params.signal.aborted) {
      requestController.abort();
    } else {
      params.signal.addEventListener("abort", abortFromParent, { once: true });
    }

    const timeoutId = globalThis.setTimeout(() => {
      timedOut = true;
      requestController.abort();
    }, OPENAI_REQUEST_TIMEOUT_MS);

    try {
      const client = createOpenAIClient(params.settings);
      const response = await client.responses.create(
        {
          model: params.settings.model,
          input: params.input
        },
        {
          signal: requestController.signal
        }
      );

      const content = response.output_text?.trim() ?? "";
      if (!content) {
        throw new ServiceError("模型服务返回了空结果，请重试。");
      }

      return parseJsonPayload<T>(content);
    } catch (error) {
      if (params.signal.aborted) throw new ServiceError("请求已取消");

      const shouldRetry =
        attempt < OPENAI_REQUEST_MAX_ATTEMPTS && (timedOut || isRetryableError(error));

      if (!shouldRetry) {
        throw new ServiceError(timedOut ? "模型服务请求超时，请稍后重试。" : formatUserFriendlyError(error));
      }

      await wait(700 * attempt);
    } finally {
      globalThis.clearTimeout(timeoutId);
      params.signal.removeEventListener("abort", abortFromParent);
    }
  }

  throw new ServiceError("模型服务请求失败，请稍后重试。");
};

export const analyzeTranslationSource = async (params: {
  doc: Doc;
  settings: TranslationSettings;
  signal: AbortSignal;
}): Promise<AnalysisResult> => {
  const sourceText = getTranslationSourceText(params.doc).slice(0, 12000);
  const input = renderPromptTemplate(analysisPromptTemplate, {
    COMMON_RULES: buildCommonTranslationRules(params.settings),
    SOURCE_TEXT: sourceText
  });

  const result = await callResponsesApi<AnalysisResult>({
    settings: params.settings,
    input,
    signal: params.signal
  });
  if (typeof result?.summary !== "string" || !result.summary.trim()) {
    throw new Error("翻译分析未返回有效的术语与语气说明");
  }
  return result;
};

export const translateInputs = async (params: {
  inputs: TranslationInput[];
  settings: TranslationSettings;
  mode: "quick" | "normal";
  analysisSummary?: string;
  signal: AbortSignal;
  onChunkProgress?: (current: number, total: number) => void;
}): Promise<TranslationOutput[]> => {
  if (!params.inputs.length) return [];
  const chunks = chunkInputs(params.inputs, params.settings);
  const translated: TranslationOutput[] = [];
  const commonRules = buildCommonTranslationRules(params.settings);

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    params.onChunkProgress?.(index + 1, chunks.length);
    const completed = new Map<string, string>();
    let pending = chunk;
    try {
      for (let attempt = 0; attempt < 2 && pending.length; attempt += 1) {
        const input = renderPromptTemplate(translationPromptTemplate, {
          COMMON_RULES: commonRules,
          ANALYSIS_BLOCK:
            params.mode === "normal" && params.analysisSummary
              ? `Translation notes:\n${params.analysisSummary}`
              : "",
          RETRY_BLOCK: attempt
            ? "Retry only these items. Check for missing or duplicate IDs, empty leaves and altered tags or code."
            : "",
          ITEMS_JSON: JSON.stringify({ items: pending })
        });
        const payload = await callResponsesApi<{ items: unknown }>({
          settings: params.settings,
          input,
          signal: params.signal
        });
        const valid = validTranslationOutputs(pending, payload?.items);
        valid.forEach((content, id) => completed.set(id, content));
        pending = pending.filter(({ id }) => !valid.has(id));
      }
      if (pending.length) {
        throw new Error(`重试后仍有 ${pending.length} 项缺失、重复、为空或格式不符（${pending[0].id}）`);
      }
    } catch (error) {
      throw new Error(`分块 ${index + 1}/${chunks.length} 失败：${getErrorMessage(error)}`);
    }

    translated.push(...chunk.map(({ id }) => ({ id, content: completed.get(id)! })));
  }

  return translated;
};

const TEST_API_TIMEOUT_MS = 10_000;

export type ApiTestResult = {
  success: boolean;
  message: string;
  latencyMs?: number;
};

export const testApiConnection = async (
  settings: Pick<TranslationSettings, "apiKey" | "baseURL" | "model">,
  signal: AbortSignal
): Promise<ApiTestResult> => {
  const start = Date.now();

  const timeoutController = new AbortController();
  const timeoutId = globalThis.setTimeout(() => timeoutController.abort(), TEST_API_TIMEOUT_MS);

  const cancel = () => timeoutController.abort();
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });

  try {
    const client = createOpenAIClient(settings);
    await client.responses.create(
      { model: settings.model, input: "Reply with OK" },
      { signal: timeoutController.signal }
    );
    const latencyMs = Date.now() - start;
    return { success: true, message: `连接成功（${latencyMs}ms）`, latencyMs };
  } catch (error) {
    if (signal.aborted) return { success: false, message: "测试已取消" };
    if (timeoutController.signal.aborted) return { success: false, message: "连接测试超时，请稍后重试。" };
    return { success: false, message: formatUserFriendlyError(error) };
  } finally {
    signal.removeEventListener("abort", cancel);
    clearTimeout(timeoutId);
  }
};
