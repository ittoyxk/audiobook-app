import { TrimApp, type AppAuthResult } from "@trimjs/web-app";

const APP_NAME = "audiobook";
const AUTH_STATE_KEY = "audiobook:auth-state";
const LAST_AUTH_KEY = "audiobook:last-auth";
const AUTH_MESSAGE_TYPE = "audiobook:auth-result";

const titleEl = document.getElementById("title");
const messageEl = document.getElementById("message");
const backEl = document.getElementById("back") as HTMLAnchorElement | null;

function describe(result: AppAuthResult): { title: string; message: string } {
  if (result.status === "success") {
    return { title: "目录授权成功", message: "正在返回听书阁并刷新书库…" };
  }
  if (result.status === "cancel") {
    return { title: "已取消授权", message: "没有选择目录，正在返回听书阁…" };
  }
  if (result.error === "access_denied") {
    return { title: "没有授权权限", message: "当前账号无法完成该目录授权，正在返回听书阁…" };
  }
  return { title: "授权未完成", message: "授权过程中出现问题，正在返回听书阁…" };
}

let result: AppAuthResult;
try {
  const sdk = new TrimApp({ appName: APP_NAME });
  result = sdk.parseAppAuthCallback(window.location.href);
} catch {
  result = { status: "error" };
}

// 校验 state 是否属于本次请求（无 opener 的流程在应用页返回后还会再校验一次）。
const storedState = sessionStorage.getItem(AUTH_STATE_KEY);
const stateOk = !result.state || !storedState || result.state === storedState;

const info = describe(result);
if (titleEl) titleEl.textContent = info.title;
if (messageEl) messageEl.textContent = info.message;
document.title = `${info.title} · 听书阁`;

const payload = { type: AUTH_MESSAGE_TYPE, result, stateOk };

const opener = window.opener as Window | null;
if (opener && !opener.closed) {
  try {
    // 仅通知同源的应用页面
    opener.postMessage(payload, window.location.origin);
  } catch {
    // 忽略通知失败，下方会展示返回链接
  }
  window.setTimeout(() => {
    window.close();
  }, 650);
  window.setTimeout(() => {
    if (!window.closed) {
      if (messageEl) messageEl.textContent = "授权结果已发送到听书阁，可以关闭此页面，或点击下方按钮返回。";
      if (backEl) backEl.hidden = false;
    }
  }, 1100);
} else {
  // 没有 opener（例如 _self 流程）：保存结果后自动回到应用页面
  try {
    sessionStorage.setItem(LAST_AUTH_KEY, JSON.stringify({ result, stateOk }));
  } catch {
    // 忽略存储失败
  }
  window.setTimeout(() => {
    const base = new URL("./", window.location.href).toString();
    window.location.replace(base);
  }, 700);
}
