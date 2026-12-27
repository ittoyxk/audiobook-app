/**
 * 手机端布局与交互端到端验证（无第三方依赖：Node 内置 WebSocket + Chrome DevTools Protocol）：
 * 1. 启动临时数据目录的本地开发模式后端（示例书库）；
 * 2. 无头 Chrome 依次以 390×844 / 360×640 / 320×568 手机视口打开应用；
 * 3. 验证：底部标签栏（书架 / 播放历史 / 设置）常显且不溢出、设置与用户管理为独立页面（无弹窗）、
 *    播放后历史记录呈现“正在播放”三态、点击历史记录直接展开播放页并开始播放、
 *    未添加书库时的引导页布局与防拖动、自定义普通成员只读且不出现任何“添加书库”入口、
 *    系统媒体会话（Media Session / 挂载 audio / 页面标题兜底 / 512px 封面 / 锁屏只提供上一集·下一集、
 *    切集与缓冲期间不置 none、回到前台重新同步元数据）、
 *    播放页封面随分辨率动态缩小且全部操作区始终在首屏、
 *    宽屏 / 窗口最大化后全屏播放页卸载且常驻播放面板无 inert、真实鼠标点击播放 / 暂停生效。
 *
 * 运行：pnpm run test:e2e（需先 pnpm run build 或 build:backend + build:frontend）
 * 可选环境变量：E2E_PORT（默认 5189）、CHROME_PATH、E2E_SHOTS_DIR（输出关键截图目录）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createDemoLibrary } from "./make-demo-library.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "backend", "dist", "server.js");
const frontendDist = path.join(root, "frontend", "dist");
const PORT = Number(process.env.E2E_PORT || 5189);
const BASE = `http://127.0.0.1:${PORT}/app/audiobook/`;
const DEBUG_PORT = PORT + 1;
const SHOTS_DIR = process.env.E2E_SHOTS_DIR || "";

if (!fs.existsSync(serverEntry) || !fs.existsSync(path.join(frontendDist, "index.html"))) {
  console.error("尚未构建：请先运行 pnpm run build（或 build:backend + build:frontend）。");
  process.exit(1);
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("未找到 Chrome / Edge，可通过 CHROME_PATH 指定浏览器可执行文件路径");
  return found;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "audiobook-e2e-"));
const libraryDir = path.join(tmpRoot, "demo-library");
const dataDir = path.join(tmpRoot, "data");
const profileDir = path.join(tmpRoot, "chrome-profile");
createDemoLibrary(libraryDir);

if (SHOTS_DIR) fs.mkdirSync(SHOTS_DIR, { recursive: true });

// ------------------------------ 启动后端 ------------------------------
let serverLog = "";
const server = spawn(process.execPath, [serverEntry], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(PORT),
    GATEWAY_PREFIX: "/app/audiobook",
    SOCKET_PATH: "",
    DATA_DIR: dataDir,
    FRONTEND_DIST: frontendDist,
    AUDIOBOOK_DEV_DIRS: libraryDir,
    AUDIOBOOK_DEV_UID: "1000",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (chunk) => {
  serverLog += chunk.toString();
});
server.stderr.on("data", (chunk) => {
  serverLog += chunk.toString();
});

async function waitForHttp(url, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // 继续等待
    }
    await sleep(150);
  }
  throw new Error(`${label} 未在预期时间内就绪：\n${serverLog}`);
}

// ------------------------------ 启动无头浏览器 ------------------------------
const chrome = spawn(
  findChrome(),
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--hide-scrollbars",
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profileDir}`,
    "--window-size=390,844",
    "about:blank",
  ],
  { stdio: "ignore" },
);

let ws = null;
const pending = new Map();
let seq = 0;
let currentWidth = 390;
let currentHeight = 844;

async function connectCdp() {
  await waitForHttp(`http://127.0.0.1:${DEBUG_PORT}/json/version`, "无头浏览器调试端口");
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  let page = targets.find((item) => item.type === "page");
  if (!page) {
    const created = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: "PUT" });
    page = await created.json();
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
  }
  return res.result.value;
}

async function waitUntil(expression, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await evaluate(expression).catch(() => undefined);
    if (last) return last;
    await sleep(120);
  }
  throw new Error(`等待超时：${label}（最后结果：${JSON.stringify(last)}）`);
}

async function setViewport(width, height) {
  currentWidth = width;
  currentHeight = height;
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true,
    screenWidth: width,
    screenHeight: height,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await sleep(250);
}

async function screenshot(name) {
  if (!SHOTS_DIR) return;
  const res = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(SHOTS_DIR, `${currentWidth}-${name}.png`), Buffer.from(res.data, "base64"));
}

async function click(selector, index = 0) {
  const result = await evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return "missing";
    el.scrollIntoView({ block: "center" });
    el.click();
    return "ok";
  })()`);
  assert.equal(result, "ok", `点击失败：${selector}[${index}] 不存在`);
}

/** 真实鼠标点击（CDP 输入事件，产生用户激活 / 手势上下文，用于验证 iOS 首次起播须在手势内调用 play()）。 */
async function clickReal(selector, index = 0) {
  const point = await evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(point, `真实点击目标不存在：${selector}[${index}]`);
  await sleep(150);
  const settled = await evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: settled.x, y: settled.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: settled.x, y: settled.y, button: "left", clickCount: 1 });
}

async function pressEscape() {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
}

