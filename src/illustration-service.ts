import OpenAI from "openai";

import illustrationPromptTemplate from "./prompts/illustration-plan.md";
import { callResponsesApi, formatUserFriendlyError, getErrorMessage, renderPromptTemplate, ServiceError } from "./translation-service";
import type { FormattingBlockSummary } from "./formatting";
import {
  canIllustrate,
  normalizeIllustrationPlan,
  type IllustrationItem,
  type IllustrationPlanItem,
  type IllustrationSettings
} from "./illustration";

const IMAGE_SIZE = "1536x1024"; // 生成后居中裁剪为 16:9
const TARGET_ASPECT_RATIO = 16 / 9;
const IMAGE_REQUEST_TIMEOUT_MS = 120_000; // 单张生图上界，避免请求挂死阻塞整个 job
const IMAGE_MAX_ATTEMPTS = 3; // 单张生图失败重试（含首次），提升成功率

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => globalThis.setTimeout(resolve, ms));

const isTransientImageError = (error: unknown): boolean => {
  if (error instanceof OpenAI.APIError && error.status) {
    return [429, 500, 502, 503, 504].includes(error.status);
  }
  return /timeout|timed out|network|fetch|connection|socket|reset|overload|生图返回为空/i.test(getErrorMessage(error));
};

// 服务错误正文可能包含文档片段、网关地址或部分密钥。仅回传状态码与固定分类。
const formatImageError = (error: unknown): string => {
  if (error instanceof ServiceError) return error.message;
  const status = error instanceof OpenAI.APIError ? error.status : undefined;
  const prefix = typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 600
    ? `HTTP ${status} · ` : "";
  const message = getErrorMessage(error).toLowerCase();
  if (status === 401 || status === 403) return prefix + "请检查 API Key 和生图权限";
  if (status === 429) return prefix + "生图请求过于频繁或额度不足";
  if (status === 404 || /model.*(?:not found|does not exist|unknown|no such)/.test(message)) {
    return prefix + "生图模型不可用，请检查模型和网关设置";
  }
  if (/size|dimension|resolution/.test(message)) return prefix + "生图接口不支持请求的图片尺寸";
  if (/content.*policy|safety|moderation/.test(message)) return prefix + "配图描述被服务安全策略拦截";
  if (/image_generation|tool.*support|not supported|unsupported/.test(message)) {
    return prefix + "当前接口不支持图片生成";
  }
  if (/timeout|timed out|aborted/.test(message)) return prefix + "生图请求超时，请稍后重试";
  return formatUserFriendlyError(error);
};

// 风格只取一个来源，构图限制独立生效，避免默认的扁平风格与用户指定的媒介冲突。
const buildImagePrompt = (subject: string, stylePrompt: string): string =>
  [`Subject: ${subject.trim()}`, `Art direction: ${stylePrompt.trim()}`,
    "One clear focal subject. Keep important details inside the central 80% of the frame for a wide crop.",
    "No text, letters, numbers, logos, or watermarks."].join("\n");

const base64FromArrayBuffer = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
};

