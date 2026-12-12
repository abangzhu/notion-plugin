import { createPersistentCache } from "./persistent-cache";
import { migrateConfig, readConfig, publicConfig, validateEndpoint, safeServiceError } from "./credentials";
import type { DrawerRequest } from "./drawer-api";
import { platformForURL } from "./site";
import { testApiConnection } from "./translation-service";
import { PREVIEW_PREFERENCES_KEY } from "./preferences";

const limits = { translation: 40, formatting: 60, illustration: 12 };

async function handleDrawer(message: DrawerRequest) {
  switch (message.action) {
    case "config": return publicConfig(await readConfig());
    case "options": return chrome.runtime.openOptionsPage();
    case "preferences": return chrome.storage.local.get([PREVIEW_PREFERENCES_KEY, "drawerWidth"]);
    case "save-style": return chrome.storage.local.set({ [PREVIEW_PREFERENCES_KEY]: message.value });
    case "read":
    case "remove":
    case "write": {
      const { kind, key } = message;
      if (!Object.prototype.hasOwnProperty.call(limits, kind) || !/^v3:[a-zA-Z0-9:_-]{1,250}$/.test(key)) throw new Error("无效的缓存请求");
      const cache = createPersistentCache(chrome.storage.local, {
        ttlMs: 14 * 24 * 60 * 60 * 1000, maxEntries: limits[kind], indexKey: "resultCacheIndex:" + kind
      });
      const name = kind + "Cache:" + key;
      if (message.action === "write") return cache.set(name, { ...message.value, createdAt: Date.now() });
      return message.action === "read" ? cache.get(name) : cache.remove(name);
    }
    default: throw new Error("未知命令");
  }
}

export function setupStorage() {
  const ready = Promise.all([chrome.storage.local, chrome.storage.session].map(area =>
    area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  )).then(migrateConfig);
  void ready.catch(() => console.warn("初始化扩展存储失败"));
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === "n2w/test" && sender.url === chrome.runtime.getURL("options.html")) {
      void ready.then(async () => {
        validateEndpoint(message.settings.baseURL);
        const result = await testApiConnection(message.settings, new AbortController().signal);
        sendResponse({ ...result, message: safeServiceError(new Error(result.message), message.settings.apiKey) });
      }).catch(() => sendResponse({ success: false, message: "请检查接口地址和扩展连接" }));
      return true;
    }
    if (message?.type !== "n2w/drawer" || platformForURL(sender.url) === "unknown") return;
    void ready.then(() => handleDrawer(message)).then(value => sendResponse({ ok: true, value }))
      .catch(() => sendResponse({ ok: false, error: "无法读写本机扩展数据，请重试" }));
    return true;
  });
}
