import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createReadStream } from "node:fs";
import { APP_NAME, AudiobookService, HttpError, normalizeLanguage, resolveUser, type RequestUser } from "./service";
import { AuthService, PORT_SESSION_COOKIE, SESSION_COOKIE, clearSessionCookie } from "./auth";
import { customUidText, LocalUserStore } from "./localUsers";
import { ValidationError } from "./validation";

const RAW_PORT = Number(process.env.PORT);
const PORT = Number.isInteger(RAW_PORT) && RAW_PORT > 0 && RAW_PORT <= 65535 ? RAW_PORT : 5001;
/** 独立 HTTP 端口的监听地址：默认监听所有网卡，供浏览器通过 NAS 地址访问。 */
const HOST = (process.env.HOST || "0.0.0.0").trim() || "0.0.0.0";
const SOCKET_PATH = process.env.SOCKET_PATH || "";
const RAW_PREFIX = (process.env.GATEWAY_PREFIX || "/app/audiobook").trim();
const GATEWAY_PREFIX = RAW_PREFIX === "/" ? "" : "/" + RAW_PREFIX.replace(/^\/+|\/+$/g, "");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");

const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const AUDIO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  flac: "audio/flac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  aac: "audio/aac",
  weba: "audio/webm",
};

function resolvePublicDir(): string {
  const candidates = [
    process.env.FRONTEND_DIST || "",
    path.join(__dirname, "public"),
    path.resolve(__dirname, "..", "..", "frontend", "dist"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, "index.html"))) return path.resolve(candidate);
    } catch {
      // 尝试下一个候选目录
    }
  }
  return path.resolve(candidates[0] || path.join(__dirname, "public"));
}

const PUBLIC_DIR = resolvePublicDir();
const service = new AudiobookService(DATA_DIR);
const localUsers = new LocalUserStore(DATA_DIR);
const auth = new AuthService(DATA_DIR, localUsers);
/** 定时维护间隔：清理过期会话、过期的书库内存快照与残留临时文件。 */
const MAINTENANCE_INTERVAL_MS = 5 * 60 * 1000;
/** 自定义账号登录失败限制：同一用户名 5 分钟内最多失败 8 次。 */
const CUSTOM_LOGIN_WINDOW_MS = 5 * 60 * 1000;
const CUSTOM_LOGIN_MAX_FAILURES = 8;
const customLoginFailures = new Map<string, { count: number; resetAt: number }>();

function customLoginBlocked(key: string): boolean {
  const entry = customLoginFailures.get(key);
  if (!entry) return false;
  if (Date.now() >= entry.resetAt) {
    customLoginFailures.delete(key);
    return false;
  }
  return entry.count >= CUSTOM_LOGIN_MAX_FAILURES;
}

