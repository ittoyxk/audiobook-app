import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  BookPlaybackSettings,
  BookProgress,
  BookSettingsFile,
  BookSettingsRecord,
  HistoryFile,
  HistoryRecord,
  ProgressFile,
  UserSettings,
} from "./types";
import { ValidationError } from "./validation";

export { ValidationError };

export const DEFAULT_SETTINGS: UserSettings = {
  seekStepSec: 15,
  rate: 1,
};

export const DEFAULT_BOOK_SKIP: BookPlaybackSettings = {
  skipHeadSec: 0,
  skipTailSec: 0,
};

const MAX_PROGRESS_ENTRIES = 1000;
const MAX_BOOK_SETTINGS_ENTRIES = 2000;
/** 每账号最多保留的播放历史条数（每本书只保留一条最新记录）。 */
const MAX_HISTORY_RECORDS = 300;
const BOOK_ID_PATTERN = /^[0-9a-f]{16}$/;
const HISTORY_ID_PATTERN = /^h-[0-9a-f]{16}$/;
const UID_TEXT_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const TITLE_MAX_LENGTH = 200;
const MAX_TIME_MS = 4102444800000;

/** 清理标题：去掉控制字符与首尾空白，空值视为非法，超长截断。 */
function cleanTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!text) return null;
  return text.slice(0, TITLE_MAX_LENGTH);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 校验并归一化全局播放偏好，所有字段都视为不可信输入。旧版本遗留的片头 / 片尾字段会被忽略。 */
export function sanitizeSettings(input: unknown, base: UserSettings = DEFAULT_SETTINGS): UserSettings {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = (key: keyof UserSettings) => (key in source ? source[key] : base[key]);
  return {
    seekStepSec: Math.round(clampNumber(pick("seekStepSec"), 5, 60, base.seekStepSec)),
    rate: round2(clampNumber(pick("rate"), 0.5, 3, base.rate)),
  };
}

/** 校验并归一化单本书的跳过片头 / 片尾秒数（0–600 秒）。 */
export function sanitizeBookSkip(input: unknown, base: BookPlaybackSettings = DEFAULT_BOOK_SKIP): BookPlaybackSettings {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = (key: keyof BookPlaybackSettings) => (key in source ? source[key] : base[key]);
  return {
    skipHeadSec: round2(clampNumber(pick("skipHeadSec"), 0, 600, base.skipHeadSec)),
    skipTailSec: round2(clampNumber(pick("skipTailSec"), 0, 600, base.skipTailSec)),
  };
}

