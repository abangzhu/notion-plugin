import { THEME_SKINS, type ThemeSkin } from "./theme-skins";
import { THEME_PRESETS } from "./theme-presets";

export type ThemeColors = {
  text: string;
  subText: string;
  border: string;
  divider: string;
  codeBg: string;
  inlineCodeBg: string;
  link: string;
};

export type Typography = {
  bodySize: string;
  bodyLineHeight: string;
  bodyMarginBottom: string;
  headingWeight: string;
  bodyWeight: string;
  letterSpacing?: string;
};

// 标题装饰类型 —— 把 default/notion + 旧四主题的 heading if-else 收敛为可配置风格。
// matcha/academia/bento 的标题带背景块/边框等复杂装饰，保留各自 renderer 分支，不走 token。
export type HeadingDecoration =
  | "none" // 纯文字
  | "underline" // 下边框
  | "sidebar"; // 左侧竖条

export type HeadingLevelStyle = {
  decoration: HeadingDecoration;
  scale: number; // 相对 bodySize 的字号倍率
  lineHeight: string; // 无单位行高，如 "1.5"
  marginTopEm: number; // 上边距（以 bodySize 为单位的倍率）
  marginBottomEm: number; // 下边距（同上）
  weight?: string; // 缺省回退 typography.headingWeight
  align?: "left" | "center"; // 默认 left
  fitContent?: boolean; // width:fit-content（装饰仅包裹文字宽度）
  colorKey?: "text" | "link" | "subText"; // 文字取色来源，默认 text
  accentColorKey?: "link" | "border"; // 装饰（下边框/竖条）取色来源，默认 link
};

export type HeadingStyleScale = {
  h1: HeadingLevelStyle;
  h2: HeadingLevelStyle;
  h3: HeadingLevelStyle;
};

// 与 themeId 无关的风格 token：把"颜色/字号之外的风格决策"集中为配置
export type StyleTokens = {
  skin?: ThemeSkin; // 现代主题的结构皮肤（标题/引用/卡片/分隔线等变体），见 theme-skins.ts
  radiusSm: string; // 行内 code 等小元素圆角
  radiusMd: string; // callout / 代码块 / 图片圆角
  codeMargin: string; // 代码块上下外边距（统一左右对齐）
  calloutBg?: string; // callout 专用底色（与 codeBg 区分），缺省回退 codeBg
  accentOnBold: boolean; // 是否让加粗整体染强调色（默认 false）
  showTitleHeader: boolean; // 是否渲染基于 Doc.title 的标题区
  quoteVariant: "default" | "card"; // 引用渲染变体（card = 金句卡）
  headings: HeadingStyleScale;
};

export type RenderOptions = {
  // 空串继承微信阅读端的字体，避免导出空的 font-family 声明。
  fontStack: string;
  emphasisStyle?: "theme" | "weight" | "marker";
  headingFont?: "native" | "theme" | "serif";
  includeTitle?: boolean;
  tableLayout?: "auto" | "original" | "transpose" | "records";
  previewAnchors?: boolean;
  colors: ThemeColors;
  typography: Typography;
  themeId?: string;
  style: StyleTokens;
};

export const FONT_STACK_DEFAULT =
  "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'PingFang SC', 'Microsoft YaHei', Arial, sans-serif";
export const FONT_STACK_PINGFANG =
  "'PingFang SC', 'PingFang TC', -apple-system, 'Microsoft YaHei', sans-serif";
export const FONT_STACK_HELVETICA =
  "'Helvetica Neue', Helvetica, Arial, 'PingFang SC', sans-serif";

export const DEFAULT_COLORS: ThemeColors = {
  text: "#222",
  subText: "#555",
  border: "#ddd",
  divider: "#eee",
  codeBg: "#f6f6f6",
  inlineCodeBg: "#f2f2f2",
  link: "#2563eb"
};

export const DEFAULT_TYPO: Typography = {
  bodySize: "16px",
  bodyLineHeight: "1.8",
  bodyMarginBottom: "18px",
  headingWeight: "600",
  bodyWeight: "400",
  letterSpacing: "0.01em"
};

