import { useState, type FormEvent } from "react";
import type { AuthContext } from "../api";
import { BASE_URL } from "../api";
import { IconLock, IconUser } from "../icons";

interface LoginViewProps {
  context: AuthContext | null;
  busy: boolean;
  error: string | null;
  onLogin: () => void;
  onRetryContext: () => void;
  onCustomLogin: (username: string, password: string) => Promise<void>;
}

type LoginTab = "nas" | "custom";

/**
 * 登录页：两种登录方式以 iOS 分段标签切换。
 * 1. NAS 授权登录：身份来自飞牛 NAS 统一网关登录态，经飞牛 fnOS 桌面 / 手机 App / 网关访问时默认选中；
 * 2. 自定义账号登录：由管理员在应用内「设置 → 用户管理」创建，使用用户名 + 密码登录；
 *    通过独立端口（http://NAS地址:5001）直接用浏览器访问时没有网关注入的身份，默认切换到该标签。
 */
export function LoginView({ context, busy, error, onLogin, onRetryContext, onCustomLogin }: LoginViewProps) {
  const nasAvailable = context?.nasAvailable === true;
  const mode = context?.mode ?? null;
  const accountName = context?.displayName?.trim() || context?.username?.trim() || (mode === "local" ? "本地开发用户" : "飞牛 NAS 账号");
  const accountDetail = nasAvailable
    ? `${mode === "local" ? "本地开发模式 · 模拟 NAS 授权" : "飞牛 NAS 已授权"}${context?.isAdmin ? " · 管理员" : ""}`
    : "未检测到飞牛 NAS 登录态";

  // 统一网关访问（有 NAS 身份）默认 NAS 标签；独立端口浏览器访问（无 NAS 身份）默认自定义账号标签。
  const [tab, setTab] = useState<LoginTab>(nasAvailable ? "nas" : "custom");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  const switchTab = (next: LoginTab) => {
    if (next === tab) return;
    setTab(next);
    if (next !== "custom") setCustomError(null);
  };

  const handleCustomSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (customBusy) return;
    const name = username.trim();
    if (!name || !password) {
      setCustomError("请输入用户名和密码");
      return;
    }
    setCustomBusy(true);
    setCustomError(null);
    try {
      await onCustomLogin(name, password);
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "登录失败，请重试");
    } finally {
      setCustomBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="login__panel">
        <div className="login__hero">
          <img className="login__icon" src={`${BASE_URL}app-icon.png`} width={96} height={96} alt="" draggable={false} />
          <h1>听书阁</h1>
          <p>本地有声书播放器</p>
        </div>

        {error && (
          <p className="login__notice" role="alert">
            {error}
          </p>
        )}

        <div className="login__tabs" role="tablist" aria-label="登录方式">
          <button
            type="button"
            role="tab"
            id="login-tab-nas"
            className="login__tab"
            aria-selected={tab === "nas"}
            aria-controls="login-panel-nas"
            onClick={() => switchTab("nas")}
          >
            NAS 授权登录
          </button>
          <button
            type="button"
            role="tab"
            id="login-tab-custom"
            className="login__tab"
            aria-selected={tab === "custom"}
            aria-controls="login-panel-custom"
            onClick={() => switchTab("custom")}
          >
            自定义账号登录
          </button>
        </div>

        {tab === "nas" ? (
          <section className="login__section" role="tabpanel" id="login-panel-nas" aria-labelledby="login-tab-nas">
            <div className="login__card ios-list">
              <div className="ios-row">
                <span className="ios-row__avatar ios-row__avatar--blue">
                  <IconUser size={17} />
                </span>
                <span className="ios-row__stack">
                  <span className="ios-row__label">{nasAvailable ? accountName : "飞牛 NAS 授权"}</span>
                  <span className="ios-row__detail">{accountDetail}</span>
                </span>
                <span className={`login__status ${nasAvailable ? "is-ok" : "is-off"}`}>{nasAvailable ? "可登录" : "不可用"}</span>
              </div>
            </div>

            <button
              type="button"
              className="btn btn--primary btn--lg btn--block login__submit"
              onClick={nasAvailable ? onLogin : onRetryContext}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? "正在通过 NAS 授权登录…" : nasAvailable ? "使用 NAS 账号登录" : "重新检测 NAS 登录态"}
            </button>

            {!nasAvailable && (
              <p className="login__hint">
                当前为独立端口访问（未经过飞牛统一网关），无法获取 NAS 登录态。请切换到「自定义账号登录」；如需 NAS 授权登录，请从飞牛 fnOS 桌面、手机飞牛 App 或网关地址打开本应用。
              </p>
            )}
          </section>
        ) : (
          <form
            className="login__custom"
            role="tabpanel"
            id="login-panel-custom"
            aria-labelledby="login-tab-custom"
            onSubmit={handleCustomSubmit}
            noValidate
          >
            <div className="ios-list login__form">
              <label className="ios-row login__field">
                <span className="ios-row__avatar">
                  <IconUser size={16} />
                </span>
                <input
                  className="login__input"
                  type="text"
                  name="username"
                  autoComplete="username"
                  placeholder="用户名"
                  aria-label="自定义账号用户名"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  maxLength={24}
                  disabled={customBusy}
                />
              </label>
              <label className="ios-row login__field">
                <span className="ios-row__avatar">
                  <IconLock size={16} />
                </span>
                <input
                  className="login__input"
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder="密码"
                  aria-label="自定义账号密码"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  maxLength={72}
                  disabled={customBusy}
                />
              </label>
            </div>

            {customError && (
              <p className="login__error" role="alert">
                {customError}
              </p>
            )}

            <button
              type="submit"
              className="btn btn--primary btn--lg btn--block login__submit login__submit--custom"
              disabled={customBusy || busy}
              aria-busy={customBusy}
            >
              {customBusy ? "正在登录…" : "登录"}
            </button>

            <p className="login__hint">
              自定义账号需管理员先从飞牛 fnOS 桌面 / 手机 App 以 NAS 管理员登录，在「设置 → 用户管理」中创建；通过独立端口访问时请使用此登录方式。如忘记密码请联系管理员重置。
            </p>
          </form>
        )}

        <p className="login__footnote">
          从飞牛 fnOS 桌面 / 手机 App 或网关地址打开时默认使用飞牛 NAS 授权登录；通过独立端口（http://NAS地址:5001）在浏览器访问时请使用「自定义账号登录」。登录会话由本应用以 HttpOnly Cookie 保存 7 天，退出登录或会话失效后需重新登录。
        </p>
      </div>
    </div>
  );
}
