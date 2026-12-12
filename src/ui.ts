import { copyPlainText, writeClipboard } from "./clipboard";
import { getConfig, request } from "./drawer-api";
import { mountDrawer, action, element } from "./drawer-view";
import type { JobKind, PublicConfig } from "./credentials";
import { Manuscript } from "./drafts";
import { Jobs } from "./jobs";
import { detectPlatform, extractDoc, getPageKey } from "./platform";
import { renderDocToHtml, renderDocToMarkdown, renderDocToText } from "./renderer";
import { detectDocLanguage } from "./translation";
import { publishStatus, renderOptions, preset } from "./publishing";
import { preferences, gallery, stylePanel, type Preferences } from "./style-panel";
import { reviewFormatting, reviewImages } from "./review-panel";
import { preloadImages } from "./image-loader";
import type { IllustrationPlanItem } from "./illustration";
import type { Doc } from "./types";

type Panel = "theme" | "type" | "formatting" | "illustration" | "setup";
const headings: Record<Panel, string> = {
  theme: "选择模板", type: "版式与字体", formatting: "审阅排版", illustration: "审阅配图", setup: "启用 AI"
};
const language = (value: string) => value === "zh-CN" ? "中文" : value === "en" ? "英文" : "";
const identity = () => location.origin + "/" + getPageKey();

export const initDrawer = () => {
  let close: (() => void) | undefined;
  return {
    toggleDrawer() {
      if (close) close();
      else if (detectPlatform() !== "unknown") close = openDrawer(() => { close = undefined; });
    }
  };
};

