import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent } from "react";
import { BASE_URL, api, isAuthError, type AuthContext } from "./api";
import { cleanupClientCaches } from "./cache";
import { clearAllPlaybackSnapshots, playbackOwnerKey } from "./playbackSession";
import { usePlaybackSync } from "./usePlaybackSync";
import { usePlaybackRestore } from "./usePlaybackRestore";
import { useSessionWatch } from "./useSessionWatch";
import { useFocusTrap } from "./useFocusTrap";
import type {
  Book,
  BookPlaybackSettings,
  BookProgress,
  BookSettingsFile,
  HistoryRecord,
  Library,
  Me,
  ProgressFile,
  Settings,
  Track,
} from "./types";
import { APP_NAME, APP_TITLE, createAuthState, describeSdkError, getSdk, initSdk, isMobileAppWebView, isPickerUnsupportedError } from "./sdk";
import { useAudioPlayer, type PlayBookOptions } from "./useAudioPlayer";
import { LoginView } from "./components/LoginView";
import { LibraryView } from "./components/LibraryView";
import { HistoryView } from "./components/HistoryView";
import { BookDetail } from "./components/BookDetail";
import { PlayerPanel } from "./components/PlayerPanel";
import { SettingsView } from "./components/SettingsView";
import { UsersView } from "./components/UsersView";
import { MiniPlayer } from "./components/MiniPlayer";
import {
  IconBook,
  IconChevronLeft,
  IconClose,
  IconFolder,
  IconHistory,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconUser,
  IconWifiOff,
} from "./icons";

const AUTH_STATE_KEY = "audiobook:auth-state";
const PENDING_STATE_KEY = "audiobook:pending-state";
const LAST_AUTH_KEY = "audiobook:last-auth";
const AUTH_MESSAGE_TYPE = "audiobook:auth-result";

const DEFAULT_SETTINGS: Settings = { seekStepSec: 15, rate: 1 };
const SHEET_MEDIA_QUERY = "(max-width: 1180px)";
const EMPTY_BOOK_SETTINGS: BookSettingsFile = { version: 1, books: {} };
const CACHE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

interface AuthResult {
  status?: string;
  error?: string;
  state?: string;
  method?: string;
  path?: string[];
}

type Phase = "loading" | "login" | "ready" | "error";
type ToastKind = "info" | "success" | "error";
/** 主内容区的页面：书架（含书籍详情）、播放历史、设置（含用户管理）。 */
type Page = "library" | "history" | "settings" | "users";

interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

