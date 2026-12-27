/**
 * 轻量失败重试队列：
 * - 同一 key 只保留最新一次提交（重复的进度 / 历史写入自然合并）；
 * - 失败后按 2 秒 / 6 秒退避重试，最多 2 次，仍失败则保留最新任务等待下一次提交或网络恢复；
 * - `flush()`（online 事件 / 页面重新可见）会立即重试所有待提交任务；
 * - 401 等认证错误由任务自身处理（不进入重试循环）。
 */
const RETRY_DELAYS_MS = [2000, 6000];

type Task = () => Promise<void>;

interface Entry {
  latest: Task | null;
  running: boolean;
  attempts: number;
  timer: number | null;
}

export interface RetryQueue {
  send: (key: string, task: Task) => void;
  flush: () => void;
  clear: () => void;
  dispose: () => void;
}

export function createRetryQueue(): RetryQueue {
  const entries = new Map<string, Entry>();
  let disposed = false;

  const dropIfIdle = (key: string, entry: Entry) => {
    if (!entry.running && !entry.latest && entry.timer === null) entries.delete(key);
  };

  const run = (key: string, entry: Entry) => {
    if (disposed || entry.running) return;
    const task = entry.latest;
    if (!task) return;
    entry.latest = null;
    entry.running = true;
    task()
      .then(() => {
        entry.running = false;
        entry.attempts = 0;
        if (entry.latest) {
          run(key, entry);
          return;
        }
        dropIfIdle(key, entry);
      })
      .catch(() => {
        entry.running = false;
        // 请求在途期间又来了更新的数据：直接用新数据重试，不计入失败次数。
        if (entry.latest) {
          run(key, entry);
          return;
        }
        const delay = RETRY_DELAYS_MS[entry.attempts];
        if (delay === undefined) {
          // 重试耗尽：保留最新任务，等网络恢复或下一次提交再发。
          entry.latest = task;
          return;
        }
        entry.attempts += 1;
        entry.timer = window.setTimeout(() => {
          entry.timer = null;
          run(key, entry);
        }, delay);
      });
  };

  const flush = () => {
    for (const [key, entry] of entries) {
      if (entry.timer !== null) {
        window.clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.latest && !entry.running) {
        entry.attempts = 0;
        run(key, entry);
      }
    }
  };

  const clear = () => {
    for (const entry of entries.values()) {
      if (entry.timer !== null) window.clearTimeout(entry.timer);
    }
    entries.clear();
  };

  const onOnline = () => flush();
  const onVisible = () => {
    if (document.visibilityState === "visible") flush();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
  }

  return {
    send(key, task) {
      if (disposed) return;
      let entry = entries.get(key);
      if (!entry) {
        entry = { latest: null, running: false, attempts: 0, timer: null };
        entries.set(key, entry);
      }
      // 新提交的数据重新获得完整重试预算（重试耗尽后继续播放产生的下一次保存仍会按退避重试）。
      if (!entry.running) entry.attempts = 0;
      entry.latest = task;
      if (entry.timer !== null) {
        window.clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (!entry.running) run(key, entry);
    },
    flush,
    clear,
    dispose() {
      disposed = true;
      clear();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
        document.removeEventListener("visibilitychange", onVisible);
      }
    },
  };
}
