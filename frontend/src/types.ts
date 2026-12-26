export interface Track {
  id: string;
  title: string;
  index: number;
  size: number;
  ext: string;
}

export interface Book {
  id: string;
  title: string;
  group: string;
  folderId: string;
  tracks: Track[];
  totalSize: number;
}

export interface Folder {
  id: string;
  label: string;
  bookCount: number;
  trackCount: number;
}

export interface Library {
  mode: "fnos" | "local";
  books: Book[];
  folders: Folder[];
  scannedAt: number;
  totalTracks: number;
  truncated: boolean;
}

export type UserMode = "fnos" | "local" | "custom";

export interface Me {
  uid: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  mode: UserMode;
  appName: string;
  language: string;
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

/** 全局播放偏好（与书籍无关）。 */
export interface Settings {
  seekStepSec: number;
  rate: number;
}

/** 单本书独立的跳过片头 / 片尾设置（每本书互不影响）。 */
export interface BookPlaybackSettings {
  skipHeadSec: number;
  skipTailSec: number;
}

export interface BookSettingsRecord extends BookPlaybackSettings {
  updatedAt: number;
}

export interface BookSettingsFile {
  version: 1;
  books: Record<string, BookSettingsRecord>;
}

/** 自定义用户（管理员在应用内创建，可使用用户名 + 密码登录）。 */
export interface CustomUser {
  id: string;
  uid: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  ownerMode: "fnos" | "local";
  ownerUid: number;
  createdAt: number;
  updatedAt: number;
}

/** 一条播放历史记录（每本书只保留最新一条：当前听到的集数与秒数，按账号保存在服务端 history.json）。 */
export interface HistoryRecord {
  id: string;
  bookId: string;
  bookTitle: string;
  trackId: string;
  trackTitle: string;
  /** 在所属书籍中的集数，从 1 开始。 */
  trackIndex: number;
  position: number;
  duration: number;
  finished: boolean;
  startedAt: number;
  updatedAt: number;
}

export interface HistoryFile {
  version: 1;
  /** 每本书最多一条记录，按最近更新时间倒序排列。 */
  records: HistoryRecord[];
}

/** 开始播放某本书时提交：该书已有记录则就地更新，无则新建。 */
export interface HistoryStartInput {
  bookId: string;
  bookTitle: string;
  trackId: string;
  trackTitle: string;
  trackIndex: number;
  position: number;
  duration: number;
  finished?: boolean;
}

/** 更新当前书籍历史记录的播放状态（曲目 / 位置 / 是否听完）。 */
export interface HistoryUpdateInput {
  trackId?: string;
  trackTitle?: string;
  trackIndex?: number;
  position?: number;
  duration?: number;
  finished?: boolean;
}

export interface Queue {
  bookId: string;
  bookTitle: string;
  tracks: Track[];
}
