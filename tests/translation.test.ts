import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTranslationOutputsToDoc, collectTranslationInputs, DEFAULT_TRANSLATION_SETTINGS,
  detectDocLanguage, getTranslationSourceText
} from "../src/translation";
import { callResponsesApi, formatUserFriendlyError, renderPromptTemplate, ServiceError, testApiConnection, translateInputs } from "../src/translation-service";
import type { Doc, Inline } from "../src/types";

const children: Inline[] = [
  { type: "text", content: "See ", color: "accent" },
  { type: "link", content: "Guide", href: 'https://a.b/?a=1&b="OK"' },
  { type: "link", content: "Guide", href: "https://second.url" },
  { type: "code", content: 'if (a < b && b > c) return "&lt;"' },
  { type: "italic", content: "and" },
  { type: "underline", content: "notes" },
  { type: "strikethrough", content: "old" },
  { type: "highlight", content: "new", highlightColor: "rgb(255, 212, 6)" },
  { type: "bold", content: "today", color: "accent" },
  { type: "text", content: "\n" }
];

const doc: Doc = { title: "Report", blocks: [
  { type: "paragraph", children }, { type: "image", src: "https://image.url", alt: "Map" }
] };

test("worker-side translation preserves structural metadata, links, code and literal entities", () => {
  const inputs = collectTranslationInputs(doc);
  assert.deepEqual(inputs.map(({ kind }) => kind), ["title", "rich_text", "image_alt"]);
  assert.doesNotMatch(JSON.stringify(inputs), /https:/);
  const outputs = inputs.map(({ id, content }) => ({
    id, content: content.replace("Report", "报告").replace("Map", "地图").replaceAll("Guide", "指南")
  }));
  const result = applyTranslationOutputsToDoc(doc, outputs.reverse());
  assert.equal(result.title, "报告");
  assert.deepEqual(result.blocks[0], {
    type: "paragraph",
    children: children.map((inline) => inline.type === "link" ? { ...inline, content: "指南" } : inline)
  });
  assert.deepEqual(result.blocks[1], { type: "image", src: "https://image.url", alt: "地图" });
  assert.equal(doc.title, "Report");
  assert.equal(children[1].content, "Guide");
});

test("same title as first heading only translated once, traversal includes nested blocks", () => {
  const item = { children: [{ type: "text" as const, content: "Page" }] };
  const source: Doc = { title: "Page", blocks: [
    { type: "heading", level: 1, ...item },
    { type: "list", ordered: true, items: [{ ...item, nested: [{ type: "list", ordered: false, items: [{ ...item }] }] }] },
    { type: "steps", ordered: false, items: [{ ...item }] },
    { type: "emphasis", ...item },
    { type: "table", rows: [{ cells: [{ ...item }] }] }
  ] };
  const inputs = collectTranslationInputs(source);
  assert.equal(inputs.length, 6);
  assert.ok(inputs.every(({ kind }) => kind === "rich_text"));
  const result = applyTranslationOutputsToDoc(source, inputs.map(({ id, content }) => ({
    id, content: content.replace("Page", "页面")
  })));
  assert.equal(result.title, "页面");
  assert.doesNotMatch(JSON.stringify(result), /Page/);
});

test("rejects missing, unknown, duplicate, empty, corrupted or injected results", () => {
  const outputs = collectTranslationInputs(doc);
  const apply = (content: string) => applyTranslationOutputsToDoc(doc, [outputs[0], { ...outputs[1], content }, outputs[2]]);
  assert.throws(() => applyTranslationOutputsToDoc(doc, outputs.slice(1)));
  assert.throws(() => applyTranslationOutputsToDoc(doc, [...outputs, outputs[0]]));
  assert.throws(() => applyTranslationOutputsToDoc(doc, [...outputs, { id: "???", content: "x" }]));
  for (const damaged of [
    "", " ", "<text>wrong</text>", outputs[1].content.replace("Guide", ""),
    outputs[1].content.replace("link ", 'link href="data:" '),
    outputs[1].content.replace("return", "throw"),
    outputs[1].content.replace('n="1"', 'n="2"'),
    outputs[1].content + "  extra"
  ]) assert.throws(() => apply(damaged));
});

