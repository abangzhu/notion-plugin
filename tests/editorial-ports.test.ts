import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { setupIllustrationBackground } from "../src/background-illustration";
import { collectFormattingInputs, DEFAULT_FORMATTING_SETTINGS } from "../src/formatting";
import { planFormatting } from "../src/formatting-service";
import { DEFAULT_ILLUSTRATION_SETTINGS, resolveIllustrationStyle, type IllustrationPortServerMessage } from "../src/illustration";
import { generateIllustrations, planIllustrations } from "../src/illustration-service";
import type { Doc } from "../src/types";

const doc: Doc = {
  title: "树林的四季",
  blocks: ["春季的幼芽", "盛夏的绿叶", "深秋的果实", "冬季的枝头"].map(content => ({
    type: "paragraph", children: [{type: "text", content}]
  }))
};
const response = (value: unknown) => Response.json({ object: "response", output: [
  { type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }
] });

test("formatting, planning and generation never echo a gateway response body", async t => {
  let issue = "unknown";
  t.mock.method(globalThis, "fetch", async () => Response.json({
    error: {message: issue + " sensitive manuscript https://private.invalid/v1 fake-token-fragment"}
  }, {status:422}));
  t.mock.method(console, "warn", () => {});
  const signal = new AbortController().signal;
  const inputs = collectFormattingInputs(doc);
  const settings = {...DEFAULT_ILLUSTRATION_SETTINGS, apiKey:"fake"};
  const safe = (error: Error) => {
    assert.match(error.message, /HTTP 422/);
    assert.doesNotMatch(error.message, /manuscript|sensitive|private|fragment/);
    return true;
  };
  await assert.rejects(planFormatting({
    inputs, signal, settings:{...DEFAULT_FORMATTING_SETTINGS, apiKey:"fake"}
  }), safe);
  await assert.rejects(planIllustrations({inputs, signal, settings, title:"测试"}), safe);
  for (issue of ["unknown", "size", "unsupported", "safety"]) {
    await assert.rejects(generateIllustrations({
      plan:[{afterBlockId:"blk_0",prompt:"A tree"}], settings, signal
    }), safe);
  }
});

test("malformed plans report schema errors without exposing model output", async t => {
  t.mock.method(globalThis, "fetch", async () => response({text:"private"}));
  const signal = new AbortController().signal;
  const inputs = collectFormattingInputs(doc);
  await assert.rejects(planFormatting({
    inputs, signal, settings:{...DEFAULT_FORMATTING_SETTINGS, apiKey:"fake"}
  }), /排版方案格式不正确/);
  await assert.rejects(planIllustrations({
    inputs, signal, settings:{...DEFAULT_ILLUSTRATION_SETTINGS, apiKey:"fake"}, title:"测试"
  }), /配图方案格式不正确/);
});

test("chunk context informs the next request but cannot be changed there", async t => {
  const calls: {title: string; blocks: {blockId: string}[]; quoteSlots: number; before: {text: string}[]}[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const {input} = JSON.parse(String(options.body));
    const data = JSON.parse(input.trim().split("\n").at(-1)!);
    calls.push(data);
    // Try to modify a different chunk as well as the current one.
    return response({operations: [
      {op: "convert", blockId: data.blocks[0].blockId, to: "quote-card"},
      {op: "convert", blockId: calls.length === 1 ? "blk_3" : "blk_1", to: "heading", level: 2}
    ]});
  });
  const ops = await planFormatting({
    settings: {...DEFAULT_FORMATTING_SETTINGS, apiKey: "fake", chunkMaxUnits: 2},
    inputs: collectFormattingInputs(doc), signal: new AbortController().signal
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].title, doc.title);
  assert.equal(calls[1].before.at(-1)?.text, "盛夏的绿叶");
  assert.equal(calls[1].quoteSlots, 1);
  // The two quotes are close together even though each is in a different chunk.
  assert.deepEqual(ops, [{op: "convert", blockId: "blk_0", to: "quote-card"}]);
});

