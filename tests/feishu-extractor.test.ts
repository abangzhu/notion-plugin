import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { extractDocFromFeishu } from "../src/feishu-extractor";

const dataText = (value: string) => ({ initialAttributedTexts: { text: { "0": value } } });
const data = (id: string, type: string, value: string) =>
  ({ id, data: { type, text: dataText(value) } });
const blockMap = {
  page: { id: "page", data: { type: "page", children: ["a", "img", "b", "c", "d", "e"], text: dataText("标题") } },
  a: data("a", "bullet", "相同"),
  img: data("img", "image", ""),
  b: data("b", "bullet", "相同"),
  d: data("d", "text", "相同"),
  e: data("e", "text", "结尾")
};

type Row = [string, string, string];
const rows: Row[] = [
  ["a", "bullet", "相同"], ["img", "image", "https://example.com/a.png"], ["b", "bullet", "相同"],
  ["c", "text", "丢失的中段"], ["d", "text", "相同"], ["e", "text", "结尾"]
];

const fixture = async (
  context: TestContext, source: object, content: Row[], withIds: boolean,
  options: {
    bridgePath?: string; navigate?: boolean; refresh?: boolean;
    title?: string; titleAtTop?: boolean; reopen?: boolean;
  } = {}
) => {
  const { bridgePath = "/docx/B", navigate, title, titleAtTop, refresh, reopen } = options;
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const root = {
    children: [],
    clientHeight: 240,
    scrollHeight: content.length * 100,
    scrollTop: 120,
    querySelectorAll(selector: string) {
      if (!selector.startsWith(".render-unit-wrapper")) return [];
      const first = Math.floor(root.scrollTop / 100);
      return content.slice(first, first + 4).map(([id, type, value], index) => ({
        nodeType: 1, tagName: "DIV", textContent: value, className: "",
        childNodes: [{ nodeType: 3, textContent: value }],
        classList: { contains: () => false },
        getAttribute(name: string) {
          if (name === "data-block-id" && withIds) return id;
          return name === "data-block-type" ? type : null;
        },
        getBoundingClientRect: () => ({ top: (first + index) * 100 - root.scrollTop }),
        closest: () => null,
        querySelector: (name: string) => name === "img" ? { src: value, alt: "图片" } : null,
        querySelectorAll: () => []
      }));
    }
  };
  const location = { pathname: "/docx/B" };
  const bridge = { dataset: { pagePath: bridgePath }, textContent: JSON.stringify(source) };
  const globals = {
    window: { location },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    document: {
      documentElement: root,
      querySelector: (selector: string) => {
        if (selector === ".page-block-children") return root;
        if (selector.startsWith("h1.") && title !== undefined && (!titleAtTop || root.scrollTop === 0)) {
          return { textContent: title };
        }
        return null;
      },
      getElementById: () => bridge
    },
    getComputedStyle: () => ({})
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const read = async (force?: boolean) => {
    const request = extractDocFromFeishu({ refresh: force });
    if (navigate) setTimeout(() => { location.pathname = "/wiki/C"; }, 350);
    // Observe any rejection while advancing the mock clock.
    const outcome = Promise.allSettled([request]);
    for (let tick = 0; tick < 20; tick++) {
      context.mock.timers.tick(500);
      await setImmediate();
    }
    const [result] = await outcome;
    assert.equal(root.scrollTop, 120);
    if (result.status === "rejected") throw result.reason;
    return result.value;
  };
  const doc = await read(refresh);
  if (reopen) assert.deepEqual(await read(false), doc);
  return doc;
};

for (const withIds of [true, false]) {
  test(`fills missing middle image and paragraph before list merging (${withIds ? "block ID" : "anonymous DOM"})`, async (context) => {
    const doc = await fixture(context, blockMap, rows, withIds);
    assert.equal(doc.title, "标题");
    assert.deepEqual(doc.blocks.map(({ type }) => type), ["list", "image", "list", "paragraph", "paragraph", "paragraph"]);
    assert.deepEqual(doc.blocks[1], { type: "image", src: "https://example.com/a.png", alt: "图片" });
    assert.deepEqual(doc.blocks[3], { type: "paragraph", children: [{ type: "text", content: "丢失的中段" }] });
    assert.equal(JSON.stringify(doc).match(/相同/g)?.length, 3);
  });
  test(`preserves repeated text and dividers across overlapping virtual windows (${withIds ? "block ID" : "anonymous DOM"})`, async (context) => {
    const doc = await fixture(context, { noBridge: {} }, [
      ["1", "text", "一样"], ["2", "divider", ""], ["3", "text", "一样"],
      ["4", "divider", ""], ["5", "text", "一样"], ["6", "text", "一样"]
    ], withIds);
    assert.deepEqual(doc.blocks.map(({ type }) => type), ["paragraph", "divider", "paragraph", "divider", "paragraph", "paragraph"]);
  });
}

const completeSnapshot = {
  page: { id: "page", data: { type: "page", children: ["first"], text: dataText("快照标题") } },
  first: data("first", "text", "快照正文")
};

test("a complete snapshot from this Feishu route can bypass the scroller", async (context) => {
  const doc = await fixture(context, completeSnapshot, rows, true);
  assert.equal(doc.title, "快照标题");
  assert.equal(doc.blocks.length, 1);
});

for (const path of ["/docx/A", ""]) {
  test(`ignore Feishu snapshots from ${path || "an unmarked page"} without reinjecting DATA`, async (context) => {
    const doc = await fixture(context, completeSnapshot, rows, true, { bridgePath: path });
    assert.doesNotMatch(JSON.stringify(doc), /快照/);
    assert.match(JSON.stringify(doc), /丢失的中段/);
  });
}

test("reject Feishu navigation mid-scroll and restore the previous scroll position", async (context) => {
  await assert.rejects(fixture(context, blockMap, rows, true, { navigate: true }), /页面已切换/);
});

test("Feishu bridge tags a snapshot with its source route", async (context) => {
  const element = { dataset: {} as Record<string, string>, style: {}, textContent: "" };
  const location = { pathname: "/docx/A" };
  const globals = {
    window: { location, DATA: { clientVars: { data: { block_map: completeSnapshot } } } },
    document: {
      getElementById: () => null,
      createElement: () => element,
      documentElement: { appendChild: () => {} }
    }
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  await import("../src/feishu-bridge");
  location.pathname = "/wiki/B";
  assert.equal(element.dataset.pagePath, "/docx/A");
  assert.deepEqual(JSON.parse(element.textContent), completeSnapshot);
});

test("manual refresh uses current title, edits, insertions, deletions and block order even with a complete snapshot", async (context) => {
  const previous = {
    page: { data: { type: "page", text: dataText("旧标题"), children: ["one", "two", "three"] } },
    one: data("one", "text", "旧文本"),
    two: data("two", "text", "已删除"),
    three: data("three", "text", "移到开头")
  };
  const doc = await fixture(context, previous, [
    ["three", "text", "移到开头"], ["one", "text", "修改后的文本"], ["added", "text", "新增的文本"]
  ], true, { refresh: true, title: "新标题", titleAtTop: true, reopen: true });
  assert.equal(doc.title, "新标题");
  assert.deepEqual(doc.blocks.map((block) => block.type === "paragraph" && block.children[0].content),
    ["移到开头", "修改后的文本", "新增的文本"]);
});

test("manual refresh never restores deleted content from the old bridge", async (context) => {
  const doc = await fixture(context, completeSnapshot, [], true, { refresh: true, title: "" });
  assert.equal(doc.title, undefined);
  assert.deepEqual(doc.blocks, []);
});

test("an incomplete snapshot cannot overwrite a live DOM edit or cleared title", async (context) => {
  const edited = structuredClone(rows);
  edited[4][2] = "已更新";
  const doc = await fixture(context, blockMap, edited, true, { title: "" });
  assert.equal(doc.title, undefined);
  assert.deepEqual(doc.blocks[4], { type: "paragraph", children: [{ type: "text", content: "已更新" }] });
});

test("prefer the mounted title even when the bridge can supply all body blocks", async (context) => {
  const doc = await fixture(context, completeSnapshot, rows, true, { title: "改过标题" });
  assert.equal(doc.title, "改过标题");
});