test("language detection ignores URLs, inline code and code blocks", () => {
  const code = "const getData = async function url() { let more = true; }".repeat(30);
  const url = "https://example.com/this/is/latin/only?query=" + "en".repeat(120);
  const sample: Doc = { blocks: [
    { type: "code", code },
    { type: "paragraph", children: [{ type: "code", content: code }, { type: "text", content: url }] }
  ] };
  assert.equal(detectDocLanguage(sample), "unknown");
  assert.deepEqual(collectTranslationInputs(sample), []);
  sample.blocks.push({ type: "paragraph", children: [
    { type: "link", content: url, href: url }, { type: "text", content: "今天的天气很不错，适合出去散步。" }
  ] });
  assert.equal(detectDocLanguage(sample), "zh-CN");
  assert.doesNotMatch(getTranslationSourceText(sample), /getData|example/);
});

test("prompt variables preserve delimiters without recursive expansion", () => {
  assert.equal(renderPromptTemplate("{{A}}{{B}}", { A: "x {{B}}", B: "\ny" }), "x {{B}}\ny");
});

// Exercise the real SDK response path without network access or a DOM.
for (const success of [true, false]) {
  test(`retry only failed IDs once, then ${success ? "restore order" : "reject"}`, async (t) => {
    const inputs = collectTranslationInputs(doc);
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
      calls.push(JSON.parse(String(options.body)).input);
      const items = calls.length === 1 ? [inputs[1], inputs[2], inputs[2]]
        : success ? [inputs[2], inputs[0]] : [{ ...inputs[0], content: " " }];
      return Response.json({ object: "response", output: [
        { type: "message", content: [{ type: "output_text", text: JSON.stringify({ items }) }] }
      ] });
    });
    const request = translateInputs({
      inputs, mode: "quick", signal: new AbortController().signal,
      settings: { ...DEFAULT_TRANSLATION_SETTINGS, apiKey: "fake", glossary: "Guide = 指南", preserveTerms: "API", extraInstructions: "Keep case" }
    });
    if (success) assert.deepEqual((await request).map(({ id }) => id), inputs.map(({ id }) => id));
    else await assert.rejects(request, /重试后/);
    assert.equal(calls.length, 2);
    assert.match(calls[0], /Guide = 指南\n\nPreserve[^\n]*\nAPI\n\nExtra instructions:\nKeep case/);
    assert.doesNotMatch(calls[1], /rich_text_0/);
    assert.match(calls[1], /image_alt_0/);
  });
}

const serviceSettings = { model: "private-model", apiKey: "fake", baseURL: "" };
const secret = "private-doc https://internal.example/?key=secret sk-fake...123";
const checkSafe = (message: string) => assert.doesNotMatch(message, /private-|internal\.example|secret|sk-fake|123/);

for (const status of [401, 418]) {
  test(`gateway error HTTP ${status} exposes only a status and a fixed message`, async (context) => {
    context.mock.method(globalThis, "fetch", async () =>
      Response.json({ error: { message: secret } }, { status }));
    const signal = new AbortController().signal;
    const result = await testApiConnection(serviceSettings, signal);
    assert.equal(result.success, false);
    assert.ok(result.message.startsWith(`HTTP ${status} · `));
    checkSafe(result.message);
    await assert.rejects(callResponsesApi({ settings: serviceSettings, input: secret, signal }), (error) => {
      assert.ok(error instanceof ServiceError);
      assert.equal(error.message, result.message);
      return true;
    });
  });
}

test("response JSON parse errors and unknown SDK errors never include private input", async (context) => {
  context.mock.method(globalThis, "fetch", async () => Response.json({ object: "response", output: [
    { type: "message", content: [{ type: "output_text", text: secret }] }
  ] }));
  await assert.rejects(callResponsesApi({
    settings: serviceSettings, input: secret, signal: new AbortController().signal
  }), (error) => {
    assert.ok(error instanceof ServiceError);
    assert.match(error.message, /无法解析/);
    checkSafe(error.message);
    return true;
  });
  checkSafe(formatUserFriendlyError(new Error(secret)));
  checkSafe(formatUserFriendlyError({ status: secret, message: secret }));
});

test("mixed prose cannot silently remove or rewrite literal URLs", () => {
  const source:Doc = {title:"See https://example.test/path",blocks:[{type:"paragraph",children:[
    {type:"text",content:"Read https://example.test/guide?x=1&y=2."}
  ]}]};
  const outputs = collectTranslationInputs(source);
  for (const part of ["path","guide"]) {
    assert.throws(()=>applyTranslationOutputsToDoc(source,outputs.map(item=>({...item,content:item.content.replace(part,"other")}))));
  }
  const translated = applyTranslationOutputsToDoc(source,outputs.map(item=>({...item,content:item.content.replace("Read ","参阅 ").replace("2.","2。")})));
  assert.equal(translated.blocks[0].children[0].content,"参阅 https://example.test/guide?x=1&y=2。");
});
