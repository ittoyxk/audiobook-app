import { useEffect, useRef } from "react";
import { clearPlaybackSnapshot, readPlaybackSnapshot, type PlaybackRestoreState } from "./playbackSession";
import type { Book, HistoryRecord, Library } from "./types";

interface Options {
  /** 登录完成且书库已加载。 */
  ready: boolean;
  /** 当前账号标识 `${mode}:${uid}`；未登录为 null。 */
  owner: string | null;
  library: Library | null;
  historyRecords: HistoryRecord[];
  restoreFromSnapshot: (book: Book, snapshot: PlaybackRestoreState) => void;
  /** 恢复的播放继续写入该书最近一条未听完的历史记录。 */
  linkRestored: (record: HistoryRecord) => void;
}

/**
 * 应用被关闭 / 页面刷新后，登录完成并加载书库时恢复上次的播放队列、位置、倍速与定时倒计时。
 * 若定时在关闭期间已到点，则停在原位且不恢复定时；浏览器拦截自动播放时停在原位等待点击播放。
 */
export function usePlaybackRestore({
  ready,
  owner,
  library,
  historyRecords,
  restoreFromSnapshot,
  linkRestored,
}: Options): void {
  const restoredRef = useRef<string | null>(null);

  // 退出登录 / 会话失效后清空记录，同一账号重新登录时仍可恢复最新会话。
  useEffect(() => {
    if (!owner) restoredRef.current = null;
  }, [owner]);

  useEffect(() => {
    if (!ready || !owner || !library) return;
    if (restoredRef.current === owner) return;
    restoredRef.current = owner;
    const saved = readPlaybackSnapshot(owner);
    if (!saved) return;
    const book = library.books.find((item) => item.id === saved.bookId);
    if (!book) {
      clearPlaybackSnapshot(owner);
      return;
    }
    restoreFromSnapshot(book, {
      trackId: saved.trackId,
      trackIndex: saved.trackIndex,
      position: saved.position,
      playing: saved.playing,
      rate: saved.rate,
      timerEndsAt: saved.timerEndsAt,
    });
    const linked = historyRecords.find((item) => item.bookId === book.id && !item.finished);
    if (linked) linkRestored(linked);
  }, [ready, owner, library, historyRecords, restoreFromSnapshot, linkRestored]);
}