function openDrawer(onClose: () => void) {
  const { host, root, el, btn, pressed, label } = mountDrawer();
  document.body.append(host);
  const article = el("article");
  const scroll = el("scroll");
  const target = el("target") as HTMLSelectElement;
  const body = el("panelBody");
  const life = new AbortController();
  const { signal } = life;
  let loading = true;
  let copying = false;
  let revision = 0;
  const page = identity();
  let prefs: Preferences = preferences({});
  let config: PublicConfig | undefined;
  let manuscript: Manuscript | undefined;
  let jobs: Jobs | undefined;
  let panel: Panel | undefined;
  let wide = false;
  let markdown = false;
  let sourceLanguage = "";
  let imageBatch: AbortController | undefined;
  const images = new Map<string, string>();
  let retrieving = false;
  let output: Doc = { blocks: [] };
  let noticeTimer: number | undefined;
  const announce = (text: string, error = false) => {
    window.clearTimeout(noticeTimer);
    const node = el("message");
    node.hidden = !text;
    node.classList.toggle("error", error);
    node.querySelector("span")!.textContent = text;
    if (!error && text) noticeTimer = window.setTimeout(() => { node.hidden = true; }, 3400);
  };
  const fail = (message: string) => announce(message, true);
  const options = () => { void request({ action: "options" }).catch(() => fail("请在扩展管理页打开设置")); };
  const save = () => { void request({ action: "save-style", value: prefs }).catch(() => fail("样式未保存，请重试")); };
  const resize = () => { host.style.setProperty("--drawer-width", prefs.width + "px"); };
  const originalName = () => language(sourceLanguage) + "原文";
  const translatedName = () => language(target.value) + "译文";

  const footer = () => {
    const draft = manuscript?.current;
    const { count, ready } = publishStatus(output, images);
    const missing = count - ready;
    const issues = el("issues");
    issues.hidden = !draft || markdown || !missing || loading;
    issues.querySelector("span")!.textContent = retrieving ? `正在内嵌，剩余 ${missing} 张` :
      `${missing} 张未内嵌，外链可能失效`;
    btn("retry").hidden = retrieving;
    btn("links").disabled = copying || loading;
    const status = [draft === manuscript?.translated ? translatedName() : originalName()];
    if (draft?.before) status.push("修改前");
    else if (draft?.operations.length) status.push("已排版");
    if (count && !markdown) status.push(`${ready}/${count} 图已内嵌`);
    if (count && markdown) status.push(count + " 张图片");
    label("summary", loading ? "读取文章中…" : draft ? status.join(" · ") : "暂时无法复制");
    label("copy", copying ? "正在复制…" : markdown ? "复制 Markdown" : retrieving && missing ? "等待图片内嵌" : "复制公众号正文");
    btn("copy").disabled = !draft || loading || copying || (!markdown && missing > 0) || !article.textContent?.trim() && !count;
  };

  const controls = () => {
    const draft = manuscript?.current;
    const busy = Boolean(jobs?.busy);
    const name = draft?.doc.title?.trim();
    const style = prefs.style;
    const theme = preset(style.themeId);
    label("title", loading ? "读取文章…" : name || "未命名文章");
    el("title").title = name || "";
    btn("copyTitle").hidden = !name;
    btn("copyTitle").disabled = loading;
    btn("refresh").disabled = busy || loading;
    el("styling").hidden = markdown || !draft;
    el("tools").hidden = !draft;
    pressed("wechat", !markdown);
    pressed("markdown", markdown);
    label("theme", theme.label + " ⌄");
    btn("theme").style.setProperty("--accent", theme.colors.link ?? "#222");
    label("type", "版式 · " + renderOptions(style).typography.bodySize);
    label("width", wide ? "手机预览" : "宽屏校对");
    el("versions").hidden = !manuscript?.translated;
    label("original", originalName());
    label("translated", translatedName());
    pressed("original", draft === manuscript?.original);
    pressed("translated", draft === manuscript?.translated);
    label("translate", manuscript?.translated ? "重新翻译" : "翻译为");
    label("format", draft?.edits ? "排版审阅 " + draft.edits.length : "智能排版");
    label("illustrate", draft?.suggestions || draft?.items.length ? "配图审阅" : "智能配图");
    btn("compare").hidden = !draft?.changes;
    label("compare", draft?.before ? "查看修改 " + draft.changes + " 处" : "查看修改前");
    for (const id of ["translate", "format", "illustrate", "original", "translated", "compare"]) btn(id).disabled = busy || loading;
    target.disabled = busy || loading;
    el("progress").hidden = !busy;
    el("progress").querySelector("span")!.textContent = jobs?.progress ?? "";
    pressed("theme", panel === "theme");
    pressed("type", panel === "type");
    pressed("format", panel === "formatting");
    pressed("illustrate", panel === "illustration");
    footer();
  };

  const anchor = (index: number) => article.querySelector<HTMLElement>('[data-n2w-block="' + index + '"]');
  const render = (reset = false) => {
    const draft = manuscript?.current;
    if (!draft) { controls(); return; }
    const top = scroll.getBoundingClientRect().top;
    const atTop = reset || scroll.scrollTop < 10;
    const current = atTop ? undefined : Array.from(article.querySelectorAll<HTMLElement>("[data-n2w-block]"))
      .find(node => node.getBoundingClientRect().bottom > top);
    const offset = current ? current.getBoundingClientRect().top - top : 0;
    const oldScroll = scroll.scrollTop;
    output = draft.output;
    article.classList.toggle("wide", wide);
    article.classList.toggle("markdown", markdown);
    if (markdown) article.textContent = renderDocToMarkdown(output, { includeTitle: true });
    else article.innerHTML = renderDocToHtml(output, { ...renderOptions(prefs.style), previewAnchors: true }, images);
    const width = Math.round(article.getBoundingClientRect().width);
    label("measure", markdown ? "Markdown · 含文章标题" : wide ? "宽屏校对" : "手机预览 · " + width + " px");
    const next = current && anchor(Number(current.dataset.n2wBlock));
    if (atTop) scroll.scrollTop = 0;
    else if (next) scroll.scrollTop += next.getBoundingClientRect().top - top - offset;
    else scroll.scrollTop = oldScroll;
    controls();
  };

  const locate = (id: string) => {
    if (!manuscript) return;
    if (host.clientWidth < 672) setPanel();
    if (markdown) { markdown = false; render(); }
    const node = anchor(manuscript.current.locate(id));
    if (!node) return;
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 42;
    node.dataset.flash = "";
    window.setTimeout(() => node.removeAttribute("data-flash"), 1900);
  };

  function setPanel(next?: Panel, preserve = false) {
    const draft = manuscript?.current;
    const previous = preserve ? body.scrollTop : 0;
    panel = draft && next;
    el("panel").hidden = !panel;
    el("panel").classList.toggle("gallery", panel === "theme");
    body.replaceChildren();
    controls();
    if (panel && draft) {
      label("panelTitle", headings[panel]);
      if (panel === "theme" || panel === "type") {
        const view = panel;
        (view === "theme" ? gallery : stylePanel)(body, {
          prefs, doc: draft.doc,
          update: (close = false) => {
            save();
            setPanel(close ? undefined : view, true);
            render();
          }
        });
      } else if (panel === "setup") {
        body.append(element("p", "翻译、排版与配图需要模型服务。设置后，主动发起任务才会发送相关文稿。"),
          action("打开扩展设置", options, "action"), element("p", "直接复制和选择模板无需填写密钥。", "muted"));
      } else {
        const kind = panel;
        (kind === "formatting" ? reviewFormatting : reviewImages)(body, {
          draft, locate, themeId: prefs.style.themeId,
          run: plan => run(kind, plan),
          update: (redraw = true) => {
            const cleared = kind === "formatting" ? !draft.edits : !draft.suggestions && !draft.items.length;
            if (cleared) jobs?.discard(kind, draft);
            void draft.save(kind).catch(() => fail("修改仅在本次预览中生效，未能保存到本机"));
            if (redraw) {
              draft.before = false;
              setPanel(cleared ? undefined : kind, true);
              render();
            }
          }
        });
      }
      body.scrollTop = previous;
    }
  }

  function run(kind: JobKind, plan?: IllustrationPlanItem[]) {
    if (!manuscript || loading || jobs?.busy || !samePage()) return;
    if (!config?.ready) { setPanel("setup"); return; }
    announce("");
    setPanel();
    jobs?.start(kind, prefs.style.themeId, plan);
  }

  const preload = async () => {
    imageBatch?.abort();
    const batch = new AbortController();
    imageBatch = batch;
    const urls = publishStatus(output, images).missing;
    retrieving = Boolean(urls.length);
    footer();
    await preloadImages(urls, (_loaded, _total, item) => {
      if (item.dataUri) images.set(item.url, item.dataUri);
      footer();
    }, batch.signal);
    if (batch.signal.aborted) return;
    retrieving = false;
    if (!markdown && urls.length) render();
    else footer();
  };

  const load = async (doc?: Doc, settings?: PublicConfig, requestedTarget?: string, keepView = false) => {
    if (identity() !== page || detectPlatform() === "unknown") {
      close();
      return;
    }
    const refresh = Boolean(manuscript && !doc);
    const token = ++revision;
    const wasTranslated = Boolean(keepView && manuscript?.translated && manuscript.current === manuscript.translated);

    const stale = () => signal.aborted || token !== revision || page !== identity();
    loading = true;
    jobs?.dispose();
    jobs = undefined;
    manuscript = undefined;
    imageBatch?.abort();
    retrieving = false;
    if (!doc) images.clear();
    setPanel();
    announce("");
    if (!doc) { article.replaceChildren(); label("measure", ""); }
    try {
      const [source, cfg, stored] = await Promise.all([
        doc ?? extractDoc(refresh), settings ?? getConfig(),
        !config ? request<Parameters<typeof preferences>[0]>({ action: "preferences" }) : undefined
      ]);
      if (stale()) return;
      if (stored) { prefs = preferences(stored); resize(); }
      config = cfg;
      if (!source.blocks.length && !source.title) throw new Error("未读到文章。请在文档加载完成后点击重新读取。");
      sourceLanguage = detectDocLanguage(source);
      target.value = requestedTarget ?? (sourceLanguage === "zh-CN" ? "en" : sourceLanguage === "en" ? "zh-CN" : cfg.target);
      const book = await Manuscript.create(source, page, cfg, target.value);
      if (stale()) return;
      manuscript = book;
      if (wasTranslated && book.translated) book.current = book.translated;
      jobs = new Jobs(book, {
        changed(kind) {
          if (stale()) return;
          if (jobs?.busy) { controls(); return; }
          if (kind === "formatting" || kind === "illustration") setPanel(kind);
          render(kind === "translation");
        },
        error: fail
      });
      loading = false;
      render(!doc);
      void preload();
      jobs.recover();
    } catch (error) {
      if (stale()) return;
      loading = false;
      controls();
      fail(error instanceof Error ? error.message : "读取失败，请重新加载文档");
    }
  };

  function samePage() {
    if (page === identity() && detectPlatform() !== "unknown") return true;
    // The SPA can change its address before swapping its document DOM.
    close();
    return false;
  }

  const copy = async (links = false) => {
    if (copying || loading || !manuscript || !samePage()) return;
    const { ready, count } = publishStatus(output, images);
    if (!markdown && !links && ready !== count) return;
    copying = true;
    footer();
    try {
      if (markdown) {
        if (!await copyPlainText(renderDocToMarkdown(output, { includeTitle: true }))) throw new Error();
        announce("已复制 Markdown");
      } else {
        const style = renderOptions(prefs.style);
        await writeClipboard(renderDocToHtml(output, style, images), renderDocToText(output, style));
        announce(ready !== count ? `已复制，${count - ready} 张使用原链接，请在公众号检查` : "已复制公众号正文");
      }
    } catch {
      fail("复制失败，请保持文章页面在前台后重试");
    } finally {
      copying = false;
      footer();
    }
  };

  const chooseDraft = (translated: boolean) => {
    if (!manuscript) return;
    manuscript.current = translated && manuscript.translated ? manuscript.translated : manuscript.original;
    setPanel();
    announce("");
    render(true);
  };
  const format = (md: boolean) => { markdown = md; setPanel(); render(true); };
  const close = () => {
    if (signal.aborted) return;
    life.abort();
    jobs?.dispose();
    imageBatch?.abort();
    observer.disconnect();
    window.clearInterval(timer);
    window.clearTimeout(noticeTimer);
    host.remove();
    onClose();
  };

  btn("close").onclick = close;
  btn("settings").onclick = options;
  btn("refresh").onclick = () => void load();
  btn("copyTitle").onclick = async () => {
    if (!samePage()) return;
    if (await copyPlainText(manuscript?.current.doc.title ?? "")) announce("标题已复制");
    else fail("复制标题失败，请重试");
  };
  btn("copy").onclick = () => void copy();
  btn("links").onclick = () => void copy(true);
  btn("retry").onclick = () => void preload();
  btn("wechat").onclick = () => format(false);
  btn("markdown").onclick = () => format(true);
  btn("theme").onclick = () => setPanel(panel === "theme" ? undefined : "theme");
  btn("type").onclick = () => setPanel(panel === "type" ? undefined : "type");
  btn("width").onclick = () => { wide = !wide; render(); };
  btn("back").onclick = () => setPanel();
  btn("dismiss").onclick = () => announce("");
  btn("original").onclick = () => chooseDraft(false);
  btn("translated").onclick = () => chooseDraft(true);
  btn("cancel").onclick = () => jobs?.cancel();
  btn("translate").onclick = () => run("translation");
  target.onchange = () => { if (manuscript) void load(manuscript.original.doc, config, target.value); };
  btn("format").onclick = () => {
    if (manuscript?.current.edits) setPanel(panel === "formatting" ? undefined : "formatting");
    else run("formatting");
  };
  btn("illustrate").onclick = () => {
    const draft = manuscript?.current;
    if (draft?.suggestions || draft?.items.length) setPanel(panel === "illustration" ? undefined : "illustration");
    else run("illustration");
  };
  btn("compare").onclick = () => {
    if (!manuscript) return;
    manuscript.current.before = !manuscript.current.before;
    render();
  };
  article.onclick = event => {
    if ((event.target as Element).closest("a")) event.preventDefault();
    if (panel) setPanel();
  };

  const resizeHandle = el("resize");
  resizeHandle.onpointerdown = event => resizeHandle.setPointerCapture(event.pointerId);
  resizeHandle.onpointermove = event => {
    if (!resizeHandle.hasPointerCapture(event.pointerId)) return;
    prefs.width = Math.max(380, Math.min(innerWidth, innerWidth - event.clientX));
    resize();
  };
  resizeHandle.onlostpointercapture = save;
  const observer = new ResizeObserver(() => {
    if (!markdown && !wide && manuscript) label("measure", "手机预览 · " + Math.round(article.getBoundingClientRect().width) + " px");
  });
  observer.observe(article);
  document.addEventListener("click", event => {
    if (event.target !== host && !event.composedPath().includes(host)) close();
  }, { signal });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") panel ? setPanel() : close();
  }, { signal });
  root.addEventListener("keydown", event => {
    event.stopPropagation();
    if ((event as KeyboardEvent).key === "Escape") panel ? setPanel() : close();
  });
  for (const name of ["input", "keyup", "beforeinput", "paste", "copy", "cut"]) {
    root.addEventListener(name, event => event.stopPropagation());
  }
  window.addEventListener("focus", () => {
    if (!manuscript || jobs?.busy || loading || !samePage()) return;
    const current = manuscript;
    void getConfig().then(next => {
      if (!signal.aborted && current === manuscript && !jobs?.busy && JSON.stringify(next) !== JSON.stringify(config)) {
        void load(current.original.doc, next, target.value, true);
      }
    }).catch(() => fail("扩展已更新，请刷新文档页面"));
  }, { signal });
  const timer = window.setInterval(samePage, 800);
  void load();
  return close;
}
