import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { streamUrl } from "./api";
import { clearAllPlaybackSnapshots, clearPlaybackSnapshot, writePlaybackSnapshot, type PlaybackRestoreState } from "./playbackSession";
import { clamp, coverPalette, initialOf } from "./format";
import type { Book, BookPlaybackSettings, BookProgress, BookSettingsFile, ProgressFile, Queue, Settings, Track } from "./types";

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
/** 播放进度定期保存间隔：进度与播放历史共用同一个保存点，避免两套定时写入。 */
const SAVE_INTERVAL_MS = 8000;
/** 同步系统媒体控制（锁屏 / 通知栏进度条）的最小间隔。 */
const MEDIA_POSITION_SYNC_MS = 1000;
/**
 * 系统媒体控制（锁屏 / 通知栏 / 耳机线控）注册的动作。
 * 不注册 seekbackward / seekforward：iOS 锁屏在存在快进快退处理器时会显示「快退 / 快进几秒」按钮，
 * 去掉后改为显示上一集 / 下一集（previoustrack / nexttrack）；拖动进度仍由 seekto 支持。
 */
const MEDIA_ACTION_HANDLERS: MediaSessionAction[] = [
  "play",
  "pause",
  "previoustrack",
  "nexttrack",
  "seekto",
  "stop",
];

/** 当前播放时间 / 时长快照：通过外部 store 通知，只有播放器与迷你播放器订阅。 */
export interface PlaybackTime {
  currentTime: number;
  duration: number;
}

export interface PlaybackTimeStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PlaybackTime;
}

interface MutableTimeStore extends PlaybackTimeStore {
  setTime: (currentTime: number) => void;
  setDuration: (duration: number) => void;
  reset: () => void;
}

function createTimeStore(): MutableTimeStore {
  let snapshot: PlaybackTime = { currentTime: 0, duration: 0 };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    setTime(currentTime) {
      if (snapshot.currentTime === currentTime) return;
      snapshot = { ...snapshot, currentTime };
      emit();
    },
    setDuration(duration) {
      if (snapshot.duration === duration) return;
      snapshot = { ...snapshot, duration };
      emit();
    },
    reset() {
      if (snapshot.currentTime === 0 && snapshot.duration === 0) return;
      snapshot = { currentTime: 0, duration: 0 };
      emit();
    },
  };
}

/** 订阅播放时间：用于播放器、迷你播放器与当前曲目进度徽标。 */
export function usePlaybackTime(store: PlaybackTimeStore): PlaybackTime {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler: (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => void;
  setPositionState: (state?: MediaPositionState) => void;
}

function getMediaSession(): MediaSessionLike | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return null;
  return ((navigator as Navigator & { mediaSession?: MediaSessionLike }).mediaSession ?? null);
}

