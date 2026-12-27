import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Book, BookPlaybackSettings, BookSettingsFile, Settings } from "../types";
import { usePlaybackTime, type PlayerController } from "../useAudioPlayer";
import { formatTime } from "../format";
import { BookCover } from "./BookCover";
import { useFocusTrap } from "../useFocusTrap";
import {
  IconClose,
  IconForward,
  IconHeadphones,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
  IconRefresh,
  IconRewind,
  IconSkipHeadTail,
  IconTimer,
} from "../icons";

interface PlayerPanelProps {
  player: PlayerController;
  book: Book | null;
  settings: Settings;
  /** 全部书籍各自的片头 / 片尾设置；本面板只编辑并应用当前播放书籍的那一份。 */
  bookSettings: BookSettingsFile;
  variant: "dock" | "sheet";
  onClose?: () => void;
  onSaveSkipSettings: (bookId: string, values: BookPlaybackSettings) => Promise<void>;
  onOpenBook?: (bookId: string) => void;
}

/** 跳过片头 / 片尾秒数上限。 */
const SKIP_MAX_SEC = 600;
/** 定时停止播放的可选时长（分钟），默认 30 分钟。 */
const TIMER_OPTIONS = [15, 30, 60] as const;
const DEFAULT_TIMER_MIN = 30;

function clampSkipSec(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(SKIP_MAX_SEC, Math.max(0, Math.round(value)));
}

/** 解析数字输入框（空值按 0 处理，越界 / 非法值限幅到 0–600 的整数）。 */
function parseSkipInput(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  return clampSkipSec(Number(trimmed));
}

