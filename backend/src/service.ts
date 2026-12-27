import fs from "node:fs/promises";
import path from "node:path";
import type { IncomingHttpHeaders } from "node:http";
import { buildLibrary, hashId, isInside, type BuildResult, type RootSpec } from "./library";
import {
  convertPaths,
  delUserAccessibleFolder,
  getReadablePaths,
  getUserAccessibleFolders,
  isTrimHostAvailable,
  TrimApiError,
} from "./trimApi";
import type { LibrarySnapshot, TrackRecord } from "./types";
import { UserStore } from "./userStore";

export const APP_NAME = (process.env.TRIM_APPNAME || "audiobook").trim() || "audiobook";

/** 书库快照缓存时间：授权被移除后，最迟在该时间内停止展示。 */
const CACHE_TTL_MS = 15_000;
const REFRESH_COOLDOWN_MS = 1200;
/** 过期快照在内存中的最长保留时间：超过后由定时清理移除，避免长期占用内存。 */
const STALE_CACHE_RETENTION_MS = 60_000;
/** 音频流解析结果短缓存：避免同一本书连续播放时每次请求都重复 realpath / stat / 权限校验。 */
const STREAM_CACHE_TTL_MS = 10_000;
/** 孤立数据保留时间：不在当前书库中的播放进度、按书设置与历史记录超过该时间才清理，避免临时移除目录造成误删。 */
export const ORPHAN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** 仅本地开发使用：不设置时永远不会启用本地书库，避免绕过 fnOS 授权。 */
const LOCAL_DEV_DIRS = process.env.AUDIOBOOK_DEV_DIRS || "";

const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const UID_TEXT_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

