import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Manuscript } from "../src/drafts";
import { Jobs } from "../src/jobs";
import { collectTranslationInputs } from "../src/translation";
import type { JobKind, PublicConfig } from "../src/credentials";
import type { DrawerRequest } from "../src/drawer-api";
import type { FormattingOperation } from "../src/formatting";
import type { Doc } from "../src/types";

const doc: Doc = {
  title: "茶园春日",
  blocks: ["准备茶具", "挑选新茶", "烧水", "温杯", "注水", "出汤", "品饮"].map(content => ({
    type: "paragraph", children: [{ type: "text", content }]
  }))
};
const config: PublicConfig = {
  ready: true, maxImages: 4, target: "en",
  signatures: { translation: "t1", formatting: "f1", illustration: "i1" }
};
const open = (signature: Partial<PublicConfig["signatures"]> = {}, target = "en", page = "page") =>
  Manuscript.create(doc, page, { ...config, signatures: { ...config.signatures, ...signature } }, target);
const translation = {
  jobId: "100",
  outputs: collectTranslationInputs(doc).map(({ id, content }) => ({ id, content: id === "title" ? "Spring tea" : content }))
};
const heading = (index: number): FormattingOperation => ({ op: "convert", blockId: "blk_" + index, to: "heading", level: 2 });
const plan = [
  { afterBlockId: "blk_1", prompt: "Tea leaves", alt: "茶叶" },
  { afterBlockId: "blk_4", prompt: "Tea cup", alt: "茶杯" }
];
const items = plan.map((item, i) => ({ ...item, dataUri: "data:image/png;base64," + (i ? "BB==" : "AA==") }));

type Sent = {
  type: string;
  jobId?: string;
  payload?: { jobId: string; sourceHash: string; doc: Doc; settings: Record<string, string>; plan?: typeof plan };
};

class Port {
  sent: Sent[] = [];
  emit!: (message: unknown) => void;
  disconnect!: () => void;
  onMessage = { addListener: (callback: typeof this.emit) => { this.emit = callback; } };
  onDisconnect = { addListener: (callback: typeof this.disconnect) => { this.disconnect = callback; } };
  postMessage(message: Sent) { this.sent.push(structuredClone(message)); }
  get start() {
    const message = this.sent.at(-1);
    assert.ok(message?.payload);
    return message.payload;
  }
}

function mockDrawer(t: TestContext) {
  const previous = globalThis.chrome;
  t.after(() => { Object.assign(globalThis, { chrome: previous }); });
  const cache = new Map<string, unknown>();
  const ports = new Map<JobKind, Port>();
  const errors: string[] = [];
  Object.assign(globalThis, { chrome: { runtime: {
    sendMessage: async (message: DrawerRequest & { type: string }) => {
      assert.equal(message.type, "n2w/drawer");
      if (message.action !== "read" && message.action !== "write") assert.fail("Unexpected drawer action");
      const id = message.kind + "/" + message.key;
      if (message.action === "write") cache.set(id, structuredClone(message.value));
      return { ok: true, value: structuredClone(cache.get(id) ?? null) };
    },
    connect: ({ name }: { name: JobKind }) => {
      const port = new Port();
      ports.set(name, port);
      return port;
    }
  } } });
  return {
    port: (kind: JobKind) => ports.get(kind)!,
    jobs: (book: Manuscript) => new Jobs(book, { changed() {}, error: message => errors.push(message) }),
    errors
  };
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (ready()) return;
    await delay(5);
  }
  assert.fail("Timed out waiting for a job result");
}

