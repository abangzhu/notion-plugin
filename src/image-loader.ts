import type { Block, Doc } from "./types";

export type ImageMap = Map<string, string>;

export type ImageLoadResult = {
  url: string;
  dataUri?: string;
  error?: string;
};

const collectImageUrlsFromBlocks = (blocks: Block[], urls: Set<string>): void => {
  for (const block of blocks) {
    // data: URI（如 AI 生成的配图）已是内联数据，无需再预加载
    if (block.type === "image" && block.src && !block.src.startsWith("data:")) {
      urls.add(block.src);
    }
    if (block.type === "list") {
      for (const item of block.items) {
        if (item.nested) {
          for (const nested of item.nested) {
            collectImageUrlsFromBlocks([nested], urls);
          }
        }
      }
    }
  }
};

export const extractImageUrls = (doc: Doc): string[] => {
  const urls = new Set<string>();
  collectImageUrlsFromBlocks(doc.blocks, urls);
  return [...urls];
};

export const buildImageMap = (results: ImageLoadResult[]): ImageMap => {
  const map: ImageMap = new Map();
  for (const r of results) {
    if (r.dataUri) {
      map.set(r.url, r.dataUri);
    }
  }
  return map;
};

const loadSingleImage = (url: string, signal?: AbortSignal): Promise<ImageLoadResult> =>
  new Promise((resolve) => {
    const img = new Image();
    const finish = (result: ImageLoadResult) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      img.onload = img.onerror = null;
      resolve(result);
    };
    const abort = () => {
      finish({ url, error: "图片加载中断" });
      img.removeAttribute("src");
    };
    const timer = setTimeout(abort, 20000);
    signal?.addEventListener("abort", abort, { once: true });
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error();
        ctx.drawImage(img, 0, 0);
        const dataUri = canvas.toDataURL();
        if (!dataUri.startsWith("data:image/")) throw new Error();
        finish({ url, dataUri });
      } catch {
        finish({ url, error: "无法内嵌图片" });
      }
    };
    img.onerror = () => finish({ url, error: "图片加载失败" });
    img.src = url;
  });

export async function preloadImages(
  urls: string[], onProgress?: (loaded: number, total: number, item: ImageLoadResult) => void,
  signal?: AbortSignal
): Promise<ImageLoadResult[]> {
  let next = 0;
  let loaded = 0;
  const results: ImageLoadResult[] = [];
  const worker = async () => {
    while (!signal?.aborted && next < urls.length) {
      const index = next++;
      const item = await loadSingleImage(urls[index], signal);
      if (signal?.aborted) return;
      results[index] = item;
      onProgress?.(++loaded, urls.length, item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, urls.length) }, worker));
  return results;
}
