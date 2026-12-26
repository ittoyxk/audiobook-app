import type {
  BookPlaybackSettings,
  BookProgress,
  BookSettingsFile,
  BookSettingsRecord,
  CustomUser,
  HistoryFile,
  HistoryRecord,
  HistoryStartInput,
  HistoryUpdateInput,
  Library,
  Me,
  ProgressFile,
  Settings,
} from "./types";

/** Vite base，对应统一网关路径 /app/audiobook/。 */
export const BASE_URL = import.meta.env.BASE_URL || "/app/audiobook/";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface AuthContext {
  /** 当前请求是否带有飞牛 NAS 授权身份（统一网关 Header 或本地开发模式）。 */
  nasAvailable: boolean;
  mode: "fnos" | "local" | "custom" | null;
  username: string;
  displayName: string;
  isAdmin: boolean;
  authenticated: boolean;
  /** 当前登录会话的类型：NAS 授权登录或自定义账号登录。 */
  loginKind: "nas" | "custom" | null;
  expiresAt: number | null;
}

export interface LoginResult {
  ok: boolean;
  user: { uid: number; username: string; displayName?: string; isAdmin: boolean; mode: "fnos" | "local" | "custom" };
  expiresAt: number;
}

export interface CustomUserInput {
  username: string;
  displayName?: string;
  password?: string;
  isAdmin: boolean;
}

export function isAuthError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 401;
}

export function apiUrl(path: string): string {
  return `${BASE_URL}${path.replace(/^\/+/, "")}`;
}

export function currentLang(): string {
  return document.documentElement.lang || navigator.language || "zh-CN";
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
  } catch {
    throw new ApiError(0, "无法连接应用服务，请确认应用正在运行");
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const record = (payload && typeof payload === "object" ? payload : {}) as { error?: unknown; code?: unknown };
    const message = typeof record.error === "string" ? record.error : `请求失败（${response.status}）`;
    const code = typeof record.code === "string" ? record.code : undefined;
    throw new ApiError(response.status, message, code);
  }
  return payload as T;
}

function langQuery(): string {
  return `lang=${encodeURIComponent(currentLang())}`;
}

export const api = {
  /** 查询当前请求的 NAS 身份、自定义账号登录状态与登录会话。 */
  authContext: () => request<AuthContext>("api/auth/context"),
  /** 飞牛 NAS 授权登录（依据统一网关转发的 NAS 身份）。 */
  login: () => request<LoginResult>("api/auth/login", { method: "POST" }),
  /** 自定义账号登录（用户名 + 密码）。 */
  customLogin: (username: string, password: string) =>
    request<LoginResult>("api/auth/custom-login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>("api/auth/logout", { method: "POST" }),

  me: () => request<Me>(`api/me?${langQuery()}`),
  library: () => request<Library>(`api/library?${langQuery()}`),
  refreshLibrary: () =>
    request<Library>(`api/library/refresh?${langQuery()}`, {
      method: "POST",
    }),
  removeFolder: (folderId: string) =>
    request<{ ok: boolean }>(`api/folders/${encodeURIComponent(folderId)}?${langQuery()}`, {
      method: "DELETE",
    }),
  progress: () => request<ProgressFile>("api/progress"),
  saveProgress: (bookId: string, progress: BookProgress) =>
    request<{ ok: boolean }>(`api/progress/${encodeURIComponent(bookId)}`, {
      method: "PUT",
      body: JSON.stringify({
        trackId: progress.trackId,
        trackIndex: progress.trackIndex,
        position: progress.position,
        duration: progress.duration,
        finished: progress.finished,
      }),
    }),
  settings: () => request<Settings>("api/settings"),
  saveSettings: (settings: Settings) =>
    request<{ ok: boolean; settings: Settings }>("api/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    }),

  /** 所有书籍各自的跳过片头 / 片尾设置。 */
  bookSettings: () => request<BookSettingsFile>("api/book-settings"),
  saveBookSettings: (bookId: string, settings: BookPlaybackSettings) =>
    request<{ ok: boolean; settings: BookSettingsRecord }>(`api/book-settings/${encodeURIComponent(bookId)}`, {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  resetBookSettings: (bookId: string) =>
    request<{ ok: boolean }>(`api/book-settings/${encodeURIComponent(bookId)}`, {
      method: "DELETE",
    }),

  /** 播放历史：按账号保存的收听记录（每本书一条最新记录，最近收听在前）。 */
  history: () => request<HistoryFile>("api/history"),
  addHistory: (input: HistoryStartInput) =>
    request<{ ok: boolean; record: HistoryRecord; created: boolean }>("api/history", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateHistory: (id: string, input: HistoryUpdateInput) =>
    request<{ ok: boolean; record: HistoryRecord }>(`api/history/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  /** 自定义用户管理（仅管理员）。 */
  listUsers: () => request<{ users: CustomUser[] }>("api/users"),
  createUser: (input: CustomUserInput) =>
    request<{ ok: boolean; user: CustomUser }>("api/users", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateUser: (id: string, input: Partial<CustomUserInput>) =>
    request<{ ok: boolean; user: CustomUser }>(`api/users/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteUser: (id: string) =>
    request<{ ok: boolean }>(`api/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};

export function streamUrl(trackId: string): string {
  return apiUrl(`api/tracks/${encodeURIComponent(trackId)}/stream?${langQuery()}`);
}
