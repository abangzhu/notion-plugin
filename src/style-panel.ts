import { THEME_PRESETS } from "./theme-presets";
import { renderDocToHtml, resolveTableLayout } from "./renderer";
import { preset, renderOptions, readStyle, clampSize, type Style } from "./publishing";
import type { Doc, Block } from "./types";
import { element, row, action, check } from "./drawer-view";

export type Preferences = {
  style: Style;
  width: number;
  favorites: string[];
  recent: string[];
  saved?: Style;
};

export function preferences(data: { previewPreferences?: Partial<Preferences>; drawerWidth?: number }): Preferences {
  const raw = data.previewPreferences ?? {};
  const ids = (list?: string[]) => Array.isArray(list) ? list.filter(id => preset(id).id === id) : [];
  return {
    style: readStyle(raw.style ?? raw),
    width: Math.max(380, Number(raw.width ?? data.drawerWidth) || 686),
    favorites: ids(raw.favorites),
    recent: ids(raw.recent),
    saved: raw.saved && readStyle(raw.saved)
  };
}

type PanelContext = {
  prefs: Preferences;
  doc: Doc;
  update: (close?: boolean) => void;
};

const sample = (doc: Doc): Doc => {
  const findText = (type: Block["type"]) => {
    const block = doc.blocks.find(b => b.type === type && "children" in b && b.children.length);
    return block && "children" in block ? block.children.map(child => child.content).join("").trim() : "";
  };
  const title = findText("heading") || doc.title || "章节标题";
  const text = findText("paragraph") || "预览文章的正文字号、留白与段落节奏。";
  const quote = findText("quote");
  const blocks: Block[] = [
    { type: "heading", level: 2, children: [{ type: "text", content: Array.from(title).slice(0, 14).join("") }] },
    { type: "paragraph", children: [{ type: "text", content: Array.from(text).slice(0, 34).join("") }] }
  ];
  if (quote) blocks.push({ type: "quote", children: [{ type: "text", content: Array.from(quote).slice(0, 24).join("") }] });
  return { blocks };
};

export function gallery(parent: HTMLElement, { prefs, doc, update }: PanelContext) {
  const excerpt = sample(doc);
  const recommended: Record<string, string> = { apple: "日常文章", magazine: "深度长文", tech: "技术教程", mist: "分析报告" };
  const choose = (id: string) => {
    prefs.style.themeId = id;
    prefs.recent = [id, ...prefs.recent.filter(item => item !== id)].slice(0, 4);
    update(true);
  };
  const quick = row();
  if (prefs.saved) quick.append(action("我的公众号样式", () => { prefs.style = readStyle(prefs.saved); update(true); }, "action"));
  for (const id of new Set([...prefs.favorites, ...prefs.recent])) {
    quick.append(action((prefs.favorites.includes(id) ? "★ " : "") + preset(id).label, () => choose(id)));
  }
  if (quick.childElementCount) parent.append(element("h4", "收藏与最近使用"), quick);
  const display = (title: string, ids: string[]) => {
    const cards = element("div", "", "tiles");
    parent.append(element("h4", title), cards);
    ids.forEach(id => {
      const theme = preset(id);
      const active = id === prefs.style.themeId;
      const tile = element("div", "", "tile" + (active ? " active" : ""));
      const name = action(theme.label + (active ? " ✓" : ""), () => choose(id), "grow");
      name.style.textAlign = "left";
      const star = action(prefs.favorites.includes(id) ? "★" : "☆", () => {
        prefs.favorites = prefs.favorites.includes(id) ? prefs.favorites.filter(item => item !== id) : [...prefs.favorites, id];
        update();
      }, "star");
      star.setAttribute("aria-label", (prefs.favorites.includes(id) ? "取消收藏" : "收藏") + theme.label);
      const pick = action("", () => choose(id), "pick");
      pick.setAttribute("aria-label", "选用" + theme.label);
      const frame = element("div", "", "sample");
      const inner = element("div");
      inner.innerHTML = renderDocToHtml(excerpt, renderOptions({ ...prefs.style, themeId: id }));
      frame.append(inner);
      pick.append(frame);
      tile.append(row(name, element("small", recommended[id] ?? ""), star), pick);
      cards.append(tile);
    });
  };
  display("常用模板", Object.keys(recommended));
  display("更多模板", THEME_PRESETS.filter(t => !recommended[t.id]).map(t => t.id));
}

export function stylePanel(parent: HTMLElement, { prefs, doc, update }: PanelContext) {
  const style = prefs.style;
  const { typography } = renderOptions(style);
  const size = parseFloat(typography.bodySize);
  const changeSize = (step: number) => { style.size = clampSize(size + step); update(); };
  const minus = action("−", () => changeSize(-1));
  minus.disabled = size <= 14;
  minus.setAttribute("aria-label", "减小字号");
  const plus = action("+", () => changeSize(1));
  plus.disabled = size >= 18;
  plus.setAttribute("aria-label", "增大字号");
  const select = <K extends "emphasisStyle" | "headingFont" | "fontId" | "density" | "tableLayout">(label: string, key: K, values: Record<Style[K], string>) => {
    const wrap = element("label", label);
    const field = element("select");
    for (const value of Object.keys(values) as Style[K][]) field.add(new Option(values[value], value));
    field.value = style[key];
    field.onchange = () => { style[key] = field.value as Style[K]; update(); };
    wrap.append(field);
    parent.append(wrap);
  };
  parent.append(element("h4", "正文"), row(minus, element("strong", size + " px"), plus,
    action("跟随模板", () => { style.size = undefined; update(); }, "muted")));
  select("段落节奏", "density", { normal: "跟随模板", compact: "紧凑", loose: "舒展" });
  parent.append(element("small", `行高 ${typography.bodyLineHeight} 倍 · 段距 ${typography.bodyMarginBottom}`));
  select("正文字体", "fontId", { native: "微信原生", pingfang: "苹方优先", helvetica: "西文 Helvetica" });
  select("段内强调", "emphasisStyle", { theme: "跟随模板", weight: "仅加粗", marker: "短语加底色" });
  select("标题字体", "headingFont", { native: "微信原生", theme: "跟随模板", serif: "宋体优先" });
  parent.append(element("p", "微信原生由阅读设备选字。指定字体在不同设备上可能回退。", "muted"),
    check("正文带文章标题", style.includeTitle, value => { style.includeTitle = value; update(); }));
  const tables = doc.blocks.filter(block => block.type === "table");
  const labels = { auto: "自动适配", original: "保留原表", transpose: "交换行列", records: "逐条展示" };
  select("表格", "tableLayout", labels);
  if (tables.length) {
    parent.append(element("p", tables.map((table, i) => `表 ${i + 1} · ${labels[resolveTableLayout(table, style.tableLayout, renderOptions(style))]}`).join("，"), "muted"));
  }
  parent.append(element("div", "", "section"),
    action("保存为我的公众号样式", () => { prefs.saved = readStyle(style); update(); }, "action"));
  if (prefs.saved) parent.append(element("p", "已保存 · " + preset(prefs.saved.themeId).label + " · " + renderOptions(prefs.saved).typography.bodySize, "muted"),
    action("应用已保存的样式", () => { prefs.style = readStyle(prefs.saved); update(); }));
  parent.append(element("p"), action("恢复默认样式", () => { prefs.style = readStyle(null); update(); }, "muted"));
}