function describePickerCode(code: number, msg: string): string {
  if (code === 1003201) return "管理员已关闭普通用户的目录授权能力，请联系管理员或改用应用设置添加目录";
  if (code === 1000002) return "当前账号没有目录授权权限，请确认应用已声明所需权限";
  if (code === 1000001) return "登录状态已失效，请重新登录飞牛 fnOS 后再试";
  return msg || "打开目录选择器失败，请重试";
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [fatal, setFatal] = useState("");
  const [authContext, setAuthContext] = useState<AuthContext | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginMessage, setLoginMessage] = useState<string | null>(null);

  const [me, setMe] = useState<Me | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [progress, setProgress] = useState<ProgressFile>({ version: 1, books: {} });
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [bookSettings, setBookSettings] = useState<BookSettingsFile>(EMPTY_BOOK_SETTINGS);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [page, setPage] = useState<Page>("library");
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  // 全屏播放页只在 ≤1180px 存在；宽屏由右侧常驻 .player-dock 承担。与 styles.css 的断点保持一致，
  // 避免窗口跨过断点后“播放页已隐藏但 sheetOpen 仍为 true”，把 dock 误设为 inert 导致按钮全部点不动。
  const [narrowViewport, setNarrowViewport] = useState<boolean>(() => window.matchMedia(SHEET_MEDIA_QUERY).matches);
  const [refreshing, setRefreshing] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [lang, setLang] = useState<string>(() => document.documentElement.lang || navigator.language || "zh-CN");

  const pendingStateRef = useRef<string | null>(null);
  const toastSeqRef = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia(SHEET_MEDIA_QUERY);
    const sync = () => setNarrowViewport(mq.matches);
    sync();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    // 旧版 iOS WKWebView / 旧内核只支持 addListener。
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);

  // 切到宽屏后全屏播放页不再存在：清掉 sheetOpen 状态，防止后续缩回窄屏时莫名弹出。
  useEffect(() => {
    if (!narrowViewport && sheetOpen) setSheetOpen(false);
  }, [narrowViewport, sheetOpen]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const sheetPullRef = useRef<{
    startY: number;
    startX: number;
    startTime: number;
    lastY: number;
    dragging: boolean;
  } | null>(null);
  const libraryRef = useRef<Library | null>(null);
  const handleSessionLostRef = useRef<(message: string | null) => void>(() => undefined);
  libraryRef.current = library;

  const resetAuthFlow = useCallback(() => {
    pendingStateRef.current = null;
    sessionStorage.removeItem(AUTH_STATE_KEY);
    sessionStorage.removeItem(PENDING_STATE_KEY);
  }, []);

  const pushToast = useCallback((text: string, kind: ToastKind = "info") => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, text, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  // 播放历史与统一保存点（进度 + 历史，失败退避重试）。
  const {
    historyRecords,
    setInitialRecords,
    startHistory,
    persistProgress,
    linkRestored,
    reset: resetPlaybackSync,
  } = usePlaybackSync({
    getLibrary: () => libraryRef.current,
    onAuthLost: (message) => handleSessionLostRef.current(message ?? null),
  });

  const refreshAuthContext = useCallback(async (): Promise<AuthContext | null> => {
    try {
      const ctx = await api.authContext();
      setAuthContext(ctx);
      return ctx;
    } catch {
      return null;
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const meData = await api.me();
      const [libraryData, progressData, settingsData, bookSettingsData, historyData] = await Promise.all([
        api.library(),
        api.progress(),
        api.settings(),
        api.bookSettings(),
        api.history(),
      ]);
      setMe(meData);
      setLibrary(libraryData);
      setProgress(progressData);
      setSettings(settingsData);
      setBookSettings(bookSettingsData);
      setInitialRecords(historyData.records);
      setLoginMessage(null);
      setPhase("ready");
    } catch (error) {
      if (isAuthError(error)) {
        // 未登录或登录会话已失效：回到登录页（仅 NAS 授权登录）
        resetPlaybackSync();
        setLoginMessage(error.message);
        setPhase("login");
        void refreshAuthContext();
      } else {
        setFatal(error instanceof Error ? error.message : "加载书库失败");
        setPhase((prev) => (prev === "ready" ? prev : "error"));
      }
    }
  }, [refreshAuthContext, resetPlaybackSync, setInitialRecords]);

  // 播放器的每个保存点（约每 8 秒 / 切集 / 暂停 / 听完）：同时更新本地进度并提交进度与历史。
  const handleProgress = useCallback(
    (bookId: string, record: BookProgress) => {
      setProgress((prev) => ({ version: 1, books: { ...prev.books, [bookId]: record } }));
      persistProgress(bookId, record);
    },
    [persistProgress],
  );

  const playbackOwner = useMemo(() => (me ? playbackOwnerKey(me) : null), [me]);
  const player = useAudioPlayer({ settings, bookSettings, progress, onProgress: handleProgress, sessionOwner: playbackOwner });
  const { playBook: startPlayback, restoreFromSnapshot, release: releasePlayer, timeStore, toggle, next } = player;

  // 关闭 / 刷新应用后恢复上次的播放队列、位置、倍速与定时，并关联该书未听完的历史记录。
  usePlaybackRestore({
    ready: phase === "ready",
    owner: playbackOwner,
    library,
    historyRecords,
    restoreFromSnapshot,
    linkRestored,
  });

  /** 会话失效 / 退出登录：释放音频缓冲与用户数据，回到登录页。 */
  const handleSessionLost = useCallback(
    (message: string | null) => {
      releasePlayer();
      setSelectedBookId(null);
      setPage("library");
      resetPlaybackSync();
      setActiveFolder(null);
      setQuery("");
      setSheetOpen(false);
      setMe(null);
      setLibrary(null);
      setProgress({ version: 1, books: {} });
      setSettings(DEFAULT_SETTINGS);
      setBookSettings(EMPTY_BOOK_SETTINGS);
      setToasts([]);
      setLoginMessage(message);
      clearAllPlaybackSnapshots();
      setPhase("login");
      void refreshAuthContext();
    },
    [refreshAuthContext, releasePlayer, resetPlaybackSync],
  );
  handleSessionLostRef.current = handleSessionLost;

  const handleApiFailure = useCallback(
    (error: unknown, fallback: string) => {
      if (isAuthError(error)) {
        handleSessionLost(error.message || "登录状态已失效，请重新使用 NAS 账号登录");
        return;
      }
      pushToast(error instanceof Error ? error.message : fallback, "error");
    },
    [handleSessionLost, pushToast],
  );

  const handleAuthResult = useCallback(
    async (result: AuthResult | null | undefined, stateOk: boolean) => {
      if (!stateOk) {
        pushToast("授权结果校验失败，请重新尝试", "error");
        return;
      }
      const expected = pendingStateRef.current || sessionStorage.getItem(AUTH_STATE_KEY);
      if (result?.state && expected && result.state !== expected) {
        pushToast("授权结果与本次请求不匹配，请重新尝试", "error");
        return;
      }
      pendingStateRef.current = null;
      sessionStorage.removeItem(AUTH_STATE_KEY);
      sessionStorage.removeItem(PENDING_STATE_KEY);

      if (!result || result.status === "cancel") {
        pushToast("已取消授权", "info");
        return;
      }
      if (result.status === "success") {
        try {
          const lib = await api.refreshLibrary();
          setLibrary(lib);
          pushToast(`书库已更新，共 ${lib.books.length} 本书`, "success");
        } catch (error) {
          handleApiFailure(error, "书库刷新失败");
        }
        return;
      }
      if (result.error === "access_denied") {
        pushToast("当前账号无权完成目录授权，请确认已登录且有权限后重试", "error");
        return;
      }
      pushToast("授权未完成，请重试", "error");
    },
    [handleApiFailure, pushToast],
  );

  const handleLogin = useCallback(async () => {
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginMessage(null);
    try {
      await api.login();
      // 登录成功后清理一次应用缓存（不涉及音乐文件持久化）
      await cleanupClientCaches({ keepPlaybackSession: true });
      await loadAll();
      pushToast("已通过 NAS 账号登录", "success");
    } catch (error) {
      setLoginMessage(error instanceof Error ? error.message : "登录失败，请重试");
      void refreshAuthContext();
    } finally {
      setLoginBusy(false);
    }
  }, [loadAll, loginBusy, pushToast, refreshAuthContext]);

  /** 自定义账号登录（用户名 + 密码）：登录成功后清理应用缓存并加载该账号自己的数据。 */
  const handleCustomLogin = useCallback(
    async (username: string, password: string) => {
      await api.customLogin(username, password);
      await cleanupClientCaches({ keepPlaybackSession: true });
      await loadAll();
      pushToast("登录成功", "success");
    },
    [loadAll, pushToast],
  );

  const handleRetryContext = useCallback(async () => {
    if (loginBusy) return;
    setLoginBusy(true);
    try {
      const ctx = await refreshAuthContext();
      if (!ctx) {
        setLoginMessage("无法连接应用服务，请稍后重试");
        return;
      }
      if (ctx.nasAvailable) {
        setLoginMessage(ctx.authenticated ? null : "已检测到飞牛 NAS 登录态，请点击「使用 NAS 账号登录」");
        if (ctx.authenticated) await loadAll();
      } else {
        setLoginMessage("仍未检测到飞牛 NAS 登录态，请确认从飞牛 fnOS 桌面、飞牛 App 或已登录飞牛 NAS 的浏览器访问");
      }
    } finally {
      setLoginBusy(false);
    }
  }, [loadAll, loginBusy, refreshAuthContext]);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // 网络异常时仍然清理本地状态并回到登录页
    }
    await cleanupClientCaches();
    handleSessionLost("已退出登录，请重新登录");
  }, [handleSessionLost]);

  // 初始化 SDK、主题与语言；恢复登录会话或进入登录页
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const sdk = await initSdk();
      if (cancelled) return;
      try {
        const config = await sdk.getPlatformConfig();
        if (config?.theme === "dark" || config?.theme === "light") {
          document.documentElement.dataset.theme = config.theme;
        }
        if (typeof config?.language === "string" && config.language) {
          document.documentElement.lang = config.language;
          setLang(config.language);
        }
      } catch {
        // 非宿主环境拿不到平台配置时，主题与语言走浏览器默认值。
      }
      try {
        await sdk.setTitle(APP_TITLE);
      } catch {
        // 忽略宿主标题设置失败
      }
      // 主题 / 语言监听仅支持 Web 宿主环境（sdk.isWeb && !sdk.isStandaloneWeb）
      if (sdk.isWeb === true && sdk.isStandaloneWeb === false) {
        sdk
          .$on("os/theme", (theme: string) => {
            if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
          })
          .catch(() => undefined);
        sdk
          .$on("os/language", (language: string) => {
            if (typeof language === "string" && language) {
              document.documentElement.lang = language;
              setLang(language);
            }
          })
          .catch(() => undefined);
      }
      if (cancelled) return;

      // 先取出（并清除）无 opener 的目录授权回调结果，再清理应用缓存，避免误清有效的 state。
      let pendingAuth: { result?: AuthResult; stateOk?: boolean } | null = null;
      const lastRaw = sessionStorage.getItem(LAST_AUTH_KEY);
      if (lastRaw) {
        sessionStorage.removeItem(LAST_AUTH_KEY);
        try {
          pendingAuth = JSON.parse(lastRaw) as { result?: AuthResult; stateOk?: boolean };
        } catch {
          pendingAuth = null;
        }
      }

      let ctx: AuthContext | null = null;
      try {
        ctx = await api.authContext();
      } catch (error) {
        if (cancelled) return;
        setFatal(error instanceof Error ? error.message : "无法连接应用服务");
        setPhase("error");
        return;
      }
      if (cancelled || !ctx) return;
      setAuthContext(ctx);

      // 启动时自动清理一次应用缓存（听书阁不保存音乐文件缓存，仅清残留）
      await cleanupClientCaches({ keepAuthFlow: false, keepPlaybackSession: true });
      if (cancelled) return;

      if (ctx.authenticated) {
        await loadAll();
        if (!cancelled && pendingAuth) void handleAuthResult(pendingAuth.result, pendingAuth.stateOk !== false);
      } else {
        setPhase("login");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handleAuthResult, loadAll]);

  // 接收授权回调页通过 postMessage 发回的结果（仅接受同源消息）
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; result?: AuthResult; stateOk?: boolean } | null;
      if (!data || data.type !== AUTH_MESSAGE_TYPE) return;
      void handleAuthResult(data.result, data.stateOk !== false);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [handleAuthResult]);

  // 运行期间定期回查登录会话：NAS 会话或应用会话失效时回到登录页
  useSessionWatch(phase === "ready", handleSessionLost, setAuthContext);

  // 定时自动清理客户端应用缓存（只清理听书阁命名空间，正在播放的音频不受影响）
  useEffect(() => {
    if (phase !== "ready") return;
    const run = () => {
      void cleanupClientCaches({ keepAuthFlow: true, keepPlaybackSession: true });
    };
    const timer = window.setInterval(run, CACHE_CLEANUP_INTERVAL_MS);
    window.addEventListener("pagehide", run);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", run);
    };
  }, [phase]);

  // 宿主语言变化后，用新语言重新获取语义化目录名
  const langRef = useRef(lang);
  useEffect(() => {
    if (langRef.current === lang) return;
    langRef.current = lang;
    if (phase !== "ready") return;
    api
      .library()
      .then((lib) => setLibrary(lib))
      .catch((error: unknown) => {
        if (isAuthError(error)) handleSessionLost(error.message);
      });
  }, [handleSessionLost, lang, phase]);

  // 没有音频时自动收起全屏播放器
  useEffect(() => {
    if (!player.track && sheetOpen) setSheetOpen(false);
  }, [player.track, sheetOpen]);

  // 开始播放后自动弹出播放页（仅 ≤1180px；宽屏桌面由右侧常驻播放面板展示）。
  // 用户播放中手动收起播放页时不会重复弹出；暂停后再次播放或切换曲目开始播放时会重新打开。
  const narrowViewportRef = useRef(narrowViewport);
  narrowViewportRef.current = narrowViewport;
  const playingTrackId = player.isPlaying ? player.track?.id ?? null : null;
  useEffect(() => {
    if (playingTrackId && narrowViewportRef.current) setSheetOpen(true);
  }, [playingTrackId]);

  // 固定主页：禁止整页被拖动 / 回弹，只允许内部滚动容器（书架、设置、播放器等）自身滚动。
  useEffect(() => {
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      // 输入框、进度滑块、下拉框等需要正常的触摸拖动，不做拦截。
      if (target.closest("input, textarea, select, [contenteditable='true']")) return;
      let node: Element | null = target;
      while (node && node !== document.body && node !== document.documentElement) {
        const style = window.getComputedStyle(node);
        const scrollableY = /(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
        const scrollableX = /(auto|scroll|overlay)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        if (scrollableY || scrollableX) return;
        node = node.parentElement;
      }
      if (event.cancelable) event.preventDefault();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => document.removeEventListener("touchmove", onTouchMove);
  }, []);

  const selectedBook = useMemo(() => {
    if (!library || !selectedBookId) return null;
    return library.books.find((book) => book.id === selectedBookId) ?? null;
  }, [library, selectedBookId]);

  // 书库刷新后书籍可能不存在或分类被移除，及时回到有效状态
  useEffect(() => {
    if (library && selectedBookId && !library.books.some((book) => book.id === selectedBookId)) {
      setSelectedBookId(null);
    }
  }, [library, selectedBookId]);
  useEffect(() => {
    if (library && activeFolder && !library.folders.some((folder) => folder.id === activeFolder)) {
      setActiveFolder(null);
    }
  }, [library, activeFolder]);
  useEffect(() => {
    if (page === "users" && me && !me.isAdmin) setPage("settings");
  }, [page, me]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [selectedBookId, page]);

  // 同步页面标题：播放中把「集名 · 书名」写入 document.title（飞牛 App WebView / iOS 锁屏
  // 与部分不支持 Media Session 元数据的宿主会用页面标题显示“正在播放”），宿主标题栏仍保持页面名。
  useEffect(() => {
    const pageTitle = selectedBook
      ? `${selectedBook.title} · ${APP_TITLE}`
      : page === "history"
        ? `播放历史 · ${APP_TITLE}`
        : page === "settings"
          ? `设置 · ${APP_TITLE}`
          : page === "users"
            ? `用户管理 · ${APP_TITLE}`
            : APP_TITLE;
    const nowPlaying = player.track && player.queue ? `${player.track.title} · ${player.queue.bookTitle}` : "";
    try {
      const sdk = getSdk();
      // sdk.setTitle 会把 document.title 改成页面名（并同步宿主标题栏），
      // 因此先同步宿主页面名，再把 document.title 覆写为正在播放的「集名 · 书名」。
      sdk.setTitle(pageTitle).catch(() => undefined);
    } catch {
      // 忽略标题同步失败
    }
    document.title = nowPlaying ? `${nowPlaying} · ${APP_TITLE}` : pageTitle;
  }, [selectedBook, page, player.track, player.queue]);

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const lib = await api.refreshLibrary();
      setLibrary(lib);
      pushToast(`书库已更新，共 ${lib.books.length} 本书`, "success");
    } catch (error) {
      handleApiFailure(error, "刷新书库失败");
    } finally {
      setRefreshing(false);
    }
  }, [handleApiFailure, pushToast, refreshing]);

  const handleAddFolder = useCallback(async () => {
    if (authBusy) return;
    setAuthBusy(true);
    let navigating = false;
    try {
      const sdk = getSdk();
      const state = createAuthState();
      pendingStateRef.current = state;
      sessionStorage.setItem(AUTH_STATE_KEY, state);
      sessionStorage.setItem(PENDING_STATE_KEY, state);
      const sidebarGroup = ["myFiles", "otherShare", "external", "favorites"];
      const redirectUri = `${BASE_URL}callback.html`;

      if (sdk.isStandaloneWeb) {
        // 独立浏览器页面：走宿主授权路由，回调页处理后通知本页刷新
        await sdk.openAppAuth(
          "pickUserFile",
          { appName: APP_NAME, directory: true, sidebarGroup, redirectUri, state },
          { target: "_blank", features: "width=750,height=630" },
        );
        pushToast("请在新打开的授权页面中选择书库目录，完成后返回本页", "info");
        return;
      }

      try {
        // 飞牛 fnOS 桌面 / 新版手机 App 宿主内直接调起目录选择器
        const result = await sdk.pickUserFile({
          directory: true,
          title: "选择有声书书库目录",
          okText: "确认授权",
          sidebarGroup,
        });
        if (result && result.code === 0) {
          if (result.data && result.data.length > 0) {
            await handleAuthResult({ status: "success", state, path: result.data }, true);
          } else {
            pushToast("没有选择目录", "info");
            resetAuthFlow();
          }
        } else if (result) {
          pushToast(describePickerCode(result.code, result.msg), "error");
          resetAuthFlow();
        } else {
          pushToast("没有选择目录", "info");
          resetAuthFlow();
        }
        return;
      } catch (pickerError) {
        if (!isPickerUnsupportedError(pickerError)) throw pickerError;
        // 旧版手机 App（appApi < v1.0）没有 pickUserFile：降级为网关授权路由。
        // 手机 WebView 不支持弹窗，直接在当前 WebView 打开授权页；回调页暂存结果并自动返回本应用。
        const url = await sdk.buildAppAuthUrl("pickUserFile", {
          appName: APP_NAME,
          directory: true,
          sidebarGroup,
          redirectUri,
          state,
        });
        const popup = !isMobileAppWebView() ? window.open(url, "_blank", "width=750,height=630") : null;
        if (popup) {
          pushToast("请在新打开的授权页面中选择书库目录，完成后返回本页", "info");
        } else {
          navigating = true;
          pushToast("正在打开系统目录授权页，完成后会自动返回", "info");
          window.location.assign(url);
        }
      }
    } catch (error) {
      if (!navigating) resetAuthFlow();
      pushToast(describeSdkError(error), "error");
    } finally {
      setAuthBusy(false);
    }
  }, [authBusy, handleAuthResult, pushToast, resetAuthFlow]);

  const handleRemoveFolder = useCallback(
    async (folderId: string) => {
      try {
        await api.removeFolder(folderId);
        const lib = await api.library();
        setLibrary(lib);
        setActiveFolder((current) => (current === folderId ? null : current));
        pushToast("已移除书库授权，目录中的文件不受影响", "success");
      } catch (error) {
        handleApiFailure(error, "移除书库失败");
      }
    },
    [handleApiFailure, pushToast],
  );

  const handleSettingsSaved = useCallback(
    (saved: Settings) => {
      setSettings(saved);
      pushToast("设置已保存", "success");
    },
    [pushToast],
  );

  /** 保存某本书独立的片头 / 片尾设置（只更新该书的记录，不影响其他书）。 */
  const handleSaveBookSkip = useCallback(
    async (bookId: string, values: BookPlaybackSettings) => {
      const result = await api.saveBookSettings(bookId, values);
      setBookSettings((prev) => ({
        version: 1,
        books: { ...prev.books, [bookId]: result.settings },
      }));
      pushToast(values.skipHeadSec === 0 && values.skipTailSec === 0 ? "已重置本书的跳过设置" : "已保存本书的跳过设置", "success");
    },
    [pushToast],
  );

  /** 管理员修改了自己的自定义账号信息（用户名 / 显示名 / 角色）后刷新当前身份。 */
  const handleMeChanged = useCallback(async () => {
    try {
      const meData = await api.me();
      setMe(meData);
      await refreshAuthContext();
    } catch (error) {
      handleApiFailure(error, "刷新账号信息失败");
    }
  }, [handleApiFailure, refreshAuthContext]);

  const continueInfo = useMemo(() => {
    if (!library) return null;
    let best: { book: Book; progress: BookProgress } | null = null;
    for (const book of library.books) {
      const item = progress.books[book.id];
      if (!item || item.finished) continue;
      if (!book.tracks.some((track) => track.id === item.trackId)) continue;
      if (!best || item.updatedAt > best.progress.updatedAt) best = { book, progress: item };
    }
    return best;
  }, [library, progress]);

  const filteredBooks = useMemo(() => {
    if (!library) return [];
    const keyword = query.trim().toLowerCase();
    return library.books.filter((book) => {
      if (activeFolder && book.folderId !== activeFolder) return false;
      if (!keyword) return true;
      if (book.title.toLowerCase().includes(keyword) || book.group.toLowerCase().includes(keyword)) return true;
      return book.tracks.some((track) => track.title.toLowerCase().includes(keyword));
    });
  }, [library, activeFolder, query]);

  /** 所有由用户发起的播放入口：起播后立即写入播放历史（每本书只保留最新一条）。 */
  const playBook = useCallback(
    (book: Book, trackId?: string, options?: PlayBookOptions) => {
      const info = startPlayback(book, { trackId, ...options });
      if (info) startHistory(book, info);
    },
    [startHistory, startPlayback],
  );

  const handlePlayBook = useCallback((book: Book) => playBook(book), [playBook]);

  const handlePlaySelectedBook = useCallback(() => {
    if (selectedBook) playBook(selectedBook);
  }, [playBook, selectedBook]);

  const handlePlayTrack = useCallback(
    (track: Track) => {
      if (selectedBook) playBook(selectedBook, track.id);
    },
    [playBook, selectedBook],
  );

  const handleContinue = useCallback(() => {
    if (continueInfo) playBook(continueInfo.book);
  }, [continueInfo, playBook]);

  /** 点击某条播放历史记录：从该记录对应的书、曲目与位置开始播放（已听完的记录从头重播）。 */
  const playHistoryRecord = useCallback(
    (record: HistoryRecord) => {
      if (!library) return;
      const book = library.books.find((item) => item.id === record.bookId);
      if (!book) {
        pushToast(`《${record.bookTitle}》已不在当前书库中`, "error");
        return;
      }
      playBook(book, record.trackId, { explicitStart: true, startAt: record.finished ? 0 : record.position });
      // 手机 / 窄屏：点击历史记录后直接展开全屏播放页（即使点的正是当前正在播放的同一本书，也给出即时反馈）；宽屏由常驻 dock 展示。
      if (narrowViewport) setSheetOpen(true);
    },
    [library, playBook, pushToast, narrowViewport],
  );

  // ---------- 导航：书架根 / 返回上一级 / 历史 / 设置（与旧弹窗拆开） ----------
  const openLibraryRoot = useCallback(() => {
    setPage("library");
    setSelectedBookId(null);
    setActiveFolder(null);
    setQuery("");
    contentRef.current?.scrollTo({ top: 0 });
  }, []);

  const openLibraryFolder = useCallback((folderId: string | null) => {
    setPage("library");
    setSelectedBookId(null);
    setActiveFolder(folderId);
    setQuery("");
    contentRef.current?.scrollTo({ top: 0 });
  }, []);

  const openBook = useCallback((bookId: string) => {
    setPage("library");
    setSelectedBookId(bookId);
  }, []);

  const openHistory = useCallback(() => {
    setPage("history");
    setSelectedBookId(null);
  }, []);

  const openSettings = useCallback(() => {
    setPage("settings");
    setSelectedBookId(null);
  }, []);

  const openUsers = useCallback(() => {
    setPage("users");
    setSelectedBookId(null);
  }, []);

  /** 底部标签栏：点当前已激活的标签回到页面根并滚动到顶部。 */
  const handleTabHistory = useCallback(() => {
    if (page === "history" && !selectedBookId) {
      contentRef.current?.scrollTo({ top: 0 });
      return;
    }
    openHistory();
  }, [openHistory, page, selectedBookId]);

  const handleTabSettings = useCallback(() => {
    if ((page === "settings" || page === "users") && !selectedBookId) {
      if (page === "users") {
        setPage("settings");
        return;
      }
      contentRef.current?.scrollTo({ top: 0 });
      return;
    }
    openSettings();
  }, [openSettings, page, selectedBookId]);

  /** 顶栏返回：书籍详情只回到书架列表（保留分类与搜索）；用户管理回到设置。 */
  const goBack = useCallback(() => {
    if (selectedBookId) {
      setSelectedBookId(null);
      return;
    }
    if (page === "users") {
      setPage("settings");
      return;
    }
    if (page !== "library") setPage("library");
  }, [page, selectedBookId]);

  const handleFolderChange = useCallback((folderId: string | null) => {
    setSelectedBookId(null);
    setActiveFolder(folderId);
  }, []);

  const handleClearQuery = useCallback(() => {
    setQuery("");
    setActiveFolder(null);
  }, []);

  const handleOpenSheet = useCallback(() => setSheetOpen(true), []);
  const handleCloseSheet = useCallback(() => setSheetOpen(false), []);
  const handleOpenBookFromSheet = useCallback(
    (bookId: string) => {
      setSheetOpen(false);
      openBook(bookId);
    },
    [openBook],
  );

  const folderLabelById = useMemo(() => {
    const map = new Map<string, string>();
    library?.folders.forEach((folder) => map.set(folder.id, folder.label));
    return map;
  }, [library]);

  // 全屏播放页：焦点移入播放器、Tab 在播放器内循环、Esc 收起，背景区域设为 inert。
  // 仅在窄屏且播放页实际渲染时生效；宽屏的 dock 绝不能被设为 inert。
  const sheetVisible = sheetOpen && Boolean(player.track) && narrowViewport;
  useFocusTrap(sheetVisible, sheetRef, { onEscape: handleCloseSheet, initialFocus: ".player__sheet-head .icon-btn" });
  useEffect(() => {
    if (!sheetVisible) return;
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".sidebar, .main, .tabbar, .mini-player, .player-dock"));
    for (const node of nodes) node.setAttribute("inert", "");
    return () => {
      for (const node of nodes) node.removeAttribute("inert");
    };
  }, [sheetVisible]);

  const toastsView = toasts.length > 0 && (
    <div className="toasts" aria-live={toasts.some((toast) => toast.kind === "error") ? "assertive" : "polite"}>
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          {toast.text}
        </div>
      ))}
    </div>
  );

  /** 播放页下拉最小化：只滚动到顶部且向下拖动时生效，避免与进度条 / 输入控件冲突。 */
  const resetSheetPull = useCallback(() => {
    const el = sheetRef.current;
    if (el) {
      el.style.transition = "";
      el.style.transform = "";
    }
    sheetPullRef.current = null;
  }, []);

  const handleSheetTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) {
      sheetPullRef.current = null;
      return;
    }
    const target = event.target as Element | null;
    if (target?.closest("input, textarea, select, button, a, .player-popover-layer")) {
      sheetPullRef.current = null;
      return;
    }
    const el = sheetRef.current;
    if (!el || el.scrollTop > 0) {
      sheetPullRef.current = null;
      return;
    }
    const touch = event.touches[0];
    sheetPullRef.current = {
      startY: touch.clientY,
      startX: touch.clientX,
      startTime: Date.now(),
      lastY: touch.clientY,
      dragging: false,
    };
  }, []);

  const handleSheetTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    const pull = sheetPullRef.current;
    if (!pull || event.touches.length !== 1) return;
    const el = sheetRef.current;
    if (!el) return;
    if (el.scrollTop > 0) {
      resetSheetPull();
      return;
    }
    const touch = event.touches[0];
    const dy = touch.clientY - pull.startY;
    const dx = touch.clientX - pull.startX;
    if (dy <= 0) {
      if (pull.dragging) {
        pull.dragging = false;
        el.style.transition = "none";
        el.style.transform = "";
      }
      return;
    }
    if (Math.abs(dx) > Math.max(18, dy * 0.9)) {
      resetSheetPull();
      return;
    }
    if (dy > 6) {
      pull.dragging = true;
      pull.lastY = touch.clientY;
      el.style.transition = "none";
      el.style.transform = `translate3d(0, ${Math.min(180, dy * 0.55)}px, 0)`;
    }
  }, [resetSheetPull]);

  const handleSheetTouchEnd = useCallback(() => {
    const pull = sheetPullRef.current;
    sheetPullRef.current = null;
    const el = sheetRef.current;
    if (!pull || !pull.dragging || !el) return;
    const dy = pull.lastY - pull.startY;
    const elapsed = Math.max(1, Date.now() - pull.startTime);
    const velocity = dy / elapsed;
    if (dy >= 64 || (dy >= 28 && velocity >= 0.35)) {
      el.style.transition = "";
      el.style.transform = "";
      setSheetOpen(false);
      return;
    }
    el.style.transition = "transform 0.22s cubic-bezier(0.32, 0.72, 0, 1)";
    el.style.transform = "";
    window.setTimeout(() => {
      if (el) el.style.transition = "";
    }, 240);
  }, []);

  if (phase === "loading") {
    return (
      <div className="splash">
        <div className="splash__brand">
          <img className="splash__appicon" src={`${BASE_URL}app-icon.png`} width={88} height={88} alt="" draggable={false} />
          <h1>{APP_TITLE}</h1>
          <p>正在整理书架…</p>
        </div>
        <span className="splash__loader" aria-hidden="true" />
      </div>
    );
  }

  if (phase === "login") {
    return (
      <>
        <LoginView
          context={authContext}
          busy={loginBusy}
          error={loginMessage}
          onLogin={handleLogin}
          onRetryContext={handleRetryContext}
          onCustomLogin={handleCustomLogin}
        />
        {toastsView}
      </>
    );
  }

  if (phase === "error" || !me || !library) {
    return (
      <div className="splash">
        <div className="splash__card">
          <span className="splash__icon">
            <IconWifiOff size={28} />
          </span>
          <h1>书架暂时没有打开</h1>
          <p>{fatal || "加载失败，请稍后重试"}</p>
          <button type="button" className="btn btn--primary btn--pill" onClick={() => window.location.reload()}>
            <IconRefresh size={16} /> 重新加载
          </button>
        </div>
      </div>
    );
  }

  const currentBookId = player.queue?.bookId ?? null;
  // 书库目录管理（添加 / 移除）仅对 NAS 授权账号开放；自定义账号（含普通成员）只读，只能浏览与播放。
  const canManageLibrary = me.mode === "fnos";
  const isDetailTopbar = Boolean(selectedBook) || page !== "library";
  const headingTitle = selectedBook
    ? selectedBook.title
    : page === "history"
      ? "播放历史"
      : page === "settings"
        ? "设置"
        : page === "users"
          ? "用户管理"
          : null;
  const headingSubtitle = selectedBook
    ? selectedBook.group || "书籍详情"
    : page === "history"
      ? `${historyRecords.length} 本书 · 仅保留最近一次播放位置`
      : page === "settings"
        ? "播放偏好 · 书库目录 · 账号"
        : page === "users"
          ? "自定义账号与权限管理"
          : `${library.books.length} 本书 · ${library.totalTracks} 集`;
  const showUsersPage = page === "users" && me.isAdmin;
  const showSettingsPage = page === "settings" || page === "users";
  const libraryIsEmpty = page === "library" && !selectedBook && library.books.length === 0;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand__icon" src={`${BASE_URL}app-icon.png`} width={34} height={34} alt="" draggable={false} />
          <div className="brand__text">
            <span className="brand__name">{APP_TITLE}</span>
            <span className="brand__sub">本地有声书</span>
          </div>
        </div>

        <nav className="side-nav" aria-label="书库导航">
          <span className="side-nav__label">书库</span>
          <button
            type="button"
            className={`side-item ${page === "library" && !selectedBookId && activeFolder === null ? "is-active" : ""}`}
            onClick={openLibraryRoot}
          >
            <IconBook size={18} />
            <span className="side-item__text">全部书籍</span>
            <span className="side-item__count">{library.books.length}</span>
          </button>
          {library.folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              className={`side-item ${page === "library" && !selectedBookId && activeFolder === folder.id ? "is-active" : ""}`}
              title={folder.label}
              onClick={() => openLibraryFolder(folder.id)}
            >
              <IconFolder size={18} />
              <span className="side-item__text">{folder.label}</span>
              <span className="side-item__count">{folder.bookCount}</span>
            </button>
          ))}
        </nav>

        <nav className="side-nav" aria-label="收听记录">
          <span className="side-nav__label">我的</span>
          <button
            type="button"
            className={`side-item ${page === "history" ? "is-active" : ""}`}
            onClick={openHistory}
          >
            <IconHistory size={18} />
            <span className="side-item__text">播放历史</span>
            <span className="side-item__count">{historyRecords.length}</span>
          </button>
        </nav>

        {canManageLibrary && (
          <button type="button" className="btn btn--outline btn--block side-add" onClick={handleAddFolder} disabled={authBusy}>
            <IconPlus size={17} /> {authBusy ? "正在处理…" : "添加书库"}
          </button>
        )}

        <div className="sidebar__spacer" />

        <div className="sidebar__foot">
          <button
            type="button"
            className={`side-item ${showSettingsPage ? "is-active" : ""}`}
            onClick={openSettings}
            aria-current={showSettingsPage ? "page" : undefined}
          >
            <IconSettings size={18} />
            <span className="side-item__text">设置</span>
          </button>
          <button type="button" className="user-chip" title="打开设置与账号" aria-label="打开设置与账号" onClick={openSettings}>
            <span className="user-chip__avatar">
              <IconUser size={15} />
            </span>
            <span className="user-chip__text">
              <span className="user-chip__name">{me.displayName || me.username || (me.mode === "fnos" ? `用户 ${me.uid}` : "本地开发")}</span>
              <span className="user-chip__sub">
                {me.mode === "fnos"
                  ? `NAS 授权登录 · UID ${me.uid}`
                  : me.mode === "custom"
                    ? `自定义账号${me.isAdmin ? " · 管理员" : " · 普通成员"}`
                    : "本地开发模式"}
              </span>
            </span>
          </button>
        </div>
      </aside>

      <main className="main">
        <header className={`topbar ${isDetailTopbar ? "topbar--detail" : ""}`}>
          <div className="topbar__left">
            {(selectedBook || page === "users") && (
              <button
                type="button"
                className="icon-btn topbar__back"
                onClick={goBack}
                aria-label={page === "users" && !selectedBook ? "返回设置" : "返回书架"}
              >
                <IconChevronLeft size={24} />
              </button>
            )}
            <div className="topbar__heading">
              <h1>
                {headingTitle ?? (
                  <>
                    <span className="only-narrow">{APP_TITLE}</span>
                    <span className="only-wide">我的书架</span>
                  </>
                )}
              </h1>
              <p>{headingSubtitle}</p>
            </div>
          </div>
          {!selectedBook && page === "library" && (
            <label className="search">
              <IconSearch size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索书名、作者或选集"
                aria-label="搜索书籍"
                enterKeyHint="search"
              />
              {query && (
                <button type="button" className="search__clear" onClick={() => setQuery("")} aria-label="清空搜索">
                  <IconClose size={12} />
                </button>
              )}
            </label>
          )}
          <div className="topbar__actions">
            {page !== "history" && (
              <button
                type="button"
                className="icon-btn topbar__history"
                onClick={openHistory}
                aria-label="播放历史"
                title="播放历史"
              >
                <IconHistory size={19} />
              </button>
            )}
            {!selectedBook && page === "library" && (
              <button
                type="button"
                className={`icon-btn ${refreshing ? "is-spinning" : ""}`}
                onClick={handleRefresh}
                disabled={refreshing}
                aria-label="刷新书库"
                title="重新扫描书库"
              >
                <IconRefresh size={19} />
              </button>
            )}
            {page !== "settings" && page !== "users" && (
              <button type="button" className="icon-btn topbar__settings" onClick={openSettings} aria-label="设置" title="设置">
                <IconSettings size={19} />
              </button>
            )}
          </div>
        </header>

        <div className={`content${libraryIsEmpty ? " content--empty" : ""}`} ref={contentRef}>
          {selectedBook ? (
            <BookDetail
              book={selectedBook}
              folderLabel={folderLabelById.get(selectedBook.folderId) ?? "已授权书库"}
              progress={progress.books[selectedBook.id] ?? null}
              activeTrackId={player.queue?.bookId === selectedBook.id ? player.track?.id ?? null : null}
              isPlaying={player.isPlaying}
              timeStore={timeStore}
              onPlayTrack={handlePlayTrack}
              onPlayBook={handlePlaySelectedBook}
            />
          ) : page === "history" ? (
            <HistoryView
              records={historyRecords}
              library={library}
              currentBookId={currentBookId}
              isPlaying={player.isPlaying}
              onPlayRecord={playHistoryRecord}
              onGoLibrary={openLibraryRoot}
            />
          ) : showUsersPage ? (
            <UsersView
              me={me}
              onMeChanged={handleMeChanged}
              onNotify={(text) => pushToast(text, "success")}
              onApiError={handleApiFailure}
            />
          ) : showSettingsPage ? (
            <SettingsView
              settings={settings}
              me={me}
              folders={library.folders}
              authBusy={authBusy}
              onSaved={handleSettingsSaved}
              onAddFolder={handleAddFolder}
              onRemoveFolder={handleRemoveFolder}
              onOpenUsers={openUsers}
              onLogout={handleLogout}
            />
          ) : (
            <LibraryView
              library={library}
              canManageLibrary={canManageLibrary}
              showLocalDev={me.mode === "local"}
              filteredBooks={filteredBooks}
              progressMap={progress.books}
              continueInfo={continueInfo}
              activeFolder={activeFolder}
              onFolderChange={handleFolderChange}
              query={query}
              onClearQuery={handleClearQuery}
              onOpenBook={openBook}
              onPlayBook={handlePlayBook}
              onContinue={handleContinue}
              onAddFolder={handleAddFolder}
              onRefresh={handleRefresh}
              refreshing={refreshing}
              authBusy={authBusy}
              onOpenSettings={openSettings}
              currentBookId={currentBookId}
              isPlaying={player.isPlaying}
            />
          )}
        </div>
      </main>

      <aside className="player-dock">
        <PlayerPanel
          player={player}
          book={selectedBook && selectedBook.id === currentBookId ? selectedBook : null}
          settings={settings}
          bookSettings={bookSettings}
          variant="dock"
          onSaveSkipSettings={handleSaveBookSkip}
          onOpenBook={openBook}
        />
      </aside>

      {player.track && player.queue && !sheetOpen && (
        <MiniPlayer
          queue={player.queue}
          trackTitle={player.track.title}
          isPlaying={player.isPlaying}
          hasNext={player.hasNext}
          timeStore={timeStore}
          onOpen={handleOpenSheet}
          onToggle={toggle}
          onNext={next}
        />
      )}

      {/* 手机端底部标签栏：书架 / 播放历史 / 设置放在拇指最易触达的底部（仅 ≤760px 显示；宽屏由侧边栏承担导航） */}
      <nav className="tabbar" aria-label="主导航">
        <button
          type="button"
          className={`tabbar__item ${page === "library" ? "is-active" : ""}`}
          onClick={openLibraryRoot}
          aria-current={page === "library" ? "page" : undefined}
        >
          <IconBook size={22} />
          <span className="tabbar__label">书架</span>
        </button>
        <button
          type="button"
          className={`tabbar__item ${page === "history" ? "is-active" : ""}`}
          onClick={handleTabHistory}
          aria-current={page === "history" ? "page" : undefined}
        >
          <span className="tabbar__icon">
            <IconHistory size={22} />
            {historyRecords.length > 0 && (
              <span className="tabbar__badge" aria-hidden="true">
                {historyRecords.length > 99 ? "99+" : historyRecords.length}
              </span>
            )}
          </span>
          <span className="tabbar__label">播放历史</span>
        </button>
        <button
          type="button"
          className={`tabbar__item ${showSettingsPage ? "is-active" : ""}`}
          onClick={handleTabSettings}
          aria-current={showSettingsPage ? "page" : undefined}
        >
          <IconSettings size={22} />
          <span className="tabbar__label">设置</span>
        </button>
      </nav>

      {sheetVisible && (
        <div
          className="player-sheet"
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          aria-label="播放器"
          onTouchStart={handleSheetTouchStart}
          onTouchMove={handleSheetTouchMove}
          onTouchEnd={handleSheetTouchEnd}
          onTouchCancel={resetSheetPull}
        >
          <PlayerPanel
            player={player}
            book={library.books.find((book) => book.id === currentBookId) ?? null}
            settings={settings}
            bookSettings={bookSettings}
            variant="sheet"
            onClose={handleCloseSheet}
            onSaveSkipSettings={handleSaveBookSkip}
            onOpenBook={handleOpenBookFromSheet}
          />
        </div>
      )}

      {toastsView}
    </div>
  );
}
