/**
 * 本地集成冒烟测试（第三轮：pnpm / 自定义用户 CRUD 与登录 / 按书籍独立的跳过片头尾）：
 * 1. 生成临时有声书目录（真实可播放的 WAV、一级书名目录、书内子目录、隐藏文件、非音频文件等）
 * 2. 以本地开发模式启动编译后的后端服务（含一个“无 NAS 身份”的对照实例）
 * 3. 验证：未登录 401、NAS 授权登录、会话 Cookie、退出登录、书架扫描分组、
 *    Range 流媒体与禁止缓存响应头、进度 / 全局设置、按书籍独立的 book-settings、
 *    自定义用户新增 / 修改 / 删除 / 登录 / 权限隔离 / 会话失效、路径穿越、启动清理临时文件
 *
 * 运行：pnpm run test:smoke
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "backend", "dist", "server.js");
const frontendDist = path.join(root, "frontend", "dist");
const PORT = Number(process.env.SMOKE_PORT || 5099);
const BASE = `http://127.0.0.1:${PORT}/app/audiobook`;
const NO_NAS_PORT = PORT + 1;
const NO_NAS_BASE = `http://127.0.0.1:${NO_NAS_PORT}/app/audiobook`;

if (!fs.existsSync(serverEntry)) {
  console.error("未找到后端编译产物，请先运行 pnpm run build:backend 或 pnpm run build");
  process.exit(1);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "audiobook-smoke-"));
const libraryRoot = path.join(tmpRoot, "书库A");
const dataDir = path.join(tmpRoot, "data");

/** 生成 8kHz 16bit 单声道正弦波 WAV，时长可控制。 */
function writeWav(filePath, seconds, freq = 440) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sampleRate = 8000;
  const samples = Math.floor(sampleRate * seconds);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 8000);
    buffer.writeInt16LE(value, 44 + i * 2);
  }
  fs.writeFileSync(filePath, buffer);
  return buffer.length;
}

// ---------- 构造测试书库 ----------
const wavSizes = {};
wavSizes.santi1 = writeWav(path.join(libraryRoot, "三体", "第1集 科学边界.wav"), 2.0, 440);
wavSizes.santi2 = writeWav(path.join(libraryRoot, "三体", "第2集 射手与农场主.wav"), 2.0, 523);
writeWav(path.join(libraryRoot, "三体", "第10集 尾声.wav"), 1.5, 659);
writeWav(path.join(libraryRoot, "平凡的世界", "01 黄土高原.wav"), 1.0, 392);
writeWav(path.join(libraryRoot, "平凡的世界", "02 少安.wav"), 1.0, 494);
// 根目录散落音频：按新规则不再单独成书，应被忽略
writeWav(path.join(libraryRoot, "单篇故事.wav"), 1.0, 330);
// 书内子目录：只读取其中的音频并归入《白夜行》，子目录名“作者B”不作为书名或分组
writeWav(path.join(libraryRoot, "白夜行", "作者B", "01 序章.wav"), 1.0, 587);
fs.mkdirSync(path.join(libraryRoot, "空目录"), { recursive: true });
fs.mkdirSync(path.join(libraryRoot, ".hidden"), { recursive: true });
writeWav(path.join(libraryRoot, ".hidden", "秘密.wav"), 0.5);
fs.writeFileSync(path.join(libraryRoot, "说明.txt"), "不是音频");
fs.writeFileSync(path.join(libraryRoot, "三体", "封面.jpg"), "fake image");

// 启动前放置一个模拟异常退出遗留的 *.tmp，验证启动清理会移除它
const staleTmp = path.join(dataDir, "users", "1000", "progress.json.stale.tmp");
fs.mkdirSync(path.dirname(staleTmp), { recursive: true });
fs.writeFileSync(staleTmp, "partial-write");

function spawnServer(port, extraEnv) {
  return spawn(process.execPath, [serverEntry], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GATEWAY_PREFIX: "/app/audiobook",
      SOCKET_PATH: "",
      FRONTEND_DIST: frontendDist,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const server = spawnServer(PORT, {
  DATA_DIR: dataDir,
  AUDIOBOOK_DEV_DIRS: libraryRoot,
  AUDIOBOOK_DEV_UID: "1000",
});
let serverLog = "";
server.stdout.on("data", (chunk) => {
  serverLog += chunk.toString();
});
server.stderr.on("data", (chunk) => {
  serverLog += chunk.toString();
});

// 对照实例：没有 NAS 授权身份、没有本地开发书库 → NAS 登录必须失败
const noNasDataDir = path.join(tmpRoot, "no-nas-data");
const noNasServer = spawnServer(NO_NAS_PORT, {
  DATA_DIR: noNasDataDir,
  AUDIOBOOK_DEV_DIRS: "",
});
let noNasLog = "";
noNasServer.stdout.on("data", (chunk) => {
  noNasLog += chunk.toString();
});
noNasServer.stderr.on("data", (chunk) => {
  noNasLog += chunk.toString();
});

async function waitFor(url, label) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // 继续等待
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`${label} 未在预期时间内启动：\n${serverLog}\n${noNasLog}`);
}

/** 通过 Unix Socket / Windows 命名管道发送 HTTP 请求并读取完整响应。 */
function httpBySocket(socketPath, pathname, options = {}) {
  const method = options.method || "GET";
  const headers = options.headers || {};
  const body = options.body || "";
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: pathname, method, headers }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => {
        const setCookies = res.headers["set-cookie"];
        resolve({
          status: res.statusCode,
          headers: res.headers,
          setCookie: Array.isArray(setCookies) ? setCookies[0] || "" : setCookies || "",
          body: data,
        });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
}

let sessionCookie = "";

function cookieHeader(cookie) {
  return cookie ? { Cookie: cookie } : {};
}

async function authFetch(pathname, init = {}) {
  const headers = { ...(init.headers || {}), ...cookieHeader(sessionCookie) };
  return fetch(`${BASE}${pathname}`, { ...init, headers });
}

function as(cookie, pathname, init = {}) {
  const headers = { ...(init.headers || {}), ...cookieHeader(cookie) };
  return fetch(`${BASE}${pathname}`, { ...init, headers });
}

