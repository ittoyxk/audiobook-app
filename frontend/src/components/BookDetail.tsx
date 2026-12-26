import { memo } from "react";
import type { Book, BookProgress, Track } from "../types";
import { usePlaybackTime, type PlaybackTimeStore } from "../useAudioPlayer";
import { formatRelativeTime, formatSize, formatTime } from "../format";
import { BookCover } from "./BookCover";
import { IconCheck, IconFolder, IconPause, IconPlay } from "../icons";

interface BookDetailProps {
  book: Book;
  folderLabel: string;
  progress: BookProgress | null;
  activeTrackId: string | null;
  isPlaying: boolean;
  /** 实时进度 store：只有当前曲目的时间徽标订阅，详情页其余部分不随进度重渲染。 */
  timeStore: PlaybackTimeStore;
  onPlayTrack: (track: Track) => void;
  onPlayBook: () => void;
}

/** 当前播放曲目的实时时间徽标（单独订阅时间 store）。 */
function TrackTimeBadge({ timeStore }: { timeStore: PlaybackTimeStore }) {
  const { currentTime, duration } = usePlaybackTime(timeStore);
  if (duration <= 0) return null;
  return (
    <span className="track__badge">
      {formatTime(currentTime)} / {formatTime(duration)}
    </span>
  );
}

export const BookDetail = memo(function BookDetail({
  book,
  folderLabel,
  progress,
  activeTrackId,
  isPlaying,
  timeStore,
  onPlayTrack,
  onPlayBook,
}: BookDetailProps) {
  const totalSize = book.totalSize;
  const saved = progress && !progress.finished ? progress : null;
  const pct = progress ? (progress.finished ? 100 : progress.duration > 0 ? Math.min(100, (progress.position / progress.duration) * 100) : 0) : 0;
  const savedIndex = progress ? book.tracks.findIndex((track) => track.id === progress.trackId) : -1;
  const primaryLabel = !progress ? "开始播放" : progress.finished ? "重新播放" : "继续收听";

  return (
    <div className="detail">
      <section className="detail__hero">
        <div className="detail__cover">
          <BookCover seed={book.id} title={book.title} size="lg" />
        </div>
        <div className="detail__info">
          {book.group && <span className="eyebrow">{book.group}</span>}
          <h2>{book.title}</h2>
          <p className="detail__meta">
            共 {book.tracks.length} 集 · {formatSize(totalSize)}
          </p>
          <span className="detail__folder" title={folderLabel}>
            <IconFolder size={14} />
            <span>{folderLabel}</span>
          </span>

          {progress && (
            <div className="detail__progress" aria-label="收听进度">
              <div className="detail__progress-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
              <p>
                {progress.finished
                  ? "已听完这本书，可以随时重温"
                  : `上次听到第 ${progress.trackIndex} 集 ${formatTime(progress.position)}${progress.updatedAt ? ` · ${formatRelativeTime(progress.updatedAt)}` : ""}`}
              </p>
            </div>
          )}

          <div className="detail__actions">
            <button type="button" className="btn btn--primary btn--pill" onClick={onPlayBook}>
              <IconPlay size={16} /> {primaryLabel}
            </button>
            {saved && savedIndex >= 0 && (
              <span className="detail__resume-hint">将从第 {saved.trackIndex} 集 {formatTime(saved.position)} 处继续</span>
            )}
          </div>
        </div>
      </section>

      <section className="tracklist" aria-label="选集列表">
        <header className="tracklist__head">
          <h3>选集</h3>
          <span>{book.tracks.length} 集</span>
        </header>
        <ol className="tracklist__items">
          {book.tracks.map((track) => {
            const isActive = activeTrackId === track.id;
            const isSaved = progress?.trackId === track.id && !progress.finished;
            return (
              <li key={track.id}>
                <button
                  type="button"
                  className={`track ${isActive ? "is-active" : ""}`}
                  onClick={() => onPlayTrack(track)}
                  aria-current={isActive ? "true" : undefined}
                >
                  <span className="track__index">
                    {isActive ? (
                      isPlaying ? (
                        <span className="eq" aria-hidden="true"><i /><i /><i /></span>
                      ) : (
                        <IconPause size={15} />
                      )
                    ) : (
                      String(track.index).padStart(2, "0")
                    )}
                  </span>
                  <span className="track__title">{track.title}</span>
                  {isSaved && (
                    <span className="track__badge track__badge--saved">
                      听到 {formatTime(progress.position)}
                    </span>
                  )}
                  {isActive && <TrackTimeBadge timeStore={timeStore} />}
                  {progress?.finished && progress.trackId === track.id && (
                    <span className="track__badge track__badge--done">
                      <IconCheck size={13} /> 已听完
                    </span>
                  )}
                  <span className="track__ext">{track.ext.toUpperCase()}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
});