async function pressTab() {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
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

/** 页面级横向溢出检测：文档、内容区与标签栏都不应超出视口宽度。 */
const OVERFLOW_PROBE = `(() => {
  const vw = window.innerWidth;
  const doc = document.documentElement;
  const content = document.querySelector(".content");
  const tabbar = document.querySelector(".tabbar");
  const offenders = [];
  if (doc.scrollWidth > vw + 1) offenders.push("document " + doc.scrollWidth + ">" + vw);
  if (content && content.scrollWidth > content.clientWidth + 1) offenders.push("content " + content.scrollWidth + ">" + content.clientWidth);
  if (tabbar) {
    for (const btn of tabbar.querySelectorAll(".tabbar__item")) {
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) offenders.push("tabbar item hidden");
      if (r.left < -1 || r.right > vw + 1) offenders.push("tabbar item overflow " + r.left + ".." + r.right);
    }
  }
  return offenders;
})()`;

try {
  await waitForHttp(`${BASE}api/health`, "后端服务");
  await connectCdp();
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await setViewport(390, 844);
  await send("Page.navigate", { url: `${BASE}?debugAudio=1` });
  await sleep(1200);

  // ------------------------------ 管理员（本地开发账号） ------------------------------
  await waitUntil(`!!document.querySelector(".login") || !!document.querySelector(".app")`, "登录页 / 应用页");
  const loginStatus = await evaluate(`fetch("api/auth/login", { method: "POST" }).then((r) => r.status)`);
  assert.equal(loginStatus, 200, "NAS 本地开发登录失败");
  await send("Page.reload");
  await sleep(600);
  await waitUntil(`!!document.querySelector(".app .library .book-card")`, "书架加载");

  await check("未添加书库引导页：步骤列表布局正常、无横向溢出，390 宽一屏显示不可拖动", async () => {
    const source = `(() => {
      const orig = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        const res = await orig(input, init);
        if (url.includes("/api/library") && !url.includes("/refresh")) {
          try {
            const data = await res.clone().json();
            if (data && Array.isArray(data.books) && Array.isArray(data.folders)) {
              data.folders = []; data.books = []; data.totalTracks = 0; data.totalSize = 0;
              return new Response(JSON.stringify(data), { status: res.status, headers: { "Content-Type": "application/json" } });
            }
          } catch {}
        }
        if (url.includes("/api/me")) {
          try {
            const data = await res.clone().json();
            if (data && data.mode === "local") { data.mode = "fnos"; data.uid = 1000; data.username = "dev"; }
            return new Response(JSON.stringify(data), { status: res.status, headers: { "Content-Type": "application/json" } });
          } catch {}
        }
        return res;
      };
    })();`;
    const added = await send("Page.addScriptToEvaluateOnNewDocument", { source });
    try {
      await send("Page.reload");
      await sleep(700);
      await waitUntil(`!!document.querySelector(".library .empty-card .steps")`, "未添加书库引导页");
      for (const [w, h] of [
        [390, 844],
        [360, 640],
        [320, 568],
      ]) {
        await setViewport(w, h);
        const info = await evaluate(`(() => {
          const card = document.querySelector(".library .empty-card");
          const steps = [...document.querySelectorAll(".steps li")];
          const content = document.querySelector(".content");
          const library = document.querySelector(".library");
          const rect = (el) => el.getBoundingClientRect();
          return {
            steps: steps.length,
            stepHeights: steps.map((item) => Math.round(rect(item).height)),
            liOverflow: steps.some((item) => rect(item).right > window.innerWidth + 1 || rect(item.querySelector(".steps__text")).right > window.innerWidth + 1),
            cardOverflow: rect(card).right > window.innerWidth + 1 || rect(card).left < -1,
            libraryOverflow: rect(library).right > window.innerWidth + 1,
            contentScrollX: content.scrollWidth > content.clientWidth + 1,
          };
        })()`);
        assert.equal(info.steps, 3, `${w} 宽应有 3 条引导步骤`);
        assert.equal(info.liOverflow, false, `${w} 宽引导步骤溢出：${JSON.stringify(info)}`);
        assert.equal(info.cardOverflow, false, `${w} 宽引导卡片溢出`);
        assert.equal(info.libraryOverflow, false, `${w} 宽书架容器溢出`);
        assert.equal(info.contentScrollX, false, `${w} 宽内容区出现横向滚动`);
        for (const [i, h] of info.stepHeights.entries()) {
          assert.ok(h > 0 && h < 140, `${w} 宽第 ${i + 1} 步高度异常：${h}`);
        }
        assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w} 宽引导页横向溢出`);
        await screenshot("onboarding-empty");
      }
      await setViewport(390, 844);
      const fit = await evaluate(`(() => {
        const content = document.querySelector(".content");
        const card = document.querySelector(".library .empty-card");
        const firstLi = document.querySelector(".steps li");
        const num = firstLi?.querySelector(".steps__num");
        const text = firstLi?.querySelector(".steps__text");
        return {
          contentScrollHeight: content.scrollHeight,
          contentClientHeight: content.clientHeight,
          cardRight: Math.round(card.getBoundingClientRect().right),
          numWidth: Math.round(num?.getBoundingClientRect().width || 0),
          textLeft: Math.round(text?.getBoundingClientRect().left || 0),
          numRight: Math.round(num?.getBoundingClientRect().right || 0),
        };
      })()`);
      assert.ok(
        fit.contentScrollHeight <= fit.contentClientHeight + 1,
        `390 宽引导页应一屏显示、无需拖动：${JSON.stringify(fit)}`,
      );
      assert.ok(fit.textLeft >= fit.numRight, `步骤正文应排在序号右侧：${JSON.stringify(fit)}`);
    } finally {
      if (added?.identifier) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: added.identifier });
      await setViewport(390, 844);
      await send("Page.reload");
      await sleep(700);
      await waitUntil(`!!document.querySelector(".app .library .book-card")`, "恢复书架加载");
    }
  });

  await check("390 宽：底部标签栏常显三项（书架 / 播放历史 / 设置），无横向溢出", async () => {
    const info = await evaluate(`(() => {
      const tabbar = document.querySelector(".tabbar");
      const style = tabbar ? getComputedStyle(tabbar) : null;
      const items = tabbar ? [...tabbar.querySelectorAll(".tabbar__item")] : [];
      const labelStyle = items[0] ? getComputedStyle(items[0]) : null;
      return {
        display: style ? style.display : null,
        labels: items.map((item) => item.querySelector(".tabbar__label")?.textContent?.trim() || item.textContent.trim()),
        fontSize: labelStyle ? labelStyle.fontSize : null,
        bottom: tabbar ? Math.round(tabbar.getBoundingClientRect().bottom) : 0,
        innerHeight: window.innerHeight,
      };
    })()`);
    assert.equal(info.display, "flex", "标签栏应显示");
    assert.deepEqual(info.labels, ["书架", "播放历史", "设置"]);
    assert.ok(parseFloat(info.fontSize) >= 11, `标签文字应不小于 11px，实际 ${info.fontSize}`);
    assert.ok(Math.abs(info.bottom - info.innerHeight) <= 1, "标签栏应贴紧视口底部");
    assert.deepEqual(await evaluate(OVERFLOW_PROBE), []);
    await screenshot("library");
  });

  await check("点击播放后：在用户手势内同步起播（iOS 首次不无声），自动展开全屏播放页并同步 Media Session，收起后迷你播放器贴在标签栏上方", async () => {
    // 记录每次 HTMLMediaElement.play() 调用时是否处于用户激活（手势）上下文：
    // iOS Safari / WKWebView 只允许手势调用栈内的 play()，若等 loadedmetadata 再起播会被 NotAllowedError 静默拒绝。
    await evaluate(`(() => {
      window.__playGestureLog = [];
      const proto = HTMLMediaElement.prototype;
      if (!proto.play.__gestureProbe) {
        const orig = proto.play;
        const wrapped = function () {
          window.__playGestureLog.push({ active: !!(navigator.userActivation && navigator.userActivation.isActive), t: Math.round(performance.now()) });
          return orig.apply(this, arguments);
        };
        wrapped.__gestureProbe = true;
        proto.play = wrapped;
      }
      return true;
    })()`);
    await clickReal(".book-card__play", 0);
    await waitUntil(
      `(() => { const s = document.querySelector(".player-sheet"); if (!s) return false; const r = s.getBoundingClientRect(); return r.height > 0 && r.width > 0; })()`,
      "全屏播放页自动展开",
    );
    await waitUntil(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused; })()`, "音频开始播放");
    const playGesture = await evaluate(`window.__playGestureLog || []`);
    assert.ok(
      playGesture.some((call) => call.active),
      `首次起播应在用户手势内同步调用 play()，否则 iOS 首次播放会被静默拦截：${JSON.stringify(playGesture)}`,
    );
    await waitUntil(`navigator.mediaSession && navigator.mediaSession.playbackState === "playing"`, "Media Session 播放状态同步");
    const meta = await evaluate(`(() => {
      const m = navigator.mediaSession && navigator.mediaSession.metadata;
      return m ? { title: m.title, artist: m.artist, album: m.album, artwork: m.artwork?.length || 0 } : null;
    })()`);
    assert.ok(meta && meta.title && meta.album === "听书阁" && meta.artwork > 0, `Media Session 元数据不完整：${JSON.stringify(meta)}`);
    const domMedia = await evaluate(`(() => {
      const audio = document.querySelector("audio");
      const m = navigator.mediaSession && navigator.mediaSession.metadata;
      return {
        audioInDom: !!audio && audio.isConnected,
        audioTitle: audio?.title || "",
        docTitle: document.title,
        metaTitle: m?.title || "",
        metaArtist: m?.artist || "",
        artworkSize: m?.artwork?.[0]?.sizes || "",
        artworkType: m?.artwork?.[0]?.type || "",
      };
    })()`);
    assert.equal(domMedia.audioInDom, true, "音频元素应挂载到 DOM（锁屏 / 通知栏兼容）");
    assert.ok(
      domMedia.docTitle.includes(domMedia.metaTitle) && domMedia.docTitle.includes(domMedia.metaArtist),
      `document.title 应包含集名与书名作为兜底：${JSON.stringify(domMedia)}`,
    );
    assert.ok(domMedia.audioTitle.includes(domMedia.metaTitle), `音频元素 title 应包含集名：${JSON.stringify(domMedia)}`);
    assert.equal(domMedia.artworkSize, "512x512");
    assert.equal(domMedia.artworkType, "image/png");
    assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], "全屏播放页横向溢出");
    await screenshot("sheet");

    // Esc 收起播放页（同时验证焦点陷阱的 Esc 关闭），此时仍在播放并出现迷你播放器
    await pressEscape();
    await waitUntil(`!document.querySelector(".player-sheet")`, "Esc 收起播放页");
    await waitUntil(`(() => { const el = document.querySelector(".mini-player"); if (!el) return false; const r = el.getBoundingClientRect(); return r.height > 0 && r.width > 0; })()`, "迷你播放器显示");
    const geometry = await evaluate(`(() => {
      const mini = document.querySelector(".mini-player").getBoundingClientRect();
      const tabbar = document.querySelector(".tabbar").getBoundingClientRect();
      return { miniBottom: Math.round(mini.bottom), tabbarTop: Math.round(tabbar.top), miniLeft: Math.round(mini.left), miniRight: Math.round(mini.right), vw: window.innerWidth };
    })()`);
    assert.ok(geometry.miniBottom <= geometry.tabbarTop + 1, `迷你播放器与标签栏重叠：${JSON.stringify(geometry)}`);
    assert.ok(geometry.miniLeft >= 0 && geometry.miniRight <= geometry.vw + 1, "迷你播放器超出视口");
    await waitUntil(`navigator.mediaSession && navigator.mediaSession.playbackState === "playing"`, "收起后仍在播放");
    await screenshot("playing");
  });

  await check("锁屏 / 系统媒体控制：只提供上一集 / 下一集（无快进快退），切集与缓冲期间不置 none，回到前台重新同步元数据", async () => {
    // 包裹 MediaSession 原型方法，记录动作处理器注册、playbackState 与 metadata 写入
    const patched = await evaluate(`(() => {
      const session = navigator.mediaSession;
      if (!session) return false;
      if (window.__mediaSpy) return true;
      const proto = Object.getPrototypeOf(session);
      const spy = { actions: {}, handlers: {}, order: [], states: [], meta: [], position: 0 };
      window.__mediaSpy = spy;
      const origSetHandler = proto.setActionHandler;
      proto.setActionHandler = function (action, handler) {
        const on = typeof handler === "function";
        spy.actions[action] = on;
        spy.handlers[action] = handler;
        spy.order.push(action + ":" + (on ? "on" : "off"));
        return origSetHandler.call(this, action, handler);
      };
      const stateDesc = Object.getOwnPropertyDescriptor(proto, "playbackState");
      Object.defineProperty(proto, "playbackState", {
        configurable: true,
        get() { return stateDesc.get.call(this); },
        set(value) { spy.states.push(value); return stateDesc.set.call(this, value); },
      });
      const metaDesc = Object.getOwnPropertyDescriptor(proto, "metadata");
      Object.defineProperty(proto, "metadata", {
        configurable: true,
        get() { return metaDesc.get.call(this); },
        set(value) { spy.meta.push(value && value.title ? value.title : null); return metaDesc.set.call(this, value); },
      });
      const origPosition = proto.setPositionState;
      proto.setPositionState = function (state) { spy.position += 1; return origPosition.call(this, state); };
      return true;
    })()`);
    assert.equal(patched, true, "无头浏览器应支持 navigator.mediaSession");

    // 回到前台（pageshow / focus）应重新写入元数据、重装动作处理器并同步播放状态
    await evaluate(`(() => { window.dispatchEvent(new Event("pageshow")); window.dispatchEvent(new Event("focus")); return true; })()`);
    await sleep(250);
    const resynced = await evaluate(`(() => {
      const spy = window.__mediaSpy;
      const meta = navigator.mediaSession.metadata;
      return {
        handlers: Object.fromEntries(Object.entries(spy.handlers).map(([key, fn]) => [key, typeof fn === "function"])),
        lastMeta: spy.meta[spy.meta.length - 1] || null,
        lastState: spy.states[spy.states.length - 1] || null,
        state: navigator.mediaSession.playbackState,
        title: meta ? meta.title : null,
        position: spy.position,
      };
    })()`);
    for (const action of ["play", "pause", "previoustrack", "nexttrack", "seekto"]) {
      assert.equal(resynced.handlers[action], true, `锁屏应注册 ${action} 处理器：${JSON.stringify(resynced.handlers)}`);
    }
    assert.equal(resynced.handlers.seekbackward || false, false, "不应注册 seekbackward（否则 iOS 锁屏显示快退几秒按钮）");
    assert.equal(resynced.handlers.seekforward || false, false, "不应注册 seekforward（否则 iOS 锁屏显示快进几秒按钮）");
    assert.equal(resynced.state, "playing", "回到前台后播放状态应为 playing");
    assert.equal(resynced.lastState, "playing", "回到前台应重写 playbackState=playing");
    assert.ok(resynced.title && resynced.lastMeta === resynced.title, `回到前台应重写当前元数据：${JSON.stringify(resynced)}`);
    assert.ok(resynced.position > 0, "回到前台应同步进度状态");

    // 锁屏「下一集」：切到下一集并更新元数据
    const firstTitle = resynced.title;
    await evaluate(`(() => { window.__mediaSpy.states.length = 0; window.__mediaSpy.handlers.nexttrack(); return true; })()`);
    await waitUntil(
      `(() => { const m = navigator.mediaSession.metadata; const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && navigator.mediaSession.playbackState === "playing" && !!m && !!m.title && m.title !== ${JSON.stringify(firstTitle)}; })()`,
      "锁屏「下一集」切到下一集",
    );
    const nextTitle = await evaluate(`navigator.mediaSession.metadata.title`);
    assert.notEqual(nextTitle, firstTitle, "下一集应更新锁屏元数据");
    const nextStates = await evaluate(`window.__mediaSpy.states.slice()`);
    assert.ok(!nextStates.includes("none"), `切集加载期间不应把 playbackState 写成 none：${JSON.stringify(nextStates)}`);

    // 锁屏「上一集」：回到上一集
    await evaluate(`(() => { window.__mediaSpy.handlers.previoustrack(); return true; })()`);
    await waitUntil(
      `(() => { const m = navigator.mediaSession.metadata; const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && navigator.mediaSession.playbackState === "playing" && !!m && m.title === ${JSON.stringify(firstTitle)}; })()`,
      "锁屏「上一集」切回上一集",
    );

    // 本章播完自动连播下一集：整个过程 playbackState 不得出现 none（旧实现会在加载新一集时写 none）
    await evaluate(`(() => { window.__mediaSpy.states.length = 0; window.__audiobookAudio.dispatchEvent(new Event("ended")); return true; })()`);
    await waitUntil(
      `(() => { const m = navigator.mediaSession.metadata; const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && navigator.mediaSession.playbackState === "playing" && !!m && m.title === ${JSON.stringify(nextTitle)}; })()`,
      "播完自动连播下一集",
    );
    const autoStates = await evaluate(`window.__mediaSpy.states.slice()`);
    assert.ok(!autoStates.includes("none"), `自动连播加载下一集时不应写 playbackState=none：${JSON.stringify(autoStates)}`);
    assert.equal(autoStates[autoStates.length - 1], "playing", `连播后最后一帧播放状态应为 playing：${JSON.stringify(autoStates)}`);

    // 缓冲（waiting）期间保持 playing，不写 none、不清空元数据
    await evaluate(`(() => { window.__mediaSpy.states.length = 0; window.__audiobookAudio.dispatchEvent(new Event("waiting")); return true; })()`);
    await sleep(350);
    const waiting = await evaluate(`(() => ({ states: window.__mediaSpy.states.slice(), state: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata && navigator.mediaSession.metadata.title }))()`);
    assert.ok(!waiting.states.includes("none"), `缓冲期间不应写 playbackState=none：${JSON.stringify(waiting)}`);
    assert.equal(waiting.state, "playing", `缓冲期间播放状态应保持 playing：${JSON.stringify(waiting)}`);
    assert.equal(waiting.title, nextTitle, `缓冲期间不应清空锁屏元数据：${JSON.stringify(waiting)}`);
    await evaluate(`(() => { const a = window.__audiobookAudio; a.dispatchEvent(new Event("playing")); a.dispatchEvent(new Event("canplay")); return true; })()`);
    await sleep(200);
  });

  await check("播放历史：每本书一条记录并显示“正在播放”，点击记录直接展开播放页并继续播放", async () => {
    await click(".tabbar__item", 1);
    await waitUntil(`document.querySelector(".topbar__heading h1")?.textContent?.trim() === "播放历史" && !!document.querySelector(".history-item")`, "历史页加载");
    const historyInfo = await evaluate(`(() => {
      const items = [...document.querySelectorAll(".history-item")];
      return {
        count: items.length,
        active: items[0]?.classList.contains("is-current") && items[0]?.classList.contains("is-playing"),
        tag: items[0]?.querySelector(".history-item__tag--playing")?.textContent?.trim() || null,
        hasDelete: !!document.querySelector(".history .btn--danger, .history [aria-label*='删除'], .history [aria-label*='清空']"),
        activeTab: document.querySelector(".tabbar__item.is-active .tabbar__label")?.textContent?.trim(),
      };
    })()`);
    assert.equal(historyInfo.count, 1, "同一本书应只有一条历史记录");
    assert.equal(historyInfo.active, true, "当前播放的书应标记 is-current is-playing");
    assert.equal(historyInfo.tag, "正在播放");
    assert.equal(historyInfo.activeTab, "播放历史");
    assert.equal(historyInfo.hasDelete, false, "历史页不应有删除 / 清空入口");
    assert.deepEqual(await evaluate(OVERFLOW_PROBE), []);
    await screenshot("history");

    await click(".history-item__main", 0);
    await waitUntil(`(() => { const s = document.querySelector(".player-sheet"); if (!s) return false; const r = s.getBoundingClientRect(); return r.height > 0; })()`, "全屏播放页展开");
    await waitUntil(`document.querySelector(".player-sheet .ctrl--main[aria-label='暂停']") !== null`, "播放页处于播放中");
    await screenshot("sheet");
    // Esc 收起播放页（焦点陷阱同时生效），回到历史页
    await pressEscape();
    await waitUntil(`!document.querySelector(".player-sheet")`, "Esc 收起播放页");
  });

  await check("设置页（390/360/320）：独立成页、与书架同款页面样式，没有任何弹窗 / 遮罩", async () => {
    await click(".tabbar__item", 2);
    await waitUntil(`document.querySelector(".settings-page") !== null`, "设置页加载");
    for (const [w, h] of [
      [390, 844],
      [360, 640],
      [320, 568],
    ]) {
      await setViewport(w, h);
      const info = await evaluate(`(() => {
        const page = document.querySelector(".settings-page");
        if (!page) return null;
        const style = getComputedStyle(page);
        const rect = page.getBoundingClientRect();
        const contentEl = document.querySelector(".content");
        const contentStyle = getComputedStyle(contentEl);
        const innerWidth = contentEl.clientWidth - parseFloat(contentStyle.paddingLeft) - parseFloat(contentStyle.paddingRight);
        const groups = [...page.querySelectorAll(".settings-group__title")].map((el) => el.textContent.trim());
        const selects = page.querySelectorAll("select").length;
        const rows = [...page.querySelectorAll(".ios-row")];
        const maxRight = Math.max(...rows.map((row) => row.getBoundingClientRect().right));
        return {
          heading: document.querySelector(".topbar__heading h1")?.textContent?.trim(),
          activeTab: document.querySelector(".tabbar__item.is-active .tabbar__label")?.textContent?.trim(),
          display: style.display,
          flexDir: style.flexDirection,
          width: Math.round(rect.width),
          contentWidth: Math.round(innerWidth),
          groups,
          selects,
          maxRowRight: Math.round(maxRight),
          vw: window.innerWidth,
          modals: document.querySelectorAll(".modal, .modal-backdrop").length,
          dialogs: document.querySelectorAll('[role="dialog"]').length,
        };
      })()`);
      assert.ok(info, `设置页在 ${w} 宽下不存在`);
      assert.equal(info.heading, "设置");
      assert.equal(info.activeTab, "设置");
      assert.equal(info.display, "flex");
      assert.equal(info.flexDir, "column");
      assert.ok(info.width <= info.vw, "设置页宽度超出视口");
      assert.ok(info.width >= info.contentWidth - 2, "设置页应与书架内容区同宽（不再是被弹窗包裹的窄卡片）");
      assert.ok(info.groups.includes("播放") && info.groups.includes("书库目录") && info.groups.includes("账号与缓存"));
      assert.equal(info.selects, 2, "应有快进步长与默认倍速两个下拉");
      assert.ok(info.maxRowRight <= info.vw + 1, `设置行在当前宽度溢出：${info.maxRowRight} > ${info.vw}`);
      assert.equal(info.modals, 0, "不应存在弹窗 / 遮罩");
      assert.equal(info.dialogs, 0, "设置页不应是对话框");
      assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w} 宽设置页横向溢出`);
      await screenshot("settings");
    }
    // 回到书架，供后续宽度检查
    await setViewport(390, 844);
    await click(".tabbar__item", 0);
    await waitUntil(`document.querySelector(".library") !== null`, "回到书架");
  });

  await check("播放页：封面随分辨率动态收缩，倍速 / 跳过头尾 / 定时 / 进度条 / 播放控制始终在首屏", async () => {
    await click(".mini-player__open");
    await waitUntil(`(() => { const s = document.querySelector(".player-sheet"); if (!s) return false; const r = s.getBoundingClientRect(); return r.height > 0; })()`, "重新展开全屏播放页");

    const probe = (kind) => `(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const root = ${JSON.stringify(kind)} === "sheet" ? document.querySelector(".player-sheet") : document.querySelector(".player--dock");
      const section = root ? (${JSON.stringify(kind)} === "sheet" ? root.querySelector(".player--sheet") : root) : null;
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
      const cover = root ? root.querySelector(".player__cover-wrap .cover") : null;
      const coverRect = cover ? cover.getBoundingClientRect() : null;
      return {
        vw, vh,
        root: box(section),
        rootScroll: root ? { sh: root.scrollHeight, ch: root.clientHeight } : null,
        cover: box(cover),
        coverRatio: coverRect && coverRect.height > 0 ? +(coverRect.width / coverRect.height).toFixed(3) : null,
        coverFont: cover ? parseFloat(getComputedStyle(cover.querySelector(".cover__initial")).fontSize) : 0,
        meta: box(root ? root.querySelector(".player__meta") : null),
        options: box(root ? root.querySelector(".player__options") : null),
        timeline: box(root ? root.querySelector(".player__timeline") : null),
        controls: box(root ? root.querySelector(".player__controls") : null),
      };
    })()`;

    const assertFirstScreen = (info, label) => {
      for (const key of ["options", "timeline", "controls"]) {
        const b = info[key];
        assert.ok(b && b.width > 0, `${label} 缺少 ${key} 操作区`);
        assert.ok(b.top >= 0 && b.bottom <= info.vh + 1, `${label} ${key} 未完整显示在首屏：${JSON.stringify(b)}`);
        assert.ok(b.left >= -1 && b.right <= info.vw + 1, `${label} ${key} 横向溢出：${JSON.stringify(b)}`);
      }
      assert.ok(info.cover.height <= 228 + 1, `${label} 封面高度应不超过 228px，实际 ${info.cover.height}`);
      assert.ok(info.cover.bottom <= info.meta.top + 1, `${label} 封面与信息区重叠：${JSON.stringify({ cover: info.cover, meta: info.meta })}`);
      assert.ok(info.rootScroll.sh <= info.rootScroll.ch + 1, `${label} 播放页需滚动才能看到全部操作区：${JSON.stringify(info.rootScroll)}`);
      if (info.cover.height > 0) {
        assert.ok(Math.abs(info.coverRatio - 0.75) <= 0.02, `${label} 封面应保持 3:4 比例，实际 ${info.coverRatio}`);
        assert.ok(info.coverFont <= info.cover.width * 0.5 + 1, `${label} 封面首字应随封面等比缩小：${info.coverFont}px / 宽 ${info.cover.width}px`);
      }
    };

    // 1) 手机竖屏三档：播放页正好一屏，封面高度依次变小
    const coverHeights = [];
    for (const [w, h] of [
      [390, 844],
      [360, 640],
      [320, 568],
    ]) {
      await setViewport(w, h);
      const info = await evaluate(probe("sheet"));
      assertFirstScreen(info, `${w}×${h} 全屏播放页`);
      assert.ok(Math.abs(info.root.height - h) <= 1, `${w}×${h} 播放页应正好等于视口高度，实际 ${info.root.height}`);
      assert.ok(info.cover.height > 0, `${w}×${h} 封面应可见`);
      coverHeights.push(info.cover.height);
      assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w}×${h} 播放页横向溢出`);
    }
    assert.ok(
      coverHeights[0] > coverHeights[1] && coverHeights[1] > coverHeights[2],
      `封面应随屏幕高度变小而动态缩小：${coverHeights.join(" / ")}`,
    );
    await screenshot("player-fit");

    // 2) 手机横屏（极矮视口）：仍优先保留全部操作区，封面收缩到不挤占功能区
    await setViewport(844, 390);
    const landscape = await evaluate(probe("sheet"));
    assertFirstScreen(landscape, "844×390 横屏播放页");

    // 3) 桌面三栏右侧播放栏（较矮窗口）：封面同步收缩，操作区不需要滚动
    for (const [w, h] of [
      [1440, 620],
      [1200, 520],
    ]) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false, screenWidth: w, screenHeight: h });
      await sleep(350);
      const info = await evaluate(probe("dock"));
      assertFirstScreen(info, `${w}×${h} 桌面侧栏播放器`);
      assert.ok(Math.abs(info.root.height - h) <= 1, `${w}×${h} 侧栏播放器高度应等于视口高度，实际 ${info.root.height}`);
      assert.ok(info.cover.height > 0 && info.cover.height < 228, `${w}×${h} 桌面封面应随视口高度收缩，实际 ${info.cover.height}`);
    }

    // 恢复手机视口并收起播放页，回到书架，供后续检查使用
    await setViewport(390, 844);
    await sleep(250);
    assert.equal(
      await evaluate(`!!document.querySelector(".player-sheet")`),
      false,
      "从宽屏缩回窄屏时不应自动弹出全屏播放页（仅开始播放动作触发自动展开）",
    );
    await click(".mini-player__open");
    await waitUntil(`!!document.querySelector(".player-sheet")`, "从迷你播放器展开播放页");
    await click(".player__sheet-head .icon-btn");
    await waitUntil(`!document.querySelector(".player-sheet")`, "收起播放页");
  });

  await check("宽屏 / 窗口最大化：播放页隐藏后常驻播放面板不被 inert，播放暂停与全部操作按钮可真实点击", async () => {
    await setViewport(390, 844);
    // 窄屏播放中展开全屏播放页：复现“正在播放时把窗口最大化”的路径
    if (await evaluate(`!document.querySelector(".player-sheet")`)) {
      await click(".mini-player__open");
      await waitUntil(`!!document.querySelector(".player-sheet")`, "窄屏展开播放页");
    }
    if (await evaluate(`window.__audiobookAudio?.paused`)) {
      await click(".player-sheet .ctrl--main");
      await waitUntil(`window.__audiobookAudio && !window.__audiobookAudio.paused`, "窄屏继续播放");
    }

    // 最大化到桌面宽屏（跨过 1180 / 1181 断点）
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 900 });
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await sleep(450);
    await waitUntil(
      `(() => { const s = document.querySelector(".player-sheet"); const d = document.querySelector(".player--dock"); if (s || !d) return false; const r = d.getBoundingClientRect(); return r.height > 0 && r.width > 0; })()`,
      "最大化后全屏播放页卸载、常驻播放面板显示",
    );
    const dockState = await evaluate(`(() => {
      const dock = document.querySelector(".player-dock");
      const controls = [...document.querySelectorAll(".player--dock button, .player--dock input, .player--dock select")].filter((el) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
      });
      const blocked = [];
      for (const el of controls) {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!top || (top !== el && !el.contains(top))) blocked.push(el.getAttribute("aria-label") || el.className || el.tagName);
      }
      return {
        inertCount: document.querySelectorAll("[inert]").length,
        dockInert: dock.hasAttribute("inert"),
        sheetCount: document.querySelectorAll(".player-sheet").length,
        controlCount: controls.length,
        blocked,
      };
    })()`);
    assert.equal(dockState.sheetCount, 0, "宽屏下不应残留全屏播放页");
    assert.equal(dockState.dockInert, false, "常驻播放面板不应被设为 inert");
    assert.equal(dockState.inertCount, 0, `宽屏下不应有 inert 元素：${JSON.stringify(dockState)}`);
    assert.ok(dockState.controlCount >= 8, `常驻播放面板控件数量异常：${JSON.stringify(dockState)}`);
    assert.deepEqual(dockState.blocked, [], `常驻播放面板控件被遮挡或不可命中：${JSON.stringify(dockState.blocked)}`);

    // 用 CDP 真实鼠标事件点击（不走 el.click()；inert 只拦截真实指针事件）
    const clickDockMain = async () => {
      const point = await evaluate(`(() => {
        const btn = document.querySelector(".player--dock .ctrl--main");
        const r = btn.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: btn.getAttribute("aria-label") };
      })()`);
      const hit = await evaluate(`(() => { const el = document.elementFromPoint(${point.x}, ${point.y}); return !!el && !!el.closest(".ctrl--main"); })()`);
      assert.equal(hit, true, "播放 / 暂停按钮中心未被命中");
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
      return point.label;
    };
    const firstLabel = await clickDockMain();
    assert.equal(firstLabel, "暂停", "播放中主控按钮应为暂停");
    await waitUntil(`window.__audiobookAudio && window.__audiobookAudio.paused`, "真实鼠标点击后暂停");
    await waitUntil(`document.querySelector(".player--dock .ctrl--main")?.getAttribute("aria-label") === "播放"`, "主控按钮切为播放");
    const secondLabel = await clickDockMain();
    assert.equal(secondLabel, "播放");
    await waitUntil(`window.__audiobookAudio && !window.__audiobookAudio.paused`, "真实鼠标点击后继续播放");

    // 其余功能按钮（上一集 / 下一集 / 快退 / 快进 / 选项）中心点同样可直接命中
    const actionPoints = await evaluate(`(() => {
      const btns = [...document.querySelectorAll(".player--dock .player__controls button, .player--dock .player__options button")];
      return btns.map((el) => {
        const r = el.getBoundingClientRect();
        return { label: el.getAttribute("aria-label") || el.textContent.trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      }).filter((p) => p.x > 0 && p.y > 0);
    })()`);
    assert.ok(actionPoints.length >= 6, `操作按钮不足：${JSON.stringify(actionPoints)}`);
    for (const p of actionPoints) {
      const hit = await evaluate(`(() => { const el = document.elementFromPoint(${p.x}, ${p.y}); return !!el && el.closest("button") !== null; })()`);
      assert.equal(hit, true, `按钮“${p.label}”被遮挡无法点击`);
    }

    // 先暂停，避免演示音频恰好播完自动连播而弹出新的全屏播放页
    if (await evaluate(`window.__audiobookAudio && !window.__audiobookAudio.paused`)) {
      await clickDockMain();
      await waitUntil(`window.__audiobookAudio && window.__audiobookAudio.paused`, "缩回窄屏前暂停");
    }
    // 宽屏常驻面板的置顶浮层：缩回窄屏（≤1180px 面板被隐藏）时必须自动收起，
    // 不能在窄屏上孤立悬浮并残留 .app inert 锁死整个页面
    await evaluate(`(() => { const b = document.querySelector(".player--dock .pill-btn--timer"); b.focus(); b.click(); return true; })()`);
    await waitUntil(`!!document.querySelector(".player-popover-layer .timer-editor")`, "宽屏常驻面板浮层打开");
    assert.equal(await evaluate(`document.querySelector(".app").hasAttribute("inert")`), true, "浮层打开时应用主体应被设为 inert");
    // 缩回窄屏：无残留 inert、浮层与全屏播放页均不出现，迷你播放器正常显示
    await setViewport(390, 844);
    await waitUntil(
      `(() => { const m = document.querySelector(".mini-player"); return !!m && !document.querySelector("[inert]") && !document.querySelector(".app[inert]") && !document.querySelector(".player-sheet") && !document.querySelector(".player-popover-layer"); })()`,
      "缩回窄屏后浮层自动收起、恢复迷你播放器且无 inert",
    );
  });

  await check("全屏播放页内嵌设置浮层：Tab 只在浮层内循环，Esc / 点击遮罩只关闭浮层并归还焦点", async () => {
    await click(".mini-player__open");
    await waitUntil(`!!document.querySelector(".player-sheet")`, "展开全屏播放页");
    await evaluate(`(() => { const b = document.querySelector(".player--sheet .pill-btn--timer"); b.focus(); b.click(); return true; })()`);
    await waitUntil(`!!document.querySelector(".player-popover-layer .timer-editor")`, "定时浮层打开");
    await sleep(150);
    const snapshot = () =>
      evaluate(`(() => {
        const ae = document.activeElement;
        const pop = document.querySelector(".player-popover-layer");
        const sheet = document.querySelector(".player-sheet");
        return {
          active: ae ? (ae.className || ae.tagName) + "|" + (ae.textContent || "").trim() : "",
          inPopover: !!(ae && pop && pop.contains(ae)),
          popover: !!pop,
          sheet: !!sheet,
          appInert: document.querySelector(".app").hasAttribute("inert"),
          inertCount: document.querySelectorAll("[inert]").length,
        };
      })()`);
    const opened = await snapshot();
    assert.equal(opened.active.startsWith("timer-option is-selected"), true, `浮层打开后应聚焦默认选项：${JSON.stringify(opened)}`);
    assert.equal(opened.inPopover, true, "焦点应位于浮层内");
    assert.equal(opened.appInert, true, "浮层打开时 .app 应被设为 inert");
    await pressTab();
    await sleep(100);
    const tab1 = await snapshot();
    await pressTab();
    await sleep(100);
    const tab2 = await snapshot();
    assert.equal(tab1.inPopover, true, `Tab 后焦点仍在浮层内：${JSON.stringify(tab1)}`);
    assert.equal(tab2.inPopover, true, `再次 Tab 后焦点仍在浮层内：${JSON.stringify(tab2)}`);
    assert.notEqual(tab1.active, opened.active, "Tab 应能在浮层内移动到下一个控件（不能被外层播放页焦点陷阱卡死）");
    assert.notEqual(tab2.active, tab1.active, "连续 Tab 应继续在浮层内移动");
    // Esc 只关闭浮层：全屏播放页仍在、背景 inert 保留、焦点回到触发按钮
    await pressEscape();
    await sleep(250);
    const closed = await snapshot();
    assert.equal(closed.popover, false, "Esc 后浮层应关闭");
    assert.equal(closed.sheet, true, "Esc 关闭浮层时不应同时关闭全屏播放页");
    assert.equal(closed.appInert, false, "浮层关闭后应解除 .app 的 inert");
    assert.ok(closed.inertCount >= 1, "全屏播放页打开期间背景区域应保持 inert");
    assert.ok(closed.active.includes("pill-btn--timer"), `焦点应回到打开浮层的定时按钮：${JSON.stringify(closed.active)}`);
    // 点击遮罩同样只关浮层
    await evaluate(`(() => { const b = document.querySelector(".player--sheet .pill-btn--skip"); b.focus(); b.click(); return true; })()`);
    await waitUntil(`!!document.querySelector(".player-popover-layer .skip-editor")`, "跳过头尾浮层打开");
    await sleep(120);
    await evaluate(`document.querySelector(".player-popover-backdrop").click()`);
    await sleep(200);
    const afterBackdrop = await snapshot();
    assert.equal(afterBackdrop.popover, false, "点击遮罩应关闭浮层");
    assert.equal(afterBackdrop.sheet, true, "点击遮罩不应关闭全屏播放页");
    // 收起全屏播放页，供后续检查使用
    await pressEscape();
    await waitUntil(`!document.querySelector(".player-sheet")`, "关闭全屏播放页");
  });

  await check("已听完重播：详情页 / 播放器主按钮 / 历史记录三种入口都立即把历史与续听进度恢复为未听完", async () => {
    const readHistory = () =>
      evaluate(`fetch("api/history").then((r) => r.json()).then((h) => h.records.find((r) => r.bookTitle.includes("小站夜灯")) || null)`);
    const readProgress = async () => {
      const h = await readHistory();
      if (!h) return null;
      return evaluate(`fetch("api/progress").then((r) => r.json()).then((p) => p.books[${JSON.stringify(h.bookId)}] || null)`);
    };
    const waitFinished = async (label) => {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        const h = await readHistory();
        if (h && h.finished) return h;
        await sleep(150);
      }
      throw new Error(`等待整本听完超时（${label}）：${JSON.stringify(await readHistory())}`);
    };
    const assertResetToUnfinished = async (label) => {
      const h = await readHistory();
      const p = await readProgress();
      assert.ok(h && h.finished === false, `${label}：历史应立即恢复为未听完：${JSON.stringify(h)}`);
      assert.ok(h.position < 3, `${label}：历史位置应回到开头：${JSON.stringify(h)}`);
      assert.ok(h.duration > 10, `${label}：重播后历史应保留已知时长：${JSON.stringify(h)}`);
      assert.ok(p && p.finished === false && p.position < 3, `${label}：续听进度应立即恢复为未听完：${JSON.stringify(p)}`);
    };
    const seekNearEnd = () =>
      evaluate(`(() => { const a = window.__audiobookAudio; if (!a || !Number.isFinite(a.duration) || a.duration <= 0) return false; a.currentTime = Math.max(0, a.duration - 0.4); return true; })()`);
    const isPlaying = () => evaluate(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused; })()`);

    // 回到书架并打开只有一集的《单篇 · 小站夜灯》详情页
    await click(".tabbar__item", 0);
    await waitUntil(`!!document.querySelector(".library .book-card")`, "回到书架");
    const openedDetail = await evaluate(`(() => {
      const card = [...document.querySelectorAll(".book-card")].find((el) => el.textContent.includes("小站夜灯"));
      if (!card) return false;
      card.querySelector(".book-card__open").click();
      return true;
    })()`);
    assert.equal(openedDetail, true, "未找到单集示例书《单篇 · 小站夜灯》");
    await waitUntil(`!!document.querySelector(".detail")`, "打开书籍详情");

    // 1) 详情页：播完 -> 按钮变为“重新播放” -> 点击后立即恢复未听完
    await click(".detail__actions .btn--primary");
    await waitUntil(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0; })()`, "详情页起播");
    assert.equal(await seekNearEnd(), true, "音频时长未就绪");
    await waitFinished("详情页");
    assert.equal(await evaluate(`document.querySelector(".detail__actions .btn--primary")?.textContent.trim()`), "重新播放");
    await click(".detail__actions .btn--primary");
    await sleep(800);
    await assertResetToUnfinished("详情页重新播放");
    await waitUntil(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0; })()`, "详情页重播开始播放");

    // 2) 播放器主按钮：播完后再点主控播放 -> 立即恢复未听完
    assert.equal(await seekNearEnd(), true, "音频时长未就绪");
    await waitFinished("播放器主按钮");
    await sleep(250);
    assert.equal(await evaluate(`!!document.querySelector(".player-sheet")`), true, "全屏播放页应保持打开");
    assert.equal(await evaluate(`document.querySelector(".player--sheet .ctrl--main")?.getAttribute("aria-label")`), "播放");
    await click(".player--sheet .ctrl--main");
    await sleep(800);
    await assertResetToUnfinished("播放器主按钮重播");
    await waitUntil(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0; })()`, "播放器重播开始播放");

    // 3) 历史页：点击“已听完”的记录 -> 从头重播并立即恢复未听完
    assert.equal(await seekNearEnd(), true, "音频时长未就绪");
    await waitFinished("历史页入口");
    await pressEscape();
    await waitUntil(`!document.querySelector(".player-sheet")`, "收起播放页");
    await click(".tabbar__item", 1);
    await waitUntil(`!!document.querySelector(".history-item")`, "进入历史页");
    await waitUntil(`document.querySelector(".history-item .history-item__tag--done")?.textContent.trim() === "已听完"`, "历史页显示已听完");
    await click(".history-item__main", 0);
    await sleep(800);
    await assertResetToUnfinished("历史页点击已听完记录");
    await waitUntil(`(() => { const a = window.__audiobookAudio; return !!a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0; })()`, "历史页重播开始播放");
    // 暂停并回到书架，避免干扰后续检查
    await evaluate(`(() => { const a = window.__audiobookAudio; if (a && !a.paused) a.pause(); return true; })()`);
    if (await evaluate(`!!document.querySelector(".player-sheet")`)) {
      await pressEscape();
      await waitUntil(`!document.querySelector(".player-sheet")`, "收起播放页");
    }
    await click(".tabbar__item", 0);
    await waitUntil(`!!document.querySelector(".library")`, "回到书架");
  });

  await check("书架 / 历史 / 设置三页在 360 与 320 宽均不横向溢出", async () => {
    for (const [w, h] of [
      [360, 640],
      [320, 568],
    ]) {
      await setViewport(w, h);
      // 书架
      assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w} 宽书架横向溢出`);
      const addChip = await evaluate(`!!document.querySelector(".folder-strip .chip--add")`);
      assert.equal(addChip, true, `本地开发管理员书架应有入口按钮（本地开发模式）：${await evaluate(`document.querySelector(".content")?.innerHTML?.slice(0, 500)`)}`);
      // 历史
      await click(".tabbar__item", 1);
      await waitUntil(`!!document.querySelector(".history-item")`, "历史页");
      assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w} 宽历史页横向溢出`);
      const hist = await evaluate(`(() => { const el = document.querySelector(".history-item"); const r = el.getBoundingClientRect(); return { right: Math.round(r.right), vw: window.innerWidth }; })()`);
      assert.ok(hist.right <= hist.vw + 1, `${w} 宽历史卡片溢出`);
      // 设置
      await click(".tabbar__item", 2);
      await waitUntil(`!!document.querySelector(".settings-page")`, "设置页");
      assert.deepEqual(await evaluate(OVERFLOW_PROBE), [], `${w} 宽设置页横向溢出`);
      await click(".tabbar__item", 0);
      await waitUntil(`!!document.querySelector(".library")`, "书架");
    }
    await setViewport(390, 844);
  });

  // ------------------------------ 普通成员（只读自定义账号） ------------------------------
  await check("普通成员：只读可播放，书架 / 设置均无“添加书库”入口，历史与设置页正常无弹窗", async () => {
    const created = await evaluate(`fetch("api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "reader", displayName: "只读成员", password: "reader123", isAdmin: false }),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    assert.ok(created.status === 201 || created.status === 200, `创建普通成员失败：${created.status} ${JSON.stringify(created.body)}`);
    await evaluate(`fetch("api/auth/logout", { method: "POST" }).then((r) => r.status)`);
    const login = await evaluate(`fetch("api/auth/custom-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "reader", password: "reader123" }),
    }).then((r) => r.status)`);
    assert.equal(login, 200, "普通成员登录失败");
    await send("Page.reload");
    await sleep(600);
    await waitUntil(
      `!!document.querySelector(".app .library .book-card") && /普通成员/.test(document.querySelector(".user-chip__sub")?.textContent || "")`,
      "普通成员书架加载",
    );
    await screenshot("member-library");

    const memberLib = await evaluate(`(() => {
      const library = document.querySelector(".library");
      const text = library ? library.textContent : "";
      return {
        addChip: document.querySelectorAll(".folder-strip .chip--add").length,
        sideAdd: document.querySelectorAll(".side-add").length,
        hasAddText: /添加书库/.test(text),
        hasDevBanner: !!document.querySelector(".dev-banner"),
        editable: document.querySelectorAll(".library input, .library textarea, .library select, .library [contenteditable='true']").length,
        cards: document.querySelectorAll(".book-card").length,
      };
    })()`);
    assert.equal(memberLib.addChip, 0, "普通成员不应看到添加书库按钮");
    assert.equal(memberLib.sideAdd, 0, "普通成员不应看到侧边栏添加书库按钮");
    assert.equal(memberLib.hasAddText, false, "普通成员书架文案不应出现“添加书库”");
    assert.equal(memberLib.hasDevBanner, false);
    assert.equal(memberLib.editable, 0);
    assert.ok(memberLib.cards > 0);

    // 普通成员仍可播放：点击播放同样自动展开全屏播放页，收起后有迷你播放器
    await click(".book-card__play", 0);
    await waitUntil(`(() => { const a = window.__audiobookAudio; const s = document.querySelector(".player-sheet"); return !!a && !a.paused && !!s && s.getBoundingClientRect().height > 0; })()`, "普通成员播放");
    await pressEscape();
    await waitUntil(`!document.querySelector(".player-sheet") && document.querySelector(".mini-player") !== null`, "普通成员迷你播放器");
    // 历史页
    await click(".tabbar__item", 1);
    await waitUntil(`!!document.querySelector(".history-item")`, "普通成员历史页");
    const memberHist = await evaluate(`(() => {
      const item = document.querySelector(".history-item");
      return {
        count: document.querySelectorAll(".history-item").length,
        active: item?.classList.contains("is-current") && item?.classList.contains("is-playing"),
        tag: item?.querySelector(".history-item__tag--playing")?.textContent?.trim() || null,
        hasDelete: !!document.querySelector(".history .btn--danger, .history [aria-label*='删除'], .history [aria-label*='清空']"),
      };
    })()`);
    assert.equal(memberHist.count, 1, `普通成员历史条数异常：${JSON.stringify(memberHist)}`);
    assert.equal(memberHist.active, true);
    assert.equal(memberHist.tag, "正在播放");
    assert.equal(memberHist.hasDelete, false);
    await screenshot("member-history");

    // 设置页
    await click(".tabbar__item", 2);
    await waitUntil(`!!document.querySelector(".settings-page")`, "普通成员设置页");
    await setViewport(360, 640);
    const memberSettings = await evaluate(`(() => {
      const page = document.querySelector(".settings-page");
      const text = page ? page.textContent : "";
      return {
        hasAddFolder: /添加书库目录|添加书库/.test(text),
        hasRemoveFolder: document.querySelectorAll(".ios-row__action, .folder-item__confirm").length,
        hasUsersEntry: /用户管理/.test(text),
        groups: [...page.querySelectorAll(".settings-group__title")].map((el) => el.textContent.trim()),
        mentionsReadonly: /普通成员|只读/.test(text),
        modals: document.querySelectorAll(".modal, .modal-backdrop, [role='dialog']").length,
      };
    })()`);
    assert.equal(memberSettings.hasAddFolder, false, "普通成员设置页不应出现添加书库目录");
    assert.equal(memberSettings.hasRemoveFolder, 0, "普通成员设置页不应出现移除书库按钮");
    assert.equal(memberSettings.hasUsersEntry, false, "普通成员不应看到用户管理入口");
    assert.ok(memberSettings.groups.includes("播放") && memberSettings.groups.includes("书库目录"));
    assert.equal(memberSettings.mentionsReadonly, true, "设置页应说明普通成员只读");
    assert.equal(memberSettings.modals, 0, "普通成员设置页也不应是弹窗");
    assert.deepEqual(await evaluate(OVERFLOW_PROBE), []);
    await screenshot("member-settings");
  });

  console.log(`\n手机端端到端验证完成：${results.filter((item) => item.ok).length}/${results.length} 项通过`);
  if (results.some((item) => !item.ok)) process.exitCode = 1;
} catch (error) {
  console.error("E2E 运行失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {
    // 忽略
  }
  chrome.kill();
  server.kill("SIGTERM");
  await sleep(400);
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // Windows 下浏览器可能仍占用临时目录，忽略清理失败
  }
}
