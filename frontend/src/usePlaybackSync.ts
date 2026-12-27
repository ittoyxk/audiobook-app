import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isAuthError } from "./api";
import { createRetryQueue } from "./retryQueue";
import type { Book, BookProgress, HistoryRecord, Library } from "./types";
import type { PlayStartInfo } from "./useAudioPlayer";

interface Options {
  /** 读取最新书库（用于补齐历史记录里的书名 / 集名）。 */
  getLibrary: () => Library | null;
  /** 会话失效（401）时回到登录页。 */
  onAuthLost: (message?: string) => void;
}

export interface PlaybackSync {
  /** 每本书最新一条播放历史（最近收听在前）。 */
  historyRecords: HistoryRecord[];
  /** 初始加载 / 切换账号时写入历史列表，并清空待提交队列。 */
  setInitialRecords: (records: HistoryRecord[]) => void;
  /** 用户主动起播：服务端创建或更新该书的历史记录（每本书只保留一条）。 */
  startHistory: (book: Book, info: PlayStartInfo) => void;
  /**
   * 单一保存点：把本地播放进度同时提交到服务端——进度文件与当前书的历史记录。
   * 同一 key 只保留最新一次提交，失败自动退避重试。
   */
  persistProgress: (bookId: string, record: BookProgress) => void;
  /** 从播放会话快照恢复后，关联该书最近一条未听完的历史记录。 */
  linkRestored: (record: HistoryRecord) => void;
  /** 退出登录 / 会话失效：清空历史与待提交队列。 */
  reset: () => void;
  /** 当前正在写入的历史记录 ID（无则为 null）。 */
  getActiveRecordId: () => string | null;
}

/**
 * 播放历史与播放进度的统一持久化：
 * - 进度与历史共用同一个保存点（播放器每 8 秒 / 切集 / 暂停 / 听完时回调）；
 * - 历史每本书只保留一条最新记录：同书再次起播原地更新并置顶，不产生重复；
 * - 网络抖动时进入重试队列（2s / 6s 退避，最多 2 次），网络恢复 / 页面重新可见时立即补发。
 */
