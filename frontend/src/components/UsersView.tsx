import { useCallback, useEffect, useState } from "react";
import type { CustomUser, Me } from "../types";
import { api, isAuthError } from "../api";
import { initialOf } from "../format";
import { IconCheck, IconChevronLeft, IconEdit, IconPlus, IconTrash, IconUser } from "../icons";

interface UsersViewProps {
  me: Me;
  /** 当前管理员修改了自己的账号信息后，刷新 me 与登录上下文。 */
  onMeChanged: () => Promise<void> | void;
  onNotify: (text: string) => void;
  onApiError: (error: unknown, fallback: string) => void;
}

type View = { mode: "list" } | { mode: "create" } | { mode: "edit"; user: CustomUser };

const USERNAME_PATTERN = /^[A-Za-z0-9_\-\u4e00-\u9fa5]{2,24}$/;

/**
 * 自定义用户管理页（仅管理员可见，独立成页）：
 * - 列表：展示全部自定义账号，提供新增 / 编辑 / 删除；
 * - 新增 / 编辑：用户名、显示名称、密码、角色；
 * - 删除后，该账号的全部登录会话立即失效，收听进度、设置与按书跳过设置一并清除。
 */
export function UsersView({ me, onMeChanged, onNotify, onApiError }: UsersViewProps) {
  const [users, setUsers] = useState<CustomUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<View>({ mode: "list" });

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const myCustomUid = me.mode === "custom" ? me.uid : null;

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.listUsers();
      setUsers(data.users);
    } catch (error) {
      onApiError(error, "加载用户列表失败");
    } finally {
      setLoading(false);
    }
  }, [onApiError]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const backToList = () => {
    setView({ mode: "list" });
    setFormError(null);
    setPassword("");
  };

  const startCreate = () => {
    setUsername("");
    setDisplayName("");
    setPassword("");
    setIsAdmin(false);
    setFormError(null);
    setActionError(null);
    setConfirmId(null);
    setView({ mode: "create" });
  };

  const startEdit = (user: CustomUser) => {
    setUsername(user.username);
    setDisplayName(user.displayName);
    setPassword("");
    setIsAdmin(user.isAdmin);
    setFormError(null);
    setActionError(null);
    setConfirmId(null);
    setView({ mode: "edit", user });
  };

  const handleSubmit = async () => {
    if (saving || view.mode === "list") return;
    const name = username.trim();
    if (!USERNAME_PATTERN.test(name)) {
      setFormError("用户名需为 2–24 位字母、数字、下划线、短横线或中文");
      return;
    }
    const display = displayName.trim();
    if (Array.from(display).length > 24) {
      setFormError("显示名称最多 24 个字符");
      return;
    }
    if (view.mode === "create" || password.length > 0) {
      if (password.length < 6 || password.length > 72) {
        setFormError("密码长度需为 6–72 位");
        return;
      }
    }
    setSaving(true);
    setFormError(null);
    try {
      if (view.mode === "create") {
        await api.createUser({ username: name, displayName: display || undefined, password, isAdmin });
        onNotify(`已创建用户「${display || name}」`);
      } else {
        const target = view.user;
        await api.updateUser(target.id, {
          username: name,
          displayName: display,
          password: password || undefined,
          isAdmin,
        });
        if (target.uid === myCustomUid) await onMeChanged();
        onNotify(`已更新用户「${display || name}」`);
      }
      setPassword("");
      setView({ mode: "list" });
      await loadUsers();
    } catch (error) {
      if (isAuthError(error)) {
        onApiError(error, "保存用户失败");
        return;
      }
      setFormError(error instanceof Error ? error.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (user: CustomUser) => {
    if (deletingId) return;
    setDeletingId(user.id);
    setActionError(null);
    try {
      await api.deleteUser(user.id);
      setConfirmId(null);
      onNotify(`已删除用户「${user.displayName || user.username}」`);
      await loadUsers();
    } catch (error) {
      if (isAuthError(error)) {
        onApiError(error, "删除用户失败");
        return;
      }
      setActionError(error instanceof Error ? error.message : "删除失败，请重试");
    } finally {
      setDeletingId(null);
    }
  };

  // ------------------------------ 新增 / 编辑表单 ------------------------------
  if (view.mode !== "list") {
    const editingSelf = view.mode === "edit" && view.user.uid === myCustomUid;
    return (
      <div className="settings-page users-page">
        <div className="page-subhead">
          <button type="button" className="icon-btn page-subhead__back" onClick={backToList} aria-label="返回用户列表">
            <IconChevronLeft size={22} />
          </button>
          <h2>{view.mode === "create" ? "新增用户" : "编辑用户"}</h2>
        </div>

        <section className="settings-group">
          <h3 className="settings-group__title">账号信息</h3>
          <div className="ios-list">
            <label className="ios-row user-form__row">
              <span className="ios-row__label">用户名</span>
              <input
                className="ios-input ios-input--wide"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="2–24 位"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={24}
                disabled={saving}
                autoFocus
                aria-label="用户名"
              />
            </label>
            <label className="ios-row user-form__row">
              <span className="ios-row__label">显示名称</span>
              <input
                className="ios-input ios-input--wide"
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="可选，默认同用户名"
                maxLength={24}
                disabled={saving}
                aria-label="显示名称"
              />
            </label>
            <label className="ios-row user-form__row">
              <span className="ios-row__label">密码</span>
              <input
                className="ios-input ios-input--wide"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={view.mode === "create" ? "6–72 位" : "留空则不修改"}
                autoComplete="new-password"
                maxLength={72}
                disabled={saving}
                aria-label={view.mode === "create" ? "登录密码" : "新密码（留空不修改）"}
              />
            </label>
            <label className="ios-row user-form__row">
              <span className="ios-row__label">角色</span>
              <span className="ios-row__value">
                <select
                  className="ios-select"
                  value={isAdmin ? "admin" : "member"}
                  onChange={(event) => setIsAdmin(event.target.value === "admin")}
                  disabled={saving}
                  aria-label="用户角色"
                >
                  <option value="member">普通成员</option>
                  <option value="admin">管理员</option>
                </select>
              </span>
            </label>
          </div>
          <p className="settings-group__footnote">
            用户名支持 2–24 位字母、数字、下划线、短横线或中文，不区分大小写且不可重复。密码 6–72 位，仅保存加盐哈希。管理员可以新增、修改、删除自定义账号。
          </p>
          {editingSelf && (
            <p className="settings-group__footnote">正在编辑当前登录的账号：修改密码后当前设备保持登录，其他设备上的会话会立即失效。</p>
          )}
        </section>

        {formError && (
          <p className="user-form__error" role="alert">
            {formError}
          </p>
        )}

        <footer className="settings-page__foot">
          <span className="settings-page__note">
            {view.mode === "create" ? "新账号共享当前管理员的书库来源，数据互相隔离" : "修改密码会使该账号其他设备上的登录失效"}
          </span>
          <div className="settings-page__actions">
            <button type="button" className="btn btn--ghost" onClick={backToList} disabled={saving}>
              取消
            </button>
            <button type="button" className="btn btn--primary" onClick={handleSubmit} disabled={saving}>
              <IconCheck size={16} /> {saving ? "保存中…" : view.mode === "create" ? "创建用户" : "保存修改"}
            </button>
          </div>
        </footer>
      </div>
    );
  }

  // ------------------------------ 用户列表 ------------------------------
  return (
    <div className="settings-page users-page">
      <p className="users-intro">
        自定义账号可使用用户名和密码登录，每个账号拥有独立的收听进度、设置与按书跳过设置；账号密码仅保存加盐哈希，管理员可随时修改或删除。
      </p>

      <section className="settings-group">
        <h2 className="settings-group__title">自定义账号（{users.length}）</h2>
        <div className="ios-list">
          <button type="button" className="ios-row ios-row--button" onClick={startCreate}>
            <span className="ios-row__lead">
              <IconPlus size={18} />
            </span>
            <span className="ios-row__label ios-row__label--blue">新增用户</span>
          </button>

          {loading && users.length === 0 ? (
            <div className="ios-row ios-row--empty">正在加载用户列表…</div>
          ) : users.length === 0 ? (
            <div className="ios-row ios-row--empty">
              <span>还没有自定义用户</span>
            </div>
          ) : (
            users.map((user) => {
              const isSelf = user.uid === myCustomUid;
              return (
                <div className="ios-row user-row" key={user.id}>
                  <span className="ios-row__avatar ios-row__avatar--blue">
                    <span className="user-avatar__initial">{initialOf(user.displayName || user.username)}</span>
                  </span>
                  <span className="ios-row__stack">
                    <span className="ios-row__label ios-row__label--truncate" title={user.displayName || user.username}>
                      {user.displayName || user.username}
                      {isSelf && <span className="user-tag user-tag--self">当前登录</span>}
                    </span>
                    <span className="ios-row__detail">
                      @{user.username} · {user.isAdmin ? "管理员" : "普通成员"} · {user.ownerMode === "fnos" ? "NAS 书库" : "本地书库"}
                    </span>
                  </span>
                  {confirmId === user.id ? (
                    <span className="folder-item__confirm">
                      <button
                        type="button"
                        className="btn btn--danger btn--xs"
                        onClick={() => handleDelete(user)}
                        disabled={deletingId === user.id}
                      >
                        {deletingId === user.id ? "删除中…" : "确认删除"}
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--xs"
                        onClick={() => setConfirmId(null)}
                        disabled={deletingId === user.id}
                      >
                        取消
                      </button>
                    </span>
                  ) : (
                    <span className="user-row__actions">
                      <button
                        type="button"
                        className="ios-row__action ios-row__action--edit"
                        onClick={() => startEdit(user)}
                        aria-label={`编辑用户 ${user.username}`}
                        title="编辑用户"
                      >
                        <IconEdit size={17} />
                      </button>
                      <button
                        type="button"
                        className="ios-row__action"
                        onClick={() => {
                          setActionError(null);
                          setConfirmId(user.id);
                        }}
                        disabled={isSelf}
                        aria-label={`删除用户 ${user.username}`}
                        title={isSelf ? "不能删除当前登录的账号" : "删除用户"}
                      >
                        <IconTrash size={17} />
                      </button>
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        {confirmId && (
          <p className="settings-group__footnote settings-group__footnote--danger">
            删除后该账号的登录会立即失效，其收听进度、设置与按书跳过设置会一并清除，且无法恢复；书库目录中的音频文件不受影响。
          </p>
        )}
        {actionError && (
          <p className="settings-group__footnote settings-group__footnote--danger" role="alert">
            {actionError}
          </p>
        )}
        <p className="settings-group__footnote">
          {myCustomUid !== null
            ? "自定义管理员创建的新账号沿用当前账号的书库来源。通过飞牛 NAS 授权登录的账号不在此列表中。"
            : "自定义账号共享当前管理员的飞牛 NAS 书库目录，彼此看不到对方的收听进度与设置。通过飞牛 NAS 授权登录的账号不在此列表中。"}
        </p>
      </section>

      <footer className="settings-page__foot">
        <span className="settings-page__note">
          <IconUser size={13} /> 当前操作账号：{me.displayName || me.username}
        </span>
      </footer>
    </div>
  );
}
