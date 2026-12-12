import type { JobKind } from "./credentials";
import type { Draft, Manuscript, JobResult } from "./drafts";
import type { IllustrationPlanItem } from "./illustration";
import type { FormattingBackgroundState } from "./formatting";
import type { TranslationBackgroundState } from "./translation";
import type { IllustrationBackgroundState } from "./illustration";

type State = TranslationBackgroundState | FormattingBackgroundState | IllustrationBackgroundState;
type Message = JobResult & { type: string; state?: State; label?: string; detail?: string; message?: string };
type Job = { kind: JobKind; draft: Draft; sourceHash: string; jobId: string; themeId?: string };
type Events = {
  changed: (kind?: JobKind) => void;
  error: (message: string) => void;
};

// One active command per editor. Persisted worker state can arrive after a close or
// reload. Match by document, output language, settings, and monotonic job timestamp.
export class Jobs {
  private ports = new Map<JobKind, chrome.runtime.Port>();
  private active?: Job;
  private disposed = false;
  private applying = false;
  progress = "";
  get busy() { return Boolean(this.active); }
  constructor(private manuscript: Manuscript, private events: Events) { }

  private port(kind: JobKind) {
    const current = this.ports.get(kind);
    if (current) return current;
    const port = chrome.runtime.connect({ name: kind });
    this.ports.set(kind, port);
    port.onMessage.addListener((msg: Message) => this.receive(kind, msg));
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      this.ports.delete(kind);
      if (this.disposed || this.active?.kind !== kind || this.applying) return;
      this.finish();
      this.events.error("扩展连接中断，已保留原稿。重新打开可恢复已完成的结果。");
    });
    return port;
  }

  dispose() {
    this.disposed = true;
    this.ports.forEach(port => port.disconnect());
    this.ports.clear();
  }

  recover() {
    for (const kind of ["translation", "formatting", "illustration"] as const) {
      this.port(kind).postMessage({ type: kind + "/query-state" });
    }
  }

  private key(kind: JobKind, draft: Draft) {
    return kind === "translation" ? this.manuscript.translationKey : draft.key(kind);
  }

  start(kind: JobKind, themeId: string, plan?: IllustrationPlanItem[]) {
    if (this.busy || this.disposed) return;
    const draft = kind === "translation" ? this.manuscript.original : this.manuscript.current;
    const jobId = Date.now() + "_" + crypto.randomUUID();
    const sourceHash = this.key(kind, draft) + (kind === "illustration" ? ":" + themeId : "");
    this.active = { kind, draft, sourceHash, jobId, themeId };
    this.progress = "正在准备…";
    try {
      this.port(kind).postMessage({
        type: kind + "/start", payload: {
          jobId, sourceHash, doc: draft.doc, settings: { signature: draft.config.signatures[kind], targetLanguage: this.manuscript.target },
          ...(kind === "illustration" ? { themeId, plan } : {})
        }
      });
      this.events.changed();
    } catch {
      this.finish();
      this.events.error("无法启动任务，请刷新页面");
    }
  }

  discard(kind: Exclude<JobKind, "translation">, draft: Draft) {
    const jobId = draft.jobIds[kind];
    if (!jobId || this.disposed) return;
    const sourceHash = draft.key(kind) + (kind === "illustration" ? ":" + draft.imageTheme : "");
    this.port(kind).postMessage({ type: kind + "/discard-result", sourceHash, jobId });
  }

  cancel() {
    if (!this.active || this.applying) return;
    const { kind, jobId } = this.active;
    this.port(kind).postMessage({ type: kind + "/cancel", jobId });
    this.finish();
  }

  private finish(completed?: JobKind) {
    this.active = undefined;
    this.progress = "";
    this.applying = false;
    if (!this.disposed) this.events.changed(completed);
  }

  private receive(kind: JobKind, msg: Message) {
    if (this.disposed) return;
    if (msg.type === kind + "/state") {
      const state = msg.state;
      if (!state || state.status === "error") return;
      const drafts = kind === "translation" ? [this.manuscript.original] : [this.manuscript.original, this.manuscript.translated];
      const draft = drafts.find(item => item && (kind === "illustration" ?
        state.sourceHash.startsWith(item.key(kind) + ":") : state.sourceHash === this.key(kind, item)));
      if (!draft || (draft.jobIds[kind] ?? "") >= state.jobId || this.active?.kind === kind) return;
      const job = { kind, draft, sourceHash: state.sourceHash, jobId: state.jobId, themeId: state.sourceHash.split(":").pop() };
      if (state.status === "success" || state.status === "planned") {
        void this.apply(job, state, false);
      } else if (!this.busy) {
        this.active = job;
        this.progress = state.label || "正在处理…";
        this.events.changed();
      }
      return;
    }
    if (!this.active || this.active.kind !== kind || msg.jobId !== this.active.jobId || this.applying) return;
    if (msg.type === kind + "/progress") {
      this.progress = [msg.label, msg.detail].filter(Boolean).join(" · ");
      this.events.changed();
    } else if (msg.type === kind + "/error") {
      this.finish();
      this.events.error(msg.message || "请求失败，已保留原稿");
    } else if (msg.type === kind + "/result" || msg.type === "illustration/plan") {
      this.applying = true;
      void this.apply(this.active, msg, true);
    }
  }

  private async apply(job: Job, result: JobResult, live: boolean) {
    const { kind, draft, themeId } = job;
    let failure = "";
    try {
      if (kind === "translation") {
        await this.manuscript.translate(result, live);
        if (!this.disposed) {
          // The initial state queries can finish before the translated draft exists.
          for (const enhancement of ["formatting", "illustration"] as const) {
            this.port(enhancement).postMessage({ type: enhancement + "/query-state" });
          }
        }
        await this.manuscript.saveTranslation(result);
      } else {
        draft.accept(kind, result, themeId);
        await draft.save(kind);
        if (result.requested && result.requested > (result.items?.length ?? 0)) {
          failure = "部分配图未生成，可在方案中单独重试";
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : "无法应用结果，已保留原稿";
    }
    if (this.disposed) return;
    if (live) this.finish(kind === "translation" || draft === this.manuscript.current ? kind : undefined);
    else this.events.changed();
    if (failure) this.events.error(failure);
  }
}
