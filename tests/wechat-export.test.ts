import assert from "node:assert/strict";
import test from "node:test";

import { renderDocToHtml, renderDocToMarkdown, renderDocToText, resolveTableLayout } from "../src/renderer";
import { FONT_STACK_PINGFANG } from "../src/theme";
import { THEME_PRESETS } from "../src/theme-presets";
import type { Doc, TableBlock } from "../src/types";

const text = (content: string) => ({ type: "text" as const, content });
const row = (...values: string[]) => ({ cells: values.map(value => ({ children: [text(value)] })) });
const table: TableBlock = {
  type: "table",
  rows: [
    { isHeader: true, ...row("地区", "2023", "2024", "2025", "增幅") },
    row("华南", "128", "234", "285", "21.8%"),
    row("华北", "205", "341", "313", "-8.2%")
  ]
};
const article: Doc = {
  title: "如何读一份年报",
  blocks: [
    { type: "heading", level: 2, children: [text("先看收入")] },
    { type: "heading", level: 3, children: [text("年增长率")] },
    { type: "paragraph", children: [text("留意"), { type: "bold", content: "时间范围" }] },
    { type: "quote", children: [text("为什么要看连续三年？")] },
    { type: "callout", children: [text("口径变化可能会影响同比数据。")] },
    { type: "emphasis", children: [text("先核对统计口径。")] },
    { type: "divider" },
    { type: "heading", level: 2, children: [text("再看现金流")] },
    { type: "list", ordered: false, items: [{ children: [text("经营性现金流")] }] },
    { type: "steps", ordered: true, items: [{ children: [text("核对月份")] }] },
    table
  ]
};

