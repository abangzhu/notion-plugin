import type { Doc } from "./types";
import { applyTranslationOutputsToDoc, type TranslationOutput } from "./translation";
import { applyFormattingWithAnchors, collectFormattingInputs, normalizeFormattingOperations, type FormattingOperation } from "./formatting";
import { applyEnhancementsToDoc, type IllustrationItem, type IllustrationPlanItem } from "./illustration";
import type { JobKind, PublicConfig } from "./credentials";
import { request } from "./drawer-api";
import { affected, mergePlan } from "./publishing";

type Edit = { op: FormattingOperation; enabled: boolean; locked: boolean };
export type Suggestion = IllustrationPlanItem & { selected: boolean };
export type JobResult = {
  jobId: string;
  outputs?: TranslationOutput[];
  operations?: FormattingOperation[];
  items?: IllustrationItem[];
  plan?: IllustrationPlanItem[];
  requested?: number;
};
type Stored = JobResult & { edits?: Edit[]; suggestions?: Suggestion[]; themeId?: string };
type Enhancement = Exclude<JobKind, "translation">;
export const enhancements: Enhancement[] = ["formatting", "illustration"];

const fingerprint = async (doc: Doc, page: string) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([page, doc])));
  return Array.from(new Uint8Array(bytes).slice(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
};

const read = (kind: JobKind, key: string) => request<Stored | null>({ action: "read", kind, key });
const write = (kind: JobKind, key: string, data: Stored) => {
  const value = { ...data, createdAt: Date.now() };
  return request({ action: "write", kind, key, value });
};

// A draft always refers to immutable source blocks. Rejections, locks and image positions
// are persisted against those blocks, never against their rendered positions.
export class Draft {
  edits?: Edit[];
  suggestions?: Suggestion[];
  items: IllustrationItem[] = [];
  imageTheme?: string;
  before = false;
  readonly inputs;
  readonly jobIds: Partial<Record<JobKind, string>> = {};

  constructor(readonly doc: Doc, readonly id: string, readonly config: PublicConfig) {
    this.inputs = collectFormattingInputs(doc);
  }

  key(kind: JobKind) {
    return `v3:${this.id}:${this.config.signatures[kind]}`;
  }

  async restore() {
    const [format, images] = await Promise.all(enhancements.map(kind => read(kind, this.key(kind))));
    if (format) {
      this.edits = format.edits;
      this.jobIds.formatting = format.jobId;
    }
    if (images) {
      this.items = images.items ?? [];
      this.suggestions = images.suggestions;
      this.imageTheme = images.themeId;
      this.jobIds.illustration = images.jobId;
    }
    return this;
  }

  save(kind: Enhancement) {
    const jobId = this.jobIds[kind] ?? "";
    return write(kind, this.key(kind), kind === "formatting" ? { jobId, edits: this.edits } :
      { jobId, suggestions: this.suggestions, items: this.items, themeId: this.imageTheme });
  }

  get operations() {
    return this.edits?.filter(entry => entry.enabled).map(entry => entry.op) ?? [];
  }

  get changes() { return this.operations.length + this.items.length; }

  get output() {
    return this.before || !this.changes ? this.doc : applyEnhancementsToDoc(this.doc, this.operations, this.items);
  }

  locate(id: string) {
    const index = Number(id.slice(4));
    if (this.before) return index;
    const { anchorOf } = applyFormattingWithAnchors(this.doc, this.operations);
    const anchor = anchorOf.get(index) ?? index;
    return anchor + this.items.filter(item => (anchorOf.get(Number(item.afterBlockId.slice(4))) ?? Infinity) < anchor).length;
  }

  private revise(operations: FormattingOperation[]) {
    const locked = this.edits?.filter(edit => edit.locked) ?? [];
    const retained = locked.map(edit => edit.op);
    const plan = mergePlan(retained, operations);
    // A higher-priority suggestion nearby can displace a lock in the density filter.
    // Only accept suggestions compatible with all retained changes.
    let valid = normalizeFormattingOperations(plan, this.inputs);
    const serialize = (op: FormattingOperation) => JSON.stringify(op);
    const accepted = new Set(valid.map(serialize));
    if (retained.some(op => !accepted.has(serialize(op)))) {
      valid = [...retained];
      for (const op of plan.slice(retained.length)) {
        if (normalizeFormattingOperations([...valid, op], this.inputs).length > valid.length) valid.push(op);
      }
    }
    this.edits = valid.map(op => locked.find(edit => serialize(edit.op) === serialize(op)) ??
      { op, enabled: true, locked: false }).sort((a, b) => Number(affected(a.op)[0].slice(4)) - Number(affected(b.op)[0].slice(4)));
  }

  accept(kind: Enhancement, result: JobResult, themeId?: string) {
    if (kind === "formatting" && result.operations) {
      this.revise(result.operations);
    } else if (kind === "illustration" && result.items) {
      const updated = new Set(result.items.map(item => item.afterBlockId));
      this.items = [...this.items.filter(item => !updated.has(item.afterBlockId)), ...result.items];
      this.suggestions?.forEach(item => { if (updated.has(item.afterBlockId)) item.selected = false; });
    } else if (kind === "illustration" && result.plan) {
      this.suggestions = result.plan.map(item => ({ ...item, selected: !this.items.some(image => Math.abs(Number(image.afterBlockId.slice(4)) - Number(item.afterBlockId.slice(4))) <= 1) }));
    } else throw new Error("模型没有返回有效方案");
    if (kind === "illustration") this.imageTheme = themeId;
    this.before = false;
    this.jobIds[kind] = result.jobId;
  }
}

export class Manuscript {
  translated?: Draft;
  current: Draft;
  constructor(readonly original: Draft, readonly page: string, readonly target: string) {
    this.current = original;
  }

  static async create(doc: Doc, page: string, config: PublicConfig, target: string) {
    const id = await fingerprint(doc, page);
    const original = new Draft(doc, "original:" + id, config);
    const manuscript = new Manuscript(original, page, target);
    await Promise.all([original.restore(), manuscript.restoreTranslation()]);
    return manuscript;
  }

  get translationKey() { return this.original.key("translation") + ":" + this.target; }

  private async restoreTranslation() {
    const saved = await read("translation", this.translationKey);
    if (saved?.outputs) {
      try { await this.translate(saved, false); } catch { /* Never use a damaged translation. */ }
    }
  }

  async translate(result: JobResult, activate = true) {
    if (!result.outputs) throw new Error("未收到完整译文");
    const doc = applyTranslationOutputsToDoc(this.original.doc, result.outputs);
    const id = "translated:" + this.target + ":" + await fingerprint(doc, this.page);
    const draft = await new Draft(doc, id, this.original.config).restore();
    this.original.jobIds.translation = result.jobId;
    this.translated = draft;
    if (activate) this.current = draft;
  }

  saveTranslation(result: JobResult) {
    return write("translation", this.translationKey, { jobId: result.jobId, outputs: result.outputs });
  }
}