test("each language version persists its own edits and artwork across reopen", async t => {
  mockDrawer(t);
  const first = await open();
  first.original.accept("formatting", { jobId: "101", operations: [heading(0)] });
  first.original.accept("illustration", { jobId: "102", items: [items[0]] }, "apple");
  await first.translate(translation);
  first.current.accept("formatting", { jobId: "103", operations: [heading(2)] });
  first.current.accept("illustration", { jobId: "104", items: [items[1]] }, "paper");
  await Promise.all([
    first.saveTranslation(translation), first.original.save("formatting"), first.original.save("illustration"),
    first.current.save("formatting"), first.current.save("illustration")
  ]);
  const restored = await open();
  assert.equal(restored.current, restored.original);
  assert.deepEqual(restored.original.operations, [heading(0)]);
  assert.deepEqual(restored.original.items, [items[0]]);
  assert.equal(restored.translated?.doc.title, "Spring tea");
  assert.deepEqual(restored.translated?.operations, [heading(2)]);
  assert.deepEqual(restored.translated?.items, [items[1]]);
  assert.equal(restored.translated?.imageTheme, "paper");

  const targetChange = await open({}, "zh-CN");
  assert.equal(targetChange.translated, undefined);
  assert.deepEqual(targetChange.original.operations, [heading(0)]);
  assert.equal((await open({ translation: "t2" })).translated, undefined);
  const newFormat = await open({ formatting: "f2" });
  assert.equal(newFormat.translated?.edits, undefined);
  assert.deepEqual(newFormat.translated?.items, [items[1]]);
  const newImage = await open({ illustration: "i2" });
  assert.deepEqual(newImage.original.items, []);
  assert.deepEqual(newImage.original.operations, [heading(0)]);
  const otherPage = await open({}, "en", "elsewhere");
  assert.equal(otherPage.original.changes, 0);
  assert.equal(otherPage.translated, undefined);
  const revised = await Manuscript.create({ ...doc, title: "秋日茶园" }, "page", config, "en");
  assert.equal(revised.original.changes, 0);
  assert.equal(revised.translated, undefined);
});

test("locked steps and rejected edits survive a conflicting reformat, and locate follows merged blocks and images", async t => {
  mockDrawer(t);
  const { original } = await open();
  const group: FormattingOperation = { op: "group-steps", blockIds: ["blk_2", "blk_3"], ordered: true };
  original.accept("formatting", { jobId: "100", operations: [group, heading(6)] });
  original.edits!.forEach(edit => { edit.locked = true; });
  original.edits![1].enabled = false;
  await original.save("formatting");
  const { original: draft } = await open();
  draft.accept("formatting", { jobId: "101", operations: [
    { op: "convert", blockId: "blk_0", to: "callout" }, heading(3), heading(5), heading(6)
  ] });
  assert.deepEqual(draft.operations, [group, heading(5)]);
  assert.equal(draft.edits?.at(-1)?.enabled, false);
  assert.equal(draft.edits?.at(-1)?.locked, true);
  draft.accept("illustration", { jobId: "102", items });
  assert.equal(draft.locate("blk_2"), 3);
  assert.equal(draft.locate("blk_3"), 3);
  assert.equal(draft.output.blocks[draft.locate("blk_3")].type, "steps");
  assert.equal(draft.output.blocks[draft.locate("blk_5")].type, "heading");
  draft.before = true;
  assert.equal(draft.locate("blk_2"), 2);
  assert.deepEqual(draft.output, doc);
});

