import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type { BookInfo, FolderInfo, LibrarySnapshot, TrackInfo, TrackRecord } from "./types";

/** 浏览器可直接播放的音频格式（常见有声书格式）。 */
export const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".m4a",
  ".m4b",
  ".flac",
  ".wav",
  ".ogg",
  ".opus",
  ".aac",
  ".weba",
]);

/** 单本书目录内允许继续向下查找音频的最大目录层数（第一级书籍目录本身为第 0 层）。 */
const MAX_DEPTH = 8;
const MAX_FILES_PER_ROOT = 20000;

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

/** 生成稳定的十六进制 ID（仅用于前后端之间的不透明标识，不作为安全凭据）。 */
export function hashId(...parts: string[]): string {
  return crypto.createHash("sha1").update(parts.join("\u0000")).digest("hex").slice(0, 16);
}

/** 判断 child 是否严格位于 parent 目录内部（两者都应是已解析的真实路径）。 */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export interface RootSpec {
  folderId: string;
  rawPath: string;
  label: string;
}

interface RawAudio {
  real: string;
  /** 相对书库根目录的路径，统一使用 `/` 分隔：`<书名>/<书内相对路径>`。 */
  rel: string;
  /** 所属书籍：授权根目录下的第一级目录名。 */
  book: string;
  size: number;
}

interface RootScan {
  files: RawAudio[];
  truncated: boolean;
}

/**
 * 扫描单个授权书库根目录：
 * - 只把根目录下直接出现的第一级文件夹当作一本书，书名为该文件夹名；
 * - 第一级文件夹内部如果还有子目录，只读取其中的音频文件，子目录层级不再参与书名归类；
 * - 根目录下的散落音频、隐藏文件 / 文件夹、非音频文件与符号链接逃逸一律忽略。
 */
async function scanRoot(rootReal: string): Promise<RootScan> {
  const files: RawAudio[] = [];
  const seenFiles = new Set<string>();
  const seenBooks = new Set<string>();
  let truncated = false;

  let topEntries: import("node:fs").Dirent[];
  try {
    topEntries = await fs.readdir(rootReal, { withFileTypes: true });
  } catch {
    return { files, truncated };
  }
  topEntries.sort((a, b) => naturalCompare(a.name, b.name));

  async function visitBook(
    bookName: string,
    bookReal: string,
    dirAbs: string,
    innerRel: string,
    depth: number,
  ): Promise<void> {
    if (depth > MAX_DEPTH || truncated) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => naturalCompare(a.name, b.name));

    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith(".")) continue;

      const abs = path.join(dirAbs, entry.name);
      const inner = innerRel ? `${innerRel}/${entry.name}` : entry.name;

      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      // 符号链接可能指向书库或本书目录之外，必须按真实路径校验边界。
      if (!isInside(bookReal, real)) continue;

      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(real);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        // 书籍目录内部的子目录只用于继续查找音频，不改变书名。
        await visitBook(bookName, bookReal, real, inner, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (!AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      if (seenFiles.has(real)) continue;

      if (files.length >= MAX_FILES_PER_ROOT) {
        truncated = true;
        return;
      }
      seenFiles.add(real);
      files.push({ real, rel: `${bookName}/${inner}`, book: bookName, size: stat.size });
    }
  }

  for (const entry of topEntries) {
    if (truncated) break;
    if (entry.name.startsWith(".")) continue;

    const abs = path.join(rootReal, entry.name);
    let real: string;
    try {
      real = await fs.realpath(abs);
    } catch {
      continue;
    }
    // 第一级目录同样不能通过符号链接逃逸出授权根目录。
    if (!isInside(rootReal, real)) continue;

    let stat: import("node:fs").Stats;
    try {
      stat = await fs.stat(real);
    } catch {
      continue;
    }
    // 只有第一级文件夹才是一本书；根目录下的普通音频文件不再单独成书。
    if (!stat.isDirectory()) continue;
    if (seenBooks.has(real)) continue;
    seenBooks.add(real);

    await visitBook(entry.name, real, real, "", 0);
  }

  return { files, truncated };
}

export interface BuildResult {
  snapshot: LibrarySnapshot;
  tracks: Map<string, TrackRecord>;
}

/**
 * 构建某个用户的书库快照。
 *
 * 归类规则：
 * - 授权根目录下的第一级文件夹就是书名，例如 根目录/《三体》/01.mp3 → 书名《三体》；
 * - 第一级文件夹内再有子目录时，只读取其中的音频文件并归入同一本书，忽略子目录名
 *   （例如 根目录/《三体》/第二部/01.mp3 仍属于《三体》）；
 * - 根目录下的散落音频不参与归类；所有音频按书内相对路径自然排序为各集。
 *
 * @param checkReadable 由调用方注入的权限检查函数，返回当前用户可读的真实路径集合。
 */
