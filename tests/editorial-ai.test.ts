import assert from "node:assert/strict";
import test from "node:test";
import {
  applyFormattingWithAnchors,
  assertTextPreserved,
  collectFormattingInputs,
  DEFAULT_FORMATTING_SETTINGS,
  normalizeFormattingOperations
} from "../src/formatting";
import { chunkSummaries } from "../src/formatting-service";
import {
  DEFAULT_ILLUSTRATION_STYLE_PROMPT,
  normalizeIllustrationPlan,
  resolveIllustrationStyle
} from "../src/illustration";
import type { Doc, ParagraphBlock } from "../src/types";

const paragraph = (text: string): ParagraphBlock => ({ type: "paragraph", children: [{ type: "text", content: text }] });
const candidates = (text: string) => collectFormattingInputs({ blocks: [paragraph(text)] })[0].emphasisCandidates!;

test("keep negation, conditions and limitations with the claims they qualify", () => {
  const complete = "转化率提高了30%，但差异不显著。";
  assert.deepEqual(candidates(complete).map(candidate => candidate.text), [complete]);
  for (const text of [
    "本轮验证中，转化率提高了30%，但差异没有统计显著性，无法说明新方案更有效。",
    "转化率提高了30%。不过，我们并不能断言这项改动有效。",
    "如果样本量足够大，转化率提高了30%才有意义。",
    "Conversion increased by 30%, but this effect was not statistically significant."
  ]) {
    for (const {text: part} of candidates(text)) {
      if (/提高|increased/.test(part)) assert.equal(part, text);
    }
  }
  const split = collectFormattingInputs({blocks: [
    paragraph("转化率提高了30%。"), paragraph("但样本量没有达到要求。")
  ]});
  assert.deepEqual(split[0].emphasisCandidates, []);
  assert.deepEqual(normalizeFormattingOperations([{op: "convert", blockId: "blk_0", to: "emphasis"}], split), []);
});

test("a short numeric conclusion can be selected intact and produces plain bold", () => {
  const text = "本月转化率从 2.1% 提升到 3.4%。";
  const doc: Doc = { blocks: [paragraph(text)] };
  const candidate = candidates(text).find(item => item.text === text)!;
  assert.ok(candidate);
  const result = applyFormattingWithAnchors(doc, [{op: "emphasize-inline", blockId: "blk_0", candidateId: candidate.id}]);
  assert.deepEqual(result.doc.blocks, [{type: "paragraph", children: [{type: "bold", content: text}]}]);
  assert.ok(assertTextPreserved(doc, result.doc));
});

test("respect author emphasis, paragraph spacing, heading hierarchy and quote limits", () => {
  const doc: Doc = {
    title: "研究笔记",
    blocks: [
      { type: "heading", level: 2, children: [{type: "text", content: "干预实验"}] },
      { type: "paragraph", children: [{type: "bold", content: "重要条件"}] },
      ...Array.from({length: 14}, () => paragraph("阅读是输入，思考才是真正的消化。读完一章后停下来，用自己的语言复述核心观点。"))
    ]
  };
  const inputs = collectFormattingInputs(doc);
  assert.equal(inputs[0].title, doc.title);
  assert.equal(inputs[2].section, "干预实验");
  assert.equal(inputs[1].hasEmphasis, true);
  const inline = normalizeFormattingOperations(inputs.slice(2).map(input => ({
    op: "emphasize-inline", blockId: input.blockId, candidateId: input.emphasisCandidates![0].id
  })), inputs);
  assert.deepEqual(inline.map(op => op.op === "emphasize-inline" && op.blockId), ["blk_4", "blk_7", "blk_10", "blk_13"]);
  const cards = collectFormattingInputs({blocks: Array.from({length: 15}, () => paragraph("思考才是真正的消化。"))});
  const quotes = normalizeFormattingOperations(cards.map(({blockId}) => ({op: "convert", blockId, to: "quote-card"})), cards);
  assert.equal(quotes.length, 2);
  const existing = collectFormattingInputs({blocks: [
    {type:"quote", variant:"card", children:[{type:"text",content:"原文金句。"}]},
    ...Array.from({length: 12}, () => paragraph("思考才是真正的消化。"))
  ]});
  assert.equal(normalizeFormattingOperations(existing.map(({blockId}) => ({op:"convert", blockId, to:"quote-card"})), existing).length, 1);
});

