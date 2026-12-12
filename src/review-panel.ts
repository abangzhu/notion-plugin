import type { Draft } from "./drafts";
import { action, element, row, check } from "./drawer-view";
import type { FormattingOperation } from "./formatting";
import type { IllustrationPlanItem } from "./illustration";
import { affected, preset } from "./publishing";

type Review = {
  draft: Draft;
  run: (plan?: IllustrationPlanItem[]) => void;
  update: (render?: boolean) => void;
  locate: (id: string) => void;
  themeId: string;
};

function description(op: FormattingOperation) {
  if (op.op === "emphasize-inline") return "加粗";
  if (op.op === "insert-divider") return "分隔线";
  if (op.op === "group-steps") return "合并步骤";
  if (op.to === "heading") return op.level + " 级标题";
  return { "quote-card": "引文", "emphasis": "重点", "callout": "提示" }[op.to];
}

export function reviewFormatting(parent: HTMLElement, { draft, run, update, locate }: Review) {
  const edits = draft.edits ?? [];
  const counts = new Map<string, number>();
  for (const edit of draft.operations) {
    const label = description(edit);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = edits.length ? Array.from(counts, ([name, count]) => name + " " + count + " 处").join(" · ") || "全部修改已撤回" :
    "现有层级已清晰，保留原排版。";
  parent.append(element("p", summary), row(
    action("重新排版", () => run(), "action"),
    action("清除排版", () => { draft.edits = undefined; update(); })
  ));
  if (edits.length) parent.append(element("p", "取消勾选可撤回该项。锁定后，重新排版会保留当前选择。", "muted"));
  edits.forEach(edit => {
    const op = edit.op;
    const id = affected(op)[0];
    const block = draft.inputs[Number(id.slice(4))];
    if (!block) return;
    const text = op.op === "emphasize-inline" ? block.emphasisCandidates?.find(c => c.id === op.candidateId)?.text : block.text;
    const section = element("div", "", "section");
    const enabled = check(description(op), edit.enabled, value => { edit.enabled = value; update(); });
    enabled.className = "grow";
    section.append(row(enabled, action(edit.locked ? "已锁定" : "锁定", () => { edit.locked = !edit.locked; update(); }, edit.locked ? "action" : "muted")),
      action("↗ " + (text || "查看位置").slice(0, 75), () => locate(id), "snippet"));
    parent.append(section);
  });
}

export function reviewImages(parent: HTMLElement, { draft, run, update, locate, themeId }: Review) {
  const max = draft.config.maxImages;
  const planned = draft.suggestions ?? [];
  const remaining = max - draft.items.length;
  const selected = () => planned.filter(item => item.selected && !neighboring(item.afterBlockId));
  const existing = new Set(draft.items.map(item => item.afterBlockId));
  const neighboring = (id: string) => draft.items.some(image => Math.abs(Number(image.afterBlockId.slice(4)) - Number(id.slice(4))) === 1);
  const trigger = action("", () => run(selected()), "action");
  const sync = () => {
    const choices = selected();
    const count = choices.length;
    const tooMany = choices.filter(item => !existing.has(item.afterBlockId)).length > remaining;
    trigger.disabled = !count || tooMany || choices.some(entry => !entry.prompt.trim());
    trigger.textContent = tooMany ? "超出每篇 " + max + " 张上限" : "生成选中 " + count + " 张";
  };
  sync();
  parent.append(row(action("重新规划", () => run()), action("清除配图", () => {
    draft.items = []; draft.suggestions = undefined; update();
  })), element("p", `已插入 ${draft.items.length}/${max} 张。确认生成或重做会调用图片模型并可能产生费用。`, "muted"));
  if (draft.imageTheme && draft.imageTheme !== themeId) {
    parent.append(element("p", "已保留原图。新图片使用当前模板「" + preset(themeId).label + "」或自定义画风。", "muted"));
  }
  if (planned.length) parent.append(trigger);
  if (!planned.length && !draft.items.length) parent.append(element("p", "未找到合适的插图位置，已保留原稿。"));
  const positions = new Set([...planned.map(item => item.afterBlockId), ...existing]);
  for (const id of positions) {
    const item = planned.find(entry => entry.afterBlockId === id);
    const image = draft.items.find(entry => entry.afterBlockId === id);
    const section = element("div", "", "section");
    const text = draft.inputs[Number(id.slice(4))]?.text;
    const intro = item?.purpose || item?.alt || image?.alt || "插图";
    if (item && !neighboring(id)) {
      section.append(check((image ? "替换 · " : "") + intro, item.selected, value => {
        item.selected = value;
        sync();
        update(false);
      }));
    } else section.append(element("strong", intro));
    section.append(action("↗ " + (text || "查看插图位置").slice(0, 42), () => locate(id), "snippet"));
    if (image) {
      const img = element("img", "", "review-image");
      img.src = image.dataUri;
      img.alt = image.alt;
      section.append(img);
    }
    if (neighboring(id) && !image) {
      section.append(element("small", "相邻段落已有配图，移除后可选择此项。"));
      parent.append(section);
      continue;
    }
    const prompt = element("textarea");
    prompt.rows = 4;
    prompt.value = item?.prompt || image?.prompt || "";
    prompt.setAttribute("aria-label", "配图描述");
    prompt.oninput = () => {
      if (item) item.prompt = prompt.value;
      else if (image) image.prompt = prompt.value;
      sync();
    };
    prompt.onchange = () => update(false);
    section.append(prompt);
    if (image) {
      section.append(row(action("重做这张", () => run([{ afterBlockId: id, prompt: prompt.value, alt: item?.alt || image.alt }])),
        action("移除", () => { draft.items = draft.items.filter(i => i !== image); update(); })));
    }
    parent.append(section);
  }
}