export function normalizeLanguage(input: string | null | undefined): string {
  const value = (input || "").trim();
  return LANGUAGE_PATTERN.test(value) ? value : "zh-CN";
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface RequestUser {
  uid: number;
  uidText: string;
  username: string;
  displayName?: string;
  isAdmin: boolean;
  /**
   * 身份来源：
   * - fnos：飞牛 NAS 授权登录（统一网关 Header）；
   * - local：本地开发模式；
   * - custom：应用自定义账号（用户名 + 密码登录）。
   */
  mode: "fnos" | "local" | "custom";
  /** 自定义账号专用的书库来源：创建者当时的身份与 uid。 */
  ownerUid?: number;
  ownerMode?: "fnos" | "local";
}

function readHeader(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/**
 * 从统一网关转发的 Header 解析当前使用用户。
 * 应用只监听 Unix Socket，请求只能来自网关，因此这些 Header 可作为可信身份上下文；
 * 但业务权限（能看到哪些书、能播哪些文件）仍由本服务自行校验。
 */
export function resolveUser(headers: IncomingHttpHeaders): RequestUser | null {
  if (isTrimHostAvailable()) {
    const uidText = readHeader(headers, "x-trim-userid").trim();
    if (!/^\d{1,10}$/.test(uidText)) return null;
    const username = readHeader(headers, "x-trim-username").slice(0, 64);
    return {
      uid: Number(uidText),
      uidText,
      username,
      isAdmin: readHeader(headers, "x-trim-isadmin") === "true",
      mode: "fnos",
    };
  }

  // 本地开发模式：没有 fnOS 网关与开放 API，需要显式配置 AUDIOBOOK_DEV_DIRS。
  if (LOCAL_DEV_DIRS) {
    const devUid = /^\d{1,10}$/.test(process.env.AUDIOBOOK_DEV_UID || "") ? (process.env.AUDIOBOOK_DEV_UID as string) : "1000";
    return { uid: Number(devUid), uidText: devUid, username: "dev", isAdmin: true, mode: "local" };
  }

  return null;
}

interface CacheEntry {
  result: BuildResult;
  builtAt: number;
  /** 最近一次被音频流解析使用的时间：正在收听时维护任务保留该账号的书库快照，避免长章节播放中反复整库重扫。 */
  lastAccessAt: number;
}

interface StreamCacheEntry {
  record: TrackRecord;
  cachedAt: number;
}

type LibraryAccess = Omit<RequestUser, "mode"> & { mode: "fnos" | "local" };

export class AudiobookService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<CacheEntry>>();
  private readonly lastForced = new Map<string, number>();
  private readonly streamCache = new Map<string, StreamCacheEntry>();
  private readonly stores = new Map<string, UserStore>();
  private readonly dataRoot: string;

  constructor(dataRoot: string) {
    this.dataRoot = dataRoot;
  }

  storeFor(user: RequestUser): UserStore {
    let store = this.stores.get(user.uidText);
    if (!store) {
      store = new UserStore(this.dataRoot, user.uidText);
      this.stores.set(user.uidText, store);
    }
    return store;
  }

  /**
   * 书库访问身份：自定义账号共享创建者的书库来源（NAS 授权目录或本地开发目录），
   * 但其进度、设置与按书跳过设置仍保存在自己的 uidText 下。
   */
  private accessIdentity(user: RequestUser): LibraryAccess {
    if (user.mode !== "custom") return user as LibraryAccess;
    const ownerUid = user.ownerUid ?? user.uid;
    const ownerMode = user.ownerMode ?? "fnos";
    return {
      uid: ownerUid,
      uidText: String(ownerUid),
      username: user.username,
      isAdmin: false,
      mode: ownerMode,
    };
  }

  private async resolveRoots(access: LibraryAccess, language: string): Promise<RootSpec[]> {
    if (access.mode === "local") {
      const dirs = LOCAL_DEV_DIRS.split(path.delimiter)
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && path.isAbsolute(item));
      const unique = [...new Set(dirs)];
      return unique.map((raw) => ({ rawPath: raw, folderId: hashId("folder", raw), label: raw }));
    }

    let paths: string[];
    try {
      paths = await getUserAccessibleFolders(access.uid, APP_NAME);
    } catch (error) {
      const detail = error instanceof TrimApiError ? error.message : "未知错误";
      throw new HttpError(502, `无法读取飞牛 fnOS 授权目录：${detail}`);
    }

    const unique = [...new Set(paths)].filter((item) => item.startsWith("/") && !item.includes("\u0000"));
    const labels = await convertPaths(unique, language, APP_NAME);
    return unique.map((raw) => ({
      rawPath: raw,
      folderId: hashId("folder", raw),
      label: labels.get(raw) || path.posix.basename(raw) || raw,
    }));
  }

  /** 检查指定真实路径的书库根目录当前是否仍在用户授权目录列表中（轻量复核，不重建整个书库）。 */
  private async isRootStillAuthorized(access: LibraryAccess, rootReal: string): Promise<boolean> {
    if (access.mode === "local") return true;
    let paths: string[];
    try {
      paths = await getUserAccessibleFolders(access.uid, APP_NAME);
    } catch (error) {
      const detail = error instanceof TrimApiError ? error.message : "未知错误";
      throw new HttpError(502, `无法读取飞牛 fnOS 授权目录：${detail}`);
    }
    const unique = [...new Set(paths)].filter((item) => item.startsWith("/") && !item.includes("\u0000"));
    for (const raw of unique) {
      try {
        if ((await fs.realpath(raw)) === rootReal) return true;
      } catch {
        // 忽略已不存在或无法解析的授权路径
      }
    }
    return false;
  }

  private async checkReadable(access: LibraryAccess, realPaths: string[]): Promise<Set<string>> {
    if (realPaths.length === 0) return new Set();
    if (access.mode === "local") return new Set(realPaths);
    try {
      return await getReadablePaths(access.uid, realPaths, APP_NAME);
    } catch (error) {
      const detail = error instanceof TrimApiError ? error.message : "未知错误";
      throw new HttpError(502, `无法检查文件权限：${detail}`);
    }
  }

  private async build(user: RequestUser, language: string): Promise<CacheEntry> {
    const access = this.accessIdentity(user);
    const roots = await this.resolveRoots(access, language);
    const result = await buildLibrary(access.mode, roots, (paths) => this.checkReadable(access, paths));
    return { result, builtAt: Date.now(), lastAccessAt: Date.now() };
  }

  private async load(user: RequestUser, language: string, force: boolean): Promise<CacheEntry> {
    const lang = normalizeLanguage(language);
    const key = `${user.uidText}:${lang}`;
    const cached = this.cache.get(key);
    const now = Date.now();

    if (!force && cached && now - cached.builtAt < CACHE_TTL_MS) return cached;

    if (force) {
      const last = this.lastForced.get(key) ?? 0;
      if (cached && now - last < REFRESH_COOLDOWN_MS) return cached;
      this.lastForced.set(key, now);
    }

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const task = this.build(user, lang)
      .then((entry) => {
        this.cache.set(key, entry);
        return entry;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, task);
    return task;
  }

  private invalidate(uidText: string): void {
    const prefix = `${uidText}:`;
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
    for (const key of [...this.lastForced.keys()]) {
      if (key.startsWith(prefix)) this.lastForced.delete(key);
    }
    for (const key of [...this.inflight.keys()]) {
      if (key.startsWith(prefix)) this.inflight.delete(key);
    }
    // 流解析缓存键格式：requestUid|accessUid|lang|trackId；发起者或书库来源身份被失效时一并清理。
    for (const key of [...this.streamCache.keys()]) {
      const [requestUid, accessUid] = key.split("|");
      if (requestUid === uidText || accessUid === uidText) this.streamCache.delete(key);
    }
  }

  async getLibrary(user: RequestUser, languageInput: string | null | undefined, force: boolean): Promise<LibrarySnapshot> {
    const entry = await this.load(user, languageInput || "", force);
    return entry.result.snapshot;
  }

  refreshLibrary(user: RequestUser, languageInput: string | null | undefined): Promise<LibrarySnapshot> {
    return this.getLibrary(user, languageInput, true);
  }

  /**
   * 根据前端传入的不透明 trackId 定位音频文件，并在返回前重新校验：
   * 1. 真实路径仍位于扫描时的书库根目录内（防符号链接、目录替换）；
   * 2. 仍为普通文件；
   * 3. 当前使用用户（或自定义账号的书库来源身份）仍有读取权限。
   */
  async resolveTrackForStream(
    user: RequestUser,
    trackId: string,
    languageInput: string | null | undefined,
  ): Promise<TrackRecord> {
    if (!/^[0-9a-f]{16}$/.test(trackId)) throw new HttpError(404, "音频不存在");

    const lang = normalizeLanguage(languageInput ?? "");
    const access = this.accessIdentity(user);
    const cacheKey = `${user.uidText}|${access.uidText}|${lang}|${trackId}`;
    const cached = this.streamCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < STREAM_CACHE_TTL_MS) {
      return { ...cached.record };
    }

    const libKey = `${user.uidText}:${lang}`;
    // 音频流请求（切集 / 拖动进度 / 弱网重连后的 Range 续传）优先复用内存里已有的书库快照，
    // 不必为了定位一条曲目在每个新集开始时整库重扫（大书库会拖慢起播甚至造成集间卡顿）：
    // - 快照仍在 15s 新鲜期内：直接使用；
    // - 快照已过期：只轻量复核“曲目所属根目录是否仍被授权”，仍授权则继续使用，授权已变化才重建。
    // 下方仍逐项重新校验真实路径、普通文件、根目录边界与读权限；快照里找不到该曲目时再按需重建。
    let entry: CacheEntry | undefined = this.cache.get(libKey);
    let record = entry?.result.tracks.get(trackId);
    if (entry && record && Date.now() - entry.builtAt >= CACHE_TTL_MS) {
      const access = this.accessIdentity(user);
      const stillAuthorized = await this.isRootStillAuthorized(access, record.rootReal);
      if (!stillAuthorized) {
        this.cache.delete(libKey);
        entry = undefined;
        record = undefined;
      }
    }
    if (!entry || !record) {
      entry = await this.load(user, lang, false);
      record = entry.result.tracks.get(trackId);
    }
    if (!record) {
      entry = await this.load(user, lang, true);
      record = entry.result.tracks.get(trackId);
    }
    if (!record) throw new HttpError(404, "音频不存在或已不在已授权的书库中");

    let realNow: string;
    let stat: import("node:fs").Stats;
    try {
      realNow = await fs.realpath(record.realPath);
      stat = await fs.stat(realNow);
    } catch {
      throw new HttpError(404, "音频文件已不存在");
    }
    if (!stat.isFile()) throw new HttpError(404, "目标不是普通文件");
    if (!isInside(record.rootReal, realNow)) throw new HttpError(403, "拒绝访问授权目录之外的路径");

    if (access.mode === "fnos") {
      const readable = await this.checkReadable(access, [realNow]);
      if (!readable.has(realNow)) throw new HttpError(403, "当前用户无权访问该音频文件");
    }

    const resolved: TrackRecord = { ...record, realPath: realNow, size: stat.size };
    // 标记快照仍被使用：维护任务不会在 60s 后清掉正在收听的账号快照，避免切到下一集时又要整库重扫。
    entry.lastAccessAt = Date.now();
    // 缓存访问结果前再次确认书库快照仍然有效：快照已被失效重建的不写入，避免返回旧路径。
    if (this.cache.get(libKey) === entry) {
      this.streamCache.set(cacheKey, { record: resolved, cachedAt: Date.now() });
    }
    return { ...resolved };
  }

  /**
   * 定时清理：移除早已过期的书库快照缓存与刷新冷却记录。
   * 音频本身不落盘、不缓存到应用目录，这里只清理内存索引。
   */
  maintenance(): { removedCaches: number; removedStreams: number } {
    const now = Date.now();
    let removedCaches = 0;
    let removedStreams = 0;
    for (const [key, entry] of this.cache) {
      if (now - Math.max(entry.builtAt, entry.lastAccessAt) > STALE_CACHE_RETENTION_MS) {
        this.cache.delete(key);
        removedCaches += 1;
      }
    }
    for (const [key, ts] of this.lastForced) {
      if (now - ts > STALE_CACHE_RETENTION_MS) this.lastForced.delete(key);
    }
    for (const [key, entry] of this.streamCache) {
      if (now - entry.cachedAt >= STREAM_CACHE_TTL_MS) {
        this.streamCache.delete(key);
        removedStreams += 1;
      }
    }
    return { removedCaches, removedStreams };
  }

  /**
   * 清理某账号数据目录中“书籍已不在当前书库且超过保留期”的孤立进度、按书跳过设置与历史记录。
   * 书库为空（可能只是暂时读取不到目录）或没有缓存快照时跳过，避免误删。
   */
  async purgeOrphansFor(
    user: RequestUser,
    validBookIds: Iterable<string>,
    olderThanMs: number = ORPHAN_RETENTION_MS,
  ): Promise<{ progress: number; bookSettings: number; history: number }> {
    const valid = new Set(validBookIds);
    if (valid.size === 0) return { progress: 0, bookSettings: 0, history: 0 };
    const store = this.storeFor(user);
    return store.purgeOrphans(valid, olderThanMs);
  }

  /** 定时维护：按各账号最近一次缓存的书库快照，清理超过保留期的孤立数据。 */
  async purgeOrphans(olderThanMs: number = ORPHAN_RETENTION_MS): Promise<{ progress: number; bookSettings: number; history: number }> {
    const totals = { progress: 0, bookSettings: 0, history: 0 };
    const now = Date.now();
    for (const [uidText, store] of [...this.stores]) {
      let latest: CacheEntry | null = null;
      for (const [key, entry] of this.cache) {
        if (!key.startsWith(`${uidText}:`)) continue;
        if (!latest || entry.builtAt > latest.builtAt) latest = entry;
      }
      if (!latest || now - latest.builtAt > STALE_CACHE_RETENTION_MS * 2) continue;
      const valid = new Set(latest.result.snapshot.books.map((book) => book.id));
      if (valid.size === 0) continue;
      try {
        const purged = await store.purgeOrphans(valid, olderThanMs);
        totals.progress += purged.progress;
        totals.bookSettings += purged.bookSettings;
        totals.history += purged.history;
      } catch {
        // 单个账号清理失败不影响其他账号与后续维护
      }
    }
    return totals;
  }

  async removeFolder(user: RequestUser, folderId: string): Promise<void> {
    if (user.mode !== "fnos") {
      throw new HttpError(400, "当前账号不支持管理书库目录，请使用通过飞牛 NAS 授权登录的管理员账号操作");
    }
    if (!/^[0-9a-f]{16}$/.test(folderId)) throw new HttpError(404, "未找到对应的书库目录");

    const roots = await this.resolveRoots({ ...user, mode: "fnos" }, "zh-CN");
    const target = roots.find((root) => root.folderId === folderId);
    if (!target) throw new HttpError(404, "未找到对应的书库目录");

    try {
      await delUserAccessibleFolder(user.uid, target.rawPath, APP_NAME);
    } catch (error) {
      const detail = error instanceof TrimApiError ? error.message : "未知错误";
      throw new HttpError(502, `移除书库授权失败：${detail}`);
    }
    this.invalidate(user.uidText);
  }

  /** 删除某个自定义账号的数据目录（进度、设置、按书跳过设置）与缓存；不影响任何 NAS 账号或书库文件。 */
  async removeUserData(uidText: string): Promise<void> {
    if (!UID_TEXT_PATTERN.test(uidText) || !uidText.startsWith("custom-")) return;
    const store = this.stores.get(uidText);
    if (store) await store.flush();
    this.stores.delete(uidText);
    this.invalidate(uidText);
    await fs.rm(path.join(this.dataRoot, "users", uidText), { recursive: true, force: true }).catch(() => undefined);
  }
}
