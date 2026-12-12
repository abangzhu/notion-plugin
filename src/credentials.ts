// Background and extension options only. Content scripts import types, never this module at runtime.
import { normalizeTranslationSettings, TRANSLATION_SETTINGS_KEY } from "./translation";
import { normalizeFormattingSettings, FORMATTING_SETTINGS_KEY } from "./formatting";
import { normalizeIllustrationSettings, ILLUSTRATION_SETTINGS_KEY } from "./illustration";

export const settingsKeys = [TRANSLATION_SETTINGS_KEY, FORMATTING_SETTINGS_KEY, ILLUSTRATION_SETTINGS_KEY];
export const normalizeConfig = (stored: Record<string, unknown>) => {
  const translation = normalizeTranslationSettings(stored[TRANSLATION_SETTINGS_KEY] as Parameters<typeof normalizeTranslationSettings>[0]);
  const formatting = normalizeFormattingSettings(stored[FORMATTING_SETTINGS_KEY] as Parameters<typeof normalizeFormattingSettings>[0]);
  const illustration = normalizeIllustrationSettings(stored[ILLUSTRATION_SETTINGS_KEY] as Parameters<typeof normalizeIllustrationSettings>[0]);
  return {
    translation,
    formatting: { ...formatting, apiKey: "", baseURL: "", model: translation.model },
    illustration: { ...illustration, apiKey: "", baseURL: "", planningModel: translation.model }
  };
};

export type Config = ReturnType<typeof normalizeConfig>;
export type JobKind = keyof Config;
export type PublicConfig = {
  ready: boolean;
  maxImages: number;
  target: string;
  signatures: Record<JobKind, string>;
};

export const saveConfig = async (cfg: Config) => {
  const { apiKey: _key, baseURL: _url, ...formatting } = cfg.formatting;
  const { apiKey: _imageKey, baseURL: _imageURL, ...illustration } = cfg.illustration;
  await chrome.storage.local.set({
    [TRANSLATION_SETTINGS_KEY]: cfg.translation,
    [FORMATTING_SETTINGS_KEY]: formatting,
    [ILLUSTRATION_SETTINGS_KEY]: illustration
  });
};

export const readConfig = async () => normalizeConfig(await chrome.storage.local.get(settingsKeys));

export const migrateConfig = async () => {
  const stored = await chrome.storage.local.get(settingsKeys);
  if (settingsKeys.slice(1).some(key => stored[key]?.apiKey || stored[key]?.baseURL)) {
    await saveConfig(normalizeConfig(stored));
  }
};

export const publicConfig = async (config: Config): Promise<PublicConfig> => {
  const { baseURL, apiKey, targetLanguage } = config.translation;
  const signature = async (kind: JobKind) => {
    const data = JSON.stringify({ ...config[kind], apiKey: "", baseURL, ...(kind === "translation" ? { targetLanguage: "" } : {}) });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return Array.from(new Uint8Array(digest).slice(0, 16), n => n.toString(16).padStart(2, "0")).join("");
  };
  return {
    ready: Boolean(apiKey), maxImages: config.illustration.maxImages, target: targetLanguage,
    signatures: {
      translation: await signature("translation"),
      formatting: await signature("formatting"),
      illustration: await signature("illustration")
    }
  };
};

export const validateEndpoint = (baseURL: string) => {
  if (!baseURL) return;
  const url = new URL(baseURL);
  if (url.username || url.password || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("请使用 HTTPS 网关或本机服务地址，地址中不要包含密码或查询参数");
  }
};

// Never trust a content-script-provided endpoint, model or key.
export async function withCredentials<K extends JobKind>(requested: Partial<Config[K]> & { signature?: string }, kind: K): Promise<Config[K]> {
  const config = await readConfig();
  const { apiKey, baseURL } = config.translation;
  if (!apiKey) throw new Error("请先在扩展设置中填写 API Key");
  validateEndpoint(baseURL);
  if (requested.signature && requested.signature !== (await publicConfig(config)).signatures[kind]) {
    throw new Error("设置已经变更，请刷新预览后重试");
  }
  const result = { ...config[kind], apiKey, baseURL };
  if (kind === "translation" && "targetLanguage" in requested) {
    Object.assign(result, { targetLanguage: requested.targetLanguage === "en" ? "en" : "zh-CN" });
  }
  return result;
}

export const safeServiceError = (error: unknown, key: string) => {
  const message = error instanceof Error ? error.message : "模型服务请求失败";
  return key ? message.split(key).join("••••") : message;
};
