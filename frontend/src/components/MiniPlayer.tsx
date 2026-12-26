import { usePlaybackTime, type PlaybackTimeStore } from "../useAudioPlayer";
import type { Queue } from "../types";
import { formatTime } from "../format";
import { BookCover } from "./BookCover";
import { IconNext, IconPause, IconPlay } from "../icons";

interface MiniPlayerProps {
  queue: Queue;
  trackTitle: string;
  isPlaying: boolean;
  hasNext: boolean;
  timeStore: PlaybackTimeStore;
  onOpen: () => void;
  onToggle: () => void;
  onNext: () => void;
}

/** 迷你播放器（≤1180px 显示）：单独订阅时间 store，只有它随进度刷新。 */
export function MiniPlayer({ queue, trackTitle, isPlaying, hasNext, timeStore, onOpen, onToggle, onNext }: MiniPlayerProps) {
  const { currentTime, duration } = usePlaybackTime(timeStore);
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  return (
    <div className="mini-player" role="region" aria-label="迷你播放器">
      <span className="mini-player__progress" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </span>
      <button type="button" className="mini-player__open" onClick={onOpen} aria-label="展开播放器">
        <BookCover seed={queue.bookId} title={queue.bookTitle} size="xs" />
        <span className="mini-player__text">
          <span className="mini-player__title">{trackTitle}</span>
          <span className="mini-player__sub">
            {queue.bookTitle} · {formatTime(currentTime)} / {formatTime(duration)}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="mini-player__btn mini-player__btn--play"
        onClick={onToggle}
        aria-label={isPlaying ? "暂停" : "播放"}
      >
        {isPlaying ? <IconPause size={21} /> : <IconPlay size={21} />}
      </button>
      <button type="button" className="mini-player__btn" onClick={onNext} disabled={!hasNext} aria-label="下一集">
        <IconNext size={20} />
      </button>
    </div>
  );
}
