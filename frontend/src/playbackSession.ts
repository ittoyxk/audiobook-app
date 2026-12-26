/**
 * 播放会话快照（应用最小化 / 被关闭后恢复播放与定时用）。
 *
 * 只保存恢复播放所需的最小非敏感状态：书籍 / 曲目 ID、位置、倍速、是否正在播放与定时截止时间。
 * 不保存任何音频数据、真实文件路径、会话令牌或账号密码；按账号 owner 分键保存在 localStorage，
 * 退出登录 / 会话失效时清除。启动与定期应用缓存清理会明确保留该命名空间。
 */
export const PLAYBACK_SNAPSHOT_PREFIX = "audiobook:playback:";

export interface PlaybackSnapshot {
  version: 1;
  /** 账号标识：`${mode}:${uid}`，避免不同账号之间误恢复。 */
  owner: string;
  bookId: string;
  trackId: string;
  trackIndex: number;
  position: number;
  duration: number;
  rate: number;
  playing: boolean;
  /** 定时停止播放的绝对截止时间（epoch ms）；未启用为 null。 */
  timerEndsAt: number | null;
  savedAt: number;
}

export interface PlaybackRestoreState {
  trackId: string;
  trackIndex: number;
  position: number;
  playing: boolean;
  rate: number;
  timerEndsAt: number | null;
}

function storageKey(owner: string): string {
  return `${PLAYBACK_SNAPSHOT_PREFIX}${owner}`;
}

export function playbackOwnerKey(account: { mode: string; uid: number }): string {
  return `${account.mode}:${account.uid}`;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readPlaybackSnapshot(owner: string): PlaybackSnapshot | null {
  try {
    const raw = window.localStorage.getItem(storageKey(owner));
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<PlaybackSnapshot>;
    if (!data || data.version !== 1 || data.owner !== owner) return null;
    if (typeof data.bookId !== "string" || !/^[0-9a-f]{16}$/.test(data.bookId)) return null;
    if (typeof data.trackId !== "string" || !/^[0-9a-f]{16}$/.test(data.trackId)) return null;
    const trackIndex = finiteNumber(data.trackIndex);
    const position = finiteNumber(data.position);
    const duration = finiteNumber(data.duration);
    const rate = finiteNumber(data.rate);
    if (trackIndex === null || trackIndex < 0 || !Number.isInteger(trackIndex)) return null;
    if (position === null || position < 0) return null;
    if (duration === null || duration < 0) return null;
    if (rate === null || rate < 0.5 || rate > 3) return null;
    const timerEndsAt = data.timerEndsAt === null || data.timerEndsAt === undefined ? null : finiteNumber(data.timerEndsAt);
    if (data.timerEndsAt !== null && data.timerEndsAt !== undefined && timerEndsAt === null) return null;
    return {
      version: 1,
      owner,
      bookId: data.bookId,
      trackId: data.trackId,
      trackIndex,
      position,
      duration,
      rate,
      playing: data.playing === true,
      timerEndsAt,
      savedAt: finiteNumber(data.savedAt) ?? 0,
    };
  } catch {
    return null;
  }
}

export function writePlaybackSnapshot(snapshot: Omit<PlaybackSnapshot, "version" | "savedAt">): void {
  try {
    const payload: PlaybackSnapshot = { ...snapshot, version: 1, savedAt: Date.now() };
    window.localStorage.setItem(storageKey(snapshot.owner), JSON.stringify(payload));
  } catch {
    // 存储不可用（隐私模式 / 配额满）时忽略，不影响正常播放。
  }
}

export function clearPlaybackSnapshot(owner: string): void {
  try {
    window.localStorage.removeItem(storageKey(owner));
  } catch {
    // 忽略
  }
}

/** 清除所有账号的播放会话快照（退出登录 / 会话失效时调用）。 */
export function clearAllPlaybackSnapshots(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(PLAYBACK_SNAPSHOT_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // 忽略
  }
}
