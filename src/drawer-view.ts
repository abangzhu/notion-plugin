import css from "./drawer.css";

const icon = (id: string, label: string, path: string) =>
  `<button class="icon" id="${id}" aria-label="${label}" title="${label}"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg></button>`;

export function mountDrawer() {
  const host = document.createElement("div");
  host.id = "__notion_wechat_drawer";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>${css}</style>
  <div class="shell" role="complementary" aria-label="Notion2WeChat 文章预览" lang="zh-CN">
    <div id="resize" title="拖动调整宽度"></div>
    <header>
      <div class="row">
        <div class="grow" id="title">读取文章…</div><button id="copyTitle">复制标题</button>
        ${icon("refresh", "重新读取原文", "M20 11a8 8 0 1 0-2 6 M20 4v7h-7")}
        ${icon("settings", "扩展设置", "M3 7h6m4 0h8M3 17h10m4 0h4M13 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0")}
        ${icon("close", "关闭预览", "M5 5l14 14M19 5L5 19")}
      </div>
      <div id="controls" class="row wrap">
        <div class="segment"><button id="wechat">公众号</button><button id="markdown">Markdown</button></div>
        <div class="grow"></div>
        <div id="styling" class="row wrap">
          <button class="outlined" id="theme"></button>
          <button class="outlined" id="type"></button>
          <button id="width"></button>
        </div>
      </div>
      <div id="tools" class="row wrap">
        <div class="segment" id="versions" hidden><button id="original"></button><button id="translated"></button></div>
        <div class="grow"></div>
        <button id="translate">翻译</button><select id="target" aria-label="翻译目标"><option value="zh-CN">中文</option><option value="en">英文</option></select>
        <button id="format">智能排版</button><button id="illustrate">智能配图</button>
        <button id="compare" hidden></button>
      </div>
    </header>
    <div id="progress" class="row" role="status" hidden><span class="grow"></span><button id="cancel">取消</button></div>
    <div id="message" class="row" role="status" hidden><span class="grow"></span><button id="dismiss" aria-label="关闭提示">×</button></div>
    <main>
      <div id="scroll"><div id="measure"></div><article id="article"></article></div>
      <aside id="panel" hidden>
        <div class="row space" id="panelHead"><strong id="panelTitle"></strong>${icon("back", "收起面板", "M5 5l14 14M19 5L5 19")}</div>
        <div id="panelBody"></div>
      </aside>
    </main>
    <div class="row wrap" id="issues" hidden>
      <span class="grow"></span><button id="retry">重试失败图片</button><button id="links">保留原链接复制</button>
    </div>
    <footer class="row space"><div id="summary" class="grow" role="status"></div><button id="copy" disabled>复制公众号正文</button></footer>
  </div>`;
  const el = (id: string) => root.getElementById(id)!;
  const btn = (id: string) => el(id) as HTMLButtonElement;
  const pressed = (id: string, active: boolean) => btn(id).setAttribute("aria-pressed", String(active));
  const label = (id: string, text: string) => { el(id).textContent = text; };
  return { host, root, el, btn, pressed, label };
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function action(text: string, run: () => void, className = "outlined") {
  const node = element("button", text, className);
  node.onclick = run;
  return node;
}

export const row = (...nodes: HTMLElement[]) => {
  const group = element("div", "", "row wrap");
  group.append(...nodes);
  return group;
};

export function check(text: string, checked: boolean, change: (value: boolean) => void) {
  const node = element("label", text);
  const input = element("input");
  input.type = "checkbox";
  input.checked = checked;
  input.onchange = () => change(input.checked);
  node.append(input);
  return node;
}
