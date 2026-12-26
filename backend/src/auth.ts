import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { IncomingHttpHeaders } from "node:http";
import type { RequestUser } from "./service";
import { customUidText, type LocalUserRecord, type LocalUserStore } from "./localUsers";

export const SESSION_COOKIE = "audiobook_sid";
/** 独立 HTTP 端口浏览器访问使用的会话 Cookie：与统一网关入口的 Cookie 分开，避免同主机下互相覆盖登录态。 */
export const PORT_SESSION_COOKIE = "audiobook_port_sid";
/** 会话有效期（滑动续期）：7 天。 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_INTERVAL_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 500;
const MAX_SESSIONS_PER_UID = 20;
const UID_TEXT_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

export type SessionKind = "nas" | "custom";

interface SessionRecord {
  kind: SessionKind;
  uid: number;
  uidText: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

interface SessionsFile {
  version: 1;
  sessions: Record<string, SessionRecord>;
}

export interface PublicUser {
  uid: number;
  username: string;
  displayName?: string;
  isAdmin: boolean;
  mode: "fnos" | "local" | "custom";
}

export interface AuthContext {
  /** 当前请求是否带有飞牛 NAS 授权的用户身份（统一网关转发 / 本地开发模式）。 */
  nasAvailable: boolean;
  mode: "fnos" | "local" | "custom" | null;
  username: string;
  displayName: string;
  isAdmin: boolean;
  authenticated: boolean;
  /** 当前登录会话的类型：NAS 授权登录或自定义账号登录。 */
  loginKind: SessionKind | null;
  expiresAt: number | null;
}

export type SessionCheck = { user: RequestUser; sid: string } | { code: string; error: string };

export function publicUser(user: RequestUser): PublicUser {
  return {
    uid: user.uid,
    username: user.username,
    ...(user.displayName ? { displayName: user.displayName } : {}),
    isAdmin: user.isAdmin,
    mode: user.mode,
  };
}

export function sessionUidText(kind: SessionKind, uid: number): string {
  return kind === "custom" ? customUidText(uid) : String(uid);
}