function recordCustomLoginFailure(key: string): void {
  const now = Date.now();
  const entry = customLoginFailures.get(key);
  if (!entry || now >= entry.resetAt) {
    customLoginFailures.set(key, { count: 1, resetAt: now + CUSTOM_LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  if (customLoginFailures.size > 1000) {
    for (const [itemKey, value] of customLoginFailures) {
      if (now >= value.resetAt) customLoginFailures.delete(itemKey);
    }
  }
}

function requireAdmin(user: RequestUser): void {
  if (!user.isAdmin) throw new HttpError(403, "只有管理员可以管理用户");
}

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

/** 当前连接是否来自统一网关的 Unix Socket（仅这类连接可信任网关注入的 NAS 身份头）。 */
function isGatewaySocket(req: http.IncomingMessage): boolean {
  return Boolean(SOCKET_PATH) && req.socket.remoteAddress === undefined && req.socket.remotePort === undefined;
}

/**
 * 解析请求的 NAS 身份：
 * - 统一网关 Socket 连接：信任网关注入的 X-Trim-* 请求头；
 * - 独立 HTTP 端口连接：忽略客户端自带的 X-Trim-*，避免绕过网关伪造 NAS 用户 / 管理员身份。
 *   生产环境下结果为 null（只能用自定义账号登录）；本地开发模式仍返回开发用户。
 */
function requestNasUser(req: http.IncomingMessage): RequestUser | null {
  if (isGatewaySocket(req)) return resolveUser(req.headers);
  return resolveUser({});
}

/** 网关入口与独立端口各用独立会话 Cookie，同一浏览器同时打开两种入口时登录态互不覆盖。 */
function sessionCookieName(req: http.IncomingMessage): string {
  return isGatewaySocket(req) ? SESSION_COOKIE : PORT_SESSION_COOKIE;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let finished = false;
    req.on("data", (chunk: Buffer) => {
      if (finished) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        finished = true;
        reject(new HttpError(413, "请求体过大"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (finished) return;
      finished = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HttpError(400, "请求体不是合法的 JSON"));
      }
    });
    req.on("error", () => {
      if (finished) return;
      finished = true;
      reject(new HttpError(400, "读取请求体失败"));
    });
  });
}

async function serveFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  cacheControl: string,
  contentType?: string,
): Promise<void> {
  const stat = await fsp.stat(filePath);
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": contentType || MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<boolean> {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  // pathname 已在入口处完成一次解码，这里不再二次解码，避免编码绕过。
  const decoded = pathname;
  if (decoded.includes("\u0000") || decoded.includes("\\")) return false;

  const rel = decoded.replace(/^\/+/, "");
  const target = path.resolve(PUBLIC_DIR, rel === "" ? "index.html" : rel);
  // 只允许读取前端构建目录内的文件，防止路径穿越。
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) return false;

  let filePath = target;
  let stat: import("node:fs").Stats | null = null;
  try {
    stat = await fsp.stat(target);
    if (stat.isDirectory()) {
      filePath = path.join(target, "index.html");
      stat = await fsp.stat(filePath);
    }
  } catch {
    stat = null;
  }

  if (!stat || !stat.isFile()) {
    // SPA 回退：没有扩展名的页面路径交给 index.html 处理；带扩展名的资源缺失直接返回 false（404）。
    const lastSegment = rel.split("/").pop() || "";
    if (rel !== "" && lastSegment.includes(".")) return false;
    filePath = path.join(PUBLIC_DIR, "index.html");
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return false;
    }
  }

  const cacheControl = filePath.startsWith(path.join(PUBLIC_DIR, "assets") + path.sep)
    ? "public, max-age=31536000, immutable"
    : "no-cache";
  await serveFile(req, res, filePath, cacheControl);
  return true;
}

/** 按 HTTP Range 规范返回音频片段，支持浏览器拖动进度与断点续播。 */
async function streamAudio(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  ext: string,
  size: number,
): Promise<void> {
  // 音频流禁止浏览器 / 中间缓存落盘：客户端默认不保存音乐文件缓存，仅保留正在播放会话的内存缓冲。
  const baseHeaders: Record<string, string> = {
    "Content-Type": AUDIO_MIME[ext] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
  };

  if (req.method === "HEAD") {
    res.writeHead(200, { ...baseHeaders, "Content-Length": size });
    res.end();
    return;
  }

  let start = 0;
  let end = size - 1;
  let status = 200;

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === "string" && rangeHeader.trim() !== "") {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (match[1] === "" && match[2] === "")) {
      res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    if (match[1] === "") {
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0 || size === 0) {
        res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
        res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
    }
    status = 206;
  }

  if (size === 0) {
    res.writeHead(200, { ...baseHeaders, "Content-Length": 0 });
    res.end();
    return;
  }

  const headers: Record<string, string | number> = { ...baseHeaders, "Content-Length": end - start + 1 };
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  const stream = createReadStream(filePath, { start, end });
  stream.on("error", () => {
    log(`audio stream error: ${(stream as unknown as { path?: string }).path || ""}`);
    res.destroy();
  });
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

/**
 * 认证中间件：需要有效的应用登录会话。
 * - NAS 授权会话：同时校验统一网关转发的 NAS 身份与 uid 绑定关系；
 * - 自定义账号会话：校验账号仍存在（不要求当前请求带 NAS 身份）。
 */