test("planning pauses for confirmation, accepts edits and only regenerates the selected image", async t => {
  let connect!: (port: unknown) => void;
  let receive!: (message: unknown) => void;
  const messages: IllustrationPortServerMessage[] = [];
  const session: Record<string, unknown> = {};
  const key = "fake-test-token";
  const server = "https://example.invalid/v1";
  const previous = globalThis.chrome;
  t.after(() => { Object.assign(globalThis, {chrome: previous}); });
  Object.assign(globalThis, { chrome: {
    runtime: { onConnect: { addListener(listener: typeof connect) { connect = listener; } } },
    tabs: { onRemoved: { addListener() {} } },
    storage: {
      local: { get: async () => ({ translationSettings: { apiKey: key, baseURL: server } }) },
      session: {
        get: async () => session,
        set: async (data: Record<string, unknown>) => Object.assign(session, structuredClone(data)),
        remove: async (id: string) => { delete session[id]; }
      }
    }
  }});
  setupIllustrationBackground();
  let refused = false;
  const tab = { id: 123 };
  connect({name: "illustration", sender: { tab, url: "https://example.invalid" }, disconnect() { refused = true; }});
  assert.ok(refused);
  connect({
    name: "illustration", sender: {tab, url: "https://www.notion.so/test"},
    postMessage: (message: IllustrationPortServerMessage) => messages.push(message),
    onMessage: {addListener(listener: typeof receive) { receive = listener; }},
    onDisconnect: {addListener() {}}
  });
  const waitFor = async <T extends IllustrationPortServerMessage["type"]>(type: T) => {
    for (let i = 0; i < 100; i++) {
      const match = messages.find(m => m.type === type);
      if (match) {
        messages.splice(0, messages.indexOf(match) + 1);
        return match as Extract<IllustrationPortServerMessage, {type:T}>;
      }
      await setImmediate();
    }
    assert.fail("Missing " + type + " in " + JSON.stringify(messages));
  };
  const calls: {url: string; authorization: string | null; prompt?: string}[] = [];
  let holdImage = false;
  let started!: () => void;
  const imageStarted = new Promise<void>(resolve => { started = resolve; });
  const proposals = [
    {afterBlockId:"blk_0", prompt:"A bud", alt:"枝头的幼芽"},
    {afterBlockId:"blk_2", prompt:"Ripe fruit", alt:"枝头的果实"}
  ];
  t.mock.method(console, "warn", () => {}); // No OffscreenCanvas in the Node test runner.
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url.startsWith("data:")) return new Response();
    const {prompt} = JSON.parse(String(options.body));
    calls.push({url, authorization: new Headers(options.headers).get("authorization"), prompt});
    if (url.endsWith("/responses")) return response({images: [...proposals, ...proposals]});
    if (holdImage) {
      started();
      return new Promise<Response>((_, reject) => {
        options.signal!.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
      });
    }
    return Response.json({data:[{b64_json:"AA=="}]});
  });
  const start = (jobId: string, plan?: unknown[]) => receive({type: "illustration/start", payload: {
    doc, jobId, sourceHash: "source", themeId: "paper", plan,
    settings: {apiKey: "ignored", baseURL: "https://ignored.invalid"}
  }});
  start("plan");
  const {plan} = await waitFor("illustration/plan");
  assert.deepEqual(plan, proposals);
  assert.equal(calls.length, 1);
  receive({type:"illustration/query-state"});
  assert.equal((await waitFor("illustration/state")).state?.status, "planned");
  assert.doesNotMatch(JSON.stringify(session), /fake-test-token/);
  receive({type:"illustration/discard-result", sourceHash:"source", jobId:"plan"});
  assert.equal((await waitFor("illustration/state")).state, null);
  assert.equal(calls.length, 1);

  const confirm = {...plan[1], prompt:"An apple on a branch", alt:"枝头的苹果"};
  start("first", [confirm]);
  const result = await waitFor("illustration/result");
  assert.equal(result.requested, 1);
  assert.deepEqual(result.items, [{...confirm, dataUri:"data:image/png;base64,AA=="}]);
  assert.ok(calls[1].prompt?.includes(resolveIllustrationStyle("", "paper")));
  assert.ok(calls[1].prompt?.includes(confirm.prompt));
  start("redo", [{...confirm, prompt:"A pear on a branch"}]);
  const redo = await waitFor("illustration/result");
  assert.equal(redo.items[0].afterBlockId, confirm.afterBlockId);
  assert.equal(redo.items[0].prompt, "A pear on a branch");
  start("invalid", [{...confirm, afterBlockId:"blk_99"}]);
  await waitFor("illustration/error");
  start("empty", []);
  await waitFor("illustration/error");
  assert.deepEqual(calls.map(({url}) => url), [server+"/responses", server+"/images/generations", server+"/images/generations"]);
  assert.ok(calls.every(call => call.authorization === "Bearer " + key));

  holdImage = true;
  start("cancel", [confirm]);
  await imageStarted;
  receive({type:"illustration/cancel", jobId:"cancel"});
  assert.match((await waitFor("illustration/error")).message, /已取消/);
  await setImmediate();
  receive({type:"illustration/query-state"});
  assert.equal((await waitFor("illustration/state")).state, null);
});
