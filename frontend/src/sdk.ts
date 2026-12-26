import { TrimApp } from "@trimjs/web-app";

/** 与 manifest.appname 保持一致。 */
export const APP_NAME = "audiobook";
export const APP_TITLE = "听书阁";

let instance: TrimApp | null = null;

export function getSdk(): TrimApp {
  if (!instance) {
    instance = new TrimApp({ appName: APP_NAME });
  }
  return instance;
}

/**
 * 初始化 SDK 并等待宿主探测完成（最多等待一小段时间，避免非宿主环境长时间卡住）。
 * 说明：SDK 需要 manifest 中声明 micro_app=true 才能在 fnOS 微应用环境中生效。
 */
export async function initSdk(): Promise<TrimApp> {
  const sdk = getSdk();
  try {
    await Promise.race([
      sdk.ready(),
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, 1200);
      }),
    ]);
  } catch {
    // 宿主初始化失败时保持默认状态，后续通过 isStandaloneWeb 判断能力。
  }
  return sdk;
}

/** 是否运行在飞牛 fnOS 宿主内（桌面 iframe 或手机 App WebView）。 */
export function isHosted(sdk: TrimApp): boolean {
  return sdk.isStandaloneWeb !== true;
}

/** 生成不可预测的授权 state，用于回调校验。 */
export function createAuthState(): string {
  const bytes = new Uint8Array(16);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function describeSdkError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/requires appApi/i.test(message)) return "当前手机 App 版本过低，无法直接打开目录选择器；请更新飞牛 App 后重试，或改用浏览器 / 桌面端添加书库";
  if (/not supported|unsupported/i.test(message)) return "当前环境不支持该操作，请在飞牛 fnOS 桌面或手机 App 中使用";
  if (/timeout/i.test(message)) return "等待飞牛 fnOS 宿主响应超时，请重试";
  return message || "操作失败，请重试";
}

/** 手机 App 自带的 WebView（存在 Flutter InAppWebView 桥）。 */
export function isMobileAppWebView(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { flutter_inappwebview?: unknown }).flutter_inappwebview);
}

/**
 * 判断 pickUserFile 调用失败是否属于“当前宿主不提供该能力”（例如旧版手机 App 的
 * appApi < v1.0 报 `pickUserFile requires appApi >= v1.0`），这类错误可以降级到授权路由页。
 * 用户主动取消、权限不足等业务错误不在此列。
 */
export function isPickerUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /requires appApi|not supported|unsupported|not available|is not a function/i.test(message);
}