test("native export keeps WeChat font inheritance and safe fallbacks in all 17 templates", () => {
  for (const { id } of THEME_PRESETS) {
    const html = renderDocToHtml(article, { themeId: id, headingFont: "native" });
    assert.doesNotMatch(html, /font-family:|<svg|flex:|display:flex|position:(?:absolute|fixed|relative|sticky)|class=|box-shadow|url\(|transform:|gradient\(|@font-face|color:#fff(?:fff)?;/i, id);
    for (const [, height] of html.matchAll(/line-height:([\d.]+);/g)) assert.ok(Number(height) >= 1.5, id);
    const code = renderDocToHtml({blocks: [{type:"code", code:"var x = 1;"}]}, {themeId:id});
    assert.match(code, /monospace/, id);
    assert.doesNotMatch(code, /<svg|display:flex|box-shadow|color:#fff(?:fff)?;/i, id);
    const serif = renderDocToHtml(article, { themeId: id, headingFont: "serif" });
    assert.equal(serif.match(/font-family:/g)?.length, serif.match(/<h[123]\b/g)?.length, id);
    assert.match(serif, /<h2[^>]*Songti SC/, id);
  }
});

test("optional headline treatment stays independent from the body font", () => {
  const options = { themeId: "magazine", fontStack: FONT_STACK_PINGFANG };
  const native = renderDocToHtml(article, { ...options, headingFont: "native" });
  assert.doesNotMatch(native, /<h\d[^>]*font-family:/);
  assert.match(native, /<p[^>]*PingFang SC/);
  const themed = renderDocToHtml(article, { ...options, headingFont: "theme" });
  assert.match(themed, /<h2[^>]*Songti SC/);
  assert.doesNotMatch(themed, /<(?:blockquote|section|p)[^>]*Songti SC/);
});

test("reading rhythms set body size, line height, paragraph spacing and heading scale", () => {
  for (const [themeId, body, height, gap, letter, h2, h3] of [
    ["apple", 16, 1.8, 16, 0.02, 21, 18],
    ["magazine", 17, 1.85, 20, 0.03, 23, 19],
    ["tech", 16, 1.75, 16, 0.01, 20, 17],
    ["mist", 16, 1.8, 18, 0.02, 21, 18]
  ] as const) {
    const html = renderDocToHtml(article, { themeId });
    const paragraph = html.match(/<p style="([^"]+)"><span leaf="">留意/)![1];
    assert.ok(paragraph.includes(`font-size:${body}px;`), themeId);
    assert.ok(paragraph.includes(`line-height:${height};`), themeId);
    assert.ok(paragraph.includes(`margin:0 0 ${gap}px;`), themeId);
    assert.ok(paragraph.includes(`letter-spacing:${letter}em;`), themeId);
    assert.match(html, new RegExp(`<h2[^>]*font-size:${h2}px;`));
    assert.match(html, new RegExp(`<h3[^>]*font-size:${h3}px;`));
  }
  for (const themeId of ["bauhaus", "swiss"]) {
    const html = renderDocToHtml(article, { themeId });
    assert.match(html, /<h2[^>]*font-weight:700;[^>]*text-indent:-/);
  }
});

test("inline emphasis follows the template and respects authored accent text", () => {
  const doc: Doc = { blocks: [{ type: "paragraph", children: [
    {type:"bold", content:"一般重点"},
    {type:"bold", content:"指定颜色", color:"accent"}
  ] }] };
  const html = renderDocToHtml(doc, {themeId:"vivid"});
  assert.match(html, /<strong[^>]*background-color:#fff0b8;[^>]*>一般重点/);
  assert.match(html, /<strong[^>]*color:#b74708;[^>]*>指定颜色/);
  assert.doesNotMatch(html, /gradient/);
  assert.match(renderDocToHtml(doc, {themeId:"magazine"}), /<strong[^>]*color:#1f1f1f;[^>]*>一般重点/);
});

test("title visibility applies across formats and themes and keeps block indexes stable", () => {
  for (const { id } of THEME_PRESETS) {
    const shown = renderDocToHtml(article, {themeId:id});
    const hidden = renderDocToHtml(article, {themeId:id, includeTitle:false});
    assert.equal(shown.match(/如何读一份年报/g)?.length, 1, id);
    assert.doesNotMatch(hidden, /如何读一份年报|<h1|data-n2w-block/, id);
    assert.match(hidden, /<h2[^>]*>.*?先看收入/, id);
  }
  const doc: Doc = { title:"原题", blocks:[
    {type:"heading",level:1,children:[{type:"link",href:"https://example.test/removed",content:"原题"}]},
    {type:"paragraph",children:[{type:"link",href:"https://example.test/body",content:"保留"}]},
    {type:"divider"},
    table
  ] };
  const hidden = { includeTitle:false };
  for (const result of [renderDocToHtml(doc,hidden),renderDocToText(doc,hidden),renderDocToMarkdown(doc,hidden)]) {
    assert.doesNotMatch(result, /原题|removed/);
    assert.match(result, /保留/);
  }
  assert.match(renderDocToText(doc, hidden), /保留\[1\]/);
  for (const includeTitle of [false,true]) {
    const html = renderDocToHtml(doc,{themeId:"magazine", includeTitle, previewAnchors:true});
    assert.deepEqual([...html.matchAll(/data-n2w-block="(\d+)"/g)].map(m=>m[1]),includeTitle ? ["0","1","2","3"] : ["1","2","3"]);
    assert.equal(html.replace(/ data-n2w-block="\d+"/g,""), renderDocToHtml(doc,{themeId:"magazine",includeTitle}));
  }
});

test("automatic mobile table layout chooses by width without changing source data", () => {
  const copy = structuredClone(table);
  assert.equal(resolveTableLayout(table), "transpose");
  const html = renderDocToHtml({blocks:[table]});
  assert.equal(html.match(/<tr>/g)?.length,5);
  assert.equal(html.match(/<th /g)?.length,5);
  assert.match(html, /<td[^>]*text-align:right;[^>]*><span leaf="">-8.2%/);
  const original = renderDocToHtml({blocks:[table]}, {tableLayout:"original"});
  assert.equal(original.match(/<tr>/g)?.length,3);
  assert.deepEqual(table,copy);

  const large: TableBlock = {type:"table", rows:[...table.rows,row("华东","255","338","364","7.7%")]};
  assert.equal(resolveTableLayout(large),"records");
  const records = renderDocToHtml({blocks:[large]});
  assert.doesNotMatch(records, /<table/);
  assert.equal(records.match(/地区：/g)?.length,3);
  assert.match(records, /增幅：<\/strong>7.7%/);
  assert.match(renderDocToMarkdown({blocks:[large]}), /\| 地区 \| 2023 \| 2024 \| 2025 \| 增幅 \|/);
});

test("irregular tables never auto-convert or discard values, including forced records", () => {
  const unlabelled: TableBlock = {type:"table", rows:[row("第一项","23","12","44","56"),row("第二项","14","15","65","28")]};
  const ragged: TableBlock = {type:"table", rows:[...table.rows,row("华东","255","338","364","7.7%","补充内容")]};
  for (const item of [unlabelled,ragged]) assert.equal(resolveTableLayout(item),"original");
  assert.match(renderDocToHtml({blocks:[unlabelled]},{tableLayout:"records"}),/第 1 列：<\/strong>第一项/);
  for (const tableLayout of ["auto","original","transpose","records"] as const) {
    assert.match(renderDocToHtml({blocks:[ragged]},{tableLayout}), /补充内容/);
  }
  const compact: TableBlock = {type:"table", rows:[{...row("类别","甲","乙","丙"),isHeader:true},row("价格","15","20","25")]};
  assert.equal(resolveTableLayout(compact),"original");
});

test("authored numbers survive HTML, plain text and Markdown without extra step or chapter prefixes", () => {
  const labels = ["第一步，选择", "2. 导入", "(三) 保存", "Step 4: Open", "⑤ 结束"];
  const doc: Doc = { blocks:[{type:"steps",ordered:true,items:labels.map(value=>({children:[text(value)]}))}] };
  for (const { id } of THEME_PRESETS) {
    const html = renderDocToHtml(doc,{themeId:id});
    assert.doesNotMatch(html, /text-indent:-/, id);
  }
  assert.equal(renderDocToText(doc), labels.join("\n"));
  assert.doesNotMatch(renderDocToMarkdown(doc), /^(?:\d+\. )?(?:1\. 第一步|2\. 2\.|4\. Step)/m);
  assert.match(renderDocToText({blocks:[{type:"steps",ordered:true,items:[{children:[text("2.5 版本已上线")]}]}]}), /^1\. 2\.5/);
  const chapters: Doc = {blocks:["（一）收入","（二）支出"].map(value=>({type:"heading",level:2,children:[text(value)]}))};
  assert.doesNotMatch(renderDocToHtml(chapters,{themeId:"magazine"}), />0[12]<\/span>/);
});

test("references retain their address when WeChat removes href, with unsafe protocols rendered as text", () => {
  const doc: Doc = { blocks:[{type:"paragraph",children:[
    {type:"link", content:"阅读报告", href:"https://report.example/download?a=1&lang=cn"},
    {type:"link", content:"危险链接", href:"Java\nScript:alert(1)"},
    {type:"link", content:"内联文档", href:"data:text/html,hidden"},
    {type:"link", content:"同一份报告", href:"https://report.example/download?a=1&lang=cn"}
  ]}] };
  const html = renderDocToHtml(doc);
  const stripped = html.replace(/<[^>]*>/g, "");
  assert.equal(stripped.match(/https:\/\/report.example\/download\?a=1&amp;lang=cn/g)?.length,1);
  assert.match(html,/word-break:break-all;/);
  for (const output of [html,renderDocToMarkdown(doc),renderDocToText(doc)]) {
    assert.doesNotMatch(output, /alert\(1\)|data:text\/html|hidden|\[2\]/);
    assert.match(output,/危险链接内联文档/);
  }
});

test("article preferences control emphasis and exclude color bands on long sentences",()=>{
  const doc:Doc={blocks:[{type:"paragraph",children:[
    {type:"bold",content:"短语"},
    {type:"bold",content:"这一句不应该被荧光笔整段覆盖，以免连续多行都铺满了底色。"}
  ]}]};
  const marker=renderDocToHtml(doc,{themeId:"apple",emphasisStyle:"marker"});
  assert.equal(marker.match(/background-color:#fff0b8/g)?.length,1);
  assert.doesNotMatch(renderDocToHtml(doc,{themeId:"vivid",emphasisStyle:"weight"}),/background-color:#fff0b8/);
});

test("unbreakable amounts influence auto layout even in regular three-column tables",()=>{
  const large:TableBlock={type:"table",rows:[{...row("地区","收入","增幅"),isHeader:true},
    row("南区","¥123,456,789,123.45","2%"),row("北区","¥110,002.50","3%")]};
  assert.equal(resolveTableLayout(large),"records");
  assert.match(renderDocToHtml({blocks:[large]}),/¥123,456,789,123.45/);
});

test("syntax highlighting is inline and escapes the original code",()=>{
  const html = renderDocToHtml({blocks:[{type:"code",language:"ts",code:'const value = "<img>";'}]});
  assert.match(html,/<span style="color:#[a-f0-9]+;">const<\/span>/);
  assert.match(html,/&lt;img&gt;/);
  assert.doesNotMatch(html,/data-language-pending|class=|<img/);
});
