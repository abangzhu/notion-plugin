import { collectFormattingInputs } from "./formatting";
import { safeServiceError, withCredentials } from "./credentials";
import { platformForURL } from "./site";
import { generateIllustrations, planIllustrations } from "./illustration-service";
import {
  ILLUSTRATION_PORT_NAME,
  normalizeIllustrationPlan,
  resolveIllustrationStyle,
  type IllustrationBackgroundState,
  type IllustrationItem,
  type IllustrationJobRequest,
  type IllustrationPortClientMessage,
  type IllustrationPortServerMessage
} from "./illustration";

const ILLUSTRATION_JOB_STATE_PREFIX = "illustrationBackgroundJob";

// 生图耗时长（串行多张），单张 await 期间无 chrome API 活动会触发 MV3 service worker
// 30s 空闲终止 → 端口断开。job 运行期间周期性调用 chrome API 重置空闲计时器。
const KEEPALIVE_INTERVAL_MS = 20_000;

const startKeepAlive = (): (() => void) => {
  const timer = globalThis.setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError);
    } catch {
      // 忽略：仅用于保活
    }
  }, KEEPALIVE_INTERVAL_MS);

  return () => globalThis.clearInterval(timer);
};

type BackgroundIllustrationJob = {
  controller: AbortController;
  request: IllustrationJobRequest;
  state: IllustrationBackgroundState;
};

const illustrationJobs = new Map<number, BackgroundIllustrationJob>();
const illustrationSubscribers = new Map<number, Set<chrome.runtime.Port>>();
const stateQueues = new Map<number, Promise<void>>();

// Keep state queries, result removal and writes ordered without blocking image generation.
const withStateQueue = <T>(tabId: number, action: () => Promise<T> | T): Promise<T> => {
  const result = (stateQueues.get(tabId) ?? Promise.resolve()).then(action);
  const settled = result.then(() => {}, () => {});
  stateQueues.set(tabId, settled);
  void settled.then(() => {
    if (stateQueues.get(tabId) === settled) stateQueues.delete(tabId);
  });
  return result;
};

const getStorageKey = (tabId: number) => `${ILLUSTRATION_JOB_STATE_PREFIX}:${tabId}`;

const persistJobState = async (tabId: number, state: IllustrationBackgroundState | null) => {
  const key = getStorageKey(tabId);
  if (state) {
    try {
      await chrome.storage.session.set({ [key]: state });
    } catch (error) {
      // 含 base64 的成功态可能超配额：降级为不持久化，不影响当前会话
      console.warn("Failed to persist illustration job state", error);
    }
    return;
  }
  await chrome.storage.session.remove(key);
};

const readPersistedJobState = async (tabId: number): Promise<IllustrationBackgroundState | null> => {
  const key = getStorageKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return (stored[key] as IllustrationBackgroundState | undefined) ?? null;
};

const getTabIdFromPort = (port: chrome.runtime.Port): number | null => port.sender?.tab?.id ?? null;

const addSubscriber = (tabId: number, port: chrome.runtime.Port) => {
  const subscribers = illustrationSubscribers.get(tabId) ?? new Set<chrome.runtime.Port>();
  subscribers.add(port);
  illustrationSubscribers.set(tabId, subscribers);
};

const removeSubscriber = (tabId: number, port: chrome.runtime.Port) => {
  const subscribers = illustrationSubscribers.get(tabId);
  if (!subscribers) return;
  subscribers.delete(port);
  if (subscribers.size === 0) {
    illustrationSubscribers.delete(tabId);
  }
};

const postMessageSafe = (port: chrome.runtime.Port, message: IllustrationPortServerMessage) => {
  try {
    port.postMessage(message);
  } catch (error) {
    console.warn("Failed to post illustration message", error);
  }
};

const broadcast = (tabId: number, message: IllustrationPortServerMessage) => {
  const subscribers = illustrationSubscribers.get(tabId);
  if (!subscribers) return;
  for (const port of subscribers) {
    postMessageSafe(port, message);
  }
};

