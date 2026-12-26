import { PLAYBACK_SNAPSHOT_PREFIX } from "./playbackSession";

/**
 * 客户端应用缓存清理。
 *
 * 约定：
 * - 听书阁不会把音乐文件、会话令牌、书库内容写入 Cache Storage / IndexedDB / Web Storage；
 * - 音频仅以当前正在播放的 <audio> 会话内存缓冲存在（详见 useAudioPlayer）；
 * - localStorage 仅保存最小播放会话快照（书籍 / 曲目 ID、位置、倍速与定时截止时间，见 playbackSession.ts），
 *   供应用最小化 / 重新打开时恢复播放与倒计时；它不属于缓存，清理时通过 keepPlaybackSession 保留，
 *   退出登录 / 会话失效时由播放器与登录流程显式清除；
 * - 这里只清理属于听书阁命名空间的残留数据，不触碰同一域名下其他应用的数据。
 */
const OWNED_PREFIX = "audiobook";
const OWNED_STORAGE_PREFIXES = ["audiobook:", "audiobook-", "audiobook_"];
const AUTH_FLOW_KEYS = new Set(["audiobook:auth-state", "audiobook:pending-state"]);

export interface CacheCleanupReport {
  caches: number;
  databases: number;
  storageKeys: number;
}

function isOwnedName(name: string): boolean {
  return name === OWNED_PREFIX || name.startsWith(`${OWNED_PREFIX}-`) || name.startsWith(`${OWNED_PREFIX}:`);
}

function removeOwnedStorage(storage: Storage | undefined, keepAuthFlow: boolean, keepPlaybackSession: boolean): number {
  if (!storage) return 0;
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key) continue;
      if (!OWNED_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      if (keepAuthFlow && AUTH_FLOW_KEYS.has(key)) continue;
      if (keepPlaybackSession && key.startsWith(PLAYBACK_SNAPSHOT_PREFIX)) continue;
      keys.push(key);
    }
    for (const key of keys) {
      storage.removeItem(key);
      removed += 1;
    }
  } catch {
    // 存储被禁用（隐私模式等）时忽略
  }
  return removed;
}

export async function cleanupClientCaches(
  options: { keepAuthFlow?: boolean; keepPlaybackSession?: boolean } = {},
): Promise<CacheCleanupReport> {
  const keepAuthFlow = options.keepAuthFlow === true;
  const keepPlaybackSession = options.keepPlaybackSession === true;
  const report: CacheCleanupReport = { caches: 0, databases: 0, storageKeys: 0 };

  // 1) Cache Storage：只删除听书阁自己的命名空间
  try {
    if (typeof caches !== "undefined") {
      const names = await caches.keys();
      for (const name of names) {
        if (!isOwnedName(name)) continue;
        if (await caches.delete(name)) report.caches += 1;
      }
    }
  } catch {
    // 某些 WebView 不支持 Cache Storage
  }

  // 2) IndexedDB：删除以 audiobook 开头的遗留数据库（若浏览器支持枚举）
  try {
    const factory = indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> };
    if (factory && typeof factory.databases === "function") {
      const list = await factory.databases();
      for (const info of list) {
        const name = info.name;
        if (!name || !isOwnedName(name)) continue;
        await new Promise<void>((resolve) => {
          try {
            const request = indexedDB.deleteDatabase(name);
            request.onsuccess = () => resolve();
            request.onerror = () => resolve();
            request.onblocked = () => resolve();
          } catch {
            resolve();
          }
        });
        report.databases += 1;
      }
    }
  } catch {
    // 忽略 IndexedDB 不可用
  }

  // 3) Web Storage：清理听书阁前缀的临时键（正常运行时这里不应有持久数据）
  report.storageKeys += removeOwnedStorage(window.localStorage, false, keepPlaybackSession);
  report.storageKeys += removeOwnedStorage(window.sessionStorage, keepAuthFlow, false);
  return report;
}