export class UserStore {
  private readonly dir: string;
  private readonly progressFile: string;
  private readonly settingsFile: string;
  private readonly bookSettingsFile: string;
  private readonly historyFile: string;
  private progressCache: ProgressFile | null = null;
  private settingsCache: UserSettings | null = null;
  private bookSettingsLoading: Promise<BookSettingsFile> | null = null;
  private historyLoading: Promise<HistoryFile> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataRoot: string, uid: string) {
    // uid 在进入这里之前已校验；支持纯数字 NAS uid 与 custom-<uid> 形式，这里再做一次防御性过滤。
    const safeUid = UID_TEXT_PATTERN.test(uid) ? uid : "0";
    this.dir = path.join(dataRoot, "users", safeUid);
    this.progressFile = path.join(this.dir, "progress.json");
    this.settingsFile = path.join(this.dir, "settings.json");
    this.bookSettingsFile = path.join(this.dir, "book-settings.json");
    this.historyFile = path.join(this.dir, "history.json");
  }

  /** 等待所有已排队的写入落盘（删除用户数据前调用，避免残留写入重建目录）。 */
  flush(): Promise<void> {
    return this.writeChain.catch(() => undefined);
  }

  private enqueueWrite(task: () => Promise<void>): Promise<void> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  private async writeJsonAtomic(file: string, value: unknown): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(tmp, file);
  }

  private async loadProgress(): Promise<ProgressFile> {
    if (this.progressCache) return this.progressCache;
    let loaded: ProgressFile = { version: 1, books: {} };
    try {
      const raw = JSON.parse(await fs.readFile(this.progressFile, "utf8")) as Partial<ProgressFile>;
      if (raw && raw.version === 1 && raw.books && typeof raw.books === "object") {
        const books: Record<string, BookProgress> = {};
        for (const [bookId, entry] of Object.entries(raw.books)) {
          if (!BOOK_ID_PATTERN.test(bookId) || !entry || typeof entry !== "object") continue;
          const item = entry as Partial<BookProgress>;
          if (typeof item.trackId !== "string" || !BOOK_ID_PATTERN.test(item.trackId)) continue;
          books[bookId] = {
            trackId: item.trackId,
            trackIndex: Math.max(1, Math.round(clampNumber(item.trackIndex, 1, 100000, 1))),
            position: round2(clampNumber(item.position, 0, 1e7, 0)),
            duration: round2(clampNumber(item.duration, 0, 1e7, 0)),
            updatedAt: Math.round(clampNumber(item.updatedAt, 0, 4102444800000, 0)),
            finished: item.finished === true,
          };
        }
        loaded = { version: 1, books };
      }
    } catch {
      // 文件不存在或损坏时使用空进度，不影响应用启动。
    }
    this.progressCache = loaded;
    return loaded;
  }

  async getProgress(): Promise<ProgressFile> {
    return this.loadProgress();
  }

  /** 保存某本书的播放进度；返回归一化后的记录。 */
  async saveProgress(bookId: string, input: unknown): Promise<BookProgress> {
    const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const trackId = source.trackId;
    if (typeof trackId !== "string" || !BOOK_ID_PATTERN.test(trackId)) {
      throw new ValidationError("trackId 不合法");
    }
    const position = source.position;
    const duration = source.duration;
    if (typeof position !== "number" || !Number.isFinite(position) || position < 0) {
      throw new ValidationError("position 不合法");
    }
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
      throw new ValidationError("duration 不合法");
    }

    const record: BookProgress = {
      trackId,
      trackIndex: Math.max(1, Math.round(clampNumber(source.trackIndex, 1, 100000, 1))),
      position: round2(Math.min(position, 1e7)),
      duration: round2(Math.min(duration, 1e7)),
      updatedAt: Date.now(),
      finished: source.finished === true,
    };

    const progress = await this.loadProgress();
    progress.books[bookId] = record;

    // 控制单用户进度文件大小：超出上限时淘汰最久未更新的记录。
    const entries = Object.entries(progress.books);
    if (entries.length > MAX_PROGRESS_ENTRIES) {
      entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [staleId] of entries.slice(0, entries.length - MAX_PROGRESS_ENTRIES)) {
        delete progress.books[staleId];
      }
    }

    const snapshot = JSON.parse(JSON.stringify(progress)) as ProgressFile;
    await this.enqueueWrite(() => this.writeJsonAtomic(this.progressFile, snapshot));
    return record;
  }

  async deleteProgress(bookId: string): Promise<void> {
    const progress = await this.loadProgress();
    if (!(bookId in progress.books)) return;
    delete progress.books[bookId];
    const snapshot = JSON.parse(JSON.stringify(progress)) as ProgressFile;
    await this.enqueueWrite(() => this.writeJsonAtomic(this.progressFile, snapshot));
  }

  async getSettings(): Promise<UserSettings> {
    if (this.settingsCache) return this.settingsCache;
    let loaded = { ...DEFAULT_SETTINGS };
    try {
      const raw = JSON.parse(await fs.readFile(this.settingsFile, "utf8")) as unknown;
      loaded = sanitizeSettings(raw, DEFAULT_SETTINGS);
    } catch {
      // 文件不存在或损坏时使用默认设置。
    }
    this.settingsCache = loaded;
    return loaded;
  }

  async saveSettings(input: unknown): Promise<UserSettings> {
    const current = await this.getSettings();
    const next = sanitizeSettings(input, current);
    this.settingsCache = next;
    await this.enqueueWrite(() => this.writeJsonAtomic(this.settingsFile, next));
    return next;
  }

  // ------------------------------ 按书籍保存的片头 / 片尾设置 ------------------------------

  private async loadBookSettings(): Promise<BookSettingsFile> {
    let loaded: BookSettingsFile = { version: 1, books: {} };
    try {
      const raw = JSON.parse(await fs.readFile(this.bookSettingsFile, "utf8")) as Partial<BookSettingsFile>;
      if (raw && raw.version === 1 && raw.books && typeof raw.books === "object") {
        const books: Record<string, BookSettingsRecord> = {};
        for (const [bookId, entry] of Object.entries(raw.books)) {
          if (!BOOK_ID_PATTERN.test(bookId) || !entry || typeof entry !== "object") continue;
          const item = entry as Partial<BookSettingsRecord>;
          books[bookId] = {
            ...sanitizeBookSkip(item, DEFAULT_BOOK_SKIP),
            updatedAt: Math.round(clampNumber(item.updatedAt, 0, 4102444800000, 0)),
          };
        }
        loaded = { version: 1, books };
      }
    } catch {
      // book-settings.json 不存在或损坏时，所有书籍都使用默认值（0 秒，不跳过）。
    }
    return loaded;
  }

  getBookSettings(): Promise<BookSettingsFile> {
    if (!this.bookSettingsLoading) this.bookSettingsLoading = this.loadBookSettings();
    return this.bookSettingsLoading;
  }

  /** 保存指定书籍的片头 / 片尾设置；每本书相互独立，互不影响。 */
  async saveBookSettings(bookId: string, input: unknown): Promise<BookSettingsRecord> {
    if (!BOOK_ID_PATTERN.test(bookId)) throw new ValidationError("bookId 不合法");
    if (!input || typeof input !== "object") throw new ValidationError("设置内容不合法");
    const skip = sanitizeBookSkip(input, DEFAULT_BOOK_SKIP);
    const record: BookSettingsRecord = { ...skip, updatedAt: Date.now() };
    const file = await this.getBookSettings();
    file.books[bookId] = record;

    const entries = Object.entries(file.books);
    if (entries.length > MAX_BOOK_SETTINGS_ENTRIES) {
      entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [staleId] of entries.slice(0, entries.length - MAX_BOOK_SETTINGS_ENTRIES)) {
        delete file.books[staleId];
      }
    }

    const snapshot = JSON.parse(JSON.stringify(file)) as BookSettingsFile;
    await this.enqueueWrite(() => this.writeJsonAtomic(this.bookSettingsFile, snapshot));
    return record;
  }

  /** 重置某本书的片头 / 片尾设置（删除记录，恢复为 0 秒）。 */
  async resetBookSettings(bookId: string): Promise<void> {
    if (!BOOK_ID_PATTERN.test(bookId)) throw new ValidationError("bookId 不合法");
    const file = await this.getBookSettings();
    if (!(bookId in file.books)) return;
    delete file.books[bookId];
    const snapshot = JSON.parse(JSON.stringify(file)) as BookSettingsFile;
    await this.enqueueWrite(() => this.writeJsonAtomic(this.bookSettingsFile, snapshot));
  }

  // ------------------------------ 播放历史（每账号独立 history.json） ------------------------------

  private async loadHistory(): Promise<HistoryFile> {
    let loaded: HistoryFile = { version: 1, records: [] };
    try {
      const raw = JSON.parse(await fs.readFile(this.historyFile, "utf8")) as Partial<HistoryFile>;
      if (raw && raw.version === 1 && Array.isArray(raw.records)) {
        // 迁移旧数据：同一本书可能有多条历史，只保留最近更新的一条；再按最近更新排序并截断。
        const byBook = new Map<string, HistoryRecord>();
        const seenIds = new Set<string>();
        for (const entry of raw.records) {
          if (!entry || typeof entry !== "object") continue;
          const item = entry as Partial<HistoryRecord>;
          if (typeof item.id !== "string" || !HISTORY_ID_PATTERN.test(item.id) || seenIds.has(item.id)) continue;
          if (typeof item.bookId !== "string" || !BOOK_ID_PATTERN.test(item.bookId)) continue;
          if (typeof item.trackId !== "string" || !BOOK_ID_PATTERN.test(item.trackId)) continue;
          const bookTitle = cleanTitle(item.bookTitle);
          const trackTitle = cleanTitle(item.trackTitle);
          if (!bookTitle || !trackTitle) continue;
          seenIds.add(item.id);
          const record: HistoryRecord = {
            id: item.id,
            bookId: item.bookId,
            bookTitle,
            trackId: item.trackId,
            trackTitle,
            trackIndex: Math.round(clampNumber(item.trackIndex, 1, 100000, 1)),
            position: round2(clampNumber(item.position, 0, 1e7, 0)),
            duration: round2(clampNumber(item.duration, 0, 1e7, 0)),
            finished: item.finished === true,
            startedAt: Math.round(clampNumber(item.startedAt, 0, MAX_TIME_MS, 0)),
            updatedAt: Math.round(clampNumber(item.updatedAt, 0, MAX_TIME_MS, 0)),
          };
          const previous = byBook.get(record.bookId);
          if (!previous || record.updatedAt >= previous.updatedAt) byBook.set(record.bookId, record);
        }
        const records = [...byBook.values()]
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_HISTORY_RECORDS);
        loaded = { version: 1, records };
      }
    } catch {
      // history.json 不存在或损坏时使用空历史，不影响播放与其他功能。
    }
    return loaded;
  }

  private async ensureHistory(): Promise<HistoryFile> {
    if (!this.historyLoading) this.historyLoading = this.loadHistory();
    return this.historyLoading;
  }

  private async persistHistory(history: HistoryFile): Promise<void> {
    const snapshot = { version: 1 as const, records: history.records.map((record) => ({ ...record })) };
    await this.enqueueWrite(() => this.writeJsonAtomic(this.historyFile, snapshot));
  }

  async getHistory(): Promise<HistoryFile> {
    const history = await this.ensureHistory();
    return { version: 1, records: history.records.map((record) => ({ ...record })) };
  }

  /**
   * 记录一次“开始播放”：每本书只保留一条最新记录。
   * 该书已有记录时就地更新为本次的曲目 / 集数 / 位置并移到最前；没有时新建一条。
   * 最多保留 300 本书的历史，超出时淘汰最久未更新的一本。
   */
  async addHistory(input: unknown): Promise<{ record: HistoryRecord; created: boolean }> {
    if (!input || typeof input !== "object") throw new ValidationError("播放记录内容不合法");
    const source = input as Record<string, unknown>;
    if (typeof source.bookId !== "string" || !BOOK_ID_PATTERN.test(source.bookId)) {
      throw new ValidationError("bookId 不合法");
    }
    if (typeof source.trackId !== "string" || !BOOK_ID_PATTERN.test(source.trackId)) {
      throw new ValidationError("trackId 不合法");
    }
    const bookTitle = cleanTitle(source.bookTitle);
    const trackTitle = cleanTitle(source.trackTitle);
    if (!bookTitle) throw new ValidationError("bookTitle 不合法");
    if (!trackTitle) throw new ValidationError("trackTitle 不合法");
    if (typeof source.trackIndex !== "number" || !Number.isFinite(source.trackIndex)) {
      throw new ValidationError("trackIndex 不合法");
    }
    const trackIndex = Math.round(clampNumber(source.trackIndex, 1, 100000, 1));
    const position = round2(clampNumber(source.position, 0, 1e7, 0));
    const duration = round2(clampNumber(source.duration, 0, 1e7, 0));
    const now = Date.now();
    const history = await this.ensureHistory();
    const index = history.records.findIndex((record) => record.bookId === source.bookId);
    if (index >= 0) {
      const current = history.records[index]!;
      const updated: HistoryRecord = {
        ...current,
        bookTitle,
        trackId: source.trackId,
        trackTitle,
        trackIndex,
        position,
        duration,
        finished: false,
        updatedAt: now,
      };
      history.records.splice(index, 1);
      history.records.unshift(updated);
      await this.persistHistory(history);
      return { record: { ...updated }, created: false };
    }

    const record: HistoryRecord = {
      id: `h-${randomBytes(8).toString("hex")}`,
      bookId: source.bookId,
      bookTitle,
      trackId: source.trackId,
      trackTitle,
      trackIndex,
      position,
      duration,
      finished: false,
      startedAt: now,
      updatedAt: now,
    };
    history.records.unshift(record);
    if (history.records.length > MAX_HISTORY_RECORDS) history.records.length = MAX_HISTORY_RECORDS;
    await this.persistHistory(history);
    return { record: { ...record }, created: true };
  }

  /** 更新某条历史记录的当前曲目 / 位置 / 时长 / 是否听完（只接受合法范围内的数值，忽略未知字段）。 */
  async updateHistory(id: string, input: unknown): Promise<HistoryRecord | null> {
    if (!HISTORY_ID_PATTERN.test(id)) return null;
    if (!input || typeof input !== "object") throw new ValidationError("播放记录内容不合法");
    const source = input as Record<string, unknown>;
    const history = await this.ensureHistory();
    const index = history.records.findIndex((record) => record.id === id);
    if (index < 0) return null;
    const current = history.records[index]!;

    let trackId = current.trackId;
    if (source.trackId !== undefined) {
      if (typeof source.trackId !== "string" || !BOOK_ID_PATTERN.test(source.trackId)) {
        throw new ValidationError("trackId 不合法");
      }
      trackId = source.trackId;
    }
    let trackTitle = current.trackTitle;
    if (source.trackTitle !== undefined) {
      const cleaned = cleanTitle(source.trackTitle);
      if (!cleaned) throw new ValidationError("trackTitle 不合法");
      trackTitle = cleaned;
    }
    let trackIndex = current.trackIndex;
    if (source.trackIndex !== undefined) {
      if (typeof source.trackIndex !== "number" || !Number.isFinite(source.trackIndex)) {
        throw new ValidationError("trackIndex 不合法");
      }
      trackIndex = Math.round(clampNumber(source.trackIndex, 1, 100000, 1));
    }
    let position = current.position;
    if (source.position !== undefined) {
      if (typeof source.position !== "number" || !Number.isFinite(source.position) || source.position < 0) {
        throw new ValidationError("position 不合法");
      }
      position = round2(Math.min(source.position, 1e7));
    }
    let duration = current.duration;
    if (source.duration !== undefined) {
      if (typeof source.duration !== "number" || !Number.isFinite(source.duration) || source.duration < 0) {
        throw new ValidationError("duration 不合法");
      }
      duration = round2(Math.min(source.duration, 1e7));
    }
    const finished = source.finished === undefined ? current.finished : source.finished === true;

    const updated: HistoryRecord = {
      ...current,
      trackId,
      trackTitle,
      trackIndex,
      position,
      duration,
      finished,
      updatedAt: Date.now(),
    };
    // 最近更新的记录排到最前，保证列表按最近收听排序且每本书只出现一次。
    history.records.splice(index, 1);
    history.records.unshift(updated);
    await this.persistHistory(history);
    return { ...updated };
  }

  // ------------------------------ 孤立数据清理 ------------------------------

  /**
   * 清理超过保留期且书籍已不在当前书库中的孤立数据（播放进度、按书跳过设置、播放历史）。
   * 仅删除 updatedAt 早于 cutoff 的条目，避免临时移除 / 重扫目录时丢失仍在保留期内的数据。
   */
  async purgeOrphans(
    validBookIds: Set<string>,
    olderThanMs: number,
  ): Promise<{ progress: number; bookSettings: number; history: number }> {
    const cutoff = Date.now() - olderThanMs;
    let progressRemoved = 0;
    let bookSettingsRemoved = 0;
    let historyRemoved = 0;

    const progress = await this.loadProgress();
    for (const [bookId, entry] of Object.entries(progress.books)) {
      if (validBookIds.has(bookId)) continue;
      if (entry.updatedAt > cutoff) continue;
      delete progress.books[bookId];
      progressRemoved += 1;
    }
    if (progressRemoved > 0) {
      const snapshot = JSON.parse(JSON.stringify(progress)) as ProgressFile;
      await this.enqueueWrite(() => this.writeJsonAtomic(this.progressFile, snapshot));
    }

    const settings = await this.getBookSettings();
    for (const [bookId, entry] of Object.entries(settings.books)) {
      if (validBookIds.has(bookId)) continue;
      if (entry.updatedAt > cutoff) continue;
      delete settings.books[bookId];
      bookSettingsRemoved += 1;
    }
    if (bookSettingsRemoved > 0) {
      const snapshot = JSON.parse(JSON.stringify(settings)) as BookSettingsFile;
      await this.enqueueWrite(() => this.writeJsonAtomic(this.bookSettingsFile, snapshot));
    }

    const history = await this.ensureHistory();
    const kept = history.records.filter((record) => {
      if (validBookIds.has(record.bookId)) return true;
      if (record.updatedAt > cutoff) return true;
      return false;
    });
    if (kept.length !== history.records.length) {
      historyRemoved = history.records.length - kept.length;
      history.records = kept;
      await this.persistHistory(history);
    }

    return { progress: progressRemoved, bookSettings: bookSettingsRemoved, history: historyRemoved };
  }
}