export async function buildLibrary(
  mode: "fnos" | "local",
  roots: RootSpec[],
  checkReadable: (realPaths: string[]) => Promise<Set<string>>,
): Promise<BuildResult> {
  const tracks = new Map<string, TrackRecord>();
  const bookAccumulator = new Map<
    string,
    { id: string; title: string; firstIndex: number; folderId: string; files: Array<RawAudio & { trackId: string }> }
  >();
  const bookCountByFolder = new Map<string, number>();
  const trackCountByFolder = new Map<string, number>();
  const globalSeen = new Set<string>();
  let truncated = false;
  let bookOrder = 0;

  for (const root of roots) {
    const rawPath = root.rawPath;
    if (!rawPath || rawPath.includes("\u0000") || !path.isAbsolute(rawPath)) continue;

    let rootReal: string;
    try {
      rootReal = await fs.realpath(rawPath);
      const stat = await fs.stat(rootReal);
      if (!stat.isDirectory()) continue;
    } catch {
      // 目录已不存在或不可访问：保留在授权列表中，但书籍数为 0。
      continue;
    }

    const scanned = await scanRoot(rootReal);
    if (scanned.truncated) truncated = true;

    const candidates: RawAudio[] = [];
    for (const file of scanned.files) {
      if (globalSeen.has(file.real)) continue;
      globalSeen.add(file.real);
      candidates.push(file);
    }
    if (candidates.length === 0) continue;

    // 返回书籍列表、内容预览前，必须按当前使用用户检查文件权限。
    const readable = await checkReadable(candidates.map((file) => file.real));

    for (const file of candidates) {
      if (!readable.has(file.real)) continue;

      const ext = path.extname(file.rel).toLowerCase();
      const bookKey = `d:${file.book}`;
      const key = `${rootReal}\u0000${bookKey}`;
      let book = bookAccumulator.get(key);
      if (!book) {
        book = {
          id: hashId("book", rootReal, bookKey),
          title: file.book,
          firstIndex: bookOrder,
          folderId: root.folderId,
          files: [],
        };
        bookOrder += 1;
        bookAccumulator.set(key, book);
        bookCountByFolder.set(root.folderId, (bookCountByFolder.get(root.folderId) ?? 0) + 1);
      }

      const trackId = hashId("track", rootReal, file.rel);
      book.files.push({ ...file, trackId });
      trackCountByFolder.set(root.folderId, (trackCountByFolder.get(root.folderId) ?? 0) + 1);

      tracks.set(trackId, {
        trackId,
        bookId: book.id,
        realPath: file.real,
        rootReal,
        size: file.size,
        ext: ext.slice(1),
      });
    }
  }

  const books: Array<BookInfo & { firstIndex: number }> = [];
  for (const book of bookAccumulator.values()) {
    if (book.files.length === 0) continue;
    const sorted = [...book.files].sort((a, b) => naturalCompare(a.rel, b.rel));
    const trackInfos: TrackInfo[] = sorted.map((file, position) => {
      const ext = path.extname(file.rel).toLowerCase();
      const baseName = file.rel.split("/").pop() ?? file.rel;
      return {
        id: file.trackId,
        title: baseName.slice(0, baseName.length - ext.length) || baseName,
        index: position + 1,
        size: file.size,
        ext: ext.slice(1),
      };
    });
    books.push({
      id: book.id,
      title: book.title,
      group: "",
      folderId: book.folderId,
      tracks: trackInfos,
      totalSize: sorted.reduce((sum, file) => sum + file.size, 0),
      firstIndex: book.firstIndex,
    });
  }

  books.sort((a, b) => naturalCompare(a.title, b.title) || a.firstIndex - b.firstIndex || a.id.localeCompare(b.id));

  const folders: FolderInfo[] = roots.map((root) => ({
    id: root.folderId,
    label: root.label,
    bookCount: bookCountByFolder.get(root.folderId) ?? 0,
    trackCount: trackCountByFolder.get(root.folderId) ?? 0,
  }));

  const snapshot: LibrarySnapshot = {
    mode,
    books: books.map(({ firstIndex: _firstIndex, ...book }) => book),
    folders,
    scannedAt: Date.now(),
    totalTracks: books.reduce((sum, book) => sum + book.tracks.length, 0),
    truncated,
  };

  return { snapshot, tracks };
}
