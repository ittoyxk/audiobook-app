import { useEffect, useState } from "react";
import type { Folder, Me, Settings } from "../types";
import { api } from "../api";
import { IconCheck, IconChevronRight, IconFolder, IconPlus, IconTrash, IconUser } from "../icons";

interface SettingsViewProps {
  settings: Settings;
  me: Me;
  folders: Folder[];
  authBusy: boolean;
  onSaved: (settings: Settings) => void;
  onAddFolder: () => void;
  onRemoveFolder: (folderId: string) => Promise<void>;
  onOpenUsers: () => void;
  onLogout: () => Promise<void>;
}

const RATE_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SEEK_OPTIONS = [10, 15, 30, 45, 60];

interface FormState {
  seekStepSec: number;
  rate: number;
}

function accountDetail(me: Me): string {
  if (me.mode === "fnos") return `已通过飞牛 NAS 授权登录 · UID ${me.uid}${me.isAdmin ? " · 管理员" : ""}`;
  if (me.mode === "custom") return `自定义账号 @${me.username}${me.isAdmin ? " · 管理员" : " · 普通成员"}`;
  return "本地开发模式";
}

/**
 * 设置页（与书架同一套页面样式，独立成页，不再使用弹窗）：
 * 播放偏好、书库目录、用户管理入口与账号 / 退出登录。
 */
