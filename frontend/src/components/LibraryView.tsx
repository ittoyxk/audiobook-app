import { memo } from "react";
import type { Book, BookProgress, Library } from "../types";
import { formatRelativeTime, formatSize, formatTime } from "../format";
import { BookCover } from "./BookCover";
import { IconBook, IconHeadphones, IconPlay, IconPlus, IconRefresh } from "../icons";

interface LibraryViewProps {
  library: Library;
  /** 当前账号是否可以管理书库目录（仅 NAS 授权账号）；普通成员 / 只读账号只能浏览与播放。 */
  canManageLibrary: boolean;
  /** 仅本地开发账号展示「本地开发模式」提示与入口；自定义普通成员共享本地书库时不展示。 */
  showLocalDev: boolean;
  filteredBooks: Book[];
  progressMap: Record<string, BookProgress>;
  continueInfo: { book: Book; progress: BookProgress } | null;
  activeFolder: string | null;
  onFolderChange: (folderId: string | null) => void;
  query: string;
  onClearQuery: () => void;
  onOpenBook: (bookId: string) => void;
  onPlayBook: (book: Book) => void;
  onContinue: () => void;
  onAddFolder: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  authBusy: boolean;
  onOpenSettings: () => void;
  currentBookId: string | null;
  isPlaying: boolean;
}

function progressPercent(progress: BookProgress): number {
  if (progress.finished) return 100;
  if (progress.duration <= 0) return 0;
  return Math.min(100, Math.max(0, (progress.position / progress.duration) * 100));
}

function FolderStrip({
  library,
  canManageLibrary,
  showLocalDev,
  activeFolder,
  onFolderChange,
  onAddFolder,
  onOpenSettings,
  authBusy,
}: {
  library: Library;
  canManageLibrary: boolean;
  showLocalDev: boolean;
  activeFolder: string | null;
  onFolderChange: (folderId: string | null) => void;
  onAddFolder: () => void;
  onOpenSettings: () => void;
  authBusy: boolean;
}) {
  const all = library.books.length;
  return (
    <div className="folder-strip" role="tablist" aria-label="书库分类">
      <button type="button" role="tab" aria-selected={activeFolder === null} className={`chip ${activeFolder === null ? "is-active" : ""}`} onClick={() => onFolderChange(null)}>
        全部 <span className="chip__count">{all}</span>
      </button>
      {library.folders.map((folder) => (
        <button
          key={folder.id}
          type="button"
          role="tab"
          aria-selected={activeFolder === folder.id}
          className={`chip ${activeFolder === folder.id ? "is-active" : ""}`}
          onClick={() => onFolderChange(folder.id)}
          title={folder.label}
        >
          <span className="chip__text">{folder.label}</span>
          <span className="chip__count">{folder.bookCount}</span>
        </button>
      ))}
      {canManageLibrary ? (
        <button type="button" className="chip chip--add" onClick={onAddFolder} disabled={authBusy}>
          <IconPlus size={15} /> {authBusy ? "处理中…" : "添加书库"}
        </button>
      ) : showLocalDev ? (
        <button type="button" className="chip chip--add" onClick={onOpenSettings}>
          本地开发模式
        </button>
      ) : null}
    </div>
  );
}

const BookCard = memo(function BookCard({
  book,
  progress,
  onOpenBook,
  onPlayBook,
  isCurrent,
  isPlaying,
}: {
  book: Book;
  progress: BookProgress | null;
  onOpenBook: (bookId: string) => void;
  onPlayBook: (book: Book) => void;
  isCurrent: boolean;
  isPlaying: boolean;
}) {
  const pct = progress ? progressPercent(progress) : 0;
  return (
    <article className={`book-card ${isCurrent ? "is-current" : ""}`}>
      <div className="book-card__cover-wrap">
        <button type="button" className="book-card__open" onClick={() => onOpenBook(book.id)} aria-label={`打开《${book.title}》`}>
          <BookCover seed={book.id} title={book.title} size="md" />
        </button>
        <button type="button" className="book-card__play" onClick={() => onPlayBook(book)} aria-label={`播放《${book.title}》`}>
          {isCurrent && isPlaying ? <span className="book-card__bars" aria-hidden="true"><i /><i /><i /></span> : <IconPlay size={18} />}
        </button>
      </div>
      <button type="button" className="book-card__body" onClick={() => onOpenBook(book.id)}>
        <span className="book-card__title">{book.title}</span>
        <span className="book-card__meta">
          {[book.group, `${book.tracks.length} 集`, formatSize(book.totalSize)].filter(Boolean).join(" · ")}
        </span>
        {progress && (
          <span className="book-card__progress" aria-hidden="true">
            <span className="book-card__progress-fill" style={{ width: `${progress.finished ? 100 : pct}%` }} />
          </span>
        )}
        {progress && (
          <span className="book-card__status">
            {progress.finished ? "已听完" : `已听 ${Math.round(pct)}% · 第 ${progress.trackIndex} 集`}
          </span>
        )}
      </button>
    </article>
  );
});