const getJob = (tabId: number): BackgroundIllustrationJob | null =>
  illustrationJobs.get(tabId) ?? null;

const getJobState = async (tabId: number): Promise<IllustrationBackgroundState | null> => {
  const activeJob = getJob(tabId);
  if (activeJob) return activeJob.state;

  const persistedState = await readPersistedJobState(tabId);
  if (persistedState?.status === "illustrating") {
    await persistJobState(tabId, null);
    return null;
  }
  return persistedState;
};

const isCurrentJob = (tabId: number, jobId: string): boolean =>
  getJob(tabId)?.request.jobId === jobId;

const updateJobState = (
  tabId: number,
  jobId: string,
  state: IllustrationBackgroundState,
  message: IllustrationPortServerMessage
): Promise<boolean> => withStateQueue(tabId, async () => {
  const job = getJob(tabId);
  if (!job || job.request.jobId !== jobId) return false;
  job.state = state;
  await persistJobState(tabId, state);
  broadcast(tabId, message);
  return true;
});

const clearJob = (tabId: number, jobId?: string) => withStateQueue(tabId, async () => {
  const job = getJob(tabId);
  if (job && jobId && job.request.jobId !== jobId) return;
  if (job) {
    job.controller.abort();
    illustrationJobs.delete(tabId);
  }
  await persistJobState(tabId, null);
});

const discardResult = (tabId: number, sourceHash: string, jobId?: string) =>
  withStateQueue(tabId, async () => {
    const state = getJob(tabId)?.state ?? await readPersistedJobState(tabId);
    if ((state?.status !== "success" && state?.status !== "planned") || state.sourceHash !== sourceHash ||
        (jobId !== undefined && state.jobId !== jobId)) return;
    await persistJobState(tabId, null);
    illustrationJobs.delete(tabId);
    broadcast(tabId, { type: "illustration/state", state: null });
  });

const abortJob = (tabId: number, jobId?: string) => {
  const job = getJob(tabId);
  if (!job) return;
  if (jobId && job.request.jobId !== jobId) return;
  job.controller.abort();
};

const createProgressState = (
  request: IllustrationJobRequest,
  progress: Omit<IllustrationBackgroundState, "jobId" | "sourceHash" | "status">
): IllustrationBackgroundState => ({
  jobId: request.jobId,
  sourceHash: request.sourceHash,
  status: "illustrating",
  ...progress
});