// image_generation 工具无原生 16:9：取回 3:2 后用 OffscreenCanvas 居中裁剪为真 16:9。
// 裁剪失败则降级返回原图，不阻断流程。
const cropTo16x9 = async (dataUri: string): Promise<string> => {
  try {
    const blob = await (await fetch(dataUri)).blob();
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;

    let cropWidth = width;
    let cropHeight = Math.round(width / TARGET_ASPECT_RATIO);
    if (cropHeight > height) {
      cropHeight = height;
      cropWidth = Math.round(height * TARGET_ASPECT_RATIO);
    }

    const sourceX = Math.round((width - cropWidth) / 2);
    const sourceY = Math.round((height - cropHeight) / 2);

    const canvas = new OffscreenCanvas(cropWidth, cropHeight);
    const context = canvas.getContext("2d");
    if (!context) return dataUri;
    context.drawImage(bitmap, sourceX, sourceY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
    bitmap.close();

    const outputBlob = await canvas.convertToBlob({ type: "image/png" });
    return `data:image/png;base64,${base64FromArrayBuffer(await outputBlob.arrayBuffer())}`;
  } catch {
    console.warn("16:9 裁剪失败，使用原图");
    return dataUri;
  }
};

export const planIllustrations = async (params: {
  title: string;
  inputs: FormattingBlockSummary[];
  settings: IllustrationSettings;
  signal: AbortSignal;
}): Promise<IllustrationPlanItem[]> => {
  // 配图只读章节和锚点上下文，不重复发送排版候选、代码等无关数据。
  const blocks = params.inputs.flatMap(({ blockId, type, text, section }, index) =>
    canIllustrate(params.inputs, index) ? [{ blockId, type, text, section }] : []);
  if (!blocks.length) return [];
  const input = renderPromptTemplate(illustrationPromptTemplate, {
    MAX_IMAGES: String(params.settings.maxImages),
    BLOCKS_JSON: JSON.stringify({ title: params.title.trim(), blocks })
  });

  const payload = await callResponsesApi<{ images: IllustrationPlanItem[] }>({
    // 规划阶段用语言模型（planningModel），不用图片模型
    settings: {
      apiKey: params.settings.apiKey,
      baseURL: params.settings.baseURL,
      model: params.settings.planningModel
    },
    input,
    signal: params.signal
  });

  if (!Array.isArray(payload?.images)) throw new Error("配图方案格式不正确，请重新规划");
  return normalizeIllustrationPlan(payload.images, params.inputs, params.settings.maxImages);
};

const createImageClient = (settings: IllustrationSettings) =>
  new OpenAI({
    apiKey: settings.apiKey,
    ...(settings.baseURL ? { baseURL: settings.baseURL } : {}),
    maxRetries: 0,
    dangerouslyAllowBrowser: true
  });

// 单张生图：Images API（/v1/images/generations），从 data 数组取 base64。
export const generateImage = async (params: {
  prompt: string;
  settings: IllustrationSettings;
  signal: AbortSignal;
}): Promise<string> => {
  const input = buildImagePrompt(params.prompt, params.settings.stylePrompt);

  let lastError: unknown;
  for (let attempt = 1; attempt <= IMAGE_MAX_ATTEMPTS; attempt += 1) {
    if (params.signal.aborted) throw new ServiceError("已取消");

    // 单张超时：派生受父 signal 影响、自带 120s 上界的 controller
    const requestController = new AbortController();
    const abortFromParent = () => requestController.abort();
    params.signal.addEventListener("abort", abortFromParent, { once: true });
    const timeoutId = globalThis.setTimeout(
      () => requestController.abort(),
      IMAGE_REQUEST_TIMEOUT_MS
    );

    try {
      // Images API（/v1/images/generations）：直接调用图片模型，不经 Responses API 编排。
      // gpt-image-1/2 不支持 response_format 参数（固定返回 b64_json，不像 dall-e 系列可选 url），
      // 经 LiteLLM 网关时传了该参数会被严格校验直接拒绝（UnsupportedParamsError），所以这里不传。
      const client = createImageClient(params.settings);
      const imageResponse = await client.images.generate(
        {
          model: params.settings.model,
          prompt: input,
          n: 1,
          size: IMAGE_SIZE as "1536x1024"
        },
        { signal: requestController.signal }
      );

      const base64 = imageResponse.data?.[0]?.b64_json;
      if (!base64) throw new ServiceError("生图返回为空，请检查模型是否支持图片生成");
      return cropTo16x9(`data:image/png;base64,${base64}`);
    } catch (error) {
      lastError = error;
      if (params.signal.aborted) throw new ServiceError("已取消");
      // 瞬时错误（限流/网络/超时/过载/空响应）退避重试，提升成功率
      if (attempt < IMAGE_MAX_ATTEMPTS && isTransientImageError(error)) {
        // 空响应采用较长的退避间隔。
        const backoffMs = /生图返回为空/.test(getErrorMessage(error)) ? 2000 * attempt : 800 * attempt;
        await wait(backoffMs);
        continue;
      }
      throw new ServiceError(formatImageError(error));
    } finally {
      globalThis.clearTimeout(timeoutId);
      params.signal.removeEventListener("abort", abortFromParent);
    }
  }

  throw new ServiceError(formatImageError(lastError));
};

// 逐张串行生成（生图慢、贵）；单张失败跳过，不阻断其余。
export const generateIllustrations = async (params: {
  plan: IllustrationPlanItem[];
  settings: IllustrationSettings;
  signal: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}): Promise<IllustrationItem[]> => {
  const items: IllustrationItem[] = [];
  const total = params.plan.length;
  let lastError: unknown;

  for (let index = 0; index < total; index += 1) {
    if (params.signal.aborted) break;
    const planItem = params.plan[index];
    params.onProgress?.(index + 1, total);

    try {
      const dataUri = await generateImage({
        prompt: planItem.prompt,
        settings: params.settings,
        signal: params.signal
      });
      items.push({ afterBlockId: planItem.afterBlockId, dataUri, alt: planItem.alt || "配图", prompt: planItem.prompt });
    } catch (error) {
      if (params.signal.aborted) break;
      lastError = error;
      // 单张失败：跳过该图，继续其余
      console.warn(`配图生成失败（${index + 1}/${total}）`);
    }
  }

  // 全部失败时只回传归类后的错误。
  if (items.length === 0 && total > 0 && lastError && !params.signal.aborted) {
    throw new ServiceError(`配图全部生成失败，${formatImageError(lastError)}`);
  }

  return items;
};