export function PlayerPanel({
  player,
  book,
  settings,
  bookSettings,
  variant,
  onClose,
  onSaveSkipSettings,
  onOpenBook,
}: PlayerPanelProps) {
  const { currentTime, duration } = usePlaybackTime(player.timeStore);
  const { track, isPlaying, isLoading, error, rate, hasNext, hasPrev, queue } = player;

  const currentBookId = queue?.bookId ?? null;
  const savedSkip = currentBookId ? bookSettings.books[currentBookId] : undefined;
  const savedHead = clampSkipSec(savedSkip?.skipHeadSec ?? 0);
  const savedTail = clampSkipSec(savedSkip?.skipTailSec ?? 0);
  const skipActive = savedHead > 0 || savedTail > 0;

  const [skipOpen, setSkipOpen] = useState(false);
  const [timerOpen, setTimerOpen] = useState(false);
  const [headInput, setHeadInput] = useState("0");
  const [tailInput, setTailInput] = useState("0");
  const [skipSaving, setSkipSaving] = useState(false);
  const [skipError, setSkipError] = useState<string | null>(null);
  const [timerMinutes, setTimerMinutes] = useState<number>(DEFAULT_TIMER_MIN);

  const skipEditorId = `book-skip-editor-${variant}`;
  const skipTitleId = `book-skip-title-${variant}`;
  const timerEditorId = `player-timer-editor-${variant}`;
  const timerTitleId = `player-timer-title-${variant}`;
  const timerRemainingSec = player.timerRemainingSec;
  const timerActive = timerRemainingSec !== null;

  const closeEditors = () => {
    setSkipOpen(false);
    setTimerOpen(false);
    setSkipError(null);
  };

  // 跳过头尾 / 定时浮层：打开时聚焦首个输入 / 选项，Tab 在浮层内循环，Esc 收起并把焦点还给触发按钮。
  const popoverRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(skipOpen || timerOpen, popoverRef, {
    onEscape: closeEditors,
    initialFocus: skipOpen ? ".skip-input__field" : ".timer-option.is-selected",
    triggerKey: skipOpen ? "skip" : timerOpen ? "timer" : "",
  });

  // 浮层通过 Portal 挂到 body，打开期间把应用主体设为 inert，避免读屏 / Tab 走到被遮挡的控件。
  useEffect(() => {
    if (!skipOpen && !timerOpen) return;
    const app = document.querySelector<HTMLElement>(".app");
    if (!app) return;
    app.setAttribute("inert", "");
    return () => app.removeAttribute("inert");
  }, [skipOpen, timerOpen]);

  // 切换书籍后收起设置浮层，避免把上一本书的输入误保存到新书；已开始的定时器继续计时。
  useEffect(() => {
    setSkipOpen(false);
    setTimerOpen(false);
    setSkipError(null);
    setSkipSaving(false);
    setHeadInput("0");
    setTailInput("0");
  }, [currentBookId]);

  // 宽屏常驻面板在 ≤1180px 会被样式隐藏（改由全屏播放页承担）：跨过断点收起已打开的浮层，
  // 否则 Portal 挂到 body 的浮层会脱离面板、孤立地悬浮在窄屏布局上并锁住整个应用。
  useEffect(() => {
    if (variant !== "dock") return;
    const mq = window.matchMedia("(max-width: 1180px)");
    const sync = () => {
      if (!mq.matches) return;
      setSkipOpen(false);
      setTimerOpen(false);
      setSkipError(null);
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, [variant]);

  const handleToggleSkipEditor = () => {
    if (skipOpen) {
      setSkipOpen(false);
      setSkipError(null);
      return;
    }
    setHeadInput(String(savedHead));
    setTailInput(String(savedTail));
    setSkipError(null);
    setTimerOpen(false);
    setSkipOpen(true);
  };

  const handleToggleTimerEditor = () => {
    if (timerOpen) {
      setTimerOpen(false);
      return;
    }
    if (!timerActive) setTimerMinutes(DEFAULT_TIMER_MIN);
    setSkipOpen(false);
    setSkipError(null);
    setTimerOpen(true);
  };

  const saveSkip = async (bookId: string, head: number, tail: number) => {
    setSkipSaving(true);
    setSkipError(null);
    try {
      await onSaveSkipSettings(bookId, { skipHeadSec: head, skipTailSec: tail });
      setSkipOpen(false);
    } catch (err) {
      setSkipError(err instanceof Error ? err.message : "保存失败，请重试");
    } finally {
      setSkipSaving(false);
    }
  };

  const handleSaveSkip = () => {
    if (!currentBookId || skipSaving) return;
    const head = parseSkipInput(headInput);
    const tail = parseSkipInput(tailInput);
    setHeadInput(String(head));
    setTailInput(String(tail));
    void saveSkip(currentBookId, head, tail);
  };

  const handleResetSkip = () => {
    if (!currentBookId || skipSaving) return;
    setHeadInput("0");
    setTailInput("0");
    void saveSkip(currentBookId, 0, 0);
  };

  const handleStartTimer = () => {
    player.startTimer(timerMinutes);
    setTimerOpen(false);
  };

  const handleCancelTimer = () => {
    player.cancelTimer();
    setTimerMinutes(DEFAULT_TIMER_MIN);
    setTimerOpen(false);
  };

  if (!track || !queue) {
    return (
      <section className={`player player--empty player--${variant}`} aria-label="播放器">
        <div className="player-empty">
          <div className="player-empty__icon">
            <IconHeadphones size={34} />
          </div>
          <h2>选一本书，开始听</h2>
          <p>点击书封右下角的播放键，或打开书籍详情选择某一集开始播放。</p>
          <div className="player-empty__tips">
            <span className="tip-chip tip-chip--static">
              <IconSkipHeadTail size={16} />
              每本书可在播放界面单独设置跳过头尾
            </span>
            <span className="tip-chip tip-chip--static">每 {settings.seekStepSec} 秒快进 / 快退</span>
          </div>
        </div>
      </section>
    );
  }

  const totalTracks = queue.tracks.length;
  const max = duration > 0 ? duration : 0;
  const pct = max > 0 ? Math.min(100, Math.max(0, (currentTime / max) * 100)) : 0;
  const sliderStyle = { "--pct": `${pct}%` } as CSSProperties;

  // 设置弹窗通过 Portal 挂到 body，固定在最上层并底部对齐；不随播放器容器裁剪 / 滚动。
  const popoverLayer =
    skipOpen || timerOpen
      ? createPortal(
          <div className="player-popover-layer" ref={popoverRef}>
            <div
              className="player-popover-backdrop"
              onClick={closeEditors}
              aria-hidden="true"
            />
            {skipOpen && (
              <div
                className="player-popover skip-editor"
                id={skipEditorId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={skipTitleId}
              >
                <span className="player-popover__grabber" aria-hidden="true" />
                <div className="player-popover__head">
                  <span className="skip-editor__title" id={skipTitleId}>
                    <IconSkipHeadTail size={15} /> 跳过头尾
                  </span>
                  <span className="skip-editor__scope" title={queue.bookTitle}>
                    仅对《{queue.bookTitle}》生效
                  </span>
                </div>

                <div className="skip-inputs">
                  <label className="skip-input">
                    <span className="skip-input__label">跳过片头</span>
                    <span className="skip-input__control">
                      <input
                        className="skip-input__field"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={SKIP_MAX_SEC}
                        step={1}
                        value={headInput}
                        onChange={(event) => setHeadInput(event.target.value)}
                        onBlur={() => setHeadInput(String(parseSkipInput(headInput)))}
                        disabled={skipSaving}
                        aria-label="跳过片头秒数"
                      />
                      <span className="skip-input__unit">秒</span>
                    </span>
                  </label>

                  <label className="skip-input">
                    <span className="skip-input__label">跳过片尾</span>
                    <span className="skip-input__control">
                      <input
                        className="skip-input__field"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={SKIP_MAX_SEC}
                        step={1}
                        value={tailInput}
                        onChange={(event) => setTailInput(event.target.value)}
                        onBlur={() => setTailInput(String(parseSkipInput(tailInput)))}
                        disabled={skipSaving}
                        aria-label="跳过片尾秒数"
                      />
                      <span className="skip-input__unit">秒</span>
                    </span>
                  </label>
                </div>

                {skipError && (
                  <p className="skip-editor__error" role="alert">
                    {skipError}
                  </p>
                )}

                <div className="skip-editor__actions">
                  <button type="button" className="btn btn--ghost btn--xs" onClick={handleResetSkip} disabled={skipSaving}>
                    重置为 0
                  </button>
                  <button type="button" className="btn btn--primary btn--xs" onClick={handleSaveSkip} disabled={skipSaving}>
                    {skipSaving ? "保存中…" : "保存设置"}
                  </button>
                </div>
                <p className="skip-editor__foot">
                  输入 0–600 秒，0 表示不跳过；每本书独立保存。片头在起播 / 切集生效，片尾到点自动切下一集。
                </p>
              </div>
            )}

            {timerOpen && (
              <div
                className="player-popover timer-editor"
                id={timerEditorId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={timerTitleId}
              >
                <span className="player-popover__grabber" aria-hidden="true" />
                <div className="player-popover__head">
                  <span className="timer-editor__title" id={timerTitleId}>
                    <IconTimer size={15} /> 定时停止播放
                  </span>
                  <span className="timer-editor__status">
                    {timerActive ? `剩余 ${formatTime(timerRemainingSec ?? 0)}` : "默认 30 分钟"}
                  </span>
                </div>

                <div className="timer-options" role="radiogroup" aria-label="定时时长（分钟）">
                  {TIMER_OPTIONS.map((minutes) => (
                    <button
                      key={minutes}
                      type="button"
                      role="radio"
                      aria-checked={timerMinutes === minutes}
                      className={`timer-option ${timerMinutes === minutes ? "is-selected" : ""}`}
                      onClick={() => setTimerMinutes(minutes)}
                    >
                      <span className="timer-option__num">{minutes}</span>
                      <span className="timer-option__unit">分钟</span>
                    </button>
                  ))}
                </div>

                <div className="timer-editor__actions">
                  {timerActive && (
                    <button type="button" className="btn btn--ghost btn--xs" onClick={handleCancelTimer}>
                      取消定时
                    </button>
                  )}
                  <button type="button" className="btn btn--primary btn--xs" onClick={handleStartTimer}>
                    {timerActive ? "重新开始定时" : "开始定时"}
                  </button>
                </div>
                <p className="timer-editor__foot">
                  倒计时在后台与重新打开后继续按真实时间计算，到点自动暂停播放；切换书籍或切集不会重置已开始的定时。
                </p>
              </div>
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <section className={`player player--${variant}`} aria-label="播放器">
      {variant === "sheet" && <span className="sheet-grabber" aria-hidden="true" />}
      {variant === "sheet" && (
        <header className="player__sheet-head">
          <button type="button" className="icon-btn" onClick={onClose} aria-label="收起播放器">
            <IconClose size={22} />
          </button>
          <span>正在播放</span>
          <span className="player__sheet-count">
            {player.trackIndex + 1} / {totalTracks}
          </span>
        </header>
      )}

      <div className="player__cover-wrap">
        <BookCover seed={queue.bookId} title={queue.bookTitle} size={variant === "sheet" ? "xl" : "player"} className={isPlaying ? "is-playing" : ""} />
      </div>

      <div className="player__meta">
        <div className="player__titles">
          <button type="button" className="player__book" onClick={() => book && onOpenBook?.(book.id)} disabled={!book || !onOpenBook} title={book ? "查看书籍详情" : undefined}>
            {queue.bookTitle}
          </button>
          <div className="player__track" title={track.title}>
            {track.title}
          </div>
        </div>
        <span className="player__badge">
          第 {player.trackIndex + 1} / {totalTracks} 集
        </span>
      </div>

      {error && (
        <div className="player__error" role="alert">
          <span>{error}</span>
          <button type="button" className="link-btn" onClick={player.retry}>
            <IconRefresh size={14} /> 重试
          </button>
        </div>
      )}

      {/* 进度条上方从左到右依次排列：倍速 / 跳过头尾 / 定时；设置弹窗以独立最上层底部对齐浮层显示 */}
      <div className="player__options">
        <div className="player__extra" role="group" aria-label="播放选项">
          <button type="button" className="pill-btn" onClick={player.cycleRate} aria-label={`播放速度 ${rate} 倍，点击切换`}>
            {rate}x
          </button>
          <button
            type="button"
            className={`pill-btn pill-btn--skip ${skipActive ? "is-on" : ""}`}
            onClick={handleToggleSkipEditor}
            aria-expanded={skipOpen}
            aria-controls={skipEditorId}
            aria-haspopup="dialog"
            aria-label={skipActive ? `跳过头尾：本书片头 ${savedHead} 秒，片尾 ${savedTail} 秒，点击修改` : "跳过头尾：点击设置本书片头片尾"}
          >
            <IconSkipHeadTail size={15} />
            跳过头尾
          </button>
          <button
            type="button"
            className={`pill-btn pill-btn--timer ${timerActive ? "is-on" : ""}`}
            onClick={handleToggleTimerEditor}
            aria-expanded={timerOpen}
            aria-controls={timerEditorId}
            aria-haspopup="dialog"
            aria-label={timerActive ? `定时停止播放，剩余 ${formatTime(timerRemainingSec ?? 0)}，点击修改` : "定时停止播放"}
          >
            <IconTimer size={15} />
            {timerActive ? `定时 ${formatTime(timerRemainingSec ?? 0)}` : "定时"}
          </button>
        </div>
      </div>

      <div className="player__timeline">
        <input
          className="slider"
          type="range"
          min={0}
          max={max || 0}
          step={0.1}
          value={Math.min(currentTime, max || 0)}
          style={sliderStyle}
          disabled={max <= 0}
          aria-label="播放进度"
          aria-valuetext={`${formatTime(currentTime)} / ${formatTime(max)}`}
          onChange={(event) => player.seekTo(Number(event.target.value))}
        />
        <div className="player__times">
          <span>{formatTime(currentTime)}</span>
          <span>{max > 0 ? `-${formatTime(Math.max(0, max - currentTime))}` : "--:--"}</span>
        </div>
      </div>

      <div className="player__controls">
        <button type="button" className="ctrl ctrl--small" onClick={player.prev} disabled={!hasPrev} aria-label="上一集 / 重播本集">
          <IconPrev size={22} />
        </button>
        <button type="button" className="ctrl ctrl--skip" onClick={() => player.skipBy(-settings.seekStepSec)} aria-label={`快退 ${settings.seekStepSec} 秒`}>
          <IconRewind size={24} />
          <span>{settings.seekStepSec}s</span>
        </button>
        <button
          type="button"
          className="ctrl ctrl--main"
          onClick={player.toggle}
          aria-label={isPlaying ? "暂停" : "播放"}
          aria-busy={isLoading}
        >
          {isLoading && !isPlaying ? <span className="ctrl__spinner" /> : isPlaying ? <IconPause size={28} /> : <IconPlay size={28} />}
        </button>
        <button type="button" className="ctrl ctrl--skip" onClick={() => player.skipBy(settings.seekStepSec)} aria-label={`快进 ${settings.seekStepSec} 秒`}>
          <IconForward size={24} />
          <span>{settings.seekStepSec}s</span>
        </button>
        <button type="button" className="ctrl ctrl--small" onClick={player.next} disabled={!hasNext} aria-label="下一集">
          <IconNext size={22} />
        </button>
      </div>

      {popoverLayer}
    </section>
  );
}