export function SettingsView({
  settings,
  me,
  folders,
  authBusy,
  onSaved,
  onAddFolder,
  onRemoveFolder,
  onOpenUsers,
  onLogout,
}: SettingsViewProps) {
  const [form, setForm] = useState<FormState>({ seekStepSec: settings.seekStepSec, rate: settings.rate });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setForm({ seekStepSec: settings.seekStepSec, rate: settings.rate });
    setError(null);
  }, [settings]);

  useEffect(() => {
    setConfirmId(null);
    setConfirmLogout(false);
  }, [folders]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await api.saveSettings({ seekStepSec: form.seekStepSec, rate: form.rate });
      onSaved(result.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (folderId: string) => {
    setRemovingId(folderId);
    try {
      await onRemoveFolder(folderId);
      setConfirmId(null);
    } finally {
      setRemovingId(null);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setError(null);
    try {
      await onLogout();
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出登录失败，请重试");
      setLoggingOut(false);
      setConfirmLogout(false);
    }
  };

  const canManageFolders = me.mode === "fnos";

  return (
    <div className="settings-page">
      <section className="settings-group">
        <h2 className="settings-group__title">播放</h2>
        <div className="ios-list">
          <label className="ios-row">
            <span className="ios-row__label">快进 / 快退步长</span>
            <span className="ios-row__value">
              <select
                className="ios-select"
                value={form.seekStepSec}
                aria-label="快进快退步长"
                onChange={(event) => setForm((prev) => ({ ...prev, seekStepSec: Number(event.target.value) }))}
              >
                {SEEK_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value} 秒
                  </option>
                ))}
              </select>
            </span>
          </label>
          <label className="ios-row">
            <span className="ios-row__label">默认播放倍速</span>
            <span className="ios-row__value">
              <select
                className="ios-select"
                value={form.rate}
                aria-label="默认播放倍速"
                onChange={(event) => setForm((prev) => ({ ...prev, rate: Number(event.target.value) }))}
              >
                {RATE_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}x
                  </option>
                ))}
              </select>
            </span>
          </label>
        </div>
        <p className="settings-group__footnote">
          播放中可随时点击播放器里的倍速按钮临时切换，不影响这里的默认值。跳过片头 / 片尾按每本书单独设置，请在播放界面中调整。
        </p>
      </section>

      <section className="settings-group">
        <h2 className="settings-group__title">书库目录</h2>
        <div className="ios-list">
          {folders.length === 0 ? (
            <div className="ios-row ios-row--empty">还没有可用的书库目录</div>
          ) : (
            folders.map((folder) => (
              <div className="ios-row" key={folder.id}>
                <span className="ios-row__avatar">
                  <IconFolder size={17} />
                </span>
                <span className="ios-row__stack">
                  <span className="ios-row__label ios-row__label--truncate" title={folder.label}>
                    {folder.label}
                  </span>
                  <span className="ios-row__detail">
                    {folder.bookCount} 本书 · {folder.trackCount} 集
                  </span>
                </span>
                {canManageFolders &&
                  (confirmId === folder.id ? (
                    <span className="folder-item__confirm">
                      <button
                        type="button"
                        className="btn btn--danger btn--xs"
                        onClick={() => handleRemove(folder.id)}
                        disabled={removingId === folder.id}
                      >
                        {removingId === folder.id ? "移除中…" : "确认移除"}
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--xs"
                        onClick={() => setConfirmId(null)}
                        disabled={removingId === folder.id}
                      >
                        取消
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="ios-row__action"
                      onClick={() => setConfirmId(folder.id)}
                      aria-label={`移除书库 ${folder.label}`}
                      title="移除这个书库的授权"
                    >
                      <IconTrash size={18} />
                    </button>
                  ))}
              </div>
            ))
          )}
          {canManageFolders && (
            <button type="button" className="ios-row ios-row--button" onClick={onAddFolder} disabled={authBusy}>
              <span className="ios-row__lead">
                <IconPlus size={18} />
              </span>
              <span className="ios-row__label ios-row__label--blue">{authBusy ? "正在打开目录选择器…" : "添加书库目录"}</span>
            </button>
          )}
        </div>
        {confirmId && (
          <p className="settings-group__footnote settings-group__footnote--danger">
            移除后仅取消「听书阁」对该目录的访问授权，不会删除目录里的任何文件。
          </p>
        )}
        <p className="settings-group__footnote">
          {me.mode === "fnos"
            ? "每个书库目录对应你授权给「听书阁」的一个文件夹：其下的第一级文件夹就是书名；你只能看到自己有权读取的音频。"
            : me.mode === "custom"
              ? me.isAdmin
                ? "自定义账号共享创建者授权的书库目录；如需调整目录，请使用创建者的 NAS 账号登录管理。"
                : "普通成员账号为只读：可以浏览书库与播放，不能添加或移除书库目录；书库目录由管理员维护。"
              : "当前为本地开发模式，书库目录来自启动参数 AUDIOBOOK_DEV_DIRS。"}
        </p>
      </section>

      {me.isAdmin && (
        <section className="settings-group">
          <h2 className="settings-group__title">用户</h2>
          <div className="ios-list">
            <button type="button" className="ios-row ios-row--button" onClick={onOpenUsers}>
              <span className="ios-row__avatar ios-row__avatar--blue">
                <IconUser size={16} />
              </span>
              <span className="ios-row__stack">
                <span className="ios-row__label">用户管理</span>
                <span className="ios-row__detail">新增、修改、删除可登录的自定义账号</span>
              </span>
              <span className="ios-row__chevron" aria-hidden="true">
                <IconChevronRight size={18} />
              </span>
            </button>
          </div>
          <p className="settings-group__footnote">自定义账号可使用用户名和密码登录，拥有独立的收听进度、设置与按书跳过设置。</p>
        </section>
      )}

      <section className="settings-group">
        <h2 className="settings-group__title">账号与缓存</h2>
        <div className="ios-list">
          <div className="ios-row">
            <span className="ios-row__avatar ios-row__avatar--blue">
              <IconUser size={16} />
            </span>
            <span className="ios-row__stack">
              <span className="ios-row__label">{me.displayName || me.username || (me.mode === "fnos" ? `用户 ${me.uid}` : "本地开发用户")}</span>
              <span className="ios-row__detail">{accountDetail(me)}</span>
            </span>
          </div>
          {confirmLogout ? (
            <div className="ios-row">
              <span className="ios-row__stack">
                <span className="ios-row__label">确认退出当前账号？</span>
                <span className="ios-row__detail">退出后需重新登录，播放历史与进度保存在账号下不会丢失。</span>
              </span>
              <span className="folder-item__confirm">
                <button type="button" className="btn btn--danger btn--xs" onClick={handleLogout} disabled={loggingOut}>
                  {loggingOut ? "正在退出…" : "确认退出"}
                </button>
                <button type="button" className="btn btn--ghost btn--xs" onClick={() => setConfirmLogout(false)} disabled={loggingOut}>
                  取消
                </button>
              </span>
            </div>
          ) : (
            <button type="button" className="ios-row ios-row--button ios-row--destructive" onClick={() => setConfirmLogout(true)}>
              <span className="ios-row__label ios-row__label--center">退出登录</span>
            </button>
          )}
        </div>
        <p className="settings-group__footnote">
          支持飞牛 NAS 授权登录与自定义账号登录，自定义账号密码仅以加盐哈希保存。跳过片头 / 片尾按书籍单独保存在当前账号下。播过的音频不会保存到本机缓存（正在播放的除外），应用缓存会在启动、登录、退出及每 5 分钟自动清理。
        </p>
      </section>

      <footer className="settings-page__foot">
        {error ? (
          <span className="settings-page__error" role="alert">
            {error}
          </span>
        ) : (
          <span className="settings-page__note">设置与按书跳过设置保存在当前账号下</span>
        )}
        <button type="button" className="btn btn--primary" onClick={handleSave} disabled={saving}>
          <IconCheck size={16} /> {saving ? "保存中…" : "保存设置"}
        </button>
      </footer>
    </div>
  );
}