// 默认风格 token —— 复刻 default 主题现状（heading 字号/边距来自旧 renderer 逻辑）
export const DEFAULT_STYLE_TOKENS: StyleTokens = {
  radiusSm: "4px",
  radiusMd: "6px",
  codeMargin: "16px 0",
  accentOnBold: false,
  showTitleHeader: true,
  quoteVariant: "default",
  headings: {
    h1: { decoration: "none", scale: 1.6, lineHeight: "1.5", marginTopEm: 1.6, marginBottomEm: 0.9 },
    h2: { decoration: "none", scale: 1.33, lineHeight: "1.5", marginTopEm: 1.4, marginBottomEm: 0.8 },
    h3: { decoration: "none", scale: 1.13, lineHeight: "1.5", marginTopEm: 1.4, marginBottomEm: 0.8 }
  }
};

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  fontStack: "",
  headingFont: "theme",
  includeTitle: true,
  tableLayout: "auto",
  colors: DEFAULT_COLORS,
  typography: DEFAULT_TYPO,
  themeId: "default",
  style: DEFAULT_STYLE_TOKENS
};

export type CodeHighlightColors = {
  keyword: string;
  builtIn: string;
  type: string;
  literal: string;
  number: string;
  string: string;
  regexp: string;
  symbol: string;
  variable: string;
  function: string;
  params: string;
  comment: string;
  doctag: string;
  meta: string;
  attr: string;
  tag: string;
  property: string;
  addition: string;
  deletion: string;
  operator: string;
  punctuation: string;
};

const CODE_COLORS_LIGHT: CodeHighlightColors = {
  keyword: "#cf222e",
  builtIn: "#0550ae",
  type: "#953800",
  literal: "#0550ae",
  number: "#0550ae",
  string: "#0a3069",
  regexp: "#116329",
  symbol: "#953800",
  variable: "#953800",
  function: "#8250df",
  params: "#24292f",
  comment: "#6e7781",
  doctag: "#6e7781",
  meta: "#0550ae",
  attr: "#0550ae",
  tag: "#116329",
  property: "#0550ae",
  addition: "#116329",
  deletion: "#82071e",
  operator: "#cf222e",
  punctuation: "#24292f"
};

export const getCodeHighlightColors = (): CodeHighlightColors => CODE_COLORS_LIGHT;

// 行高统一 >=1.5：低于此值粗体大字标题在多行换行时容易出现视觉重叠（微信排版检测也会对此报警）
const modernHeadings = (id: string): HeadingStyleScale => {
  const [body, title, chapter, subhead] =
    id === "magazine" || id === "paper" ? [17, 29, 23, 19] :
    id === "tech" ? [16, 26, 20, 17] :
    id === "bauhaus" || id === "swiss" ? [16, 30, 23, 18] :
    [16, 28, 21, 18];
  return {
    h1: { decoration: "none", scale: title / body, lineHeight: "1.5", marginTopEm: 2, marginBottomEm: 1.1, weight: "700" },
    h2: { decoration: "none", scale: chapter / body, lineHeight: "1.5", marginTopEm: 2, marginBottomEm: 0.8 },
    h3: { decoration: "none", scale: subhead / body, lineHeight: "1.5", marginTopEm: 1.5, marginBottomEm: 0.6 }
  };
};
const MODERN_STYLE: Partial<StyleTokens> = {
  radiusSm: "4px", radiusMd: "12px", codeMargin: "24px 0",
  quoteVariant: "default", accentOnBold: false
};

const skinned = (id: string): Partial<StyleTokens> => {
  const skin = THEME_SKINS[id];
  return { ...MODERN_STYLE, headings: modernHeadings(id), radiusMd: skin.radius, calloutBg: skin.tint, skin };
};