test("cleared reviews stay cleared when a reopened drawer receives stale worker results", async t => {
  const mock = mockDrawer(t);
  const first = await open();
  const { original } = first;
  original.accept("formatting", { jobId: "200", operations: [heading(2)] });
  original.accept("illustration", { jobId: "300", items }, "paper");
  original.edits = undefined;
  original.items = [];
  const active = mock.jobs(first);
  active.discard("formatting", original);
  active.discard("illustration", original);
  assert.deepEqual(mock.port("formatting").sent.at(-1), {
    type: "formatting/discard-result", sourceHash: original.key("formatting"), jobId: "200"
  });
  assert.deepEqual(mock.port("illustration").sent.at(-1), {
    type: "illustration/discard-result", sourceHash: original.key("illustration") + ":paper", jobId: "300"
  });
  active.dispose();
  await Promise.all([original.save("formatting"), original.save("illustration")]);
  const reopened = await open();
  const jobs = mock.jobs(reopened);
  jobs.recover();
  mock.port("formatting").emit({ type: "formatting/state", state: {
    status: "success", jobId: "200", sourceHash: original.key("formatting"), operations: [heading(2)]
  } });
  mock.port("illustration").emit({ type: "illustration/state", state: {
    status: "success", jobId: "299", sourceHash: original.key("illustration") + ":paper", items
  } });
  assert.equal(reopened.original.changes, 0);
  assert.equal(reopened.original.edits, undefined);
  assert.equal(jobs.busy, false);
});

test("explicit reruns bypass cached results while failure, cancel and disconnection preserve edits", async t => {
  const mock = mockDrawer(t);
  const book = await open();
  const jobs = mock.jobs(book);
  jobs.start("formatting", "apple");
  const port = mock.port("formatting");
  const first = port.start;
  assert.equal(first.sourceHash, book.original.key("formatting"));
  assert.deepEqual(first.doc, doc);
  assert.equal(first.settings.signature, "f1");
  assert.doesNotMatch(JSON.stringify(first.settings), /apiKey|baseURL|prompt/);
  port.emit({ type: "formatting/result", jobId: first.jobId, operations: [heading(1)] });
  await until(() => !jobs.busy);
  jobs.start("formatting", "paper");
  const second = port.start;
  assert.notEqual(second.jobId, first.jobId);
  assert.equal(second.sourceHash, first.sourceHash);
  port.emit({ type: "formatting/result", jobId: first.jobId, operations: [] });
  assert.equal(jobs.busy, true);
  port.emit({ type: "formatting/error", jobId: second.jobId, message: "连接失败" });
  assert.deepEqual(mock.errors, ["连接失败"]);
  assert.equal(jobs.busy, false);
  jobs.start("formatting", "paper");
  const pending = port.start;
  jobs.cancel();
  assert.deepEqual(port.sent.at(-1), { type: "formatting/cancel", jobId: pending.jobId });
  port.emit({ type: "formatting/result", jobId: pending.jobId, operations: [] });
  jobs.start("formatting", "paper");
  port.disconnect();
  assert.equal(jobs.busy, false);
  assert.match(mock.errors.at(-1)!, /连接中断/);
  assert.deepEqual(book.original.operations, [heading(1)]);
  assert.deepEqual((await open()).original.operations, [heading(1)]);
});

test("translation recovery ignores the wrong target and a broken retry cannot replace a valid translation", async t => {
  const mock = mockDrawer(t);
  const book = await open();
  const jobs = mock.jobs(book);
  jobs.recover();
  const port = mock.port("translation");
  const state = { ...translation, sourceHash: book.translationKey, status: "success" };
  port.emit({ type: "translation/state", state: { ...state, status: "translating", sourceHash: (await open({}, "zh-CN")).translationKey } });
  assert.equal(jobs.busy, false);
  port.emit({ type: "translation/state", state });
  await until(() => Boolean(book.translated));
  assert.equal(book.current, book.original);
  book.current = book.translated!;
  jobs.start("translation", "paper");
  assert.equal(port.start.settings.targetLanguage, "en");
  assert.equal(port.start.doc.title, doc.title);
  port.emit({ type: "translation/result", jobId: port.start.jobId, outputs: [] });
  await until(() => !jobs.busy);
  assert.match(mock.errors.at(-1)!, /译文不完整/);
  assert.equal(book.current.doc.title, "Spring tea");
  assert.equal((await open()).translated?.doc.title, "Spring tea");
});