export const LibraryView = memo(function LibraryView(props: LibraryViewProps) {
  const {
    library,
    canManageLibrary,
    showLocalDev,
    filteredBooks,
    progressMap,
    continueInfo,
    activeFolder,
    onFolderChange,
    query,
    onClearQuery,
    onOpenBook,
    onPlayBook,
    onContinue,
    onAddFolder,
    onRefresh,
    refreshing,
    authBusy,
    onOpenSettings,
    currentBookId,
    isPlaying,
  } = props;

  const isLocalDev = showLocalDev;
  const totalBooks = library.books.length;
  const hasQuery = query.trim().length > 0;
  const canAdd = canManageLibrary;

  return (
    <div className="library">
      <FolderStrip
        library={library}
        canManageLibrary={canManageLibrary}
        showLocalDev={showLocalDev}
        activeFolder={activeFolder}
        onFolderChange={onFolderChange}
        onAddFolder={onAddFolder}
        onOpenSettings={onOpenSettings}
        authBusy={authBusy}
      />

      {isLocalDev && (
        <div className="dev-banner" role="note">
          <strong>本地开发模式</strong>
          <span>书库来自 AUDIOBOOK_DEV_DIRS，仅用于开发调试；安装到飞牛 fnOS 后由目录授权与用户权限控制。</span>
        </div>
      )}

      {library.truncated && (
        <div className="dev-banner" role="note">
          <strong>目录内容较多</strong>
          <span>单个书库超过 20000 个音频文件的部分未纳入本次扫描，建议按系列拆分目录。</span>
        </div>
      )}

      {library.folders.length === 0 ? (
        <section className="empty-card">
          <div className="empty-card__art" aria-hidden="true">
            <span className="empty-card__ring" />
            <BookCover seed="onboarding" title="听" size="md" className="empty-card__cover empty-card__cover--back" />
            <BookCover seed="onboarding-2" title="书" size="md" className="empty-card__cover empty-card__cover--front" />
          </div>
          <div className="empty-card__body">
            <span className="eyebrow">{canAdd ? "开始建立你的书库" : "书库目录由管理员维护"}</span>
            <h2>{canAdd ? "把有声书放进书库" : "当前账号暂无可用书库"}</h2>
            {canAdd ? (
              <>
                <p>为「听书阁」授权一个存放有声书的目录：目录下的每个一级文件夹就是一本以文件夹命名的书；文件夹内即使还有子目录，也只读取其中的音频并归入同一本书。</p>
                <ol className="steps">
                  <li>
                    <span className="steps__num">1</span>
                    <span className="steps__text">点击下方「添加书库」，选择存放有声书的目录</span>
                  </li>
                  <li>
                    <span className="steps__num">2</span>
                    <span className="steps__text">
                      目录下的 <code>mp3</code> <code>m4a</code> <code>m4b</code> <code>flac</code> <code>wav</code>{" "}
                      <code>ogg</code> <code>opus</code> <code>aac</code> 会被自动识别
                    </span>
                  </li>
                  <li>
                    <span className="steps__num">3</span>
                    <span className="steps__text">
                      第一级文件夹名就是书名，书内子目录中的音频归入同一本书，并按文件名自然排序为各集
                    </span>
                  </li>
                </ol>
              </>
            ) : (
              <p>当前为只读账号，仅可浏览与播放书库内容，不能添加或移除书库目录。如需使用，请联系管理员授权书库目录后点击下方「重新扫描」。</p>
            )}
            <div className="empty-card__actions">
              {canAdd ? (
                <button type="button" className="btn btn--primary" onClick={onAddFolder} disabled={authBusy}>
                  <IconPlus size={18} /> {authBusy ? "正在打开目录选择器…" : "添加书库"}
                </button>
              ) : (
                <button type="button" className="btn btn--primary" onClick={onRefresh} disabled={refreshing}>
                  <IconRefresh size={16} /> {refreshing ? "正在重新扫描…" : "重新扫描"}
                </button>
              )}
              <button type="button" className="btn btn--ghost" onClick={onOpenSettings}>
                查看设置
              </button>
            </div>
            {canAdd && (
              <p className="empty-card__hint">
                也可以前往飞牛 fnOS 的「应用中心 → 听书阁 → 应用设置」手动添加授权目录；授权完成后回到这里点击刷新即可。
              </p>
            )}
          </div>
        </section>
      ) : totalBooks === 0 ? (
        <section className="empty-card empty-card--compact">
          <div className="empty-card__art" aria-hidden="true">
            <span className="empty-card__ring" />
            <BookCover seed="noscan" title="空" size="md" className="empty-card__cover empty-card__cover--front" />
          </div>
          <div className="empty-card__body">
            <span className="eyebrow">已授权 {library.folders.length} 个书库目录</span>
            <h2>暂时没有发现可播放的音频</h2>
            <p>请确认书库目录下的第一级文件夹里包含以下格式的音频文件（根目录散落的音频不会成书），并且当前账号对这些文件有读取权限。</p>
            <p className="format-line">
              {["mp3", "m4a", "m4b", "flac", "wav", "ogg", "opus", "aac", "weba"].map((ext) => (
                <code key={ext}>.{ext}</code>
              ))}
            </p>
            <div className="empty-card__actions">
              <button type="button" className="btn btn--primary" onClick={onRefresh} disabled={refreshing}>
                <IconRefresh size={16} /> {refreshing ? "正在重新扫描…" : "重新扫描"}
              </button>
              {canAdd && (
                <button type="button" className="btn btn--ghost" onClick={onAddFolder} disabled={authBusy}>
                  <IconPlus size={16} /> 添加其他书库
                </button>
              )}
            </div>
          </div>
        </section>
      ) : (
        <>
          {continueInfo && !hasQuery && activeFolder === null && (
            <section className="continue-card" aria-label="继续收听">
              <div className="continue-card__cover">
                <BookCover seed={continueInfo.book.id} title={continueInfo.book.title} size="md" />
              </div>
              <div className="continue-card__body">
                <span className="eyebrow">继续收听</span>
                <h2>{continueInfo.book.title}</h2>
                <p className="continue-card__track">
                  第 {continueInfo.progress.trackIndex} 集
                  {continueInfo.book.tracks.find((track) => track.id === continueInfo.progress.trackId)?.title
                    ? ` · ${continueInfo.book.tracks.find((track) => track.id === continueInfo.progress.trackId)?.title}`
                    : ""}
                </p>
                <div className="continue-card__foot">
                  <span>
                    已听 {Math.round(progressPercent(continueInfo.progress))}% · 停在 {formatTime(continueInfo.progress.position)} · {formatRelativeTime(continueInfo.progress.updatedAt)}
                  </span>
                  <button type="button" className="btn btn--primary btn--pill" onClick={onContinue}>
                    <IconPlay size={16} /> 继续播放
                  </button>
                </div>
              </div>
              <IconHeadphones size={96} className="continue-card__deco" />
            </section>
          )}

          <div className="section-head">
            <div>
              <h2>{hasQuery ? "搜索结果" : activeFolder ? "书库书籍" : "全部书籍"}</h2>
              <p>
                {hasQuery
                  ? `找到 ${filteredBooks.length} 本与「${query.trim()}」相关的书`
                  : `${filteredBooks.length} 本书 · ${library.totalTracks} 集 · 扫描于 ${formatRelativeTime(library.scannedAt)}`}
              </p>
            </div>
          </div>

          {filteredBooks.length === 0 ? (
            <div className="nomatch">
              <IconBook size={30} />
              <h3>没有找到匹配的书</h3>
              <p>试试更换关键词，或切换到其他书库分类。</p>
              <button type="button" className="btn btn--ghost" onClick={onClearQuery}>
                清除筛选条件
              </button>
            </div>
          ) : (
            <div className="book-grid">
              {filteredBooks.map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  progress={progressMap[book.id] ?? null}
                  onOpenBook={onOpenBook}
                  onPlayBook={onPlayBook}
                  isCurrent={currentBookId === book.id}
                  isPlaying={isPlaying}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
});
