export type Platform = "notion" | "feishu" | "unknown";

export function platformForURL(raw?: string): Platform {
  if (!raw) return "unknown";
  let url: URL;
  try { url = new URL(raw); } catch { return "unknown"; }
  const { hostname, pathname, protocol } = url;
  if (protocol !== "https:") return "unknown";
  if (["www.notion.so", "notion.so", "app.notion.com", "www.notion.com", "notion.site"].includes(hostname) ||
    hostname.endsWith(".notion.site")) return "notion";
  if ((hostname.endsWith(".feishu.cn") || hostname.endsWith(".larksuite.com")) &&
    /\/(docx|wiki)\/[A-Za-z0-9]+/.test(pathname)) return "feishu";
  return "unknown";
}