export function usePlaybackSync({ getLibrary, onAuthLost }: Options): PlaybackSync {
  const [historyRecords, setHistoryRecords] = useState<HistoryRecord[]>([]);
  const recordsRef = useRef<HistoryRecord[]>([]);
  const activeRef = useRef<{ id: string; bookId: string } | null>(null);
  const startSeqRef = useRef(0);
  const lastRecordByBookRef = useRef(new Map<string, BookProgress>());
  const queueRef = useRef<ReturnType<typeof createRetryQueue> | null>(null);
  if (!queueRef.current) queueRef.current = createRetryQueue();
  const queue = queueRef.current;
  const getLibraryRef = useRef(getLibrary);
  const onAuthLostRef = useRef(onAuthLost);
  getLibraryRef.current = getLibrary;
  onAuthLostRef.current = onAuthLost;

  useEffect(() => () => queue.dispose(), [queue]);

  const applyRecord = useCallback((record: HistoryRecord) => {
    setHistoryRecords((prev) => {
      const next = [record, ...prev.filter((item) => item.id !== record.id && item.bookId !== record.bookId)];
      recordsRef.current = next;
      return next;
    });
  }, []);

  /** 提交一次历史进度；记录不存在（404）时用同书 POST 自动重建。 */
  const submitHistory = useCallback(
    async (bookId: string, record: BookProgress) => {
      const active = activeRef.current;
      if (!active || active.bookId !== bookId) return;
      const library = getLibraryRef.current();
      const book = library?.books.find((item) => item.id === bookId);
      if (!book) return;
      const track = book.tracks.find((item) => item.id === record.trackId);
      const existing = recordsRef.current.find((item) => item.id === active.id);
      const trackTitle = track?.title ?? (existing && existing.trackId === record.trackId ? existing.trackTitle : "");
      if (!trackTitle) return;
      const payload = {
        trackId: record.trackId,
        trackTitle,
        trackIndex: record.trackIndex,
        position: record.position,
        duration: record.duration,
        finished: record.finished,
      };
      try {
        const res = await api.updateHistory(active.id, payload);
        if (activeRef.current?.id !== active.id) return;
        applyRecord(res.record);
      } catch (error) {
        if (isAuthError(error)) {
          onAuthLostRef.current(error.message);
          return;
        }
        if (error instanceof ApiError && error.status === 404) {
          // 服务端历史文件被清理或记录缺失：重新创建（同一本书服务端会返回已有记录）并继续同步。
          const res = await api.addHistory({
            bookId,
            bookTitle: book.title,
            ...payload,
          });
          if (activeRef.current?.bookId !== bookId) return;
          activeRef.current = { id: res.record.id, bookId };
          applyRecord(res.record);
          return;
        }
        throw error;
      }
    },
    [applyRecord],
  );

  const persistProgress = useCallback(
    (bookId: string, record: BookProgress) => {
      lastRecordByBookRef.current.set(bookId, record);
      const progressPayload = {
        trackId: record.trackId,
        trackIndex: record.trackIndex,
        position: record.position,
        duration: record.duration,
        finished: record.finished,
      };
      queue.send(`progress:${bookId}`, async () => {
        try {
          await api.saveProgress(bookId, { ...progressPayload, updatedAt: record.updatedAt });
        } catch (error) {
          if (isAuthError(error)) {
            onAuthLostRef.current(error.message);
            return;
          }
          throw error;
        }
      });
      if (activeRef.current?.bookId === bookId) {
        queue.send(`history:${bookId}`, () => submitHistory(bookId, record));
      }
    },
    [queue, submitHistory],
  );

  const startHistory = useCallback(
    (book: Book, info: PlayStartInfo) => {
      const seq = startSeqRef.current + 1;
      startSeqRef.current = seq;
      activeRef.current = null;
      // 起播是一次全新会话：丢弃上一次会话缓存的最后一条进度，
      // 否则旧记录（例如“已听完”）会在 addHistory 返回后被重新提交，覆盖本次起播结果。
      lastRecordByBookRef.current.delete(book.id);
      api
        .addHistory({
          bookId: book.id,
          bookTitle: book.title,
          trackId: info.trackId,
          trackTitle: info.trackTitle,
          trackIndex: info.trackIndex,
          position: info.position,
          duration: info.duration,
          finished: false,
        })
        .then((res) => {
          // 等待响应期间又起播了别的书：忽略旧结果，避免覆盖新的活跃记录。
          if (seq !== startSeqRef.current) return;
          activeRef.current = { id: res.record.id, bookId: book.id };
          applyRecord(res.record);
          const latest = lastRecordByBookRef.current.get(book.id);
          if (latest) queue.send(`history:${book.id}`, () => submitHistory(book.id, latest));
        })
        .catch((error: unknown) => {
          if (isAuthError(error)) onAuthLostRef.current(error.message);
          // 创建历史失败不打断播放；下一次起播会重新尝试。
        });
    },
    [applyRecord, queue, submitHistory],
  );

  const linkRestored = useCallback((record: HistoryRecord) => {
    activeRef.current = { id: record.id, bookId: record.bookId };
  }, []);

  const setInitialRecords = useCallback((records: HistoryRecord[]) => {
    startSeqRef.current += 1;
    activeRef.current = null;
    lastRecordByBookRef.current.clear();
    queue.clear();
    recordsRef.current = records;
    setHistoryRecords(records);
  }, [queue]);

  const reset = useCallback(() => {
    startSeqRef.current += 1;
    activeRef.current = null;
    lastRecordByBookRef.current.clear();
    queue.clear();
    recordsRef.current = [];
    setHistoryRecords([]);
  }, [queue]);

  const getActiveRecordId = useCallback(() => activeRef.current?.id ?? null, []);

  return {
    historyRecords,
    setInitialRecords,
    startHistory,
    persistProgress,
    linkRestored,
    reset,
    getActiveRecordId,
  };
}