/** 依据书封配色在离屏 Canvas 上生成 512px 封面图（同一本书缓存复用），供锁屏 / 通知栏媒体控制显示。 */
const artworkCache = new Map<string, string>();
function artworkDataUrl(seed: string, title: string): string | null {
  if (typeof document === "undefined") return null;
  const cacheKey = `${seed}|${title}`;
  const cached = artworkCache.get(cacheKey);
  if (cached) return cached;
  try {
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const palette = coverPalette(seed);
    const gradient = ctx.createLinearGradient(0, 0, size, size);
    gradient.addColorStop(0, palette.from);
    gradient.addColorStop(1, palette.to);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.round(size * 0.42)}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText(initialOf(title), size / 2, size * 0.5);
    ctx.globalAlpha = 0.72;
    ctx.font = `600 ${Math.round(size * 0.08)}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText("有声书", size / 2, size * 0.85);
    const url = canvas.toDataURL("image/png");
    if (artworkCache.size > 24) artworkCache.clear();
    artworkCache.set(cacheKey, url);
    return url;
  } catch {
    return null;
  }
}

interface Options {
  settings: Settings;
  /** 每本书独立的跳过片头 / 片尾设置（按 queue.bookId 读取）。 */
  bookSettings: BookSettingsFile;
  progress: ProgressFile | null;
  onProgress: (bookId: string, record: BookProgress) => void;
  /** 当前登录账号标识（`${mode}:${uid}`）；为 null 时不持久化播放会话快照。 */
  sessionOwner: string | null;
}

/** 读取指定书籍的跳过片头 / 片尾设置；未设置过的书默认 0 秒（不跳过）。 */
function skipOfBook(file: BookSettingsFile | null | undefined, bookId: string | null | undefined): BookPlaybackSettings {
  if (!file || !bookId) return { skipHeadSec: 0, skipTailSec: 0 };
  const record = file.books[bookId];
  if (!record) return { skipHeadSec: 0, skipTailSec: 0 };
  const head = Number.isFinite(record.skipHeadSec) && record.skipHeadSec > 0 ? Math.min(600, record.skipHeadSec) : 0;
  const tail = Number.isFinite(record.skipTailSec) && record.skipTailSec > 0 ? Math.min(600, record.skipTailSec) : 0;
  return { skipHeadSec: head, skipTailSec: tail };
}

export interface PlayBookOptions {
  /** 从指定曲目起播（否则按保存的续听进度或第一集）。 */
  trackId?: string;
  /** 起播位置（秒），需配合 explicitStart 使用。 */
  startAt?: number | null;
  /** 忽略已保存的续听进度，严格按 trackId / startAt 起播（点击播放历史记录时使用）。 */
  explicitStart?: boolean;
}

/** 一次起播的结果信息（供 App 写入播放历史）。 */
export interface PlayStartInfo {
  bookId: string;
  bookTitle: string;
  trackId: string;
  trackTitle: string;
  /** 在所属书籍中的集数，从 1 开始。 */
  trackIndex: number;
  position: number;
  duration: number;
}

export interface PlayerController {
  queue: Queue | null;
  track: Track | null;
  trackIndex: number;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  /** 实时进度外部 store：仅播放器 / 迷你播放器等组件订阅，避免整页随 timeupdate 重渲染。 */
  timeStore: PlaybackTimeStore;
  rate: number;
  error: string | null;
  hasNext: boolean;
  hasPrev: boolean;
  playBook: (book: Book, options?: PlayBookOptions) => PlayStartInfo | null;
  toggle: () => void;
  seekTo: (seconds: number) => void;
  skipBy: (delta: number) => void;
  next: () => void;
  prev: () => void;
  cycleRate: () => void;
  retry: () => void;
  /** 定时停止播放：剩余秒数（未启用为 null）。 */
  timerRemainingSec: number | null;
  /** 设置定时停止播放：minutes 分钟后自动暂停当前播放。 */
  startTimer: (minutes: number) => void;
  cancelTimer: () => void;
  /** 从关闭前保存的播放会话快照恢复队列、曲目位置、倍速与定时。 */
  restoreFromSnapshot: (book: Book, snapshot: PlaybackRestoreState) => void;
  /** 停止并释放当前音频源与播放队列（退出登录、会话失效时调用），不保留任何音频缓冲。 */
  release: () => void;
}

interface PendingStart {
  autoplay: boolean;
  startAt: number | null;
}

/**
 * 立即停止并卸载音频源。
 * 调用后浏览器会释放该音频的内存缓冲与网络连接；听书阁不会把音乐数据写入任何持久缓存。
 */
function detachAudioSource(audio: HTMLAudioElement): void {
  try {
    audio.pause();
  } catch {
    // 忽略
  }
  try {
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // 忽略
  }
}

function describeMediaError(audio: HTMLAudioElement): string {
  const code = audio.error?.code;
  if (code === 2) return "音频加载中断，请检查网络或存储连接后重试";
  if (code === 3) return "音频解码失败，当前浏览器可能不支持该格式";
  if (code === 4) return "无法播放该音频，文件可能已被移动，或当前账号已失去访问权限";
  return "音频播放失败，请重试";
}

export function useAudioPlayer({ settings, bookSettings, progress, onProgress, sessionOwner }: Options): PlayerController {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const queueRef = useRef<Queue | null>(null);
  const indexRef = useRef(0);
  const bookSettingsRef = useRef(bookSettings);
  const progressRef = useRef(progress);
  const onProgressRef = useRef(onProgress);
  const rateRef = useRef(settings.rate);
  const pendingRef = useRef<PendingStart>({ autoplay: true, startAt: null });
  const switchingRef = useRef(false);
  const tailGuardRef = useRef(false);
  const loadedTrackIdRef = useRef<string | null>(null);
  const lastTickSaveRef = useRef(0);
  const sessionOwnerRef = useRef<string | null>(sessionOwner);
  const isPlayingRef = useRef(false);
  const timerEndsAtRef = useRef<number | null>(null);
  const lastSnapshotSaveRef = useRef(0);
  const sessionFinishedRef = useRef(false);
  /** 暂停期间拖动过进度：页面隐藏 / 关闭时仍需补存一次（播放中的位置则在页面隐藏时直接保存）。 */
  const pausedSeekDirtyRef = useRef(false);
  const timeStoreRef = useRef<MutableTimeStore | null>(null);
  if (!timeStoreRef.current) timeStoreRef.current = createTimeStore();
  const timeStore = timeStoreRef.current;
  const lastPositionSyncRef = useRef(0);
  // Media Session 动作回调总是指向最新的播放控制函数（定义在下方）。
  const toggleRef = useRef<() => void>(() => undefined);
  const prevRef = useRef<() => void>(() => undefined);
  const nextRef = useRef<() => void>(() => undefined);
  const seekToRef = useRef<(seconds: number) => void>(() => undefined);
  // 部分 WebView 需要等实际播放后才接受 setActionHandler，播放开始时再次安装动作处理器。
  const installMediaHandlersRef = useRef<(() => void) | null>(null);

  const [queue, setQueue] = useState<Queue | null>(null);
  const [trackIndex, setTrackIndex] = useState(0);
  const [isPlaying, setPlaying] = useState(false);
  const [isLoading, setLoading] = useState(false);
  const [rate, setRateState] = useState(settings.rate);
  const [error, setError] = useState<string | null>(null);
  const [timerEndsAt, setTimerEndsAt] = useState<number | null>(null);
  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(null);

  bookSettingsRef.current = bookSettings;
  progressRef.current = progress;
  onProgressRef.current = onProgress;
  rateRef.current = rate;
  sessionOwnerRef.current = sessionOwner;

  /** 把当前播放位置同步到系统媒体控制（锁屏 / 通知栏 / 媒体键）。 */
  const syncMediaPosition = useCallback(
    (force: boolean) => {
      const session = getMediaSession();
      if (!session) return;
      const now = Date.now();
      if (!force && now - lastPositionSyncRef.current < MEDIA_POSITION_SYNC_MS) return;
      lastPositionSyncRef.current = now;
      const snapshot = timeStore.getSnapshot();
      try {
        if (Number.isFinite(snapshot.duration) && snapshot.duration > 0) {
          const position = clamp(snapshot.currentTime, 0, snapshot.duration);
          session.setPositionState({ duration: snapshot.duration, playbackRate: rateRef.current || 1, position });
        } else {
          session.setPositionState();
        }
      } catch {
        // 部分浏览器对不合法的进度状态会抛错，忽略即可。
      }
    },
    [timeStore],
  );

  /**
   * 把当前曲目写入系统媒体控制（锁屏 / 通知栏 / 媒体键 / 耳机线控）：
   * - Media Session 元数据（集名 / 书名 / 封面）与动作处理器；
   * - 音频元素 title（macOS Now Playing、部分 WebView 读取）；
   * - 进度状态；页面标题由 App 同步为「集名 · 书名」作为不支持 Media Session 元数据时的兜底。
   */
  const applyMediaSession = useCallback(() => {
    const q = queueRef.current;
    const idx = indexRef.current;
    const tr = q?.tracks[idx];
    const audio = audioRef.current;
    if (audio) {
      if (tr && q) audio.title = `${tr.title} · ${q.bookTitle}`;
      else audio.removeAttribute("title");
    }
    const session = getMediaSession();
    if (!session) return;
    installMediaHandlersRef.current?.();
    if (!q || !tr) {
      try {
        session.metadata = null;
        session.playbackState = "none";
        session.setPositionState();
      } catch {
        // 忽略清理失败
      }
      return;
    }
    if (typeof MediaMetadata !== "undefined") {
      const base = { title: tr.title, artist: q.bookTitle, album: "听书阁" };
      const art = artworkDataUrl(q.bookId, q.bookTitle);
      try {
        session.metadata = new MediaMetadata({
          ...base,
          artwork: art ? [{ src: art, sizes: "512x512", type: "image/png" }] : [],
        });
      } catch {
        try {
          // 个别内核对 dataURL 封面抛错时退回无封面元数据，至少保留集名 / 书名。
          session.metadata = new MediaMetadata(base);
        } catch {
          // 极少数 WebView 的 MediaMetadata 构造会失败：保留音频标题与页面标题兜底。
        }
      }
    }
    syncMediaPosition(true);
  }, [syncMediaPosition]);
  const applyMediaSessionRef = useRef(applyMediaSession);
  applyMediaSessionRef.current = applyMediaSession;

  /**
   * 重新向系统媒体控制写入当前曲目（元数据 / 动作处理器 / 播放状态 / 进度）。
   * iOS 在锁屏、切后台、回到前台、页面恢复时会重新读取「正在播放」信息；这些时机主动重写一次，
   * 避免锁屏媒体组件偶尔不显示。只要还有曲目，播放状态只写 playing / paused，
   * 绝不写 none（iOS 把 none 当作会话结束，会直接移除锁屏与通知栏的媒体组件）。
   */
  const resyncMediaSession = useCallback(() => {
    const q = queueRef.current;
    const tr = q?.tracks[indexRef.current];
    if (!q || !tr) return;
    applyMediaSessionRef.current();
    const session = getMediaSession();
    if (!session) return;
    try {
      session.playbackState = isPlayingRef.current ? "playing" : "paused";
    } catch {
      // 忽略
    }
  }, []);
  const resyncMediaSessionRef = useRef(resyncMediaSession);
  resyncMediaSessionRef.current = resyncMediaSession;

  /** 保存当前播放会话快照（含定时绝对截止时间），供应用最小化 / 关闭后恢复播放与倒计时。 */
  const writeSnapshot = useCallback(() => {
    const owner = sessionOwnerRef.current;
    if (!owner || sessionFinishedRef.current) return;
    const q = queueRef.current;
    const audio = audioRef.current;
    if (!q || !audio) return;
    const idx = indexRef.current;
    const tr = q.tracks[idx];
    if (!tr) return;
    const loaded = loadedTrackIdRef.current === tr.id;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const rawPos = loaded && Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
    writePlaybackSnapshot({
      owner,
      bookId: q.bookId,
      trackId: tr.id,
      trackIndex: idx,
      position: Math.round(Math.min(rawPos, dur > 0 ? dur : rawPos) * 10) / 10,
      duration: Math.round(dur * 10) / 10,
      rate: rateRef.current,
      playing: isPlayingRef.current,
      timerEndsAt: timerEndsAtRef.current,
    });
  }, []);
  const writeSnapshotRef = useRef(writeSnapshot);
  writeSnapshotRef.current = writeSnapshot;

  /** 定时到点：暂停播放并清除定时（可在后台 timeupdate / 回到前台 / 定时器触发时调用，幂等）。 */
  const expireTimer = useCallback(() => {
    if (timerEndsAtRef.current === null) return;
    timerEndsAtRef.current = null;
    setTimerEndsAt(null);
    setTimerRemainingSec(null);
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
  }, []);
  const expireTimerRef = useRef(expireTimer);
  expireTimerRef.current = expireTimer;

  const saveRecord = useCallback(
    (bookId: string, trackId: string, trackIndexValue: number, position: number, durationValue: number, finished: boolean) => {
      if (!Number.isFinite(position) || position < 0) return;
      const safeDuration = Number.isFinite(durationValue) && durationValue > 0 ? durationValue : 0;
      const record: BookProgress = {
        trackId,
        trackIndex: trackIndexValue,
        position: Math.round(Math.min(position, safeDuration > 0 ? safeDuration : position) * 10) / 10,
        duration: Math.round(safeDuration * 10) / 10,
        updatedAt: Date.now(),
        finished,
      };
      // 只更新本地进度；服务端写入由 App 的统一保存点（进度 + 历史，带失败重试）完成。
      onProgressRef.current(bookId, record);
    },
    [],
  );

  /** 保存当前正在播放曲目的实时进度。 */
  const persistLive = useCallback(
    (finished: boolean) => {
      const audio = audioRef.current;
      const q = queueRef.current;
      const track = q?.tracks[indexRef.current];
      if (!audio || !q || !track) return;
      if (loadedTrackIdRef.current !== track.id) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      saveRecord(q.bookId, track.id, indexRef.current + 1, audio.currentTime, dur, finished);
    },
    [saveRecord],
  );

  const goToTrack = useCallback(
    (index: number, options: { autoplay: boolean; startAt?: number | null }) => {
      const audio = audioRef.current;
      const q = queueRef.current;
      if (!audio || !q) return;
      const nextTrack = q.tracks[index];
      if (!nextTrack) return;

      // 切换前保存当前曲目的播放位置。
      const current = q.tracks[indexRef.current];
      if (current && loadedTrackIdRef.current === current.id && indexRef.current !== index) {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        saveRecord(q.bookId, current.id, indexRef.current + 1, audio.currentTime, dur, false);
      }

      indexRef.current = index;
      loadedTrackIdRef.current = nextTrack.id;
      switchingRef.current = true;
      tailGuardRef.current = false;
      pausedSeekDirtyRef.current = false;
      sessionFinishedRef.current = false;
      lastSnapshotSaveRef.current = Date.now();
      pendingRef.current = { autoplay: options.autoplay, startAt: options.startAt ?? null };
      setTrackIndex(index);
      timeStore.reset();
      lastPositionSyncRef.current = 0;
      setError(null);
      setLoading(true);

      audio.pause();
      audio.src = streamUrl(nextTrack.id);
      audio.load();
      audio.playbackRate = rateRef.current;
      if (options.autoplay) {
        // iOS Safari / WKWebView 只允许在用户手势调用栈内调用 play()：若等到 loadedmetadata 事件里再 play()，
        // 首次起播会被 NotAllowedError 静默拒绝（点了播放没有声音也没有提示）。在点击 / 切集的手势内同步发起
        // play()，浏览器会等待数据就绪后自动开始播放；loadedmetadata 里的再次 play() 作为自动连播与
        // 快照恢复（非手势场景）的兜底。
        const earlyPlay = audio.play();
        if (earlyPlay) {
          earlyPlay.catch(() => {
            // 非手势场景（如刷新后自动续播被拦截）被拒绝时保持暂停即可，loadedmetadata 会再次尝试并更新加载状态。
          });
        }
      }
      // 起播 / 切集时立即保存一次新曲目的起始位置（未听完）：进度与历史不必等到下一个 8 秒保存点，
      // “听完后从播放器重播”也能立刻把历史与续听进度从“已听完”恢复为未听完。
      // 同一集重播（如听完重播）沿用已知时长，避免历史页短暂显示为 00:00 / 未知时长。
      const previous = progressRef.current?.books[q.bookId];
      const knownDuration = previous && previous.trackId === nextTrack.id && previous.duration > 0 ? previous.duration : 0;
      saveRecord(q.bookId, nextTrack.id, index + 1, options.startAt ?? 0, knownDuration, false);
    },
    [saveRecord],
  );

  const goToTrackRef = useRef(goToTrack);
  goToTrackRef.current = goToTrack;

  const advance = useCallback(
    (auto: boolean) => {
      const q = queueRef.current;
      const audio = audioRef.current;
      if (!q || !audio) return;
      const nextIndex = indexRef.current + 1;
      if (nextIndex < q.tracks.length) {
        goToTrackRef.current(nextIndex, { autoplay: true, startAt: null });
        return;
      }
      // 已是最后一集：标记整本听完并停止。
      const track = q.tracks[indexRef.current];
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      if (track) {
        saveRecord(q.bookId, track.id, indexRef.current + 1, Math.max(auto ? dur : audio.currentTime, audio.currentTime), dur, true);
      }
      // 标记为切换中，避免随后触发的 pause 事件把“已听完”记录覆盖成未听完。
      switchingRef.current = true;
      loadedTrackIdRef.current = null;
      sessionFinishedRef.current = true;
      isPlayingRef.current = false;
      const owner = sessionOwnerRef.current;
      if (owner) clearPlaybackSnapshot(owner);
      // 整本听完后立即卸载音频源，释放该文件的缓冲数据；再次点击播放会重新从片头起播。
      detachAudioSource(audio);
      setPlaying(false);
      setLoading(false);
    },
    [saveRecord],
  );
  const advanceRef = useRef(advance);
  advanceRef.current = advance;

  const persistLiveRef = useRef(persistLive);
  persistLiveRef.current = persistLive;

  // 创建唯一的 Audio 实例并绑定事件；挂到 DOM 中（视觉隐藏），
  // 以便 iOS Safari / WKWebView 与各 WebView 能把播放接入系统“正在播放” / 锁屏控制。
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "metadata";
    audio.setAttribute("playsinline", "");
    audio.setAttribute("webkit-playsinline", "");
    audio.setAttribute("x5-playsinline", "true");
    // 留在视口内的 1px 视觉隐藏元素（不再放到 left:-9999px 离屏位置）：WebKit 对离屏媒体元素可能降级处理，
    // 导致 iOS 锁屏 / 控制中心偶发不显示“正在播放”组件。
    audio.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;";
    audioRef.current = audio;
    if (typeof document !== "undefined" && document.body) document.body.appendChild(audio);
    // 调试 / 自动化验证句柄（不参与业务逻辑）：仅开发模式或带 ?debugAudio=1 打开时暴露。
    const debugAudio =
      import.meta.env.DEV || (typeof location !== "undefined" && new URLSearchParams(location.search).has("debugAudio"));
    if (debugAudio) {
      (window as unknown as { __audiobookAudio?: HTMLAudioElement }).__audiobookAudio = audio;
    }

    const handleLoadedMetadata = () => {
      switchingRef.current = false;
      const dur = audio.duration;
      const durationValue = Number.isFinite(dur) && dur > 0 ? dur : 0;
      timeStore.setDuration(durationValue);

      const pending = pendingRef.current;
      // 片头 / 片尾按当前播放的这本书读取（每本书独立设置，互不影响）。
      const s = skipOfBook(bookSettingsRef.current, queueRef.current?.bookId);
      const head = s.skipHeadSec > 0 && durationValue > s.skipHeadSec + 10 ? s.skipHeadSec : 0;
      const tail = s.skipTailSec > 0 ? s.skipTailSec : 0;
      let target: number | null = null;

      if (durationValue > 0) {
        const maxStart = Math.max(head, durationValue - tail - 2);
        if (pending.startAt !== null && pending.startAt > 3 && pending.startAt < durationValue - 2) {
          target = clamp(pending.startAt, head, maxStart);
        } else if (head > 0) {
          target = head;
        }
        if (target !== null && Math.abs(target - audio.currentTime) > 0.4) {
          try {
            audio.currentTime = target;
            timeStore.setTime(target);
            syncMediaPosition(true);
          } catch {
            // 某些浏览器在元数据阶段不允许跳转，忽略后从 0 开始播放。
          }
        }
      }

      audio.playbackRate = rateRef.current;
      setError(null);
      // 播放开始前再确认一次元数据 / 动作处理器，兼容只在实际起播时读取的宿主 WebView。
      applyMediaSessionRef.current();

      if (pending.autoplay) {
        audio.play().catch((err: unknown) => {
          const name = err instanceof Error ? err.name : "";
          setLoading(false);
          if (name !== "AbortError") {
            isPlayingRef.current = false;
            setPlaying(false);
            if (name !== "NotAllowedError") setError("无法开始播放，请点击播放按钮重试");
          }
        });
      } else {
        setLoading(false);
      }
    };

    const handleTimeUpdate = () => {
      timeStore.setTime(audio.currentTime);
      if (Number.isFinite(audio.duration) && audio.duration > 0) timeStore.setDuration(audio.duration);
      syncMediaPosition(false);

      // 后台 / 锁屏时 JS 定时器可能被节流：音频仍在播放时由 timeupdate 按绝对截止时间检查定时，
      // 保证到点后立即暂停（不依赖 setInterval 的触发精度）。
      const endsAt = timerEndsAtRef.current;
      const timerExpired = endsAt !== null && Date.now() >= endsAt;
      if (timerExpired) expireTimerRef.current();

      const s = skipOfBook(bookSettingsRef.current, queueRef.current?.bookId);
      const dur = audio.duration;
      if (!timerExpired && s.skipTailSec > 0 && !tailGuardRef.current && Number.isFinite(dur) && dur > 0) {
        const usable = dur > Math.max(8, s.skipHeadSec + s.skipTailSec + 3);
        if (usable && audio.currentTime >= dur - s.skipTailSec) {
          tailGuardRef.current = true;
          advanceRef.current(true);
          return;
        }
      }

      const now = Date.now();
      if (!audio.paused && now - lastTickSaveRef.current > SAVE_INTERVAL_MS) {
        lastTickSaveRef.current = now;
        persistLiveRef.current(false);
      }
      if (!audio.paused && now - lastSnapshotSaveRef.current > 2000) {
        lastSnapshotSaveRef.current = now;
        writeSnapshotRef.current();
      }
    };

    const handlePlaying = () => {
      switchingRef.current = false;
      isPlayingRef.current = true;
      setPlaying(true);
      setLoading(false);
      setError(null);
      lastSnapshotSaveRef.current = Date.now();
      writeSnapshotRef.current();
      applyMediaSessionRef.current();
      const session = getMediaSession();
      if (session) {
        try {
          session.playbackState = "playing";
        } catch {
          // 忽略
        }
        syncMediaPosition(true);
      }
    };

    const handleWaiting = () => {
      if (loadedTrackIdRef.current) setLoading(true);
    };

    const handleCanPlay = () => {
      setLoading(false);
    };

    const handlePause = () => {
      // 切集时先 pause() 再在同一手势内 play()，旧音源排队的 pause 事件可能在新 play() 之后才到达；
      // 元素当前并未暂停时忽略该过期事件，避免把新曲目的播放状态误置为暂停。
      if (!audio.paused) return;
      isPlayingRef.current = false;
      setPlaying(false);
      setLoading(false);
      const session = getMediaSession();
      if (session && !audio.ended) {
        try {
          session.playbackState = "paused";
        } catch {
          // 忽略
        }
      }
      // 切换音源过程中的 pause、或尚未加载出新音源（readyState 为 0）时不保存旧位置。
      if (switchingRef.current || audio.readyState === 0) return;
      // 自然播放结束由 ended 处理，这里保存暂停位置。
      if (!audio.ended) {
        pausedSeekDirtyRef.current = false;
        persistLiveRef.current(false);
      }
      writeSnapshotRef.current();
    };

    const handleEnded = () => {
      isPlayingRef.current = false;
      setPlaying(false);
      setLoading(false);
      advanceRef.current(true);
    };

    const handleError = () => {
      if (!audio.getAttribute("src")) return;
      setError(describeMediaError(audio));
      isPlayingRef.current = false;
      setPlaying(false);
      setLoading(false);
      // 标记当前音源不可用：下次点击播放会重新请求音频流。
      loadedTrackIdRef.current = null;
      switchingRef.current = false;
    };

    const handleRateChange = () => {
      setRateState(audio.playbackRate);
      syncMediaPosition(true);
    };

    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("playing", handlePlaying);
    audio.addEventListener("waiting", handleWaiting);
    audio.addEventListener("canplay", handleCanPlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("error", handleError);
    audio.addEventListener("ratechange", handleRateChange);

    // 仅在确实处于播放状态（或暂停期间拖动过进度）时补存进度：暂停 / 听完 / 切集等状态变化已各自触发过保存，
    // 页面隐藏时若已暂停且无改动再提交一次只会产生多余写入（也可能在账号切换瞬间把旧进度写进新账号）。
    const persistIfPlaying = () => {
      const audio = audioRef.current;
      if (!audio) return;
      if (!audio.paused || pausedSeekDirtyRef.current) {
        pausedSeekDirtyRef.current = false;
        persistLiveRef.current(false);
      }
    };
    const handlePageHide = () => {
      persistIfPlaying();
      writeSnapshotRef.current();
    };
    const handleBeforeUnload = () => {
      persistIfPlaying();
      writeSnapshotRef.current();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        persistIfPlaying();
        writeSnapshotRef.current();
        // 锁屏 / 切后台瞬间再向系统写入一次元数据与播放状态，避免系统读到空会话。
        resyncMediaSessionRef.current();
        return;
      }
      // 回到前台：iOS 回到前台后可能丢失“正在播放”组件，重新同步一次媒体会话。
      resyncMediaSessionRef.current();
      // 后台计时器可能被节流，立即按绝对截止时间校正倒计时（到点则暂停）。
      const endsAt = timerEndsAtRef.current;
      if (endsAt !== null) {
        if (Date.now() >= endsAt) expireTimerRef.current();
        else setTimerRemainingSec(Math.ceil((endsAt - Date.now()) / 1000));
      }
    };
    // 页面从 bfcache / 后台恢复、窗口重新获得焦点时同样重写媒体会话（iOS 此时会重新读取“正在播放”信息）。
    const handleMediaResume = () => resyncMediaSessionRef.current();
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pageshow", handleMediaResume);
    window.addEventListener("focus", handleMediaResume);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pageshow", handleMediaResume);
      window.removeEventListener("focus", handleMediaResume);
      document.removeEventListener("visibilitychange", handleVisibility);
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("playing", handlePlaying);
      audio.removeEventListener("waiting", handleWaiting);
      audio.removeEventListener("canplay", handleCanPlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("error", handleError);
      audio.removeEventListener("ratechange", handleRateChange);
      detachAudioSource(audio);
      audio.removeAttribute("title");
      audio.remove();
      audioRef.current = null;
      delete (window as unknown as { __audiobookAudio?: HTMLAudioElement }).__audiobookAudio;
    };
  }, []);

  // 定时停止播放：按绝对截止时间（wall clock）计时；前台用 500ms 刷新 + 到点 setTimeout，
  // 后台由音频 timeupdate / visibilitychange / focus / pageshow 兜底，避免计时器节流导致到点不暂停。
  useEffect(() => {
    if (timerEndsAt === null) {
      timerEndsAtRef.current = null;
      setTimerRemainingSec(null);
      return;
    }
    timerEndsAtRef.current = timerEndsAt;
    const sync = () => {
      const left = timerEndsAt - Date.now();
      if (left <= 0) {
        expireTimerRef.current();
        return;
      }
      setTimerRemainingSec(Math.ceil(left / 1000));
    };
    sync();
    const interval = window.setInterval(sync, 500);
    const timeout = window.setTimeout(sync, Math.max(0, timerEndsAt - Date.now()) + 20);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [timerEndsAt]);

  // 播放状态 / 定时变化时刷新播放会话快照；运行期间也会在 timeupdate 中节流保存。
  useEffect(() => {
    isPlayingRef.current = isPlaying;
    writeSnapshotRef.current();
  }, [isPlaying, rate, timerEndsAt, queue, trackIndex, sessionOwner]);

  // 设置里的默认倍速变化时同步到当前音频（用户在播放器中临时切换的倍速不会被其他设置改动覆盖）。
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = settings.rate;
    setRateState(settings.rate);
    syncMediaPosition(true);
  }, [settings.rate, syncMediaPosition]);

  const playBook = useCallback((book: Book, options?: PlayBookOptions): PlayStartInfo | null => {
    if (book.tracks.length === 0) return null;
    const tracks = book.tracks;
    const saved = progressRef.current?.books[book.id];
    const tailSkip = skipOfBook(bookSettingsRef.current, book.id).skipTailSec;
    let index = 0;
    let startAt: number | null = null;

    if (options?.explicitStart) {
      // 播放入口已明确指定曲目 / 位置（例如点击播放历史记录、重新播放已听完的书）：不参考续听进度。
      const found = options.trackId ? tracks.findIndex((item) => item.id === options.trackId) : -1;
      index = found >= 0 ? found : 0;
      const raw = options.startAt;
      if (typeof raw === "number" && Number.isFinite(raw) && raw > 3) startAt = raw;
    } else if (options?.trackId) {
      const found = tracks.findIndex((item) => item.id === options.trackId);
      index = found >= 0 ? found : 0;
      if (saved && saved.trackId === tracks[index]!.id && !saved.finished && saved.position > 3) {
        const nearEnd = saved.duration > 0 && saved.position >= saved.duration - Math.max(tailSkip, 2) - 1;
        if (!nearEnd) startAt = saved.position;
      }
    } else if (saved && !saved.finished) {
      const found = tracks.findIndex((item) => item.id === saved.trackId);
      if (found >= 0) {
        index = found;
        const nearEnd = saved.duration > 0 && saved.position >= saved.duration - Math.max(tailSkip, 2) - 1;
        if (!nearEnd && saved.position > 3) startAt = saved.position;
      }
    }

    const nextQueue: Queue = { bookId: book.id, bookTitle: book.title, tracks };
    queueRef.current = nextQueue;
    setQueue(nextQueue);
    lastTickSaveRef.current = Date.now();
    goToTrack(index, { autoplay: true, startAt });
    const chosen = tracks[index]!;
    const prior = progressRef.current?.books[book.id];
    const knownDuration = prior && prior.trackId === chosen.id && prior.duration > 0 ? prior.duration : 0;
    return {
      bookId: book.id,
      bookTitle: book.title,
      trackId: chosen.id,
      trackTitle: chosen.title,
      trackIndex: index + 1,
      position: startAt ?? 0,
      duration: knownDuration,
    };
  }, [goToTrack]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    const q = queueRef.current;
    if (!audio || !q) return;
    const currentTrack = q.tracks[indexRef.current];
    if (!currentTrack) return;
    if (audio.paused) {
      // 音频源已卸载（整本听完、网络错误或上次播放被释放）：重新加载当前曲目，从片头规则起播。
      const needsReload =
        loadedTrackIdRef.current !== currentTrack.id || tailGuardRef.current || audio.ended || !audio.getAttribute("src");
      if (needsReload) {
        tailGuardRef.current = false;
        goToTrackRef.current(indexRef.current, { autoplay: true, startAt: null });
        return;
      }
      switchingRef.current = false;
      applyMediaSessionRef.current();
      audio.play().catch((err: unknown) => {
        const name = err instanceof Error ? err.name : "";
        if (name !== "AbortError" && name !== "NotAllowedError") setError("无法继续播放，请重试");
      });
    } else {
      // 正在播放（或起播的 play() 已发出、仍在校验数据）：暂停并取消尚未完成的加载后自动起播，
      // 避免加载期间点暂停后 loadedmetadata 又把播放重新拉起。
      pendingRef.current.autoplay = false;
      audio.pause();
    }
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !loadedTrackIdRef.current) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const target = dur > 0 ? clamp(seconds, 0, Math.max(0, dur - 0.15)) : Math.max(0, seconds);
    try {
      audio.currentTime = target;
      timeStore.setTime(target);
      if (audio.paused) pausedSeekDirtyRef.current = true;
      syncMediaPosition(true);
    } catch {
      // 元数据尚未就绪时忽略本次拖动。
    }
  }, [syncMediaPosition, timeStore]);

  const skipBy = useCallback(
    (delta: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      seekTo(audio.currentTime + delta);
    },
    [seekTo],
  );

  const next = useCallback(() => {
    const q = queueRef.current;
    if (!q) return;
    if (indexRef.current + 1 < q.tracks.length) {
      goToTrackRef.current(indexRef.current + 1, { autoplay: true, startAt: null });
    }
  }, []);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.currentTime > 5) {
      seekTo(0);
      return;
    }
    if (indexRef.current > 0) {
      goToTrackRef.current(indexRef.current - 1, { autoplay: true, startAt: null });
    } else if (!loadedTrackIdRef.current) {
      // 音频源已卸载（例如整本听完）：重新加载第一集。
      goToTrackRef.current(0, { autoplay: true, startAt: null });
    } else {
      seekTo(0);
    }
  }, [seekTo]);

  const cycleRate = useCallback(() => {
    const audio = audioRef.current;
    const currentIndex = RATES.findIndex((value) => Math.abs(value - rateRef.current) < 0.01);
    const nextRate = RATES[(currentIndex + 1) % RATES.length] ?? 1;
    rateRef.current = nextRate;
    if (audio) audio.playbackRate = nextRate;
    setRateState(nextRate);
    syncMediaPosition(true);
  }, [syncMediaPosition]);

  const retry = useCallback(() => {
    const q = queueRef.current;
    if (!q) return;
    const track = q.tracks[indexRef.current];
    const audio = audioRef.current;
    const sameSource = Boolean(track && audio && loadedTrackIdRef.current === track.id && audio.getAttribute("src"));
    goToTrackRef.current(indexRef.current, { autoplay: true, startAt: sameSource && audio ? audio.currentTime || null : null });
  }, []);

  toggleRef.current = toggle;
  prevRef.current = prev;
  nextRef.current = next;
  seekToRef.current = seekTo;

  // 注册系统媒体控制动作：锁屏 / 通知栏 / 耳机线控可播放暂停、上一集 / 下一集与拖动进度（锁定屏按钮显示上一集 / 下一集）。
  useEffect(() => {
    const session = getMediaSession();
    const audio = audioRef.current;
    if (!session) {
      // 不支持 Media Session 的 WebView：硬件媒体键若以键盘事件送达，仍可控制播放。
      const onKeyDownOnly = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "MediaPlayPause") {
          event.preventDefault();
          toggleRef.current();
        } else if (event.key === "MediaTrackNext") {
          event.preventDefault();
          nextRef.current();
        } else if (event.key === "MediaTrackPrevious") {
          event.preventDefault();
          prevRef.current();
        } else if (event.key === "MediaStop") {
          event.preventDefault();
          const a = audioRef.current;
          if (a && !a.paused) a.pause();
        }
      };
      window.addEventListener("keydown", onKeyDownOnly);
      return () => window.removeEventListener("keydown", onKeyDownOnly);
    }
    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // 个别浏览器不支持某个媒体动作，跳过即可。
      }
    };
    const install = () => {
      setHandler("play", () => {
        const a = audioRef.current;
        if (a && a.paused) toggleRef.current();
      });
      setHandler("pause", () => {
        const a = audioRef.current;
        if (a && !a.paused) a.pause();
      });
      setHandler("previoustrack", () => prevRef.current());
      setHandler("nexttrack", () => nextRef.current());
      // 注意：不要注册 seekbackward / seekforward。iOS 锁屏只要检测到这两个处理器就会显示
      // “快退 / 快进几秒”按钮；只保留上一集 / 下一集，锁屏才会显示切集按钮。
      setHandler("seekbackward", null);
      setHandler("seekforward", null);
      setHandler("seekto", (details) => {
        if (typeof details.seekTime === "number" && Number.isFinite(details.seekTime)) seekToRef.current(details.seekTime);
      });
      setHandler("stop", () => {
        const a = audioRef.current;
        if (a && !a.paused) a.pause();
      });
    };
    install();
    installMediaHandlersRef.current = install;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      switch (event.key) {
        case "MediaPlayPause":
          event.preventDefault();
          toggleRef.current();
          break;
        case "MediaTrackNext":
          event.preventDefault();
          nextRef.current();
          break;
        case "MediaTrackPrevious":
          event.preventDefault();
          prevRef.current();
          break;
        case "MediaStop":
          event.preventDefault();
          if (audio && !audio.paused) audio.pause();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      installMediaHandlersRef.current = null;
      for (const action of MEDIA_ACTION_HANDLERS) setHandler(action, null);
      try {
        session.metadata = null;
        session.playbackState = "none";
        session.setPositionState();
      } catch {
        // 忽略清理失败
      }
    };
  }, []);

  const startTimer = useCallback((minutes: number) => {
    const safeMinutes = Number.isFinite(minutes) && minutes > 0 ? Math.min(24 * 60, Math.round(minutes)) : 30;
    const endsAt = Date.now() + safeMinutes * 60_000;
    timerEndsAtRef.current = endsAt;
    setTimerEndsAt(endsAt);
    setTimerRemainingSec(Math.ceil((endsAt - Date.now()) / 1000));
    writeSnapshotRef.current();
  }, []);

  const cancelTimer = useCallback(() => {
    timerEndsAtRef.current = null;
    setTimerEndsAt(null);
    setTimerRemainingSec(null);
    writeSnapshotRef.current();
  }, []);

  /** 从关闭前保存的会话快照恢复（书库加载完成后由 App 调用一次）。 */
  const restoreFromSnapshot = useCallback(
    (book: Book, snapshot: PlaybackRestoreState) => {
      const audio = audioRef.current;
      if (!audio || book.tracks.length === 0) return;
      let index =
        Number.isInteger(snapshot.trackIndex) && snapshot.trackIndex >= 0 && snapshot.trackIndex < book.tracks.length
          ? snapshot.trackIndex
          : -1;
      if (index < 0 || book.tracks[index]?.id !== snapshot.trackId) {
        const byId = book.tracks.findIndex((item) => item.id === snapshot.trackId);
        if (byId >= 0) index = byId;
      }
      if (index < 0) index = 0;

      const safeRate =
        Number.isFinite(snapshot.rate) && snapshot.rate >= 0.5 && snapshot.rate <= 3 ? snapshot.rate : rateRef.current;
      const nextQueue: Queue = { bookId: book.id, bookTitle: book.title, tracks: book.tracks };
      queueRef.current = nextQueue;
      setQueue(nextQueue);
      rateRef.current = safeRate;
      setRateState(safeRate);
      audio.playbackRate = safeRate;

      const now = Date.now();
      const timer = snapshot.timerEndsAt !== null && snapshot.timerEndsAt > now ? snapshot.timerEndsAt : null;
      timerEndsAtRef.current = timer;
      setTimerEndsAt(timer);
      if (timer === null) setTimerRemainingSec(null);
      sessionFinishedRef.current = false;
      isPlayingRef.current = false;
      lastTickSaveRef.current = now;
      lastSnapshotSaveRef.current = now;

      // 若定时在关闭期间已到点，不自动续播；否则按关闭前是否正在播放决定自动续播（浏览器拦截自动播放时停在原位）。
      const shouldAutoplay = snapshot.playing && (snapshot.timerEndsAt === null || timer !== null);
      const startAt = Number.isFinite(snapshot.position) && snapshot.position > 3 ? snapshot.position : null;
      goToTrack(index, { autoplay: shouldAutoplay, startAt });
    },
    [goToTrack],
  );

  const release = useCallback(() => {
    const audio = audioRef.current;
    clearAllPlaybackSnapshots();
    sessionFinishedRef.current = false;
    timerEndsAtRef.current = null;
    isPlayingRef.current = false;
    setTimerEndsAt(null);
    setTimerRemainingSec(null);
    switchingRef.current = true;
    tailGuardRef.current = false;
    pausedSeekDirtyRef.current = false;
    loadedTrackIdRef.current = null;
    queueRef.current = null;
    indexRef.current = 0;
    pendingRef.current = { autoplay: false, startAt: null };
    if (audio) detachAudioSource(audio);
    setQueue(null);
    setTrackIndex(0);
    setPlaying(false);
    setLoading(false);
    timeStore.reset();
    setError(null);
    if (audio) audio.removeAttribute("title");
    const session = getMediaSession();
    if (session) {
      try {
        session.metadata = null;
        session.playbackState = "none";
        session.setPositionState();
      } catch {
        // 忽略清理失败
      }
    }
  }, [timeStore]);

  const activeQueue = queue;
  const track = activeQueue?.tracks[trackIndex] ?? null;
  const mediaBookId = activeQueue?.bookId ?? null;
  const mediaBookTitle = activeQueue?.bookTitle ?? "";
  const mediaTrackId = track?.id ?? null;
  const mediaTrackTitle = track?.title ?? "";

  // 系统媒体控制（锁屏 / 通知栏 / 蓝牙与耳机媒体键）：同步书名、集名与封面。
  useEffect(() => {
    // mediaBookId / mediaTrackId 变化即重新写入元数据（包括清空）与音频标题。
    lastPositionSyncRef.current = 0;
    applyMediaSession();
    if (mediaBookId && mediaTrackId) {
      const session = getMediaSession();
      if (session) {
        try {
          session.playbackState = isPlayingRef.current ? "playing" : "paused";
        } catch {
          // 忽略
        }
      }
    }
  }, [mediaBookId, mediaBookTitle, mediaTrackId, mediaTrackTitle, applyMediaSession]);

  // 系统媒体控制播放状态与进度；每次起播时重新确认元数据（Android / iOS 通知与锁屏在播放开始时创建）。
  // 关键：只要已有曲目，playbackState 只写 playing / paused，不因加载或缓冲（isLoading）写成 none——
  // iOS 会把 none 当作会话结束并移除锁屏 / 控制中心的媒体组件，导致“锁屏有时不显示”。
  useEffect(() => {
    const session = getMediaSession();
    if (!session) return;
    if (!mediaTrackId) {
      try {
        session.playbackState = "none";
      } catch {
        // 忽略
      }
      return;
    }
    try {
      session.playbackState = isPlaying ? "playing" : "paused";
    } catch {
      // 忽略
    }
    lastPositionSyncRef.current = 0;
    if (isPlaying) applyMediaSession();
    syncMediaPosition(true);
  }, [isPlaying, mediaTrackId, applyMediaSession, syncMediaPosition]);

  return {
    queue: activeQueue,
    track,
    trackIndex,
    isPlaying,
    isLoading,
    timeStore,
    get currentTime() {
      return timeStore.getSnapshot().currentTime;
    },
    get duration() {
      return timeStore.getSnapshot().duration;
    },
    rate,
    error,
    hasNext: activeQueue ? trackIndex + 1 < activeQueue.tracks.length : false,
    get hasPrev() {
      return trackIndex > 0 || timeStore.getSnapshot().currentTime > 5;
    },
    playBook,
    toggle,
    seekTo,
    skipBy,
    next,
    prev,
    cycleRate,
    retry,
    timerRemainingSec,
    startTimer,
    cancelTimer,
    restoreFromSnapshot,
    release,
  };
}
