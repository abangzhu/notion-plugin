import type { PublicConfig, JobKind } from "./credentials";
import type { CacheEntry } from "./persistent-cache";

export type DrawerRequest =
  | { action: "config" | "options" | "preferences" }
  | { action: "save-style"; value: unknown }
  | { action: "read" | "remove"; kind: JobKind; key: string }
  | { action: "write"; kind: JobKind; key: string; value: CacheEntry };

export const request = async <T = void>(message: DrawerRequest): Promise<T> => {
  const reply = await chrome.runtime.sendMessage({ type: "n2w/drawer", ...message });
  if (!reply?.ok) throw new Error(reply?.error || "扩展已更新，请刷新页面");
  return reply.value as T;
};

export const getConfig = () => request<PublicConfig>({ action: "config" });
