import assert from "node:assert/strict";
import test from "node:test";
import { migrateConfig, publicConfig, normalizeConfig, validateEndpoint, withCredentials } from "../src/credentials";
import { platformForURL } from "../src/site";
import { readStyle, renderOptions, mergePlan, publishStatus } from "../src/publishing";
import type { FormattingOperation } from "../src/formatting";
import { preloadImages } from "../src/image-loader";

test("only document origins can open an injected drawer", () => {
  assert.equal(platformForURL("https://www.notion.so/title"), "notion");
  assert.equal(platformForURL("https://team.feishu.cn/wiki/abc"), "feishu");
  for (const url of ["https://www.notion.so.foo.org/a", "http://app.notion.com/a", "https://team.feishu.cn/chat", "about:blank", ""]) {
    assert.equal(platformForURL(url), "unknown");
  }
});

test("credentials and prompts never leave the background in the public config", async () => {
  const saved = { translationSettings: { apiKey: "private", baseURL: "https://secret.example/v1", glossary: "private term" }, formattingSettings: { apiKey: "obsolete" } };
  const cfg = normalizeConfig(saved);
  assert.equal(cfg.translation.apiKey, "private");
  assert.equal(cfg.formatting.apiKey, "");
  assert.equal(cfg.illustration.baseURL, "");
  const result = await publicConfig(cfg);
  assert.equal(result.ready, true);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|obsolete/);
  const modified = await publicConfig(normalizeConfig({ ...saved, translationSettings: { ...saved.translationSettings, glossary: "updated" } }));
  assert.notEqual(result.signatures.translation, modified.signatures.translation);
  assert.equal(result.signatures.formatting, modified.signatures.formatting);
});

test("style migrates old scales and uses native headlines by default", () => {
  const pref = readStyle({ themeId: "apple", fontScale: 1.15 });
  assert.equal(renderOptions(pref).typography?.bodySize, "18px");
  assert.equal(readStyle({ size: 100 }).size, 18);
  assert.equal(renderOptions(readStyle(null)).headingFont, "native");
  assert.equal(renderOptions(readStyle(null)).fontStack, "");
});

test("keep locked operations when replacing a plan, including step ranges", () => {
  const locked: FormattingOperation[] = [{ op: "group-steps", blockIds: ["blk_2", "blk_3"], ordered: true }];
  const fresh: FormattingOperation[] = [{ op: "convert", to: "heading", level: 2, blockId: "blk_3" }, { op: "convert", to: "heading", level: 2, blockId: "blk_7" }];
  assert.deepEqual(mergePlan(locked, fresh), [...locked, fresh[1]]);
});

test("export status accounts for original images and generated images separately", () => {
  const doc = { blocks: ["a", "a", "b", "data:image/png;base64,AAA"].map(src => ({ type: "image" as const, src })) };
  assert.deepEqual(publishStatus(doc, new Map([["a", "converted"]])), { count: 4, ready: 3, missing: ["b"] });
});

test("migration keeps one credential and rejects content-supplied connection settings", async t => {
  const storage = {
    translationSettings: { apiKey: "trusted-key", baseURL: "https://trusted.invalid/v1", model: "trusted-model" },
    formattingSettings: { apiKey: "stale-key", baseURL: "https://stale.invalid", extraInstructions: "自定义要求" },
    illustrationSettings: { apiKey: "stale-key" }
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", {
    configurable: true, value: {
      storage: {
        local: {
          get: async () => structuredClone(storage),
          set: async (data: unknown) => Object.assign(storage, structuredClone(data))
        }
      }
    }
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "chrome", previous);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  await migrateConfig();
  assert.equal(JSON.stringify(storage).match(/trusted-key/g)?.length, 1);
  assert.doesNotMatch(JSON.stringify(storage), /stale/);
  const cfg = await withCredentials({ apiKey: "from-page", baseURL: "https://page.invalid", model: "other" }, "formatting");
  assert.equal(cfg.apiKey, "trusted-key");
  assert.equal(cfg.baseURL, "https://trusted.invalid/v1");
  assert.equal(cfg.model, "trusted-model");
  assert.equal(cfg.extraInstructions, "自定义要求");
  await assert.rejects(withCredentials({ signature: "outdated" }, "translation"), /设置已经变更/);
  for (const value of ["http://example.com", "https://user@example.com", "https://example.com/v1?key=secret", "file:///tmp/gateway"]) {
    assert.throws(() => validateEndpoint(value));
  }
  validateEndpoint("http://127.0.0.1:8080/v1");
});

test("image conversion reports each completed URL and discards callbacks after a document switch", async t => {
  const started: MockImage[] = [];
  class MockImage {
    onerror?: () => void;
    constructor() { started.push(this); }
    removeAttribute() { }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", { configurable: true, value: MockImage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "Image", previous);
    else Reflect.deleteProperty(globalThis, "Image");
  });
  const seen: string[] = [];
  const abort = new AbortController();
  const loading = preloadImages(["a", "b", "c", "d", "e"], (_loaded, _count, item) => seen.push(item.url), abort.signal);
  assert.equal(started.length, 3);
  started[1].onerror?.();
  await Promise.resolve();
  assert.deepEqual(seen, ["b"]);
  assert.equal(started.length, 4);
  abort.abort();
  await loading;
  assert.deepEqual(seen, ["b"]);
  assert.equal(started.length, 4);
});