function jsonInit(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function extractSessionCookie(res) {
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  const line = setCookies.find((item) => item.startsWith("audiobook_sid=") || item.startsWith("audiobook_port_sid="));
  return { line: line || "", cookie: line ? line.split(";")[0] : "" };
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

try {
  await waitFor(`${BASE}/api/health`, "主服务");
  await waitFor(`${NO_NAS_BASE}/api/health`, "无 NAS 对照服务");
  console.log(`服务已启动：${BASE}`);

  let library;
  let santi;
  let pingfan;

  await check("健康检查走网关前缀与根路径均可用（无需登录）", async () => {
    const viaPrefix = await fetch(`${BASE}/api/health`);
    assert.equal(viaPrefix.status, 200);
    const viaRoot = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    assert.equal(viaRoot.status, 200);
    const body = await viaPrefix.json();
    assert.equal(body.ok, true);
    assert.equal(body.prefix, "/app/audiobook");
  });

  await check("独立端口访问：根路径 302 跳转到 /app/audiobook/，浏览器可直接打开应用页面", async () => {
    const origin = `http://127.0.0.1:${PORT}`;
    const rootRes = await fetch(`${origin}/`, { redirect: "manual" });
    assert.equal(rootRes.status, 302, "独立端口访问 / 应跳转到应用前缀");
    assert.equal(rootRes.headers.get("location"), "/app/audiobook/");
    assert.match(rootRes.headers.get("cache-control") || "", /no-store/);

    // 跟随跳转可拿到完整前端页面（静态资源使用 /app/audiobook/ 绝对前缀）
    const page = await fetch(`${origin}/`, { redirect: "follow" });
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") || "", /text\/html/);
    const html = await page.text();
    assert.ok(html.includes("/app/audiobook/assets/"), "页面应引用 /app/audiobook/ 下的静态资源");

    // 前缀路径（不带尾斜杠 / 带尾斜杠）也可直接访问
    assert.equal((await fetch(`${BASE}`)).status, 200);
    assert.equal((await fetch(`${BASE}/`)).status, 200);
    // 独立端口上的健康检查（带前缀与根路径均可用）
    assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    assert.equal((await fetch(`${BASE}/api/health`)).status, 200);
  });

  await check("双监听：同一进程同时提供独立 HTTP 端口与统一网关 Socket", async () => {
    const dualPort = PORT + 2;
    const dualDataDir = path.join(tmpRoot, "dual-data");
    const dualSocket =
      process.platform === "win32" ? `\\\\.\\pipe\\audiobook-smoke-${process.pid}` : path.join(tmpRoot, "dual.sock");
    const dualServer = spawnServer(dualPort, {
      DATA_DIR: dualDataDir,
      AUDIOBOOK_DEV_DIRS: libraryRoot,
      SOCKET_PATH: dualSocket,
    });
    let dualLog = "";
    dualServer.stdout.on("data", (chunk) => {
      dualLog += chunk.toString();
    });
    dualServer.stderr.on("data", (chunk) => {
      dualLog += chunk.toString();
    });
    try {
      let tcpHealth = null;
      let socketHealth = null;
      for (let i = 0; i < 60 && !(tcpHealth && socketHealth); i += 1) {
        if (!tcpHealth) {
          try {
            const res = await fetch(`http://127.0.0.1:${dualPort}/app/audiobook/api/health`);
            if (res.status === 200) tcpHealth = await res.json();
          } catch {
            // 继续等待
          }
        }
        if (!socketHealth) {
          try {
            const res = await httpBySocket(dualSocket, "/app/audiobook/api/health");
            if (res.status === 200) socketHealth = JSON.parse(res.body);
          } catch {
            // 继续等待
          }
        }
        if (!(tcpHealth && socketHealth)) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      assert.ok(tcpHealth && tcpHealth.ok === true, `独立端口监听未就绪：${dualLog}`);
      assert.ok(socketHealth && socketHealth.ok === true, `网关 Socket 监听未就绪：${dualLog}`);
      assert.ok(dualLog.includes("listening on http://0.0.0.0:"), "应记录独立端口监听日志");
      assert.ok(dualLog.includes(`listening on ${dualSocket}`), "应记录网关 Socket 监听日志");

      // 独立端口根路径跳转；Socket 上的请求（网关）不受影响
      const root = await fetch(`http://127.0.0.1:${dualPort}/`, { redirect: "manual" });
      assert.equal(root.status, 302);
      assert.equal(root.headers.get("location"), "/app/audiobook/");

      // 网关 Socket 与独立端口使用不同的会话 Cookie 名，同一浏览器两边登录不会互相覆盖
      const socketLogin = await httpBySocket(dualSocket, "/app/audiobook/api/auth/login", { method: "POST" });
      assert.equal(socketLogin.status, 200);
      assert.ok(socketLogin.setCookie.startsWith("audiobook_sid="), `网关 Cookie 名错误：${socketLogin.setCookie}`);
      const tcpLogin = await fetch(`http://127.0.0.1:${dualPort}/app/audiobook/api/auth/login`, { method: "POST" });
      assert.equal(tcpLogin.status, 200);
      const tcpSetCookie = tcpLogin.headers.getSetCookie
        ? tcpLogin.headers.getSetCookie()[0]
        : tcpLogin.headers.get("set-cookie") || "";
      assert.ok(tcpSetCookie.startsWith("audiobook_port_sid="), `独立端口 Cookie 名错误：${tcpSetCookie}`);
      // 两个入口各自用各自的 Cookie 可同时保持登录
      const socketMe = await httpBySocket(dualSocket, "/app/audiobook/api/me", {
        headers: { Cookie: socketLogin.setCookie.split(";")[0] },
      });
      assert.equal(socketMe.status, 200);
      const tcpMe = await fetch(`http://127.0.0.1:${dualPort}/app/audiobook/api/me`, {
        headers: { Cookie: tcpSetCookie.split(";")[0] },
      });
      assert.equal(tcpMe.status, 200);
    } finally {
      dualServer.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  });

  await check("启动清理：异常遗留的 *.tmp 文件被自动删除", async () => {
    assert.equal(fs.existsSync(staleTmp), false, "stale tmp 应已被清理");
  });

  await check("未登录时所有业务接口返回 401 LOGIN_REQUIRED", async () => {
    for (const [pathname, init] of [
      ["/api/me?lang=zh-CN", {}],
      ["/api/library?lang=zh-CN", {}],
      ["/api/library/refresh?lang=zh-CN", { method: "POST" }],
      ["/api/progress", {}],
      ["/api/settings", {}],
      ["/api/book-settings", {}],
      ["/api/book-settings/0123456789abcdef", { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" }],
      ["/api/history", {}],
      ["/api/history", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
      ["/api/history/h-0123456789abcdef", { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" }],
      ["/api/users", {}],
      ["/api/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
      ["/api/tracks/0123456789abcdef/stream", {}],
      ["/api/folders/0123456789abcdef", { method: "DELETE" }],
    ]) {
      const res = await fetch(`${BASE}${pathname}`, init);
      assert.equal(res.status, 401, `${init.method || "GET"} ${pathname} 应返回 401`);
      const body = await res.json();
      assert.equal(body.code, "LOGIN_REQUIRED");
    }
  });

  await check("登录上下文：暴露 NAS 授权可用性与账号，未登录 authenticated=false", async () => {
    const res = await fetch(`${BASE}/api/auth/context`);
    assert.equal(res.status, 200);
    const ctx = await res.json();
    assert.equal(ctx.nasAvailable, true);
    assert.equal(ctx.mode, "local");
    assert.equal(ctx.username, "dev");
    assert.equal(ctx.displayName, "dev");
    assert.equal(ctx.isAdmin, true);
    assert.equal(ctx.authenticated, false);
    assert.equal(ctx.loginKind, null);
    assert.equal(ctx.expiresAt, null);
  });

  await check("NAS 授权登录：POST /api/auth/login 注册 nas 会话并下发 HttpOnly Cookie", async () => {
    const res = await fetch(`${BASE}/api/auth/login`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.user, { uid: 1000, username: "dev", isAdmin: true, mode: "local" });
    assert.ok(typeof body.expiresAt === "number" && body.expiresAt > Date.now());
    const { line, cookie } = extractSessionCookie(res);
    assert.ok(line, "应下发会话 Cookie（独立端口为 audiobook_port_sid）");
    assert.ok(line.startsWith("audiobook_port_sid="), "独立端口应使用单独的会话 Cookie 名");
    assert.match(line, /HttpOnly/);
    assert.match(line, /SameSite=Lax/);
    assert.match(line, /Path=\//);
    assert.match(line, /Max-Age=604800/);
    sessionCookie = cookie;
    assert.ok(sessionCookie.length > 30, "会话 ID 应足够长（32 字节随机数）");

    const sessions = readJsonFile(path.join(dataDir, "sessions.json"));
    const keys = Object.keys(sessions.sessions);
    assert.equal(keys.length, 1);
    assert.equal(sessions.sessions[keys[0]].kind, "nas");
    assert.equal(sessions.sessions[keys[0]].uid, 1000);
    assert.equal(sessions.sessions[keys[0]].uidText, "1000");
  });

  await check("登录后上下文与身份接口正常", async () => {
    const ctxRes = await authFetch("/api/auth/context");
    const ctx = await ctxRes.json();
    assert.equal(ctx.authenticated, true);
    assert.equal(ctx.loginKind, "nas");
    assert.equal(ctx.mode, "local");
    assert.equal(typeof ctx.expiresAt, "number");

    const meRes = await authFetch("/api/me?lang=zh-CN");
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.mode, "local");
    assert.equal(me.uid, 1000);
    assert.equal(me.username, "dev");
    assert.equal(me.displayName, "dev");
    assert.equal(me.appName, "audiobook");
  });

  await check("伪造 / 损坏的会话 Cookie 被拒绝", async () => {
    for (const cookieName of ["audiobook_sid", "audiobook_port_sid"]) {
      const res = await fetch(`${BASE}/api/me`, { headers: { Cookie: `${cookieName}=${"a".repeat(43)}` } });
      assert.equal(res.status, 401, `${cookieName} 伪造值应被拒绝`);
      assert.equal((await res.json()).code, "LOGIN_REQUIRED");
    }
  });

  await check("登录相关接口方法限制（405）", async () => {
    for (const [pathname, method, allow] of [
      ["/api/auth/login", "GET", "POST"],
      ["/api/auth/custom-login", "GET", "POST"],
      ["/api/auth/context", "POST", "GET"],
      ["/api/auth/logout", "GET", "POST"],
    ]) {
      const res = await fetch(`${BASE}${pathname}`, { method });
      assert.equal(res.status, 405, `${method} ${pathname}`);
      assert.equal(res.headers.get("allow"), allow);
    }
  });

  await check("无 NAS 授权身份时：NAS 登录被拒绝，不存在自定义用户时也无法登录", async () => {
    const ctxRes = await fetch(`${NO_NAS_BASE}/api/auth/context`);
    assert.equal(ctxRes.status, 200);
    const ctx = await ctxRes.json();
    assert.equal(ctx.nasAvailable, false);
    assert.equal(ctx.mode, null);
    assert.equal(ctx.authenticated, false);

    const loginRes = await fetch(`${NO_NAS_BASE}/api/auth/login`, { method: "POST" });
    assert.equal(loginRes.status, 401);
    assert.equal((await loginRes.json()).code, "NAS_AUTH_REQUIRED");

    const customRes = await fetch(`${NO_NAS_BASE}/api/auth/custom-login`, jsonInit("POST", { username: "nobody", password: "whatever1" }));
    assert.equal(customRes.status, 401);
    assert.equal((await customRes.json()).code, "CUSTOM_LOGIN_FAILED");

    const emptyRes = await fetch(`${NO_NAS_BASE}/api/auth/custom-login`, jsonInit("POST", { username: "", password: "" }));
    assert.equal(emptyRes.status, 400);

    const meRes = await fetch(`${NO_NAS_BASE}/api/me`);
    assert.equal(meRes.status, 401);
    assert.equal(fs.existsSync(path.join(noNasDataDir, "sessions.json")), false, "未登录成功时不应创建任何会话");

    // 客户端自行伪造网关注入的 NAS 身份头必须被忽略（独立端口直连不能冒充 NAS 管理员）
    const spoofHeaders = { "X-Trim-Userid": "1000", "X-Trim-Username": "admin", "X-Trim-Isadmin": "true" };
    const spoofCtx = await (await fetch(`${NO_NAS_BASE}/api/auth/context`, { headers: spoofHeaders })).json();
    assert.equal(spoofCtx.nasAvailable, false, "不应因伪造请求头识别出 NAS 身份");
    assert.equal(spoofCtx.authenticated, false);
    const spoofLogin = await fetch(`${NO_NAS_BASE}/api/auth/login`, { method: "POST", headers: spoofHeaders });
    assert.equal(spoofLogin.status, 401, "伪造 NAS 身份头的登录请求必须被拒绝");
    assert.equal((await spoofLogin.json()).code, "NAS_AUTH_REQUIRED");
    const spoofMe = await fetch(`${NO_NAS_BASE}/api/me`, { headers: spoofHeaders });
    assert.equal(spoofMe.status, 401);
  });

  await check("书架扫描：一级目录即书名、书内子目录只读文件、自然排序并跳过根散文件 / 隐藏与非音频", async () => {
    const res = await authFetch("/api/library?lang=zh-CN");
    assert.equal(res.status, 200);
    library = await res.json();
    assert.equal(library.mode, "local");
    assert.equal(library.folders.length, 1);
    assert.equal(library.folders[0].bookCount, 3);
    const titles = library.books.map((b) => b.title).sort();
    assert.deepEqual(titles, ["三体", "平凡的世界", "白夜行"].sort(), "只有根目录一级文件夹成书，根散音频 / 空目录 / 隐藏目录被忽略");

    santi = library.books.find((b) => b.title === "三体");
    pingfan = library.books.find((b) => b.title === "平凡的世界");
    const baiyexing = library.books.find((b) => b.title === "白夜行");
    assert.ok(santi, "应存在《三体》");
    assert.ok(pingfan, "应存在《平凡的世界》");
    assert.ok(baiyexing, "应存在《白夜行》");
    assert.deepEqual(
      santi.tracks.map((t) => t.title),
      ["第1集 科学边界", "第2集 射手与农场主", "第10集 尾声"],
      "应按文件名自然排序（第2集在第10集之前）",
    );
    assert.deepEqual(
      santi.tracks.map((t) => t.index),
      [1, 2, 3],
    );
    assert.equal(baiyexing.group, "", "书内子目录不参与书名归类，也不作为作者分组");
    assert.deepEqual(baiyexing.tracks.map((t) => t.title), ["01 序章"], "白夜行/作者B/01 序章.wav 应归入《白夜行》并忽略子目录名");
    assert.equal(library.books.some((b) => b.title === "作者B"), false, "书内子目录不应另成书");
    assert.equal(library.books.some((b) => b.title === "单篇故事"), false, "根目录散落的音频不应单独成书");
    assert.equal(library.totalTracks, 6, "共 3+2+1=6 集，根散文件、隐藏目录与非音频被忽略");
  });

  await check("刷新书库接口", async () => {
    const res = await authFetch("/api/library/refresh?lang=zh-CN", { method: "POST" });
    assert.equal(res.status, 200);
    const refreshed = await res.json();
    assert.ok(Array.isArray(refreshed.books));
    library = refreshed;
    santi = library.books.find((b) => b.title === "三体");
    pingfan = library.books.find((b) => b.title === "平凡的世界");
  });

  await check("音频 Range 206 且禁止任何缓存落盘（no-store / no-cache / Expires: 0）", async () => {
    const track = santi.tracks[0];
    const res = await authFetch(`/api/tracks/${track.id}/stream`, { headers: { Range: "bytes=0-99" } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-type"), "audio/wav");
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("content-range"), `bytes 0-99/${wavSizes.santi1}`);
    const cacheControl = res.headers.get("cache-control") || "";
    assert.match(cacheControl, /no-store/);
    assert.match(cacheControl, /no-cache/);
    assert.match(cacheControl, /max-age=0/);
    assert.equal(res.headers.get("pragma"), "no-cache");
    assert.equal(res.headers.get("expires"), "0");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, 100);
    assert.equal(buf.subarray(0, 4).toString(), "RIFF");
  });

  await check("音频完整请求 200、长度正确且带 no-store 响应头", async () => {
    const track = santi.tracks[0];
    const res = await authFetch(`/api/tracks/${track.id}/stream`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), String(wavSizes.santi1));
    assert.match(res.headers.get("cache-control") || "", /no-store/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, wavSizes.santi1);
  });

  await check("音频后缀 Range、非法 Range(416) 与 HEAD", async () => {
    const track = santi.tracks[1];
    const suffix = await authFetch(`/api/tracks/${track.id}/stream`, { headers: { Range: "bytes=-10" } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get("content-range"), `bytes ${wavSizes.santi2 - 10}-${wavSizes.santi2 - 1}/${wavSizes.santi2}`);
    assert.equal((await suffix.arrayBuffer()).byteLength, 10);

    const bad = await authFetch(`/api/tracks/${track.id}/stream`, { headers: { Range: "bytes=999999999-" } });
    assert.equal(bad.status, 416);
    assert.equal(bad.headers.get("content-range"), `bytes */${wavSizes.santi2}`);
    assert.match(bad.headers.get("cache-control") || "", /no-store/);

    const head = await authFetch(`/api/tracks/${track.id}/stream`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("accept-ranges"), "bytes");
    assert.match(head.headers.get("cache-control") || "", /no-store/);
  });

  await check("不存在与非法的 trackId 不会泄露文件", async () => {
    for (const id of ["0123456789abcdef", "..%2f..%2fpackage.json", "not-a-track", "%2e%2e%2f%2e%2e%2fetc%2fpasswd"]) {
      const res = await authFetch(`/api/tracks/${id}/stream`);
      assert.equal(res.status, 404, `trackId=${id} 应返回 404，实际 ${res.status}`);
    }
    const post = await authFetch(`/api/tracks/${santi.tracks[0].id}/stream`, { method: "POST" });
    assert.equal(post.status, 405);
  });

  await check("播放进度保存与读取（NAS / 本地开发账号 1000）", async () => {
    const bookId = santi.id;
    const track = santi.tracks[1];
    const put = await authFetch(`/api/progress/${bookId}`, jsonInit("PUT", { trackId: track.id, trackIndex: 2, position: 123.456, duration: 3600, finished: false }));
    assert.equal(put.status, 200);
    const saved = await put.json();
    assert.equal(saved.progress.position, 123.46);

    const get = await authFetch("/api/progress");
    const progress = await get.json();
    assert.equal(progress.version, 1);
    assert.equal(progress.books[bookId].trackId, track.id);
    assert.equal(progress.books[bookId].position, 123.46);

    const disk = readJsonFile(path.join(dataDir, "users", "1000", "progress.json"));
    assert.equal(disk.books[bookId].trackIndex, 2);

    const badBody = await authFetch(`/api/progress/${bookId}`, jsonInit("PUT", { trackId: track.id, position: -5, duration: 10 }));
    assert.equal(badBody.status, 400);
    const badId = await authFetch(`/api/progress/../../etc`, jsonInit("PUT", { trackId: track.id, position: 1, duration: 10 }));
    assert.ok([400, 404].includes(badId.status));
    const badJson = await authFetch(`/api/progress/${bookId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{not-json" });
    assert.equal(badJson.status, 400);
  });

  await check("全局设置（步长 / 默认倍速）：非法数值限幅归一化，旧版片头片尾字段被忽略", async () => {
    const put = await authFetch("/api/settings", jsonInit("PUT", { skipHeadSec: 15, skipTailSec: 9999, seekStepSec: 99, rate: 1.5 }));
    assert.equal(put.status, 200);
    const { settings } = await put.json();
    assert.deepEqual(settings, { seekStepSec: 60, rate: 1.5 });
    assert.equal("skipHeadSec" in settings, false);
    assert.equal("skipTailSec" in settings, false);

    const get = await authFetch("/api/settings");
    assert.deepEqual(await get.json(), { seekStepSec: 60, rate: 1.5 });

    const neg = await authFetch("/api/settings", jsonInit("PUT", { skipHeadSec: -3, rate: 99, seekStepSec: "abc" }));
    const negBody = await neg.json();
    assert.equal(negBody.settings.rate, 3);
    assert.equal(negBody.settings.seekStepSec, 60, "非法字段回退到当前值");

    // 恢复默认，避免影响后续用例
    const restore = await authFetch("/api/settings", jsonInit("PUT", { seekStepSec: 15, rate: 1 }));
    assert.deepEqual((await restore.json()).settings, { seekStepSec: 15, rate: 1 });
  });

  await check("按书籍独立的片头 / 片尾设置：不同书互不影响，限幅归一化，可重置", async () => {
    const initial = await authFetch("/api/book-settings");
    assert.equal(initial.status, 200);
    assert.deepEqual(await initial.json(), { version: 1, books: {} });

    const putA = await authFetch(`/api/book-settings/${santi.id}`, jsonInit("PUT", { skipHeadSec: 15, skipTailSec: 9999 }));
    assert.equal(putA.status, 200);
    const savedA = (await putA.json()).settings;
    assert.equal(savedA.skipHeadSec, 15);
    assert.equal(savedA.skipTailSec, 600);
    assert.equal(typeof savedA.updatedAt, "number");

    const putB = await authFetch(`/api/book-settings/${pingfan.id}`, jsonInit("PUT", { skipHeadSec: 2.345, skipTailSec: 8 }));
    assert.equal(putB.status, 200);
    const savedB = (await putB.json()).settings;
    assert.equal(savedB.skipHeadSec, 2.35);
    assert.equal(savedB.skipTailSec, 8);

    const all = await (await authFetch("/api/book-settings")).json();
    assert.equal(all.version, 1);
    assert.equal(all.books[santi.id].skipHeadSec, 15);
    assert.equal(all.books[santi.id].skipTailSec, 600);
    assert.equal(all.books[pingfan.id].skipHeadSec, 2.35);
    assert.equal(all.books[pingfan.id].skipTailSec, 8);
    assert.equal(Object.keys(all.books).length, 2);

    const disk = readJsonFile(path.join(dataDir, "users", "1000", "book-settings.json"));
    assert.equal(disk.books[santi.id].skipHeadSec, 15);
    assert.equal(disk.books[pingfan.id].skipTailSec, 8);

    // 非法字段：负数 / 非数字归零
    const putC = await authFetch(`/api/book-settings/${santi.id}`, jsonInit("PUT", { skipHeadSec: -5, skipTailSec: "abc" }));
    assert.equal(putC.status, 200);
    const savedC = (await putC.json()).settings;
    assert.equal(savedC.skipHeadSec, 0);
    assert.equal(savedC.skipTailSec, 0);

    // 重新写入《三体》设置后验证“重置”只影响这一本书
    await authFetch(`/api/book-settings/${santi.id}`, jsonInit("PUT", { skipHeadSec: 12, skipTailSec: 20 }));
    const reset = await authFetch(`/api/book-settings/${santi.id}`, { method: "DELETE" });
    assert.equal(reset.status, 200);
    const afterReset = await (await authFetch("/api/book-settings")).json();
    assert.equal(santi.id in afterReset.books, false, "重置后《三体》应回到默认 0 秒");
    assert.equal(afterReset.books[pingfan.id].skipHeadSec, 2.35, "其他书的设置不受影响");
    assert.equal(afterReset.books[pingfan.id].skipTailSec, 8);

    // 非法请求
    const badId = await authFetch(`/api/book-settings/not-a-book`, jsonInit("PUT", { skipHeadSec: 1, skipTailSec: 1 }));
    assert.equal(badId.status, 404);
    const badJson = await authFetch(`/api/book-settings/${santi.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{oops" });
    assert.equal(badJson.status, 400);
    const wrongMethod = await authFetch(`/api/book-settings/${santi.id}`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "PUT, DELETE");
  });

  await check("播放历史：每本书只保留一条最新记录（起播创建 / 同书更新并置顶 / 更新进度 / 听完后复用 / 不重复，落盘 history.json）", async () => {
    const initial = await authFetch("/api/history");
    assert.equal(initial.status, 200);
    assert.deepEqual(await initial.json(), { version: 1, records: [] });

    const firstTrack = santi.tracks[0];
    const created = await authFetch(
      "/api/history",
      jsonInit("POST", {
        bookId: santi.id,
        bookTitle: "三体",
        trackId: firstTrack.id,
        trackTitle: firstTrack.title,
        trackIndex: 1,
        position: 0,
        duration: 0,
        finished: false,
      }),
    );
    assert.equal(created.status, 201);
    const first = await created.json();
    assert.equal(first.created, true);
    assert.match(first.record.id, /^h-[0-9a-f]{16}$/);
    assert.equal(first.record.finished, false);
    assert.equal(typeof first.record.startedAt, "number");
    assert.equal(typeof first.record.updatedAt, "number");

    // 同一本书再次起播（切到第 2 集）：更新同一条记录，不新增、不重复
    const updatedSameBook = await authFetch(
      "/api/history",
      jsonInit("POST", {
        bookId: santi.id,
        bookTitle: "三体",
        trackId: santi.tracks[1].id,
        trackTitle: santi.tracks[1].title,
        trackIndex: 2,
        position: 0,
        duration: 0,
      }),
    );
    assert.equal(updatedSameBook.status, 200);
    const updatedSameBody = await updatedSameBook.json();
    assert.equal(updatedSameBody.created, false);
    assert.equal(updatedSameBody.record.id, first.record.id, "同一本书应复用原记录 ID");
    assert.equal(updatedSameBody.record.trackIndex, 2);
    assert.equal(updatedSameBody.record.startedAt, first.record.startedAt, "首次收听时间保持不变");
    let list = (await (await authFetch("/api/history")).json()).records;
    assert.equal(list.length, 1);

    // 更新当前播放进度（客户端每约 6 秒 / 切集 / 暂停 / 听完时提交）
    const updated = await authFetch(`/api/history/${first.record.id}`, jsonInit("PUT", { position: 88.888, duration: 120.5, finished: false }));
    assert.equal(updated.status, 200);
    const updatedRecord = (await updated.json()).record;
    assert.equal(updatedRecord.position, 88.89);
    assert.equal(updatedRecord.duration, 120.5);
    assert.equal(updatedRecord.trackIndex, 2);

    // 非法更新 / 非法 ID / 方法限制（删除与清空功能已移除，不再提供）
    assert.equal((await authFetch(`/api/history/${first.record.id}`, jsonInit("PUT", { position: -1 }))).status, 400);
    assert.equal((await authFetch(`/api/history/${first.record.id}`, jsonInit("PUT", { trackId: "bad" }))).status, 400);
    assert.equal((await authFetch("/api/history/h-0000000000000000", jsonInit("PUT", { position: 1 }))).status, 404);
    const wrongRecordMethod = await authFetch(`/api/history/${first.record.id}`, { method: "POST" });
    assert.equal(wrongRecordMethod.status, 405);
    assert.equal(wrongRecordMethod.headers.get("allow"), "PUT");
    const deleteRecord = await authFetch(`/api/history/${first.record.id}`, { method: "DELETE" });
    assert.equal(deleteRecord.status, 405);
    assert.equal(deleteRecord.headers.get("allow"), "PUT");
    assert.equal((await authFetch("/api/history", jsonInit("POST", { bookId: "bad" }))).status, 400);
    const wrongListMethod = await authFetch("/api/history", { method: "PUT" });
    assert.equal(wrongListMethod.status, 405);
    assert.equal(wrongListMethod.headers.get("allow"), "GET, POST");
    const clearAll = await authFetch("/api/history", { method: "DELETE" });
    assert.equal(clearAll.status, 405);
    assert.equal(clearAll.headers.get("allow"), "GET, POST");

    // 另一本书起播：新建第二条记录（每本书一条），最新收听在前
    const second = await authFetch(
      "/api/history",
      jsonInit("POST", {
        bookId: pingfan.id,
        bookTitle: "平凡的世界",
        trackId: pingfan.tracks[0].id,
        trackTitle: pingfan.tracks[0].title,
        trackIndex: 1,
        position: 10,
        duration: 20,
      }),
    );
    assert.equal(second.status, 201);
    const secondId = (await second.json()).record.id;

    list = (await (await authFetch("/api/history")).json()).records;
    assert.equal(list.length, 2);
    assert.deepEqual(
      list.map((item) => item.bookId),
      [pingfan.id, santi.id],
    );

    // 再次播放《三体》：原位更新并移到最前，仍然只有两条记录
    const santiAgain = await authFetch(
      "/api/history",
      jsonInit("POST", {
        bookId: santi.id,
        bookTitle: "三体",
        trackId: santi.tracks[0].id,
        trackTitle: santi.tracks[0].title,
        trackIndex: 1,
        position: 7,
        duration: 60,
      }),
    );
    assert.equal(santiAgain.status, 200);
    const santiAgainBody = await santiAgain.json();
    assert.equal(santiAgainBody.created, false);
    assert.equal(santiAgainBody.record.id, first.record.id);
    list = (await (await authFetch("/api/history")).json()).records;
    assert.deepEqual(
      list.map((item) => item.bookId),
      [santi.id, pingfan.id],
      "最近播放的书应排在最前",
    );
    assert.equal(list.length, 2);

    // 标记听完
    const finished = await authFetch(`/api/history/${secondId}`, jsonInit("PUT", { position: 20, finished: true }));
    assert.equal((await finished.json()).record.finished, true);

    // 已听完的书再次起播：仍然更新同一条记录（不新建重复记录），finished 重置为 false
    const replay = await authFetch(
      "/api/history",
      jsonInit("POST", {
        bookId: pingfan.id,
        bookTitle: "平凡的世界",
        trackId: pingfan.tracks[0].id,
        trackTitle: pingfan.tracks[0].title,
        trackIndex: 1,
        position: 0,
        duration: 0,
      }),
    );
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.created, false);
    assert.equal(replayBody.record.id, secondId, "已听完的书重播应复用原记录");
    assert.equal(replayBody.record.finished, false);
    list = (await (await authFetch("/api/history")).json()).records;
    assert.equal(list.length, 2);
    assert.deepEqual(
      list.map((item) => item.bookId),
      [pingfan.id, santi.id],
    );
    assert.equal(new Set(list.map((item) => item.bookId)).size, list.length, "每个 bookId 只能有一条记录");

    // 落盘 history.json：两本书各一条，按最近更新排序
    const disk = readJsonFile(path.join(dataDir, "users", "1000", "history.json"));
    assert.equal(disk.version, 1);
    assert.equal(disk.records.length, 2);
    assert.deepEqual(
      disk.records.map((item) => item.bookId),
      [pingfan.id, santi.id],
    );
    assert.equal(disk.records[0].id, secondId);
    assert.equal(disk.records[1].id, first.record.id);
  });

  await check("本地开发模式不允许移除书库", async () => {
    const res = await authFetch(`/api/folders/${"0".repeat(16)}`, { method: "DELETE" });
    assert.equal(res.status, 400);
  });

  await check("前端静态资源、回调页与 SPA 回退", async () => {
    const index = await fetch(`${BASE}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type") || "", /text\/html/);
    const html = await index.text();
    assert.ok(html.includes("/app/audiobook/assets/"), "index.html 应引用网关前缀下的静态资源");

    const callback = await fetch(`${BASE}/callback.html`);
    assert.equal(callback.status, 200);
    assert.ok((await callback.text()).includes("callback"));

    const appIcon = await fetch(`${BASE}/app-icon.png`);
    assert.equal(appIcon.status, 200);
    assert.equal(appIcon.headers.get("content-type"), "image/png");

    const missingAsset = await fetch(`${BASE}/assets/not-exist.js`);
    assert.equal(missingAsset.status, 404);
  });

  await check("路径穿越与敏感文件访问被拒绝", async () => {
    for (const p of [
      `${BASE}/..%2f..%2f..%2fpackage.json`,
      `${BASE}/%2e%2e/%2e%2e/package.json`,
      `${BASE}/assets/..%2f..%2f..%2f..%2fpackage.json`,
      `${BASE}/..%5c..%5cpackage.json`,
    ]) {
      const res = await fetch(p);
      assert.ok([404, 400].includes(res.status), `${p} 应被拒绝，实际 ${res.status}`);
      const text = await res.text();
      assert.ok(!text.includes('"devDependencies"'), "不应返回项目根目录文件内容");
    }
  });

  await check("超过大小限制的请求体被拒绝（413/400）", async () => {
    const big = JSON.stringify({ seekStepSec: 1, pad: "x".repeat(70 * 1024) });
    const res = await authFetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: big });
    assert.ok([400, 413].includes(res.status), `期望 413/400，实际 ${res.status}`);
  });

  await check("未知接口：未登录 401，登录后 404", async () => {
    const anonymous = await fetch(`${BASE}/api/unknown`);
    assert.equal(anonymous.status, 401);
    const authed = await authFetch("/api/unknown");
    assert.equal(authed.status, 404);
  });

  // ============================== 自定义用户 CRUD 与登录 ==============================
  let aliceId = "";
  let bobId = "";
  let aliceCookie = "";
  let bobCookie = "";

  await check("用户管理权限：未登录 401；普通自定义账号 403；管理员可列出（初始为空）", async () => {
    const anon = await fetch(`${BASE}/api/users`);
    assert.equal(anon.status, 401);
    const devList = await authFetch("/api/users");
    assert.equal(devList.status, 200);
    assert.deepEqual((await devList.json()).users, []);
  });

  await check("新增自定义用户：校验用户名 / 密码，密码仅保存 scrypt 哈希", async () => {
    const weak = await authFetch("/api/users", jsonInit("POST", { username: "alice", password: "123", isAdmin: false }));
    assert.equal(weak.status, 400);
    assert.match((await weak.json()).error, /密码/);

    const badName = await authFetch("/api/users", jsonInit("POST", { username: "a b", password: "secret123", isAdmin: false }));
    assert.equal(badName.status, 400);

    const created = await authFetch("/api/users", jsonInit("POST", { username: "Alice", displayName: "爱丽丝", password: "secret123", isAdmin: false }));
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.ok, true);
    assert.match(body.user.id, /^u-[0-9a-f]{12}$/);
    assert.equal(body.user.uid, 100001);
    assert.equal(body.user.username, "Alice");
    assert.equal(body.user.displayName, "爱丽丝");
    assert.equal(body.user.isAdmin, false);
    assert.equal(body.user.ownerMode, "local");
    assert.equal(body.user.ownerUid, 1000);
    assert.equal("passwordHash" in body.user, false);
    assert.equal("passwordSalt" in body.user, false);
    aliceId = body.user.id;

    const dup = await authFetch("/api/users", jsonInit("POST", { username: "alice", password: "secret123", isAdmin: false }));
    assert.equal(dup.status, 400);
    assert.match((await dup.json()).error, /已存在/);

    const bob = await authFetch("/api/users", jsonInit("POST", { username: "bob", password: "bobpass1", isAdmin: true }));
    assert.equal(bob.status, 201);
    const bobBody = await bob.json();
    assert.equal(bobBody.user.uid, 100002);
    assert.equal(bobBody.user.displayName, "bob", "未填显示名称时默认使用用户名");
    assert.equal(bobBody.user.isAdmin, true);
    bobId = bobBody.user.id;

    const list = await authFetch("/api/users");
    assert.equal(list.status, 200);
    const { users } = await list.json();
    assert.equal(users.length, 2);
    assert.deepEqual(users.map((u) => u.username), ["Alice", "bob"]);

    const rawText = fs.readFileSync(path.join(dataDir, "local-users.json"), "utf8");
    assert.ok(!rawText.includes("secret123") && !rawText.includes("bobpass1"), "文件中不得出现明文密码");
    const disk = JSON.parse(rawText);
    assert.equal(disk.version, 1);
    assert.match(disk.users[0].passwordHash, /^[0-9a-f]{128}$/);
    assert.match(disk.users[0].passwordSalt, /^[0-9a-f]{32}$/);
    assert.notEqual(disk.users[0].passwordSalt, disk.users[1].passwordSalt, "每个用户应有独立的随机盐");
  });

  await check("自定义账号登录：密码错误 / 用户不存在返回 401，正确密码下发 HttpOnly 会话", async () => {
    const wrong = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "alice", password: "wrong-pass" }));
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, "CUSTOM_LOGIN_FAILED");

    const ghost = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "ghost", password: "whatever1" }));
    assert.equal(ghost.status, 401);
    assert.equal((await ghost.json()).code, "CUSTOM_LOGIN_FAILED");

    const ok = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "alice", password: "secret123" }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.user, { uid: 100001, username: "Alice", displayName: "爱丽丝", isAdmin: false, mode: "custom" });
    const { line, cookie } = extractSessionCookie(ok);
    assert.ok(line);
    assert.match(line, /HttpOnly/);
    assert.match(line, /SameSite=Lax/);
    assert.match(line, /Max-Age=604800/);
    aliceCookie = cookie;

    const sessions = readJsonFile(path.join(dataDir, "sessions.json"));
    const custom = Object.values(sessions.sessions).filter((s) => s.kind === "custom");
    assert.equal(custom.length, 1);
    assert.equal(custom[0].uid, 100001);
    assert.equal(custom[0].uidText, "custom-100001");

    const bob = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "Bob", password: "bobpass1" }));
    assert.equal(bob.status, 200, "用户名登录不区分大小写");
    assert.equal((await bob.json()).user.isAdmin, true);
    bobCookie = extractSessionCookie(bob).cookie;
  });

  await check("自定义账号会话：/api/auth/context、/api/me 与共享书库（无需 NAS 身份）", async () => {
    const ctx = await (await as(aliceCookie, "/api/auth/context")).json();
    assert.equal(ctx.authenticated, true);
    assert.equal(ctx.loginKind, "custom");
    assert.equal(ctx.mode, "custom");
    assert.equal(ctx.username, "Alice");
    assert.equal(ctx.displayName, "爱丽丝");
    assert.equal(ctx.isAdmin, false);

    const meRes = await as(aliceCookie, "/api/me?lang=zh-CN");
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.mode, "custom");
    assert.equal(me.uid, 100001);
    assert.equal(me.username, "Alice");
    assert.equal(me.displayName, "爱丽丝");
    assert.equal(me.isAdmin, false);

    const libRes = await as(aliceCookie, "/api/library?lang=zh-CN");
    assert.equal(libRes.status, 200);
    const lib = await libRes.json();
    assert.equal(lib.totalTracks, 6, "自定义账号共享创建者（本地开发 1000）的书库");
    const aliceSanti = lib.books.find((b) => b.title === "三体");
    const stream = await as(aliceCookie, `/api/tracks/${aliceSanti.tracks[0].id}/stream`, { headers: { Range: "bytes=0-15" } });
    assert.equal(stream.status, 206);
  });

  await check("数据隔离：自定义账号的进度 / 设置 / 按书跳过设置 / 播放历史与创建者互不影响", async () => {
    const progressPut = await as(aliceCookie, `/api/progress/${santi.id}`, jsonInit("PUT", { trackId: santi.tracks[0].id, trackIndex: 1, position: 5.5, duration: 10, finished: false }));
    assert.equal(progressPut.status, 200);
    const settingsPut = await as(aliceCookie, "/api/settings", jsonInit("PUT", { seekStepSec: 30, rate: 1.25 }));
    assert.equal(settingsPut.status, 200);
    const skipPut = await as(aliceCookie, `/api/book-settings/${santi.id}`, jsonInit("PUT", { skipHeadSec: 3, skipTailSec: 4 }));
    assert.equal(skipPut.status, 200);
    const devHistoryBefore = (await (await authFetch("/api/history")).json()).records;
    assert.ok(devHistoryBefore.length > 0, "历史测试应已为开发账号留下自己的历史记录");
    const historyPost = await as(
      aliceCookie,
      "/api/history",
      jsonInit("POST", {
        bookId: santi.id,
        bookTitle: "三体",
        trackId: santi.tracks[0].id,
        trackTitle: santi.tracks[0].title,
        trackIndex: 1,
        position: 12.5,
        duration: 60,
      }),
    );
    assert.equal(historyPost.status, 201);

    // Alice 自己的数据
    const aliceProgress = await (await as(aliceCookie, "/api/progress")).json();
    assert.equal(aliceProgress.books[santi.id].position, 5.5);
    assert.deepEqual(await (await as(aliceCookie, "/api/settings")).json(), { seekStepSec: 30, rate: 1.25 });
    const aliceBookSettings = await (await as(aliceCookie, "/api/book-settings")).json();
    assert.equal(Object.keys(aliceBookSettings.books).length, 1);
    assert.equal(aliceBookSettings.books[santi.id].skipHeadSec, 3);
    assert.equal(aliceBookSettings.books[santi.id].skipTailSec, 4);
    const aliceHistory = (await (await as(aliceCookie, "/api/history")).json()).records;
    assert.equal(aliceHistory.length, 1);
    assert.equal(aliceHistory[0].position, 12.5);

    // 目录与文件隔离
    const aliceDir = path.join(dataDir, "users", "custom-100001");
    assert.equal(readJsonFile(path.join(aliceDir, "progress.json")).books[santi.id].position, 5.5);
    assert.equal(readJsonFile(path.join(aliceDir, "book-settings.json")).books[santi.id].skipTailSec, 4);
    assert.equal(readJsonFile(path.join(aliceDir, "settings.json")).seekStepSec, 30);
    assert.equal(readJsonFile(path.join(aliceDir, "history.json")).records.length, 1);

    // 创建者 dev (uid 1000) 的数据不受影响
    const devProgress = await (await authFetch("/api/progress")).json();
    assert.equal(devProgress.books[santi.id].position, 123.46, "开发账号进度保持原值");
    assert.deepEqual(await (await authFetch("/api/settings")).json(), { seekStepSec: 15, rate: 1 }, "开发账号设置保持原值");
    const devBookSettings = await (await authFetch("/api/book-settings")).json();
    assert.equal(santi.id in devBookSettings.books, false, "开发账号下《三体》应仍为默认（已重置）");
    assert.equal(devBookSettings.books[pingfan.id].skipHeadSec, 2.35);
    const devHistory = (await (await authFetch("/api/history")).json()).records;
    assert.deepEqual(devHistory, devHistoryBefore, "自定义账号的播放历史不影响创建者");
  });

  await check("用户管理权限：普通自定义账号不能列出 / 新增 / 修改 / 删除用户（403）", async () => {
    const list = await as(aliceCookie, "/api/users");
    assert.equal(list.status, 403);
    assert.match((await list.json()).error, /管理员/);

    const create = await as(aliceCookie, "/api/users", jsonInit("POST", { username: "hacker", password: "hacker123", isAdmin: true }));
    assert.equal(create.status, 403);

    const update = await as(aliceCookie, `/api/users/${bobId}`, jsonInit("PUT", { password: "hacked123" }));
    assert.equal(update.status, 403);

    const remove = await as(aliceCookie, `/api/users/${bobId}`, { method: "DELETE" });
    assert.equal(remove.status, 403);

    // 普通成员只读书库：不能移除 / 管理书库目录，但可以正常浏览书库与播放
    const folderDelete = await as(aliceCookie, `/api/folders/${"0".repeat(16)}`, { method: "DELETE" });
    assert.equal(folderDelete.status, 400);
    assert.match((await folderDelete.json()).error, /不支持管理书库目录/);
    const aliceLib = await as(aliceCookie, "/api/library?lang=zh-CN");
    assert.equal(aliceLib.status, 200);
    assert.ok((await aliceLib.json()).books.length > 0);
  });

  await check("自定义管理员：可管理用户，创建的新账号沿用其书库来源", async () => {
    const list = await as(bobCookie, "/api/users");
    assert.equal(list.status, 200);
    assert.equal((await list.json()).users.length, 2);

    const created = await as(bobCookie, "/api/users", jsonInit("POST", { username: "carol", password: "carolpass", isAdmin: false }));
    assert.equal(created.status, 201);
    const carol = (await created.json()).user;
    assert.equal(carol.uid, 100003);
    assert.equal(carol.ownerMode, "local");
    assert.equal(carol.ownerUid, 1000, "自定义管理员创建的用户沿用其创建者的书库来源");

    const selfDelete = await as(bobCookie, `/api/users/${bobId}`, { method: "DELETE" });
    assert.equal(selfDelete.status, 400);
    assert.match((await selfDelete.json()).error, /当前登录/);

    // 自定义管理员删除自己创建的用户
    const del = await as(bobCookie, `/api/users/${carol.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
  });

  await check("修改自定义用户：显示名称立即生效，不传密码不影响登录", async () => {
    const res = await authFetch(`/api/users/${aliceId}`, jsonInit("PUT", { username: "Alice", displayName: "爱丽丝二代", isAdmin: false }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.user.displayName, "爱丽丝二代");
    assert.equal(body.user.username, "Alice");

    const me = await (await as(aliceCookie, "/api/me")).json();
    assert.equal(me.displayName, "爱丽丝二代", "已登录会话应读取最新账号信息");
    assert.equal((await as(aliceCookie, "/api/auth/context")).status, 200);

    const dupName = await authFetch(`/api/users/${aliceId}`, jsonInit("PUT", { username: "BOB" }));
    assert.equal(dupName.status, 400);
    assert.match((await dupName.json()).error, /已存在/);

    const shortPwd = await authFetch(`/api/users/${aliceId}`, jsonInit("PUT", { password: "123" }));
    assert.equal(shortPwd.status, 400);

    const noSuch = await authFetch(`/api/users/u-000000000000`, jsonInit("PUT", { displayName: "x" }));
    assert.equal(noSuch.status, 404);
    const badId = await authFetch(`/api/users/not-an-id`, jsonInit("PUT", { displayName: "x" }));
    assert.equal(badId.status, 404);
    const wrongMethod = await authFetch(`/api/users/${aliceId}`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "PUT, DELETE");
  });

  await check("重置自定义用户密码：旧会话立即失效，旧密码不可登录，新密码可登录", async () => {
    const res = await authFetch(`/api/users/${aliceId}`, jsonInit("PUT", { password: "newsecret9" }));
    assert.equal(res.status, 200);

    const oldSession = await as(aliceCookie, "/api/me");
    assert.equal(oldSession.status, 401);
    assert.equal((await oldSession.json()).code, "LOGIN_REQUIRED");

    const oldPwd = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "alice", password: "secret123" }));
    assert.equal(oldPwd.status, 401);

    const newLogin = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "alice", password: "newsecret9" }));
    assert.equal(newLogin.status, 200);
    aliceCookie = extractSessionCookie(newLogin).cookie;
    const me = await as(aliceCookie, "/api/me");
    assert.equal(me.status, 200);
    assert.equal((await me.json()).uid, 100001);
  });

  await check("管理员修改自己密码时保留当前会话；删除用户会清除其会话与数据目录", async () => {
    // 管理员（dev）修改自己的会话无关；这里验证自定义管理员 bob 改自己密码后当前会话仍有效
    const selfUpdate = await as(bobCookie, `/api/users/${bobId}`, jsonInit("PUT", { password: "bobpass2" }));
    assert.equal(selfUpdate.status, 200);
    const bobMe = await as(bobCookie, "/api/me");
    assert.equal(bobMe.status, 200, "修改自己密码应保留当前会话");
    assert.equal((await bobMe.json()).isAdmin, true);

    // Alice 删除前存在自己的数据目录
    const aliceDir = path.join(dataDir, "users", "custom-100001");
    assert.equal(fs.existsSync(path.join(aliceDir, "progress.json")), true);

    const del = await authFetch(`/api/users/${aliceId}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).ok, true);

    const aliceAfter = await as(aliceCookie, "/api/me");
    assert.equal(aliceAfter.status, 401);
    assert.equal((await aliceAfter.json()).code, "LOGIN_REQUIRED", "被删除账号的会话立即失效");

    const loginAfter = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "alice", password: "newsecret9" }));
    assert.equal(loginAfter.status, 401);

    assert.equal(fs.existsSync(aliceDir), false, "删除用户应清除其进度 / 设置目录");
    assert.equal(fs.existsSync(path.join(dataDir, "users", "1000", "progress.json")), true, "其他账号数据不受影响");
    const users = (await (await authFetch("/api/users")).json()).users;
    assert.deepEqual(users.map((u) => u.username), ["bob"]);
    const sessions = readJsonFile(path.join(dataDir, "sessions.json"));
    assert.equal(Object.values(sessions.sessions).some((s) => s.uid === 100001), false, "sessions.json 中不应残留被删除用户的会话");

    const delAgain = await authFetch(`/api/users/${aliceId}`, { method: "DELETE" });
    assert.equal(delAgain.status, 404);
  });

  await check("登录失败限流：同一用户名连续失败 8 次后返回 429", async () => {
    for (let i = 0; i < 8; i += 1) {
      const res = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "ratelimit-user", password: `wrong-${i}` }));
      assert.equal(res.status, 401);
    }
    const blocked = await fetch(`${BASE}/api/auth/custom-login`, jsonInit("POST", { username: "ratelimit-user", password: "whatever" }));
    assert.equal(blocked.status, 429);
    const body = await blocked.json();
    assert.equal(body.code, "TOO_MANY_ATTEMPTS");
  });

  await check("退出登录后会话立即失效（旧 Cookie 返回 401），重新登录可恢复", async () => {
    const oldCookie = sessionCookie;
    const res = await authFetch("/api/auth/logout", { method: "POST" });
    assert.equal(res.status, 200);
    const { line } = extractSessionCookie(res);
    assert.ok(line && /Max-Age=0/.test(line), "应下发清除 Cookie 的响应头");

    const sessions = readJsonFile(path.join(dataDir, "sessions.json"));
    assert.equal(Object.values(sessions.sessions).some((s) => s.kind === "nas"), false);

    const meRes = await fetch(`${BASE}/api/me`, { headers: { Cookie: oldCookie } });
    assert.equal(meRes.status, 401);
    assert.equal((await meRes.json()).code, "LOGIN_REQUIRED");

    const ctxRes = await fetch(`${BASE}/api/auth/context`, { headers: { Cookie: oldCookie } });
    const ctx = await ctxRes.json();
    assert.equal(ctx.authenticated, false);

    // 重新登录可恢复使用
    const relogin = await fetch(`${BASE}/api/auth/login`, { method: "POST" });
    const reloginCookie = extractSessionCookie(relogin).cookie;
    assert.ok(reloginCookie);
    sessionCookie = reloginCookie;
    const meAgain = await authFetch("/api/me");
    assert.equal(meAgain.status, 200);
  });

  await check("多账号会话相互独立：dev 退出登录不影响自定义管理员 bob；bob 退出后立即失效", async () => {
    const logoutDev = await authFetch("/api/auth/logout", { method: "POST" });
    assert.equal(logoutDev.status, 200);
    const bobMe = await as(bobCookie, "/api/me");
    assert.equal(bobMe.status, 200);
    assert.equal((await bobMe.json()).mode, "custom");
    const devMe = await authFetch("/api/me");
    assert.equal(devMe.status, 401);

    const logoutBob = await as(bobCookie, "/api/auth/logout", { method: "POST" });
    assert.equal(logoutBob.status, 200);
    const bobAfter = await as(bobCookie, "/api/me");
    assert.equal(bobAfter.status, 401);
    assert.equal((await bobAfter.json()).code, "LOGIN_REQUIRED");
  });

  await check("刷新书库清理孤立数据：仅删除超过保留期且不在书库中的进度 / 按书设置 / 历史", async () => {
    const orphanPort = PORT + 3;
    const orphanData = path.join(tmpRoot, "orphan-data");
    const userDir = path.join(orphanData, "users", "1000");
    fs.mkdirSync(userDir, { recursive: true });
    const oldTs = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const freshTs = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const fakeOld = "aaaaaaaaaaaaaaaa";
    const fakeFresh = "bbbbbbbbbbbbbbbb";
    const fakeTrack = "cccccccccccccccc";
    const bookEntry = (updatedAt) => ({ trackId: fakeTrack, trackIndex: 1, position: 10, duration: 100, updatedAt, finished: false });
    fs.writeFileSync(
      path.join(userDir, "progress.json"),
      JSON.stringify({ version: 1, books: { [fakeOld]: bookEntry(oldTs), [fakeFresh]: bookEntry(freshTs) } }),
    );
    fs.writeFileSync(
      path.join(userDir, "book-settings.json"),
      JSON.stringify({
        version: 1,
        books: {
          [fakeOld]: { skipHeadSec: 5, skipTailSec: 3, updatedAt: oldTs },
          [fakeFresh]: { skipHeadSec: 5, skipTailSec: 3, updatedAt: freshTs },
        },
      }),
    );
    const historyEntry = (id, bookId, ts) => ({
      id,
      bookId,
      bookTitle: "不在书库的书",
      trackId: fakeTrack,
      trackTitle: "第 1 集",
      trackIndex: 1,
      position: 10,
      duration: 100,
      finished: false,
      startedAt: ts,
      updatedAt: ts,
    });
    fs.writeFileSync(
      path.join(userDir, "history.json"),
      JSON.stringify({
        version: 1,
        records: [historyEntry("h-0000000000000001", fakeOld, oldTs), historyEntry("h-0000000000000002", fakeFresh, freshTs)],
      }),
    );

    let orphanLog = "";
    const orphanServer = spawnServer(orphanPort, {
      DATA_DIR: orphanData,
      AUDIOBOOK_DEV_DIRS: libraryRoot,
      AUDIOBOOK_DEV_UID: "1000",
    });
    orphanServer.stdout.on("data", (chunk) => {
      orphanLog += chunk.toString();
    });
    orphanServer.stderr.on("data", (chunk) => {
      orphanLog += chunk.toString();
    });
    try {
      const orphanBase = `http://127.0.0.1:${orphanPort}/app/audiobook`;
      let up = false;
      for (let i = 0; i < 60 && !up; i += 1) {
        try {
          up = (await fetch(`${orphanBase}/api/health`)).ok;
        } catch {
          // 继续等待
        }
        if (!up) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      assert.ok(up, `孤立数据测试服务未启动：${orphanLog}`);
      const loginRes = await fetch(`${orphanBase}/api/auth/login`, { method: "POST" });
      assert.equal(loginRes.status, 200);
      const cookie = extractSessionCookie(loginRes).cookie;
      const refreshRes = await fetch(`${orphanBase}/api/library/refresh`, { method: "POST", headers: { Cookie: cookie } });
      assert.equal(refreshRes.status, 200);
      const snapshot = await refreshRes.json();
      assert.ok(snapshot.books.length >= 3, "刷新后应返回书库书籍");

      const progressAfter = readJsonFile(path.join(userDir, "progress.json"));
      assert.deepEqual(Object.keys(progressAfter.books), [fakeFresh], "超过 30 天的孤立进度应被清理，保留期内保留");
      const bookSettingsAfter = readJsonFile(path.join(userDir, "book-settings.json"));
      assert.deepEqual(Object.keys(bookSettingsAfter.books), [fakeFresh], "超过 30 天的孤立按书跳过设置应被清理");
      const historyAfter = readJsonFile(path.join(userDir, "history.json"));
      assert.deepEqual(
        historyAfter.records.map((record) => record.id),
        ["h-0000000000000002"],
        "超过 30 天的孤立历史记录应被清理，保留期内保留",
      );
      assert.match(orphanLog, /refresh purged orphans uid=1000 progress=1 bookSettings=1 history=1/);
    } finally {
      orphanServer.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n共 ${results.length} 项检查，${results.length - failed.length} 项通过，${failed.length} 项失败`);
  if (failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(error);
  console.error("服务日志：\n" + serverLog + "\n" + noNasLog);
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  noNasServer.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 300));
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // Windows 上文件句柄可能稍晚释放，忽略清理失败
  }
}