test("resumed jobs update their originating translation, even when original is on screen", async t => {
  const mock = mockDrawer(t);
  const book = await open();
  await book.translate(translation, false);
  const jobs = mock.jobs(book);
  jobs.recover();
  const port = mock.port("formatting");
  const jobId = "101";
  port.emit({ type: "formatting/state", state: {
    status: "formatting", jobId, sourceHash: book.translated!.key("formatting"), label: "处理中"
  } });
  assert.equal(jobs.busy, true);
  port.emit({ type: "formatting/progress", jobId, label: "排版", detail: "2/3" });
  assert.match(jobs.progress, /2\/3/);
  port.emit({ type: "formatting/result", jobId, operations: [heading(4)] });
  await until(() => !jobs.busy);
  assert.deepEqual(book.translated!.operations, [heading(4)]);
  assert.equal(book.current, book.original);
  assert.equal(book.current.changes, 0);
});

test("cold recovery rechecks translation-specific edits and plans after the translation resolves", async t => {
  const mock = mockDrawer(t);
  const previous = await open();
  await previous.translate(translation);
  const book = await open();
  assert.equal(book.translated, undefined);
  const jobs = mock.jobs(book);
  jobs.recover();
  const format = mock.port("formatting");
  const images = mock.port("illustration");
  const edits = { type: "formatting/state", state: {
    jobId: "101", status: "success", sourceHash: previous.current.key("formatting"), operations: [heading(3)]
  } };
  const suggestions = { type: "illustration/state", state: {
    jobId: "102", status: "planned", sourceHash: previous.current.key("illustration") + ":mist", plan
  } };
  mock.port("translation").emit({ type: "translation/state", state: {
    ...translation, sourceHash: book.translationKey, status: "success"
  } });
  // Translation restoration awaits the document fingerprint. The first replies arrive too early.
  format.emit(edits);
  images.emit(suggestions);
  await until(() => format.sent.length >= 2 && images.sent.length >= 2);
  assert.equal(format.sent.at(-1)?.type, "formatting/query-state");
  assert.equal(images.sent.at(-1)?.type, "illustration/query-state");
  format.emit(edits);
  images.emit(suggestions);
  await until(() => Boolean(book.translated?.edits && book.translated?.suggestions));
  assert.deepEqual(book.translated!.operations, [heading(3)]);
  assert.equal(book.translated!.suggestions!.length, plan.length);
  assert.equal(book.translated!.imageTheme, "mist");
  assert.equal(book.current, book.original);
  assert.equal(book.original.changes, 0);
  assert.equal(book.original.suggestions, undefined);
  assert.deepEqual(mock.errors, []);
});

test("replanning never selects an existing or neighboring image and individual retries keep unrelated artwork", async t => {
  const mock = mockDrawer(t);
  const book = await open();
  const draft = book.original;
  draft.accept("illustration", { jobId: "101", items }, "apple");
  const adjacent = { ...plan[0], afterBlockId: "blk_2" };
  const distant = { ...plan[0], afterBlockId: "blk_6" };
  draft.accept("illustration", { jobId: "102", plan: [adjacent, plan[1], distant] }, "paper");
  assert.deepEqual(draft.suggestions?.filter(item => item.selected).map(item => item.afterBlockId), ["blk_6"]);
  const jobs = mock.jobs(book);
  const edited = { ...plan[0], prompt: "Two fresh tea leaves" };
  jobs.start("illustration", "paper", [edited]);
  const port = mock.port("illustration");
  assert.deepEqual(port.start.plan, [edited]);
  const replacement = { ...edited, dataUri: "data:image/png;base64,CC==" };
  port.emit({ type: "illustration/result", jobId: port.start.jobId, items: [replacement], requested: 1 });
  await until(() => !jobs.busy);
  assert.equal(draft.items.length, 2);
  assert.ok(draft.items.includes(items[1]));
  assert.deepEqual(draft.items.find(item => item.afterBlockId === edited.afterBlockId), replacement);
  assert.deepEqual((await open()).original.items, draft.items);
});
