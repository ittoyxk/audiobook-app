import { useEffect } from "react";
import { api, type AuthContext } from "./api";

/** 运行期间回查登录会话（固定间隔 + 回到前台时立即检查）的最小间隔。 */
const SESSION_RECHECK_INTERVAL_MS = 60 * 1000;

/**
 * 运行期间定期回查登录会话：NAS 会话或应用会话失效时通知调用方回到登录页。
 * 瞬时网络错误忽略，等待下一轮检查。
 */
export function useSessionWatch(
  active: boolean,
  onLost: (message: string) => void,
  onContext: (context: AuthContext) => void,
): void {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const check = async () => {
      try {
        const ctx = await api.authContext();
        if (cancelled) return;
        onContext(ctx);
        if (!ctx.authenticated) onLost("登录状态已失效，请重新登录");
      } catch {
        // 瞬时网络错误忽略，等待下一轮
      }
    };
    const timer = window.setInterval(() => {
      void check();
    }, SESSION_RECHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, onLost, onContext]);
}