test("keep authored numbers, limit icons and reject dividers around newly promoted headings", () => {
  for (const prefix of ["1. ", "1）", "（一）", "第一步，", "Step 1: "]) {
    const inputs = collectFormattingInputs({ blocks: [paragraph(prefix + "准备"), paragraph("继续")] });
    assert.deepEqual(normalizeFormattingOperations([{op: "group-steps", blockIds: ["blk_0", "blk_1"]}], inputs), []);
  }
  const inputs = collectFormattingInputs({ blocks: [paragraph("开头"), paragraph("引言"), paragraph("正文")] });
  const convert = {op: "convert", blockId: "blk_2", to: "heading", level: 2};
  assert.deepEqual(normalizeFormattingOperations([convert, {op: "insert-divider", afterBlockId: "blk_1"}], inputs), [convert]);
  const callout = {op: "convert", blockId: "blk_0", to: "callout"};
  for (const icon of ["hello", "文字", "✅✅", "[x]"]) {
    assert.deepEqual(normalizeFormattingOperations([{...callout, icon}], inputs), [{...callout, icon: "💡"}]);
  }
});

test("chunk limits apply even to uninterrupted paragraph runs", () => {
  const inputs = collectFormattingInputs({blocks: Array.from({length: 147}, () => paragraph("阅读是输入，思考才是真正的消化。".repeat(8)))});
  for (const [chunkMaxUnits, chunkThreshold] of [[8, 12000], [60, 3000]]) {
    const chunks = chunkSummaries(inputs, {...DEFAULT_FORMATTING_SETTINGS, chunkMaxUnits, chunkThreshold});
    assert.deepEqual(chunks.flat(), inputs);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= chunkMaxUnits);
      assert.ok(JSON.stringify(chunk).length <= chunkThreshold);
    }
  }
});

test("reject invalid or duplicate illustration anchors before enforcing quantity", () => {
  const inputs = collectFormattingInputs({blocks: [
    paragraph("首段"), {type: "image", src: "image.png"}, paragraph("原图旁"), {type: "divider"},
    paragraph("后文"), paragraph("下一段"), paragraph("再一段"), paragraph("结语")
  ]});
  const items = [
    null, {}, {afterBlockId: "blk_4", prompt: 123}, {afterBlockId: "blk_7", prompt: " "},
    ...[0, 1, 2, 3, 300].map(index => ({afterBlockId: "blk_" + index, prompt: "bad"})),
    {afterBlockId: "blk_4", prompt: "  A tree  ", alt: "枝头的幼芽", purpose: "解释周期"},
    {afterBlockId: "blk_4", prompt: "B"},
    {afterBlockId: "blk_5", prompt: "C"},
    {afterBlockId: "blk_6", prompt: "A TREE"},
    {afterBlockId: "blk_7", prompt: "Sunrise", alt: "日".repeat(200)}
  ];
  const valid = normalizeIllustrationPlan(items, inputs, 2);
  assert.deepEqual(valid.map(({afterBlockId}) => afterBlockId), ["blk_4", "blk_7"]);
  assert.deepEqual(valid[0], {afterBlockId: "blk_4", prompt: "A tree", alt: "枝头的幼芽", purpose: "解释周期"});
  assert.ok(valid[1].alt && valid[1].alt.length <= 48);
  assert.deepEqual(normalizeIllustrationPlan({}, inputs, 4), []);
  assert.deepEqual(normalizeIllustrationPlan(items, inputs, 1), valid.slice(0, 1));
  const fallback = normalizeIllustrationPlan([{afterBlockId:"blk_4",prompt:"A long prompt",alt:"A long prompt"}], inputs, 1);
  assert.equal(fallback[0].alt, "配图");
});

test("default image style follows the selected theme without overriding user direction", () => {
  assert.notEqual(resolveIllustrationStyle(DEFAULT_ILLUSTRATION_STYLE_PROMPT, "tech"), resolveIllustrationStyle("", "paper"));
  assert.equal(resolveIllustrationStyle(" watercolor ", "tech"), "watercolor");
  assert.equal(resolveIllustrationStyle("", "unknown"), DEFAULT_ILLUSTRATION_STYLE_PROMPT);
});