// 各主题对默认 token 的覆盖。
// - 现代主题（apple/magazine/tech/paper/vivid/mist/bauhaus/swiss）由 skin 驱动，见 renderer-skin.ts。
// - notion/matcha/academia/bento 的 heading 保留各自 renderer 分支（不在此配置 headings）。
// - red/blue/black/sspai 的 heading 改造为标准 underline/sidebar/居中风格，由此驱动。
export const STYLE_TOKENS_BY_THEME: Record<string, Partial<StyleTokens>> = {
  ...Object.fromEntries(Object.keys(THEME_SKINS).map((id) => [id, skinned(id)])),
  notion: { calloutBg: "#f1f0ec" },
  red: {
    quoteVariant: "card",
    headings: {
      h1: { decoration: "underline", scale: 1.6, lineHeight: "1.5", marginTopEm: 0, marginBottomEm: 2.6, weight: "700", fitContent: true, colorKey: "link", accentColorKey: "link" },
      h2: { decoration: "sidebar", scale: 1.33, lineHeight: "1.5", marginTopEm: 2.4, marginBottomEm: 1.2, weight: "700", accentColorKey: "link" },
      h3: { decoration: "sidebar", scale: 1.13, lineHeight: "1.5", marginTopEm: 2.0, marginBottomEm: 1.0, weight: "700", accentColorKey: "link" }
    }
  },
  blue: {
    headings: {
      h1: { decoration: "underline", scale: 1.6, lineHeight: "1.5", marginTopEm: 0, marginBottomEm: 2.6, weight: "700", fitContent: true, colorKey: "link", accentColorKey: "link" },
      h2: { decoration: "sidebar", scale: 1.33, lineHeight: "1.5", marginTopEm: 2.4, marginBottomEm: 1.2, weight: "700", accentColorKey: "link" },
      h3: { decoration: "sidebar", scale: 1.13, lineHeight: "1.5", marginTopEm: 2.0, marginBottomEm: 1.0, weight: "700", accentColorKey: "link" }
    }
  },
  black: {
    headings: {
      h1: { decoration: "underline", scale: 1.6, lineHeight: "1.5", marginTopEm: 0, marginBottomEm: 2.6, weight: "700", fitContent: true, colorKey: "text", accentColorKey: "link" },
      h2: { decoration: "none", scale: 1.33, lineHeight: "1.5", marginTopEm: 2.4, marginBottomEm: 1.2, weight: "700", fitContent: true, colorKey: "text" },
      h3: { decoration: "sidebar", scale: 1.13, lineHeight: "1.5", marginTopEm: 2.0, marginBottomEm: 1.0, weight: "700", colorKey: "text", accentColorKey: "link" }
    }
  },
  sspai: {
    quoteVariant: "card",
    headings: {
      h1: { decoration: "sidebar", scale: 1.6, lineHeight: "1.5", marginTopEm: 0, marginBottomEm: 2.6, weight: "700", colorKey: "text", accentColorKey: "link" },
      h2: { decoration: "none", scale: 1.33, lineHeight: "1.5", marginTopEm: 2.4, marginBottomEm: 1.2, weight: "700", colorKey: "text", fitContent: true },
      h3: { decoration: "none", scale: 1.13, lineHeight: "1.5", marginTopEm: 2.0, marginBottomEm: 1.0, weight: "700", colorKey: "text", fitContent: true }
    }
  }
};

// 不可变合并：override > 主题覆盖 > 默认；headings 整体替换（不深合并）
export const mergeStyleTokens = (themeId?: string, override?: Partial<StyleTokens>): StyleTokens => {
  const themeOverride = themeId ? STYLE_TOKENS_BY_THEME[themeId] ?? {} : {};
  return {
    ...DEFAULT_STYLE_TOKENS,
    ...themeOverride,
    ...(override ?? {}),
    headings: override?.headings ?? themeOverride.headings ?? DEFAULT_STYLE_TOKENS.headings
  };
};

export const mergeRenderOptions = (overrides?: Partial<RenderOptions>): RenderOptions => {
  if (!overrides) return DEFAULT_RENDER_OPTIONS;
  const themeId = overrides.themeId ?? DEFAULT_RENDER_OPTIONS.themeId;
  const preset = THEME_PRESETS.find((entry) => entry.id === themeId);
  const style = mergeStyleTokens(themeId, overrides.style);
  return {
    fontStack: overrides.fontStack ?? DEFAULT_RENDER_OPTIONS.fontStack,
    emphasisStyle: overrides.emphasisStyle,
    headingFont: overrides.headingFont ?? DEFAULT_RENDER_OPTIONS.headingFont,
    includeTitle: overrides.includeTitle ?? style.showTitleHeader,
    tableLayout: overrides.tableLayout ?? DEFAULT_RENDER_OPTIONS.tableLayout,
    previewAnchors: overrides.previewAnchors,
    colors: { ...DEFAULT_RENDER_OPTIONS.colors, ...preset?.colors, ...overrides.colors },
    typography: { ...DEFAULT_RENDER_OPTIONS.typography, ...preset?.typography, ...overrides.typography },
    themeId,
    style
  };
};