/** 将自定义账号记录转换为请求用户上下文；书库访问以创建者的身份（owner）为准。 */
export function customRequestUser(record: LocalUserRecord): RequestUser {
  return {
    uid: record.uid,
    uidText: customUidText(record.uid),
    username: record.username,
    displayName: record.displayName || record.username,
    isAdmin: record.isAdmin,
    mode: "custom",
    ownerUid: record.ownerUid,
    ownerMode: record.ownerMode,
  };
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function buildSessionCookie(sid: string, maxAgeMs: number, cookieName: string = SESSION_COOKIE): string {
  // 不设置 Secure：NAS 常见为局域网 HTTP 访问，设置后浏览器不会发送 Cookie；Secure 由网关的 HTTPS 提供。
  return `${cookieName}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}

export function clearSessionCookie(cookieName: string = SESSION_COOKIE): string {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export const CLEAR_SESSION_COOKIE = clearSessionCookie(SESSION_COOKIE);

/**
 * 应用自有登录会话：
 * - 会话 ID 为 32 字节随机数，只放在 HttpOnly Cookie 中，前端脚本无法读取；
 * - 服务端按 SID 记录绑定用户（NAS 账号或自定义账号）与有效期，持久化到 DATA_DIR/sessions.json（原子写）；
 * - NAS 会话的身份来自统一网关转发的 X-Trim-* Header；自定义账号会话的身份来自 local-users.json。
 */
export class SessionStore {
  private readonly file: string;
  private readonly dir: string;
  private sessions: Map<string, SessionRecord> | null = null;
  private loading: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataRoot: string) {
    this.dir = dataRoot;
    this.file = path.join(dataRoot, "sessions.json");
  }

  private async load(): Promise<Map<string, SessionRecord>> {
    if (this.sessions) return this.sessions;
    if (!this.loading) {
      this.loading = (async () => {
        const map = new Map<string, SessionRecord>();
        try {
          const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<SessionsFile>;
          const now = Date.now();
          if (raw && raw.version === 1 && raw.sessions && typeof raw.sessions === "object") {
            for (const [sid, value] of Object.entries(raw.sessions)) {
              if (!/^[A-Za-z0-9_-]{20,128}$/.test(sid) || !value || typeof value !== "object") continue;
              const item = value as Partial<SessionRecord>;
              const uid = item.uid;
              const expiresAt = item.expiresAt;
              if (typeof uid !== "number" || !Number.isInteger(uid) || uid < 0) continue;
              if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= now) continue;
              const kind: SessionKind = item.kind === "custom" ? "custom" : "nas";
              const uidText =
                typeof item.uidText === "string" && UID_TEXT_PATTERN.test(item.uidText)
                  ? item.uidText
                  : sessionUidText(kind, uid);
              map.set(sid, {
                kind,
                uid,
                uidText,
                createdAt: typeof item.createdAt === "number" ? item.createdAt : now,
                lastSeenAt: typeof item.lastSeenAt === "number" ? item.lastSeenAt : now,
                expiresAt,
              });
            }
          }
        } catch {
          // 文件不存在或损坏：视为没有登录会话。
        }
        this.sessions = map;
      })().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
    if (!this.sessions) throw new Error("会话存储初始化失败");
    return this.sessions;
  }

  private persist(map: Map<string, SessionRecord>): Promise<void> {
    const snapshot: SessionsFile = { version: 1, sessions: Object.fromEntries(map) };
    const text = JSON.stringify(snapshot, null, 2);
    const task = this.writeChain.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
      await fs.rename(tmp, this.file);
    });
    this.writeChain = task.catch(() => undefined);
    return task;
  }

  async create(kind: SessionKind, uid: number, uidText: string = sessionUidText(kind, uid)): Promise<{ sid: string; expiresAt: number }> {
    const map = await this.load();
    const now = Date.now();
    this.evict(map, now);

    // 同一用户（按存储目录键区分 NAS / 自定义账号）最多保留 MAX_SESSIONS_PER_UID 个会话。
    const own = [...map.entries()].filter(([, record]) => record.uidText === uidText).sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (own.length >= MAX_SESSIONS_PER_UID) {
      const oldest = own.shift();
      if (oldest) map.delete(oldest[0]);
    }

    const sid = crypto.randomBytes(32).toString("base64url");
    const expiresAt = now + SESSION_TTL_MS;
    map.set(sid, { kind, uid, uidText, createdAt: now, lastSeenAt: now, expiresAt });
    await this.persist(map);
    return { sid, expiresAt };
  }

  async verify(sid: string): Promise<SessionRecord | null> {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(sid)) return null;
    const map = await this.load();
    const record = map.get(sid);
    if (!record) return null;
    const now = Date.now();
    if (record.expiresAt <= now) {
      map.delete(sid);
      await this.persist(map).catch(() => undefined);
      return null;
    }
    // 滑动续期：每超过 1 小时访问一次，就延长到 7 天，避免活跃用户被中途登出。
    if (now - record.lastSeenAt > SESSION_RENEW_INTERVAL_MS) {
      record.lastSeenAt = now;
      record.expiresAt = now + SESSION_TTL_MS;
      await this.persist(map).catch(() => undefined);
    }
    return record;
  }

  async destroy(sid: string): Promise<boolean> {
    const map = await this.load();
    if (!map.delete(sid)) return false;
    await this.persist(map).catch(() => undefined);
    return true;
  }

  /** 使某个用户的全部会话失效（可保留当前正在使用的那一个会话）。 */
  async destroyByUidText(uidText: string, exceptSid?: string | null): Promise<number> {
    const map = await this.load();
    let removed = 0;
    for (const [sid, record] of map) {
      if (record.uidText !== uidText) continue;
      if (exceptSid && sid === exceptSid) continue;
      map.delete(sid);
      removed += 1;
    }
    if (removed > 0) await this.persist(map).catch(() => undefined);
    return removed;
  }

  /** 清理过期会话；调用方定期执行，避免文件无限增长。 */
  async purgeExpired(): Promise<number> {
    const map = await this.load();
    const now = Date.now();
    let removed = 0;
    for (const [sid, record] of map) {
      if (record.expiresAt <= now) {
        map.delete(sid);
        removed += 1;
      }
    }
    if (removed > 0) await this.persist(map).catch(() => undefined);
    return removed;
  }

  /** 清理已不存在的自定义账号遗留的会话（例如文件被手工编辑）。 */
  async purgeOrphanCustom(validUids: Set<number>): Promise<number> {
    const map = await this.load();
    let removed = 0;
    for (const [sid, record] of map) {
      if (record.kind === "custom" && !validUids.has(record.uid)) {
        map.delete(sid);
        removed += 1;
      }
    }
    if (removed > 0) await this.persist(map).catch(() => undefined);
    return removed;
  }

  private evict(map: Map<string, SessionRecord>, now: number): void {
    for (const [sid, record] of map) {
      if (record.expiresAt <= now) map.delete(sid);
    }
    while (map.size >= MAX_SESSIONS) {
      let oldestSid: string | null = null;
      let oldestSeen = Number.POSITIVE_INFINITY;
      for (const [sid, record] of map) {
        if (record.lastSeenAt < oldestSeen) {
          oldestSeen = record.lastSeenAt;
          oldestSid = sid;
        }
      }
      if (!oldestSid) break;
      map.delete(oldestSid);
    }
  }
}

/**
 * 登录鉴权：
 * - NAS 授权登录：nasUser 由统一网关转发的 Header 解析而来（本地开发模式除外），会话绑定 NAS uid；
 * - 自定义账号登录：用户名 + 密码（scrypt 哈希校验），会话绑定本地用户 uid，不依赖 NAS 登录态。
 */
export class AuthService {
  readonly sessions: SessionStore;
  private readonly users: LocalUserStore;

  constructor(dataRoot: string, users: LocalUserStore) {
    this.sessions = new SessionStore(dataRoot);
    this.users = users;
  }

  async context(
    req: { headers: IncomingHttpHeaders },
    nasUser: RequestUser | null,
    cookieName: string = SESSION_COOKIE,
  ): Promise<AuthContext> {
    const sid = readCookie(req.headers.cookie, cookieName);
    let authenticated = false;
    let expiresAt: number | null = null;
    let loginKind: SessionKind | null = null;
    let mode: AuthContext["mode"] = null;
    let username = "";
    let displayName = "";
    let isAdmin = false;

    if (sid) {
      const record = await this.sessions.verify(sid);
      if (record) {
        if (record.kind === "custom") {
          const local = await this.users.findByUid(record.uid);
          if (local) {
            authenticated = true;
            expiresAt = record.expiresAt;
            loginKind = "custom";
            mode = "custom";
            username = local.username;
            displayName = local.displayName || local.username;
            isAdmin = local.isAdmin;
          } else {
            await this.sessions.destroy(sid).catch(() => undefined);
          }
        } else if (nasUser && record.uid === nasUser.uid) {
          authenticated = true;
          expiresAt = record.expiresAt;
          loginKind = "nas";
          mode = nasUser.mode;
          username = nasUser.username;
          displayName = nasUser.displayName || nasUser.username;
          isAdmin = nasUser.isAdmin;
        }
      }
    }

    if (!authenticated && nasUser) {
      // 未登录时仍然返回当前请求的 NAS 身份，便于登录页展示“可登录”的账号。
      mode = nasUser.mode;
      username = nasUser.username;
      displayName = nasUser.displayName || nasUser.username;
      isAdmin = nasUser.isAdmin;
    }

    return {
      nasAvailable: Boolean(nasUser),
      mode,
      username,
      displayName,
      isAdmin,
      authenticated,
      loginKind,
      expiresAt,
    };
  }

  /** 飞牛 NAS 授权登录：依据统一网关转发的 NAS 身份创建会话。 */
  async login(
    nasUser: RequestUser,
    cookieName: string = SESSION_COOKIE,
  ): Promise<{ cookie: string; expiresAt: number; user: PublicUser }> {
    const { sid, expiresAt } = await this.sessions.create("nas", nasUser.uid, nasUser.uidText);
    return { cookie: buildSessionCookie(sid, SESSION_TTL_MS, cookieName), expiresAt, user: publicUser(nasUser) };
  }

  /** 自定义账号登录：用户名与密码校验通过后创建会话，不要求 NAS 登录态。 */
  async customLogin(
    record: LocalUserRecord,
    cookieName: string = SESSION_COOKIE,
  ): Promise<{ cookie: string; expiresAt: number; user: PublicUser }> {
    const user = customRequestUser(record);
    const { sid, expiresAt } = await this.sessions.create("custom", record.uid, user.uidText);
    return { cookie: buildSessionCookie(sid, SESSION_TTL_MS, cookieName), expiresAt, user: publicUser(user) };
  }

  async sessionUser(
    req: { headers: IncomingHttpHeaders },
    nasUser: RequestUser | null,
    cookieName: string = SESSION_COOKIE,
  ): Promise<SessionCheck> {
    const sid = readCookie(req.headers.cookie, cookieName);
    if (!sid) return { code: "LOGIN_REQUIRED", error: "请先登录" };
    const record = await this.sessions.verify(sid);
    if (!record) return { code: "LOGIN_REQUIRED", error: "登录状态已失效，请重新登录" };

    if (record.kind === "custom") {
      const local = await this.users.findByUid(record.uid);
      if (!local) {
        await this.sessions.destroy(sid).catch(() => undefined);
        return { code: "LOGIN_REQUIRED", error: "自定义账号不存在或已被删除，请重新登录" };
      }
      return { user: customRequestUser(local), sid };
    }

    if (!nasUser) {
      return {
        code: "NAS_AUTH_REQUIRED",
        error: "未获取到飞牛 NAS 登录态，请从飞牛 fnOS、手机 App 或已登录的浏览器访问，或改用自定义账号登录",
      };
    }
    if (record.uid !== nasUser.uid) {
      return { code: "SESSION_USER_MISMATCH", error: "检测到 NAS 账号已切换，请重新登录" };
    }
    return { user: nasUser, sid };
  }

  async logout(req: { headers: IncomingHttpHeaders }, cookieName: string = SESSION_COOKIE): Promise<void> {
    const sid = readCookie(req.headers.cookie, cookieName);
    if (sid) await this.sessions.destroy(sid);
  }

  /** 使某个自定义账号的全部会话立即失效；exceptSid 用于保留管理员修改自己密码时的当前会话。 */
  async revokeUserSessions(uid: number, exceptSid?: string | null): Promise<number> {
    return this.sessions.destroyByUidText(customUidText(uid), exceptSid);
  }

  async maintenance(): Promise<number> {
    const expired = await this.sessions.purgeExpired();
    const users = await this.users.list();
    const orphans = await this.sessions.purgeOrphanCustom(new Set(users.map((user) => user.uid)));
    return expired + orphans;
  }
}