const runIllustrationJob = async (tabId: number, request: IllustrationJobRequest) => {
  const controller = new AbortController();
  const job: BackgroundIllustrationJob = {
    controller,
    request,
    state: createProgressState(request, { step: "prepare", label: "检查配图位置" })
  };

  await withStateQueue(tabId, async () => {
    abortJob(tabId);
    illustrationJobs.set(tabId, job);
    await persistJobState(tabId, job.state);
  });
  if (!isCurrentJob(tabId, request.jobId) || controller.signal.aborted) return;

  const publishProgress = async (
    progress: Omit<IllustrationBackgroundState, "jobId" | "sourceHash" | "status">
  ) => {
    const nextState = createProgressState(request, progress);
    return updateJobState(tabId, request.jobId, nextState, {
      type: "illustration/progress",
      jobId: request.jobId,
      step: progress.step ?? "prepare",
      label: progress.label ?? "",
      detail: progress.detail,
      completed: progress.completed,
      total: progress.total
    });
  };

  const publishResult = async (items: IllustrationItem[], requested: number) => {
    const nextState: IllustrationBackgroundState = {
      jobId: request.jobId,
      sourceHash: request.sourceHash,
      status: "success",
      items,
      requested
    };
    return updateJobState(tabId, request.jobId, nextState,
      { type: "illustration/result", jobId: request.jobId, items, requested });
  };

  const publishError = async (message: string) => {
    const nextState: IllustrationBackgroundState = {
      jobId: request.jobId,
      sourceHash: request.sourceHash,
      status: "error",
      message
    };
    return updateJobState(tabId, request.jobId, nextState,
      { type: "illustration/error", jobId: request.jobId, message });
  };

  const stopKeepAlive = startKeepAlive();
  let key = "";
  try {
    const { doc } = request;
    const inputs = collectFormattingInputs(doc);

    await publishProgress({
      step: "prepare",
      label: "检查配图位置",
      detail: `已分析 ${inputs.length} 个内容块`
    });

    if (inputs.length === 0) {
      await publishResult([], 0);
      return;
    }

    const settings = await withCredentials(request.settings, "illustration");
    key = settings.apiKey;
    controller.signal.throwIfAborted();
    if (request.plan === undefined) {
      await publishProgress({ step: "plan", label: "规划配图位置和画面" });
      const plan = await planIllustrations({
        title: doc.title ?? "",
        inputs,
        settings,
        signal: controller.signal
      });
      controller.signal.throwIfAborted();
      const { jobId, sourceHash } = request;
      await updateJobState(tabId, jobId, { jobId, sourceHash, status: "planned", plan },
        { type: "illustration/plan", jobId, plan });
      return;
    }

    // 不再调用规划模型。只生成用户确认的画面，不自动替换失效的锚点。
    const plan = normalizeIllustrationPlan(request.plan, inputs, settings.maxImages);
    if (plan.length === 0 || plan.length !== request.plan.length) {
      throw new Error("请检查配图位置、描述和数量，重新确认后生成");
    }
    await publishProgress({
      step: "generate",
      label: "生成配图",
      detail: `共 ${plan.length} 张`,
      completed: 0,
      total: plan.length
    });

    const items = await generateIllustrations({
      plan,
      settings: { ...settings, stylePrompt: resolveIllustrationStyle(settings.stylePrompt, request.themeId) },
      signal: controller.signal,
      onProgress: (current, total) => {
        void publishProgress({
          step: "generate",
          label: "生成配图",
          detail: `生成第 ${current}/${total} 张`,
          completed: current - 1,
          total
        });
      }
    });
    if (!isCurrentJob(tabId, request.jobId)) return;
    controller.signal.throwIfAborted();
    await publishResult(items, plan.length);
  } catch (error) {
    if (!isCurrentJob(tabId, request.jobId)) return;

    if (controller.signal.aborted) {
      await publishError("智能配图已取消");
      await clearJob(tabId, request.jobId);
      return;
    }

    await publishError(safeServiceError(error, key));
  } finally {
    stopKeepAlive();
  }
};

// 自注册端口与标签页清理监听器。在 background.ts 顶部调用一次即可。
export const setupIllustrationBackground = () => {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== ILLUSTRATION_PORT_NAME) return;

    const tabId = getTabIdFromPort(port);
    if (tabId == null || platformForURL(port.sender?.url) === "unknown") {
      port.disconnect();
      return;
    }

    addSubscriber(tabId, port);

    port.onMessage.addListener((message) => {
      const payload = message as IllustrationPortClientMessage;

      if (payload.type === "illustration/query-state") {
        void withStateQueue(tabId, async () => {
          const state = await getJobState(tabId);
          postMessageSafe(port, { type: "illustration/state", state });
        }).catch((error) => console.warn("Failed to read illustration state", error));
        return;
      }

      if (payload.type === "illustration/discard-result") {
        void discardResult(tabId, payload.sourceHash, payload.jobId)
          .catch((error) => console.warn("Failed to discard illustration result", error));
        return;
      }

      if (payload.type === "illustration/cancel") {
        void withStateQueue(tabId, () => abortJob(tabId, payload.jobId));
        return;
      }

      if (payload.type !== "illustration/start") return;

      void runIllustrationJob(tabId, payload.payload);
    });

    port.onDisconnect.addListener(() => {
      removeSubscriber(tabId, port);
    });
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void clearJob(tabId);
    illustrationSubscribers.delete(tabId);
  });
};