async function requireSessionUser(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<{ user: RequestUser; sid: string } | null> {
  const nasUser = requestNasUser(req);
  const result = await auth.sessionUser(req, nasUser, sessionCookieName(req));
  if ("code" in result) {
    sendJson(res, 401, { error: result.error, code: result.code });
    return null;
  }
  return { user: result.user, sid: result.sid };
}

async function handleApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  subPath: string,
  url: URL,
): Promise<void> {
  const method = (req.method || "GET").toUpperCase();

  if (subPath === "/api/health" && method === "GET") {
    sendJson(res, 200, { ok: true, app: APP_NAME, prefix: GATEWAY_PREFIX || "/", time: Date.now() });
    return;
  }

  // ---------- 登录：飞牛 NAS 授权登录 + 管理员在应用内创建的自定义账号登录 ----------
  if (subPath === "/api/auth/context") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "GET" });
      return;
    }
    const nasUser = requestNasUser(req);
    const context = await auth.context(req, nasUser, sessionCookieName(req));
    sendJson(res, 200, context);
    return;
  }

  if (subPath === "/api/auth/login") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "POST" });
      return;
    }
    const nasUser = requestNasUser(req);
    if (!nasUser) {
      sendJson(res, 401, {
        error: "未获取到飞牛 NAS 授权信息，请从飞牛 fnOS 桌面、手机 App 或已登录飞牛 NAS 的浏览器访问后重试，或改用自定义账号登录",
        code: "NAS_AUTH_REQUIRED",
      });
      return;
    }
    const result = await auth.login(nasUser, sessionCookieName(req));
    log(`login ok uid=${nasUser.uid} mode=${nasUser.mode}`);
    sendJson(res, 200, { ok: true, user: result.user, expiresAt: result.expiresAt }, { "Set-Cookie": result.cookie });
    return;
  }

  if (subPath === "/api/auth/custom-login") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "POST" });
      return;
    }
    const body = await readJsonBody(req);
    const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const username = typeof source.username === "string" ? source.username.trim() : "";
    const password = typeof source.password === "string" ? source.password : "";
    if (!username || !password) {
      sendJson(res, 400, { error: "请输入用户名和密码" });
      return;
    }
    const failKey = username.slice(0, 64).toLowerCase();
    if (customLoginBlocked(failKey)) {
      sendJson(res, 429, { error: "登录尝试次数过多，请 5 分钟后再试", code: "TOO_MANY_ATTEMPTS" });
      return;
    }
    const record = await localUsers.authenticate(username, password);
    if (!record) {
      recordCustomLoginFailure(failKey);
      sendJson(res, 401, { error: "用户名或密码错误", code: "CUSTOM_LOGIN_FAILED" });
      return;
    }
    customLoginFailures.delete(failKey);
    const result = await auth.customLogin(record, sessionCookieName(req));
    log(`custom login ok uid=${record.uid} username=${record.username}`);
    sendJson(res, 200, { ok: true, user: result.user, expiresAt: result.expiresAt }, { "Set-Cookie": result.cookie });
    return;
  }

  if (subPath === "/api/auth/logout") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "POST" });
      return;
    }
    const nasUser = requestNasUser(req);
    const cookieName = sessionCookieName(req);
    await auth.logout(req, cookieName);
    if (nasUser) log(`logout uid=${nasUser.uid}`);
    sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(cookieName) });
    return;
  }

  const session = await requireSessionUser(req, res);
  if (!session) return;
  const { user, sid } = session;
  const store = service.storeFor(user);
  const lang = normalizeLanguage(url.searchParams.get("lang"));
  const segments = subPath.split("/").filter(Boolean); // e.g. ["api", "tracks", "<id>", "stream"]

  if (subPath === "/api/me" && method === "GET") {
    sendJson(res, 200, {
      uid: user.uid,
      username: user.username,
      displayName: user.displayName || user.username,
      isAdmin: user.isAdmin,
      mode: user.mode,
      appName: APP_NAME,
      language: lang,
    });
    return;
  }

  // ---------- 自定义用户管理（仅管理员；NAS 管理员或自定义管理员） ----------
  if (subPath === "/api/users") {
    if (method === "GET") {
      requireAdmin(user);
      sendJson(res, 200, { users: await localUsers.list() });
      return;
    }
    if (method === "POST") {
      requireAdmin(user);
      const body = await readJsonBody(req);
      // 新用户的书库来源 = 当前管理员对应的书库身份（自定义管理员沿用其创建者的来源）。
      const actor =
        user.mode === "custom"
          ? { mode: user.ownerMode === "local" ? ("local" as const) : ("fnos" as const), uid: user.ownerUid ?? user.uid }
          : { mode: user.mode === "local" ? ("local" as const) : ("fnos" as const), uid: user.uid };
      const created = await localUsers.create(body, actor);
      log(`user created id=${created.id} uid=${created.uid} by=${user.uidText}`);
      sendJson(res, 201, { ok: true, user: created });
      return;
    }
    sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "GET, POST" });
    return;
  }

  if (segments[0] === "api" && segments[1] === "users" && segments.length === 3) {
    const targetId = segments[2] ?? "";
    if (method === "PUT") {
      requireAdmin(user);
      if (!/^u-[0-9a-f]{12}$/.test(targetId)) throw new HttpError(404, "用户不存在");
      const body = await readJsonBody(req);
      const updated = await localUsers.update(targetId, body);
      if (!updated) throw new HttpError(404, "用户不存在");
      if (updated.passwordChanged) {
        // 改密后让该账号在其他设备上的会话立即失效；若管理员修改的是自己的账号，保留当前会话。
        const keepSid = user.uidText === customUidText(updated.user.uid) ? sid : null;
        const revoked = await auth.revokeUserSessions(updated.user.uid, keepSid);
        log(`user password changed id=${updated.user.id} revokedSessions=${revoked}`);
      }
      log(`user updated id=${updated.user.id} by=${user.uidText}`);
      sendJson(res, 200, { ok: true, user: updated.user });
      return;
    }
    if (method === "DELETE") {
      requireAdmin(user);
      if (!/^u-[0-9a-f]{12}$/.test(targetId)) throw new HttpError(404, "用户不存在");
      const target = await localUsers.findById(targetId);
      if (!target) throw new HttpError(404, "用户不存在");
      if (user.uidText === customUidText(target.uid)) {
        throw new HttpError(400, "不能删除当前登录的账号");
      }
      const removed = await localUsers.remove(targetId);
      if (!removed) throw new HttpError(404, "用户不存在");
      const revoked = await auth.revokeUserSessions(removed.uid, null);
      await service.removeUserData(customUidText(removed.uid));
      log(`user deleted id=${removed.id} uid=${removed.uid} revokedSessions=${revoked} by=${user.uidText}`);
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "PUT, DELETE" });
    return;
  }

  if (subPath === "/api/library" && method === "GET") {
    const snapshot = await service.getLibrary(user, lang, false);
    sendJson(res, 200, snapshot);
    return;
  }

  if (subPath === "/api/library/refresh" && method === "POST") {
    const snapshot = await service.refreshLibrary(user, lang);
    // 刷新书库后顺带清理该账号早已不在书库中的孤立进度 / 按书设置 / 历史（超过保留期才删除）。
    const purged = await service.purgeOrphansFor(
      user,
      snapshot.books.map((book) => book.id),
    ).catch(() => null);
    if (purged && (purged.progress || purged.bookSettings || purged.history)) {
      log(`refresh purged orphans uid=${user.uidText} progress=${purged.progress} bookSettings=${purged.bookSettings} history=${purged.history}`);
    }
    sendJson(res, 200, snapshot);
    return;
  }

  if (segments[0] === "api" && segments[1] === "folders" && segments.length === 3 && method === "DELETE") {
    await service.removeFolder(user, segments[2] ?? "");
    sendJson(res, 200, { ok: true });
    return;
  }

  if (segments[0] === "api" && segments[1] === "tracks" && segments[3] === "stream" && segments.length === 4) {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "GET, HEAD" });
      return;
    }
    const record = await service.resolveTrackForStream(user, segments[2] ?? "", lang);
    await streamAudio(req, res, record.realPath, record.ext, record.size);
    return;
  }

  if (subPath === "/api/progress" && method === "GET") {
    sendJson(res, 200, await store.getProgress());
    return;
  }

  if (segments[0] === "api" && segments[1] === "progress" && segments.length === 3) {
    const bookId = segments[2] ?? "";
    if (!/^[0-9a-f]{16}$/.test(bookId)) throw new HttpError(404, "书籍不存在");
    if (method === "PUT") {
      const body = await readJsonBody(req);
      const saved = await store.saveProgress(bookId, body);
      sendJson(res, 200, { ok: true, progress: saved });
      return;
    }
    if (method === "DELETE") {
      await store.deleteProgress(bookId);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // ---------- 播放历史（按账号保存在 history.json） ----------
  if (subPath === "/api/history") {
    if (method === "GET") {
      sendJson(res, 200, await store.getHistory());
      return;
    }
    if (method === "POST") {
      const body = await readJsonBody(req);
      const result = await store.addHistory(body);
      sendJson(res, result.created ? 201 : 200, { ok: true, record: result.record, created: result.created });
      return;
    }
    sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "GET, POST" });
    return;
  }

  if (segments[0] === "api" && segments[1] === "history" && segments.length === 3) {
    const recordId = segments[2] ?? "";
    if (!/^h-[0-9a-f]{16}$/.test(recordId)) throw new HttpError(404, "播放记录不存在");
    if (method === "PUT") {
      const body = await readJsonBody(req);
      const updated = await store.updateHistory(recordId, body);
      if (!updated) throw new HttpError(404, "播放记录不存在");
      sendJson(res, 200, { ok: true, record: updated });
      return;
    }
    sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "PUT" });
    return;
  }

  // ---------- 按书籍独立的片头 / 片尾跳过设置 ----------
  if (subPath === "/api/book-settings" && method === "GET") {
    sendJson(res, 200, await store.getBookSettings());
    return;
  }

  if (segments[0] === "api" && segments[1] === "book-settings" && segments.length === 3) {
    const bookId = segments[2] ?? "";
    if (!/^[0-9a-f]{16}$/.test(bookId)) throw new HttpError(404, "书籍不存在");
    if (method === "PUT") {
      const body = await readJsonBody(req);
      const saved = await store.saveBookSettings(bookId, body);
      sendJson(res, 200, { ok: true, settings: saved });
      return;
    }
    if (method === "DELETE") {
      await store.resetBookSettings(bookId);
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 405, { error: "不支持的请求方法" }, { Allow: "PUT, DELETE" });
    return;
  }

  if (subPath === "/api/settings" && method === "GET") {
    sendJson(res, 200, await store.getSettings());
    return;
  }

  if (subPath === "/api/settings" && method === "PUT") {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, settings: await store.saveSettings(body) });
    return;
  }

  sendJson(res, 404, { error: "接口不存在" });
}

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const rawUrl = req.url || "/";
  let url: URL;
  try {
    url = new URL(rawUrl, "http://localhost");
  } catch {
    sendJson(res, 400, { error: "请求地址不合法" });
    return;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendJson(res, 400, { error: "请求地址不合法" });
    return;
  }

  // 浏览器通过独立端口直接访问根路径时跳到应用前缀（前端静态资源与接口均基于 /app/audiobook/）。
  if (pathname === "/" && GATEWAY_PREFIX && !isGatewaySocket(req)) {
    res.writeHead(302, { Location: `${GATEWAY_PREFIX}/`, "Cache-Control": "no-store" });
    res.end();
    return;
  }

  // 统一网关下的请求都带 /app/audiobook 前缀；本地开发时也接受根路径。
  let subPath = pathname;
  if (GATEWAY_PREFIX && (pathname === GATEWAY_PREFIX || pathname.startsWith(GATEWAY_PREFIX + "/"))) {
    subPath = pathname.slice(GATEWAY_PREFIX.length) || "/";
  }

  if (subPath === "/api" || subPath.startsWith("/api/")) {
    handleApi(req, res, subPath, url)
      .catch((error: unknown) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message });
          return;
        }
        if (error instanceof ValidationError) {
          sendJson(res, 400, { error: error.message });
          return;
        }
        log(`unhandled error on ${pathname}: ${error instanceof Error ? error.stack || error.message : String(error)}`);
        sendJson(res, 500, { error: "服务内部错误，请稍后重试" });
      });
    return;
  }

  serveStatic(req, res, subPath)
    .then((served) => {
      if (!served) sendJson(res, 404, { error: "页面不存在" });
    })
    .catch((error: unknown) => {
      log(`static error: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: "静态资源读取失败" });
      else res.destroy();
    });
}

/** 清理 DATA_DIR 下残留的原子写临时文件（*.tmp），例如进程异常退出留下的半成品。 */
async function cleanupStaleTmpFiles(minAgeMs: number): Promise<number> {
  const dirs: string[] = [DATA_DIR, path.join(DATA_DIR, "users")];
  try {
    const userEntries = await fsp.readdir(path.join(DATA_DIR, "users"), { withFileTypes: true });
    for (const entry of userEntries) {
      if (entry.isDirectory()) dirs.push(path.join(DATA_DIR, "users", entry.name));
    }
  } catch {
    // users 目录尚不存在
  }

  const now = Date.now();
  let removed = 0;
  for (const dir of dirs) {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".tmp")) continue;
      const target = path.join(dir, entry.name);
      try {
        const stat = await fsp.stat(target);
        if (now - stat.mtimeMs >= minAgeMs) {
          await fsp.unlink(target);
          removed += 1;
        }
      } catch {
        // 文件可能已被其他请求清理
      }
    }
  }
  return removed;
}

/**
 * 定时维护（启动时一次 + 每 5 分钟）：
 * - 移除过期的书库内存快照（音频与书库文件本身从不缓存到应用目录）；
 * - 清理过期登录会话；
 * - 清理残留的临时写入文件。
 */
async function runMaintenance(reason: string, minAgeMs: number): Promise<void> {
  try {
    const lib = service.maintenance();
    const expiredSessions = await auth.maintenance();
    const tmpFiles = await cleanupStaleTmpFiles(minAgeMs);
    const orphans = reason === "interval" ? await service.purgeOrphans() : { progress: 0, bookSettings: 0, history: 0 };
    const orphanTotal = orphans.progress + orphans.bookSettings + orphans.history;
    if (lib.removedCaches || lib.removedStreams || expiredSessions || tmpFiles || orphanTotal) {
      log(
        `maintenance(${reason}): libraryCache-=${lib.removedCaches} streamCache-=${lib.removedStreams} sessions-=${expiredSessions} tmpFiles-=${tmpFiles} orphans-=${orphanTotal} (progress ${orphans.progress}, bookSettings ${orphans.bookSettings}, history ${orphans.history})`,
      );
    }
  } catch (error) {
    log(`maintenance failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

void runMaintenance("startup", 0);
const maintenanceTimer = setInterval(() => {
  void runMaintenance("interval", 60 * 60 * 1000);
}, MAINTENANCE_INTERVAL_MS);
maintenanceTimer.unref();

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`received ${signal}, shutting down`);
  clearInterval(maintenanceTimer);
  const finish = () => {
    if (SOCKET_PATH) {
      try {
        fs.rmSync(SOCKET_PATH, { force: true });
      } catch {
        // 忽略清理失败
      }
    }
    process.exit(0);
  };
  const listening = servers.filter((item) => item.listening);
  if (listening.length === 0) {
    finish();
    return;
  }
  let closed = 0;
  for (const item of listening) {
    item.close(() => {
      closed += 1;
      if (closed === listening.length) finish();
    });
  }
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("uncaughtException", (error) => {
  log(`uncaughtException: ${error.stack || error.message}`);
});
process.on("unhandledRejection", (reason) => {
  log(`unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
});

/** 启动 HTTP 监听：独立 HTTP 端口（浏览器直接访问）+ 统一网关 Unix Socket（如配置）。 */
const servers: http.Server[] = [];

function onServerError(error: Error): void {
  log(`server error: ${error.message}`);
  process.exit(1);
}

const tcpServer = http.createServer(handleRequest);
servers.push(tcpServer);
tcpServer.on("error", onServerError);
tcpServer.listen(PORT, HOST, () => {
  log(`audiobook server listening on http://${HOST}:${PORT}${GATEWAY_PREFIX || "/"} (public ${PUBLIC_DIR}, data ${DATA_DIR})`);
});

if (SOCKET_PATH) {
  try {
    fs.rmSync(SOCKET_PATH, { force: true });
  } catch {
    // 忽略残留 Socket 清理失败
  }
  const socketServer = http.createServer(handleRequest);
  servers.push(socketServer);
  socketServer.on("error", onServerError);
  socketServer.listen(SOCKET_PATH, () => {
    log(`audiobook server listening on ${SOCKET_PATH} (prefix ${GATEWAY_PREFIX || "/"}, public ${PUBLIC_DIR}, data ${DATA_DIR})`);
  });
}
