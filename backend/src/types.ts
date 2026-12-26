export interface TrackInfo {
  id: string;
  title: string;
  /** 在所属书籍中的播放顺序，从 1 开始。 */
  index: number;
  size: number;
  ext: string;
}

export interface BookInfo {
  id: string;
  title: string;
  /** 书籍所在的多级目录前缀（例如 作者名），没有时为空字符串。 */
  group: string;
  folderId: string;
  tracks: TrackInfo[];
  totalSize: number;
}

export interface FolderInfo {
  id: string;
  /** 面向用户的语义化路径，不展示 /vol1/... 内部路径。 */
  label: string;
  bookCount: number;
  trackCount: number;
}

export interface LibrarySnapshot {
  mode: "fnos" | "local";
  books: BookInfo[];
  folders: FolderInfo[];
  scannedAt: number;
  totalTracks: number;
  /** 是否因为目录内音频过多而截断。 */
  truncated: boolean;
}

/** 后端内部持有的音频文件索引；路径只保存在服务端，不下发前端。 */
export interface TrackRecord {
  trackId: string;
  bookId: string;
  /** 扫描时解析出的真实绝对路径。 */
  realPath: string;
  /** 所属书库根目录的真实绝对路径，用于访问前做目录边界校验。 */
  rootReal: string;
  size: number;
  ext: string;
}

export interface BookProgress {
  trackId: string;
  trackIndex: number;
  position: number;
  duration: number;
  updatedAt: number;
  finished: boolean;
}

export interface ProgressFile {
  version: 1;
  books: Record<string, BookProgress>;
}

/** 单本书独立的跳过片头 / 片尾设置（每本书互不影响）。 */
export interface BookPlaybackSettings {
  /** 自动跳过的片头秒数，0 表示不跳过。 */
  skipHeadSec: number;
  /** 到片尾前自动切下一集的秒数，0 表示不跳过。 */
  skipTailSec: number;
}

export interface BookSettingsRecord extends BookPlaybackSettings {
  updatedAt: number;
}

export interface BookSettingsFile {
  version: 1;
  books: Record<string, BookSettingsRecord>;
}

/** 一条播放历史记录：每本书只保留一条，记录当前听到的集数（曲目）与秒数，随播放进展更新。 */
export interface HistoryRecord {
  /** 记录 ID，`h-` + 16 位十六进制。 */
  id: string;
  bookId: string;
  /** 播放时的书名快照，书库变化后仍可展示历史。 */
  bookTitle: string;
  trackId: string;
  trackTitle: string;
  /** 在所属书籍中的集数，从 1 开始。 */
  trackIndex: number;
  position: number;
  duration: number;
  finished: boolean;
  /** 该书首次开始收听的记录时间（epoch ms）。 */
  startedAt: number;
  /** 最近一次播放 / 更新记录的时间（epoch ms）。 */
  updatedAt: number;
}

export interface HistoryFile {
  version: 1;
  /** 每本书最多一条记录，按最近更新时间倒序排列。 */
  records: HistoryRecord[];
}

/** 全局播放偏好（与书籍无关）。片头 / 片尾已改为按书籍保存，见 BookSettingsFile。 */
export interface UserSettings {
  /** 快进 / 快退按钮的步长秒数。 */
  seekStepSec: number;
  /** 默认播放倍速。 */
  rate: number;
}
