import { memo, useEffect, useMemo, useState } from "react";
import type { Book, HistoryRecord, Library } from "../types";
import { formatTime } from "../format";
import { BookCover } from "./BookCover";
import { IconBook, IconHistory, IconPause, IconPlay } from "../icons";

interface HistoryViewProps {
  records: HistoryRecord[];
  library: Library;
  currentBookId: string | null;
  isPlaying: boolean;
  /** 点击历史记录：按该书最近记录中的集数与位置开始播放。 */
  onPlayRecord: (record: HistoryRecord) => void;
  onGoLibrary: () => void;
}

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function stampLabel(timestamp: number, todayStart: number): string {
  const dayStart = startOfDay(timestamp);
  const days = Math.round((todayStart - dayStart) / 86_400_000);
  const date = new Date(timestamp);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (days <= 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;
  const sameYear = date.getFullYear() === new Date(todayStart).getFullYear();
  return sameYear ? `${date.getMonth() + 1}月${date.getDate()}日 ${time}` : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function progressPct(record: HistoryRecord): number {
  if (record.finished) return 100;
  if (record.duration <= 0) return 0;
  return Math.min(100, Math.max(0, (record.position / record.duration) * 100));
}

const HistoryRow = memo(function HistoryRow({
  record,
  todayStart,
  bookExists,
  isCurrent,
  isPlaying,
  onPlayRecord,
}: {
  record: HistoryRecord;
  todayStart: number;
  bookExists: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  onPlayRecord: (record: HistoryRecord) => void;
}) {
  const pct = progressPct(record);
  const activePlaying = isCurrent && isPlaying;
  const activePaused = isCurrent && !isPlaying;
  const positionText = record.finished
    ? `已听完整本${record.duration > 0 ? ` · ${formatTime(record.duration)}` : ""}`
    : `听到 ${formatTime(record.position)}${record.duration > 0 ? ` / ${formatTime(record.duration)}` : ""}`;
  const stateClass = activePlaying ? "is-current is-playing" : activePaused ? "is-current is-paused" : "";
  const ariaState = activePlaying ? "，正在播放" : activePaused ? "，已暂停，点击继续播放" : "";
  return (
    <li className={`history-item ${stateClass} ${bookExists ? "" : "is-missing"}`}>
      <button
        type="button"
        className="history-item__main"
        onClick={() => onPlayRecord(record)}
        aria-label={`播放《${record.bookTitle}》第 ${record.trackIndex} 集 ${record.trackTitle}${ariaState}${bookExists ? "" : "（不在当前书库）"}`}
      >
        <span className="history-item__cover">
          <BookCover seed={record.bookId} title={record.bookTitle} size="xs" />
        </span>
        <span className="history-item__body">
          <span className="history-item__head">
            <span className="history-item__book">{record.bookTitle}</span>
            {activePlaying && <span className="history-item__tag history-item__tag--playing">正在播放</span>}
            {activePaused && <span className="history-item__tag history-item__tag--paused">已暂停</span>}
            {!bookExists && <span className="history-item__tag history-item__tag--missing">不在书库</span>}
            {record.finished && <span className="history-item__tag history-item__tag--done">已听完</span>}
          </span>
          <span className="history-item__track">
            第 {record.trackIndex} 集 · {record.trackTitle}
          </span>
          <span className="history-item__bar" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </span>
          <span className="history-item__foot">
            <span>{positionText}</span>
            <span>{stampLabel(record.updatedAt, todayStart)}</span>
          </span>
        </span>
        <span className="history-item__play" aria-hidden="true">
          {activePlaying ? (
            <span className="eq">
              <i />
              <i />
              <i />
            </span>
          ) : activePaused ? (
            <IconPause size={15} />
          ) : (
            <IconPlay size={15} />
          )}
        </span>
      </button>
    </li>
  );
});

/**
 * 播放历史页：展示当前账号每本书最近一次的播放位置（第几集第几秒）。
 * - 每本书只保留一条最新记录，按最近收听时间倒序排列；不在当前书库的记录排到最后并弱化显示；
 * - 点击任意一条记录，立即从该书记录的集数与位置继续播放（已听完则从头重播）。
 */
export const HistoryView = memo(function HistoryView({
  records,
  library,
  currentBookId,
  isPlaying,
  onPlayRecord,
  onGoLibrary,
}: HistoryViewProps) {
  const booksById = useMemo(() => {
    const map = new Map<string, Book>();
    for (const book of library.books) map.set(book.id, book);
    return map;
  }, [library]);

  // 记录列表跨零点或页面长时间留在后台时重新计算“今天 / 昨天”，避免日期标签停滞。
  const [todayStart, setTodayStart] = useState(() => startOfDay(Date.now()));
  useEffect(() => {
    const sync = () => setTodayStart(startOfDay(Date.now()));
    sync();
    const timer = window.setInterval(sync, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [records]);

  const sortedRecords = useMemo(() => {
    const list = [...records].sort((a, b) => b.updatedAt - a.updatedAt);
    return [...list.filter((item) => booksById.has(item.bookId)), ...list.filter((item) => !booksById.has(item.bookId))];
  }, [records, booksById]);

  if (sortedRecords.length === 0) {
    return (
      <div className="history">
        <section className="empty-card history-empty">
          <div className="empty-card__art" aria-hidden="true">
            <span className="empty-card__ring" />
            <span className="history-empty__icon">
              <IconHistory size={46} />
            </span>
          </div>
          <div className="empty-card__body">
            <span className="eyebrow">播放历史</span>
            <h2>还没有播放记录</h2>
            <p>
              开始播放任意一本书后，这里会记录这本书当前听到的集数与秒数（每本书只保留最新一条）；点击即可从上次的位置继续播放。
            </p>
            <div className="empty-card__actions">
              <button type="button" className="btn btn--primary" onClick={onGoLibrary}>
                <IconBook size={16} /> 去书架选一本
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="history">
      <p className="history__note">
        共 {sortedRecords.length} 本书 · 每本书只保留最近一次播放位置，点击即可从上次听到的集数与秒数继续播放
      </p>
      <ul className="history-list">
        {sortedRecords.map((record) => (
          <HistoryRow
            key={record.bookId}
            record={record}
            todayStart={todayStart}
            bookExists={booksById.has(record.bookId)}
            isCurrent={currentBookId === record.bookId}
            isPlaying={isPlaying}
            onPlayRecord={onPlayRecord}
          />
        ))}
      </ul>
    </div>
  );
});
