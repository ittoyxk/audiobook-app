<div align="center">

# 听书阁 · 飞牛 fnOS 本地有声书播放应用

**把 NAS 上的有声书文件夹，变成一个 iOS 风格的听书阁**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](#)
[![fnOS](https://img.shields.io/badge/fnOS-%E2%89%A5%201.2.0401-0a84ff.svg)](https://developer.fnnas.com/)
[![React](https://img.shields.io/badge/React-18-61dafb.svg)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-v22-339933.svg)](https://nodejs.org/)

<img src="docs/screenshots/04-desktop-playing.png" alt="桌面端播放面板" width="820">

</div>

一个原生（Native）飞牛 fnOS 应用：扫描你授权的书库目录，把**第一级文件夹作为书名**（书内子目录只读取音频、不参与归类），提供 iOS 系统风格的电脑与手机书架和播放器。支持**飞牛 NAS 授权登录**与**自定义账号（用户名 + 密码）**两种登录方式；**跳过头尾按每本书单独设置**（进度条上方按钮点开**最上层底部对齐弹窗**、用 0–600 秒**数字输入框**调整，互不影响）；支持**定时停止播放**（15 / 30 / 60 分钟，默认 30 分钟，后台继续倒计时，到点自动暂停）；**播放页下拉最小化**到迷你播放器；**播放历史**按账号逐本记录当前听到的集数与秒数（每本书只保留一条最新记录，不重复），点击记录直接从该书续播；**设置与用户管理取消弹窗、独立成页**（与书架同一套页面样式，手机端由底部标签栏直达）；**普通成员账号只读**，仅可浏览与播放、不能添加或移除书库目录；**关闭 / 重开应用可恢复播放与倒计时**；**主页固定不可拖动**，**开始播放后自动弹出播放页**；支持断点续听、倍速与快进快退；接入系统 Media Session（音频元素挂载到页面、页面标题同步为「集名 · 书名」兜底，锁屏 / 通知栏 / 系统媒体面板展示书名、集名、封面，锁屏按钮为上一集 / 下一集并可控制播放，iOS 锁屏「正在播放」组件稳定显示）；默认不保存音乐缓存并自动清理应用缓存。除飞牛桌面 / 手机 App / 统一网关外，安装后也可在浏览器直接访问**独立 HTTP 端口**（`http://<NAS 地址>:5001/`，自动跳转 `/app/audiobook/`，使用自定义账号登录）。

<table width="100%">
  <thead>
    <tr>
      <th width="18%" align="left">项</th>
      <th width="82%" align="left">内容</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="18%" align="left">应用包名 / 显示名</td>
      <td width="82%" align="left"><code>audiobook</code> / 听书阁　（版本 <code>1.0.0</code>）</td>
    </tr>
    <tr>
      <td width="18%" align="left">运行方式</td>
      <td width="82%" align="left">Native 应用，依赖 <code>nodejs_v22</code>，后端零第三方运行时依赖</td>
    </tr>
    <tr>
      <td width="18%" align="left">技术栈</td>
      <td width="82%" align="left">TypeScript：Node.js 内置模块后端 + React 18 / Vite 5 前端</td>
    </tr>
    <tr>
      <td width="18%" align="left">包管理</td>
      <td width="82%" align="left"><strong>pnpm workspace</strong>（<code>pnpm-workspace.yaml</code>；构建期允许 <code>esbuild</code> 脚本）</td>
    </tr>
    <tr>
      <td width="18%" align="left">访问方式</td>
      <td width="82%" align="left">① 统一网关 <code>/app/audiobook</code>（Unix Socket <code>app.sock</code>，桌面 / 手机 App 入口）；② <strong>独立 HTTP 端口 <code>5001</code></strong>（<code>service_port=5001</code>，监听 <code>0.0.0.0</code>），浏览器访问 <code>http://&lt;NAS 地址&gt;:5001/</code> 自动跳到 <code>/app/audiobook/</code>，仅支持自定义账号登录</td>
    </tr>
    <tr>
      <td width="18%" align="left">登录方式</td>
      <td width="82%" align="left"><strong>登录页标签切换</strong>：飞牛 NAS 授权依据网关注入身份（有 NAS 身份时默认选中「NAS 授权登录」；独立端口无 NAS 身份时自动默认「自定义账号登录」）；自定义账号由管理员在「设置 → 用户管理」新增 / 修改 / 删除（用户名 + 密码，scrypt 加盐哈希保存）。会话均为 <code>HttpOnly; SameSite=Lax</code> Cookie（7 天滑动有效）：网关 <code>audiobook_sid</code>、独立端口 <code>audiobook_port_sid</code>，互不覆盖</td>
    </tr>
    <tr>
      <td width="18%" align="left">跳过头尾</td>
      <td width="82%" align="left"><strong>按书籍独立</strong>：进度条上方按钮行从左到右为「倍速 / 跳过头尾 / 定时」；点「跳过头尾」在<strong>整个页面最上层、底部对齐</strong>弹出设置面板（Portal 到 body，带遮罩，不挤动页面），片头 / 片尾改用 0–600 秒<strong>数字输入框</strong>设置并保存到当前账号 <code>book-settings.json</code>，不影响其他书</td>
    </tr>
    <tr>
      <td width="18%" align="left">定时停止</td>
      <td width="82%" align="left">进度条上方「定时」按钮：最上层底部对齐面板，可选 15 / 30 / 60 分钟，默认 30 分钟；开始后按钮显示倒计时，到期自动暂停播放并清除定时，可中途取消或重新开始；<strong>后台 / 锁屏时按绝对截止时间继续倒计时（音频 <code>timeupdate</code> + 可见性恢复兜底），关闭 / 刷新后重新打开恢复倒计时</strong></td>
    </tr>
    <tr>
      <td width="18%" align="left">下拉最小化</td>
      <td width="82%" align="left">手机全屏播放页（<code>.player-sheet</code>）在顶部向下拖动超过阈值即可最小化到迷你播放器，音频不中断；未过阈值自动回弹；播放页内滚动后不会误触发</td>
    </tr>
    <tr>
      <td width="18%" align="left">关闭恢复</td>
      <td width="82%" align="left">应用最小化 / 关闭后保存播放会话快照（书籍 / 曲目 ID、进度位置、倍速、是否播放、定时截止时间，按账号键保存于 <code>localStorage</code>）；重新打开登录后恢复队列 / 曲目 / 位置 / 倍数与倒计时，浏览器允许时自动续播；定时已到点则不续播；退出登录清除快照</td>
    </tr>
    <tr>
      <td width="18%" align="left">播放历史</td>
      <td width="82%" align="left">按账号保存在 <code>history.json</code>：<strong>每本书只保留一条最新记录</strong>（最多 300 本），记录当前听到的曲目 / 集数 / 位置与是否听完；同一本书再次播放、切集或重播都原地更新并移到最前，不产生重复记录（旧数据中的重复记录在加载时自动合并为最近一条）。桌面侧边栏「我的 → 播放历史」/ 手机端底部标签栏「播放历史」（常驻拇指区，带记录数角标）进入：每本书一行，展示第几集、听到第几秒 / 总时长与进度条；点击立即从记录的集数与位置开始播放（已听完则从头重播）；<strong>不提供删除 / 清空功能</strong>；播放中约每 8 秒、切集、暂停、听完及页面隐藏时通过同一保存点同步进度与历史</td>
    </tr>
    <tr>
      <td width="18%" align="left">页面风格</td>
      <td width="82%" align="left">iOS 系统风格：SF / 苹方字体、分组背景 <code>#F2F2F7</code>、内嵌分组列表、毛玻璃、系统蓝强调色、深浅色；<strong>设置 / 用户管理为独立页面</strong>（与书架同款的 <code>.content</code> 内容页，不再使用弹窗），仅播放器的跳过头尾 / 定时为最上层底部面板；整页固定视口，主页外壳不可拖动 / 回弹</td>
    </tr>
    <tr>
      <td width="18%" align="left">应用图标</td>
      <td width="82%" align="left">深海蓝 + 香槟金「书页化声波」新图标（2048 生成 → 透明化 → 256 / 64，替换全部图标文件）</td>
    </tr>
    <tr>
      <td width="18%" align="left">目标系统</td>
      <td width="82%" align="left">飞牛 fnOS <code>1.2.1202</code>（<code>os_min_version=1.2.0401</code>，App ≥ <code>1.34.0</code>）</td>
    </tr>
    <tr>
      <td width="18%" align="left">项目位置</td>
      <td width="82%" align="left"><code>D:\Java\new\audiobook-app</code></td>
    </tr>
  </tbody>
</table>

## 界面预览

> 全部 22 张截图位于 [`docs/screenshots/`](docs/screenshots/)，均以相对路径引用，GitHub 与本地 Markdown 预览均可直接显示。

### 桌面端（1440 × 900）

<table width="100%">
  <thead>
    <tr>
      <th width="50%" align="center">登录页（NAS 授权 + 自定义账号）</th>
      <th width="50%" align="center">桌面端书架</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/01-desktop-login.png" width="360" alt="登录页（NAS 授权 + 自定义账号）"></td>
      <td width="50%" align="center"><img src="docs/screenshots/02-desktop-library.png" width="360" alt="桌面端书架"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>桌面端书籍详情</strong></td>
      <td width="50%" align="center"><strong>播放面板与选项行（倍速 / 跳过头尾 / 定时）</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/03-desktop-detail.png" width="360" alt="桌面端书籍详情"></td>
      <td width="50%" align="center"><img src="docs/screenshots/04-desktop-playing.png" width="360" alt="播放面板与选项行"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>按书跳过设置（最上层底部弹窗，数字输入）</strong></td>
      <td width="50%" align="center"><strong>另一本书独立回填</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/05-desktop-skip-editor.png" width="360" alt="桌面按书跳过设置"></td>
      <td width="50%" align="center"><img src="docs/screenshots/06-desktop-skip-other-book.png" width="360" alt="另一本书独立回填"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>设置独立页面（取消弹窗）</strong></td>
      <td width="50%" align="center"><strong>用户管理（管理员）</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/07-desktop-settings.png" width="360" alt="设置独立页面"></td>
      <td width="50%" align="center"><img src="docs/screenshots/08-desktop-users.png" width="360" alt="用户管理"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>新增 / 编辑用户（同页二级视图）</strong></td>
      <td width="50%" align="center"><strong>删除用户（行内二次确认）</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/09-desktop-user-form.png" width="360" alt="新增编辑用户"></td>
      <td width="50%" align="center"><img src="docs/screenshots/11-desktop-user-delete.png" width="360" alt="删除用户确认"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>自定义账号书架（普通成员只读）</strong></td>
      <td width="50%" align="center"><strong>深色模式书架</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/10-desktop-custom-user-library.png" width="360" alt="自定义账号书架"></td>
      <td width="50%" align="center"><img src="docs/screenshots/17-desktop-dark-library.png" width="360" alt="深色模式书架"></td>
    </tr>
    <tr>
      <td width="50%" align="center"><strong>深色模式跳过弹窗</strong></td>
      <td width="50%" align="center"><strong>定时停止播放（默认 30 分钟）</strong></td>
    </tr>
    <tr>
      <td width="50%" align="center"><img src="docs/screenshots/18-desktop-dark-skip.png" width="360" alt="深色模式跳过弹窗"></td>
      <td width="50%" align="center"><img src="docs/screenshots/19-desktop-timer.png" width="360" alt="桌面定时停止播放"></td>
    </tr>
  </tbody>
</table>

### 手机端（390 × 844，2× 截图）

<table width="100%">
  <thead>
    <tr>
      <th width="25%" align="center">手机端登录</th>
      <th width="25%" align="center">手机端书架</th>
      <th width="25%" align="center">下拉最小化 · 迷你播放器</th>
      <th width="25%" align="center">全屏播放器 + 按书跳过</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="25%" align="center"><img src="docs/screenshots/12-mobile-login.png" width="160" alt="手机端登录"></td>
      <td width="25%" align="center"><img src="docs/screenshots/13-mobile-library.png" width="160" alt="手机端书架"></td>
      <td width="25%" align="center"><img src="docs/screenshots/14-mobile-mini.png" width="160" alt="下拉最小化后的迷你播放器"></td>
      <td width="25%" align="center"><img src="docs/screenshots/15-mobile-player-skip.png" width="160" alt="手机全屏播放器与按书跳过"></td>
    </tr>
    <tr>
      <td width="25%" align="center"><strong>设置独立页面</strong></td>
      <td width="25%" align="center"><strong>定时停止播放</strong></td>
      <td width="25%" align="center"><strong>播放历史（三态，每书一条）</strong></td>
      <td width="25%" align="center"><strong>未添加书库引导页</strong></td>
    </tr>
    <tr>
      <td width="25%" align="center"><img src="docs/screenshots/16-mobile-settings.png" width="160" alt="手机端设置独立页面"></td>
      <td width="25%" align="center"><img src="docs/screenshots/20-mobile-timer.png" width="160" alt="手机端定时停止播放"></td>
      <td width="25%" align="center"><img src="docs/screenshots/21-mobile-history.png" width="160" alt="手机播放历史"></td>
      <td width="25%" align="center"><img src="docs/screenshots/22-mobile-onboarding.png" width="160" alt="未添加书库引导页"></td>
    </tr>
  </tbody>
</table>

## 功能

- **两种登录方式（登录页 iOS 分段标签切换，默认选中「NAS 授权登录」）**：
  - **NAS 授权登录（网关入口默认标签）**：登录页默认只显示 NAS 授权卡片与「使用 NAS 账号登录」按钮；身份来自统一网关的登录态（`X-Trim-Userid` 等 Header，仅网关 Unix Socket 连接可信），服务端创建会话并写入 `HttpOnly` Cookie `audiobook_sid`；支持退出登录、会话失效自动回到登录页、每 60 秒及回到前台时回查。
  - **自定义账号登录（切换到「自定义账号登录」标签；独立端口默认标签）**：点击标签后显示用户名 / 密码表单与「登录」按钮；账号由管理员（NAS 管理员或自定义管理员）在「设置 → 用户管理」新增、修改（用户名 / 显示名称 / 密码 / 角色）、删除。普通成员看不到用户管理入口（接口返回 403）；不能删除当前登录账号；改密使该账号其他设备会话立即失效；删除账号会立即注销其全部会话并清除其数据目录。**普通成员对书库只读**：页面不展示「添加书库」及移除书库目录入口，仅可浏览书库、播放、维护自己的进度 / 历史与播放偏好；书库目录由管理员维护。退出登录或刷新后标签按入口类型决定：网关入口回到默认的「NAS 授权登录」，独立端口仍默认「自定义账号登录」。
- **数据隔离**：自定义账号共享创建者（管理员）的书库目录，但收听进度、全局设置、按书跳过设置保存在各自 `users/custom-<uid>/` 下；与 NAS 账号进度互不影响。密码只保存 scrypt 哈希 + 每用户随机盐，登录失败 5 分钟内 8 次后限流 429。
- **浏览器访问独立端口**：安装后同一进程同时监听独立 HTTP 端口 `5001` 与网关 Socket；浏览器打开 `http://<NAS 地址>:5001/` 会 302 跳到 `/app/audiobook/`，页面、播放、Range、进度与按书设置等功能完整可用。独立端口不经过统一网关，**忽略客户端自带的 `X-Trim-*` 身份头**，因此不能伪造 NAS 用户 / 管理员，也不提供 NAS 授权登录，只支持「自定义账号登录」。首次使用前请先从飞牛桌面 / 手机 App 以 NAS 管理员创建自定义账号；如需公网访问请前置 HTTPS 反代并限制来源。
- **播放器选项行与按书跳过头尾**：桌面右侧播放面板 / 手机全屏播放器的进度条上方，从左到右依次排列「倍速」「跳过头尾」「定时」三个按钮。点「跳过头尾」弹出的设置面板通过 Portal 挂在 `body` 上，**位于整个页面最上层（`z-index:130`）并底部对齐**（桌面居中最大 540px，手机全宽，带遮罩与顶部 grabber，点击遮罩或按 Esc 关闭），**不挤动页面也不滚动播放器**；片头 / 片尾改用**数字输入框**（`type="number"`、0–600 秒整数、失焦自动限幅，0 表示不跳过）→「保存设置」。每本书各自保存 `skipHeadSec / skipTailSec`，片头在起播 / 切集时生效，片尾在播放中到点自动切下一集（最后一集听完停止）；全局设置仍只保留步长与默认倍速。
- **定时停止播放**：「定时」按钮打开同一套最上层底部对齐面板，提供 15 / 30 / 60 分钟三档，默认选中 30 分钟；点「开始定时」后按钮显示剩余时间，可取消或重新开始；倒计时按**绝对截止时间**计算，切换书籍 / 切集不重置。除前台 500ms 刷新与到点 `setTimeout` 外，还在音频 `timeupdate`、`visibilitychange / focus / pageshow` 中按 `Date.now()` 复核，**后台 / 锁屏时计时器被节流也能到点自动暂停**；定时截止时间随播放快照写入 `localStorage`，关闭 / 刷新重新打开后若尚未到期会继续倒计时，到期自动暂停并清除。退出登录 / 会话失效清除快照。
- **播放页下拉最小化**：手机全屏播放页在顶部（`scrollTop=0`）向下拖动时，页面跟随手指下移（最多 180px）；松手时下移 ≥64px 或快速下滑即最小化到迷你播放器（播放继续），未过阈值回弹；从按钮 / 输入框等控件起手不触发，避免误操作。
- **关闭 / 重开恢复播放与倒计时**：`useAudioPlayer` 在播放、暂停、切集、定时变化、`timeupdate`（约 2s）、`visibilitychange hidden`、`pagehide`、`beforeunload` 时把最小播放快照（`audiobook:playback:<mode>:<uid>`）写入 localStorage；书库加载完成后自动恢复队列 / 曲目 / 位置 / 倍速 / 定时。定时在关闭期间已到期则不自动续播；浏览器自动播放策略拦截时停在原位置等待点击播放。应用缓存清理通过 `keepPlaybackSession` 保留该快照，退出登录 / 会话失效清除。
- **播放历史**：每本书只保留一条最新记录（按账号保存），记录当前听到的曲目、集数、位置、时长与是否听完；同一本书再次起播、切集或听完重播时由服务端原地更新同一条记录并移到最前，不新增重复记录（历史文件加载时也会按 `bookId` 合并旧数据）。保存合并为单一保存点：约每 8 秒、切集、暂停、听完、`pagehide / visibilitychange` 时通过同一队列同时提交进度与历史（失败按 2s → 6s 退避重试，恢复联网或回到前台立即重试，登录失效回到登录页，历史记录被清理时自动重建）。历史页每本书一行，展示集数、秒数与进度条，当前播放的书以三态区分（**正在播放** / 已暂停 / 已听完），不在当前书库的置底弱化；点击即从该记录起播并展开播放页；页面不提供删除单条与清空功能（服务端历史接口仅保留查询 / 新建更新 / 更新进度）。
- **设置与用户管理独立成页（取消弹窗）**：设置不再是弹窗 —— 桌面端由侧边栏「设置 / 账号卡片」、手机端由底部标签栏「设置」进入与书架同款的内容页面（`.content` 内 `.settings-page` 分组列表），含「播放」「书库目录」「用户」「账号与缓存」及底部保存栏；退出登录 / 移除书库目录为行内二次确认；管理员在设置页点「用户管理」进入独立的用户管理页（新增 / 编辑用户为同页内二级表单，顶部返回按钮回列表，顶栏返回按钮回设置；普通成员看不到入口与页面）。**弹窗组件 `SettingsDialog` / `UserManagerDialog` 已删除**；手机端 320 / 360 / 390 宽下无横向溢出。
- **播放内核升级与系统媒体控制兼容**：高频进度（`currentTime / duration`）改用外部可变 store + `useSyncExternalStore` 只驱动进度文字，不再每秒重渲染整棵 `App`（列表 / 卡片 / 详情 / 历史行均 `memo`）；接入 `navigator.mediaSession`（`MediaMetadata` 书名 / 集名 / 512px 封面，`playbackState`、`setPositionState` 与播放 / 暂停 / 上一集 / 下一集 / 拖动 / 停止动作）。**兼容增强**：音频元素带 `playsinline` 挂到页面 DOM 中（视觉隐藏），并在载入元数据 / 实际起播 / 切集时重复写入元数据、重新安装动作处理器（Android 通知在起播时创建）；`audio.title` 与 `document.title` 同步为「集名 · 书名」，作为不支持 Media Session 元数据的宿主（iOS WKWebView / 旧 WebView / 部分 App 内嵌浏览器）的“正在播放”标题兜底；同时监听 `MediaPlayPause / MediaTrackNext / MediaTrackPrevious / MediaStop` 键盘事件，供以键盘事件转发媒体键的宿主使用。全屏播放页与底部选项面板加入焦点陷阱（打开聚焦、Tab 循环、Esc 关闭并还原焦点），背景区域设为 `inert`；底部标签栏文字提升至 11px 并提高非激活项对比度。
- **锁屏上一集 / 下一集与 iOS 锁屏组件稳定（第十三轮）**：系统媒体控制不再注册 `seekbackward / seekforward`（iOS 锁屏它们会变成「快退 / 快进几秒」按钮），改为上一集 / 下一集按钮（复用页面 `prev / next`，锁屏进度条仍可拖动）；同时修复 **iPhone 锁屏有时不显示媒体播放组件**：只要已有曲目，`playbackState` 只写 `playing / paused`，加载、缓冲、切集与章节自动连播时不再写 `none`（iOS 把 `none` 当作会话结束并移除锁屏 / 控制中心组件）；在锁屏、回到前台、页面恢复、窗口重新聚焦时主动重写元数据 / 动作处理器 / 播放状态 / 进度；`<audio>` 改为视口内 1px 视觉隐藏（不再离屏定位），`MediaMetadata` 带封面构造失败时退回无封面元数据。
- **PC 宽屏 / 窗口最大化后播放面板可正常点击（第十四轮）**：全屏播放页仅在 ≤1180px 存在并由 JS 实时监听视口断点同步状态；窗口最大化（或切到宽屏）时自动卸载全屏播放页、清除残留的 `sheetOpen` 与背景 `inert`，右侧常驻播放面板的播放 / 暂停、上一集 / 下一集、快退 / 快进与选项按钮全部可点击；窄屏播放中最大化不再出现“按钮全部失灵”，缩回窄屏也不会莫名弹出全屏播放页（仅开始播放时自动展开）。
- **细节缺陷修复（第十五轮）**：
  - **全屏播放页内的设置浮层焦点**：焦点陷阱按“生效栈”工作，置顶浮层打开时只有最内层响应键盘 —— 全屏播放页里打开「跳过头尾 / 定时」浮层后，Tab 只在浮层内循环（不再被外层播放页陷阱卡死在第一个选项），Esc 或点击遮罩只关闭浮层并保留全屏播放页与背景 `inert`，焦点归还触发按钮；
  - **浮层跨断点自动收起**：宽屏常驻播放面板打开浮层后，窗口缩回 ≤1180px 时浮层自动关闭并解除 `.app` 的 `inert`，不再孤立悬浮在窄屏页面上；
  - **听完重播立即恢复未听完**：详情页「重新播放」、播放器主按钮重播、历史页点击「已听完」记录这三种入口，都会在起播瞬间把历史与续听进度更新为未听完（同一集重播保留已知时长），不再出现最多 8 秒内历史仍显示「已听完 / 旧位置」或旧记录覆盖新会话的问题；起播 / 切集时也会立即保存一次新曲目起点；
  - **页面隐藏时避免多余写入**：`pagehide / beforeunload / visibilitychange(hidden)` 仅在仍在播放或暂停期间拖动过进度时补存，暂停状态不再重复提交（也避免在账号切换瞬间把旧账号进度写入新账号）；失败重试队列在重试耗尽后，下一次新提交仍会重新获得完整重试预算。
- **手机端播放卡顿 / 无声检查与修复（第十六轮）**：
  - **iOS / WebKit 首次起播无声**：首次点击播放（书架播放按钮、详情页、历史记录、继续收听）原先要等 `loadedmetadata` 事件里才调用 `play()`，此时已脱离点击手势；iOS Safari / WKWebView 会以 `NotAllowedError` 静默拒绝（旧代码也静默忽略），表现为播放页不弹出、没有声音也没有任何提示，需要再点一次播放才出声。现在起播 / 切集 / 重试在设置音源后立即在用户手势内同步调用 `play()`（`loadedmetadata` 中的调用仅作自动连播与快照恢复兜底），并在加载期间点击暂停时取消尚未完成的自动起播；`pause` 事件处理忽略切集瞬间已过期的暂停事件。e2e 第 3 项用 CDP 真实点击 + `navigator.userActivation.isActive` 断言首次起播确实在手势内调用。
  - **切集 / 拖动 / 弱网重连时整库重扫造成卡顿**：音频流解析原先在书库快照超过 15 秒后（或维护任务 60 秒清理后）每次都重建整个书库（读取授权目录、遍历并 `realpath / stat` 全部音频、批量校验可读性）后才返回音频响应；6000 个文件的书库本地整库重扫约 2.9 秒，真实 NAS 上更慢，因此上一集播完切下一集、暂停较久后拖动进度或断线续传都要等重扫完才出声。现在流解析在快照过期时只轻量复核“该曲目所属根目录是否仍在授权目录中”，仍授权就直接复用快照（实测冷 Range 请求 6ms），授权已变化才重建；真实路径、普通文件、根目录边界与文件读权限仍逐项重新校验，正在收听的账号快照不会被维护任务提前清掉。
- **未添加书库引导页修复**：引导步骤改为「序号 + 正文块」两列（正文内联 `<code>` 不再被 flex 拆成多个列项），标题 / 说明 / 步骤在 320 / 360 / 390 宽均正常换行且无横向溢出；移动端紧凑化插画与间距，390×844 一屏完整显示（无需滚动即可看到「添加书库」）；空库时内容区只保留底部标签栏避让，页面不能横向拖动，也不能拖动主页外壳。
- **播放页封面自动缩小、操作区优先**：播放页（桌面右侧播放面板 / 手机全屏播放页）改为满高弹性布局，除封面区外的标题、倍速 / 跳过头尾 / 定时、进度条与播放控制都不可压缩，剩余高度全部由封面吸收；封面高度取「可用高度」与「112–228px（随视口高度自适应）」的较小值（上限由旧版桌面 259px / 手机约 333px 收至 228px，约 171×228），并按 3:4 比例反推宽度、首字随封面等比缩放。因此**不管屏幕分辨率如何，所有功能操作区始终完整显示在首屏**，小屏 / 横屏 / 矮窗口下封面会继续动态缩小（横屏时甚至缩到几乎不可见，仍优先保留操作区）。
- **服务端缓存与孤立数据清理**：音频流解析结果按 `(请求账号, 书库来源身份, 语言, trackId)` 缓存 10 秒（短于 15 秒书库快照，授权移除 / 用户删除时同步失效）；刷新书库时及定时维护时清理超过 30 天且书籍已不在当前书库中的孤立播放进度、按书跳过设置与播放历史（书库为空或暂无快照时跳过，避免误删）。
- **移动端布局优化**：手机端底部常驻毛玻璃标签栏（书架 / 播放历史 / 设置，三项等宽、拇指一键直达；播放历史带记录数角标；手机端顶栏不再放历史与设置图标，历史页也隐藏冗余返回箭头，只留标题）；迷你播放器浮在标签栏上方，内容底部留白同步避让；手机顶栏两行制（标题 + 刷新 / 整行搜索，约 94px 高；详情页只保留返回与压缩标题，超长书名省略）；历史页为每本书一行的简洁列表；「继续收听」在手机上为紧凑横卡（进度说明单行省略 + 按钮不换行）；全屏播放页改为纵向弹性布局，封面区域吸收余量，进度条与播放控制沉到底部拇指区，320×568 / 360×640 短屏也能一屏完整显示；底部安全区与迷你播放器留白同步收紧。
- **iOS 系统风格界面**：系统字体与系统色、大标题、内嵌分组设置列表、底部抽屉式设置、毛玻璃导航 / 迷你播放器、圆角渐变封面、胶囊按钮与分组卡片；自动跟随宿主或系统深浅色。
- **扫描与归类**：授权根目录下出现的**第一级文件夹就是书名**（例如 `书库/三体/01.mp3` → 《三体》）；书内如果还有子目录，**只读取其中的音频文件并归入同一本书，忽略子目录名**（`书库/三体/第二部/10.mp3` 仍属于《三体》）；根目录散落的音频、隐藏目录与非音频文件被忽略。识别 `mp3 / m4a / m4b / flac / wav / ogg / opus / aac / weba`，按书内相对路径自然排序分集。
- **书库授权**：页面内调起目录选择器添加书库——桌面 / 新版手机 App 宿主内用 `pickUserFile`，独立浏览器走 `openAppAuth` + 回调页；**旧版手机 App 报 `pickUserFile requires appApi >= v1.0` 时自动降级**为在当前 WebView 打开同一网关的 `/app-auth/pick-user-file` 授权页，完成后经回调页自动返回应用并刷新书库。支持多个书库与移除授权（不删文件）；仅 NAS 授权登录的账号可管理书库目录。
- **页面固定与自动弹出播放页**：整页使用固定视口（`body / #root / .app` 均为 fixed + overflow hidden），在顶栏或空白处滑动 / 滚轮不会拖动主页，只有书架、侧边栏、设置和播放器等内部区域独立滚动；手机 / 窄屏开始播放后自动弹出全屏播放页（桌面宽屏由右侧常驻播放面板展示），手动收起后不会被强制重复弹出，暂停后再次播放会重新弹出。
- **播放器**：播放 / 暂停、上一集 / 下一集、按步长快进快退、拖动进度、0.75x–2x 倍速、自动连播、整本听完标记、断点续听（按账号保存每本书的曲目与秒数）。
- **音乐不落盘 + 缓存自动清理**：
  - 音频流响应 `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`、`Pragma: no-cache`、`Expires: 0`，浏览器不缓存音乐文件；
  - 默认只保留**当前正在播放 / 暂停中**曲目的内存缓冲；切集、整本听完、退出登录、会话失效、组件卸载时立即 `pause + removeAttribute("src") + load()` 释放，听完后再播放重新请求音频流；
  - 客户端在启动、登录、退出、页面隐藏及每 5 分钟自动清理听书阁命名空间的 Cache Storage / IndexedDB / Web Storage 残留（不触碰同域其他应用数据）；启动 / 登录 / 周期清理会保留播放会话快照（`audiobook:playback:` 前缀），退出登录时连同快照一并清除；快照只含书籍 / 曲目 ID、位置、倍速与定时截止时间，不含音频、会话或路径；
  - 服务端启动时及每 5 分钟清理过期会话、过期书库内存快照、过期音频流解析缓存与残留 `*.tmp` 临时文件；书库音频不复制、不缓存。

## 快速开始

```bash
cd /d/Java/new/audiobook-app     # Git Bash；Windows CMD 下为 D:\Java\new\audiobook-app
pnpm install                     # 安装 workspace 依赖（仅构建期需要；pnpm 12，allowBuilds 写在 pnpm-workspace.yaml）
pnpm run build                   # 构建前后端 + 组装 + 打包 → 生成 audiobook.fpk
pnpm run preview:local           # 无需 fnOS：生成示例书库并预览 http://localhost:5001/（自动跳到 /app/audiobook/）
pnpm run test:smoke              # 另开终端：40 项接口集成检查（含独立端口 / 双监听 / 身份头隔离 / Cookie 隔离 / 孤立数据清理）
pnpm run test:e2e                # 另开终端（需已构建）：手机端 390 / 360 / 320 宽无头浏览器端到端验证（12 项，含未添加书库引导页、首次起播在用户手势内同步调用 play()、播放页封面动态收缩与操作区首屏可见、锁屏只提供上一集 / 下一集且切集缓冲不置 none、宽屏最大化后常驻播放面板可真实点击、全屏播放页内嵌浮层焦点与 Esc 只关浮层、听完重播立即恢复未听完）
```

打开预览地址后看到登录页。本地开发模式带模拟 NAS 身份，默认选中「NAS 授权登录」标签：点击「使用 NAS 账号登录」即可；如需自定义账号，切到「自定义账号登录」标签输入用户名 / 密码（本地开发模式默认管理员为 `dev`，可在「设置 → 用户管理」创建自定义账号后切换登录）。

安装到飞牛 fnOS：把 `audiobook.fpk` 传到设备，在应用中心「手动安装」选择它，或执行 `appcenter-cli install-fpk audiobook.fpk`；从桌面打开「听书阁」→ 登录（NAS 授权或自定义账号）→「添加书库」选择有声书目录即可。之后也可在任意局域网浏览器打开 `http://<NAS 地址>:5001/`（自动跳转到 `/app/audiobook/`），用管理员创建的自定义账号登录使用。

> 当前仓库中的 `audiobook.fpk` 由 `fnpack build --nosign` 生成（511.0 KB），仅用于本地调试，不能上架；正式发布请配置开发者证书后执行 `FNPACK_SIGN=1 pnpm run build`。

## 文档导航

<table width="100%">
  <thead>
    <tr>
      <th width="15%" align="left">文档</th>
      <th width="85%" align="left">内容</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="15%" align="left"><a href="docs/设计文档.md">设计文档</a></td>
      <td width="85%" align="left">需求与目标、总体架构、十六轮迭代变更（含第十轮：设置独立成页 / Media Session / 保存合并 / 渲染与焦点优化 / 服务端缓存与孤立清理；第十一轮：空库引导页与系统媒体控制兼容；第十二轮：播放页封面缩小并随分辨率动态收缩、操作区优先；第十三轮：锁屏上一集 / 下一集按钮、iOS 锁屏媒体组件稳定显示；第十四轮：修复 PC 宽屏 / 窗口最大化后播放面板被误设 `inert` 而按钮无法点击；第十五轮：修复嵌套浮层焦点 / Esc 误关整页、宽屏浮层跨断点残留、听完重播期间历史仍显示已听完与旧记录覆盖新会话、页面隐藏多余写入与重试预算重置；第十六轮：手机端音频播放检查——iOS / WebKit 手势内同步起播修复首次无声、音频流解析复用书库快照避免切集 / 拖动 / 弱网重连时整库重扫卡顿）、fnOS 规范落地、数据模型（进度 / 全局设置 / 按书跳过设置 / 自定义用户 / 会话 / 播放会话快照）、一级目录成书的扫描归类、双登录与会话、双监听与信任边界、HTTP 接口与 Range、前端组件、选项行与播放状态机（含底部数字输入跳过头尾、后台定时与下拉最小化、关闭恢复）、授权兜底、iOS 风格与固定布局、缓存清理与安全设计、已知限制</td>
    </tr>
    <tr>
      <td width="15%" align="left"><a href="docs/开发文档.md">开发文档</a></td>
      <td width="85%" align="left">开发环境（pnpm）、源码结构（含 <code>usePlaybackSync / usePlaybackRestore / useSessionWatch / useFocusTrap / retryQueue / SettingsView / UsersView / MiniPlayer</code>）、本地开发命令与 pnpm 约定、编码约定、扩展指引、十六轮开发过程记录、全部执行命令清单、问题与修复、参考资料</td>
    </tr>
    <tr>
      <td width="15%" align="left"><a href="docs/测试文档.md">测试文档</a></td>
      <td width="85%" align="left">测试策略、测试数据、40 项冒烟断言（含孤立数据清理）、手机端 12 项端到端断言（未添加书库引导页 / 底部标签栏 / 首次起播在用户手势内同步调用 `play()` / 历史三态 / 设置独立成页 / 锁屏上一集·下一集与 iOS 组件稳定 / 播放页封面动态收缩与操作区首屏可见 / 宽屏最大化后常驻播放面板不被 `inert` 且按钮可真实点击 / 全屏播放页内嵌浮层 Tab 循环且 Esc 只关浮层 / 听完重播立即恢复未听完 / 普通成员只读）、50 项第八轮端到端实测与前几轮记录、弱网限速与断流 / 连接重置实测、大书库冷 Range 与整库重扫耗时实测、缓存与账号专项、结果汇总、真机验收用例、缺陷记录、22 张截图清单</td>
    </tr>
    <tr>
      <td width="15%" align="left"><a href="docs/部署文档.md">部署文档</a></td>
      <td width="85%" align="left">部署拓扑与运行要求、双登录与缓存要点、构建机准备（pnpm）、标准 / 签名构建、产物说明、图标替换、fnOS 安装与首次配置、安装后验证、运行维护、本地预览、故障排查、发布注意与真机待确认项</td>
    </tr>
  </tbody>
</table>

## 项目结构

```text
audiobook-app/
├── pnpm-workspace.yaml / pnpm-lock.yaml   # pnpm workspace（frontend、backend）与 allowBuilds
├── audiobook/        # 飞牛 fnOS 应用包源目录（manifest、config、cmd 生命周期脚本、ui 图标、server 构建目录）
├── backend/          # 后端 TypeScript（零运行时依赖）：server / service / library / trimApi / userStore / auth / localUsers / validation
├── frontend/         # 前端 React 18 + TypeScript + Vite（index.html、callback.html、src/，含 cache.ts、playbackSession.ts、retryQueue.ts、usePlaybackSync / usePlaybackRestore / useSessionWatch / useFocusTrap、SettingsView / UsersView / MiniPlayer）
├── scripts/          # build-combined / smoke-test（40 项）/ e2e-mobile（12 项）/ preview-local / make-demo-library
├── tools/            # fnpack 1.3.4（Windows）、icon-src/ 初版图标、icon-src-v2/ 新图标源与处理产物
├── docs/             # 设计 / 开发 / 测试 / 部署文档与 screenshots/（22 张截图）
├── demo-library/     # 示例书库（5 个一级书名文件夹 / 19 集合成 WAV，含书内子目录示例）
├── LICENSE           # 开源协议（Apache License 2.0）
└── audiobook.fpk     # 构建产物：本地调试包（511.0 KB）
```

更详细的目录与模块说明见[开发文档 §2](docs/开发文档.md#2-源码结构)与[设计文档 §5](docs/设计文档.md#5-后端设计)。

## 验证状态

<table width="100%">
  <thead>
    <tr>
      <th width="22%" align="left">项</th>
      <th width="78%" align="left">结果</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="22%" align="left">前后端编译（<code>pnpm run build:backend</code> / <code>build:frontend</code>）</td>
      <td width="78%" align="left">通过</td>
    </tr>
    <tr>
      <td width="22%" align="left">接口集成测试 <code>pnpm run test:smoke</code></td>
      <td width="78%" align="left"><strong>40 / 40 通过</strong>（在原有 39 项基础上新增「刷新书库清理孤立数据：仅删除超过保留期且不在书库中的进度 / 按书设置 / 历史」；原有用例含 NAS 登录、自定义用户 CRUD、登录限流、会话吊销、数据隔离、普通成员只读书库权限、按书跳过设置、播放历史（每书一条 / 同书更新并置顶 / 更新进度 / 听完重播复用 / 不重复 / 删除与清空接口已移除）、Range 禁缓存头、独立端口根跳转、双监听与 Cookie 隔离、伪造 <code>X-Trim-*</code> 头拒绝等）</td>
    </tr>
    <tr>
      <td width="22%" align="left">手机端端到端 <code>pnpm run test:e2e</code>（当前构建）</td>
      <td width="78%" align="left"><strong>12 / 12 项通过</strong>：① 未添加书库引导页：3 条步骤正文块正确排在序号右侧、320 / 360 / 390 宽无横向溢出、390 宽一屏显示无需拖动；② 底部标签栏（书架 / 播放历史 / 设置）常显、贴底、文字 ≥ 11px、无横向溢出；③ 点击播放（CDP 真实点击）后：**在用户激活（手势）上下文内同步调用 `play()`**（`navigator.userActivation.isActive` 为真，修复 iOS 首次起播被 `NotAllowedError` 静默拒绝），自动展开全屏播放页，同步 Media Session（<code>playing</code>、集名 / 书名 / <code>album=听书阁</code>、512px PNG 封面），<strong><code>audio</code> 元素已挂载 DOM 且 <code>title</code> 为「集名 · 书名」、<code>document.title</code> 同步为「集名 · 书名 · 听书阁」</strong>，Esc 收起后迷你播放器贴在标签栏上方；④ <strong>锁屏 / 系统媒体控制</strong>：回到前台（<code>pageshow</code> / <code>focus</code>）重新写入元数据与 <code>playing</code>、同步进度，只注册 <code>play / pause / previoustrack / nexttrack / seekto</code>、不注册 <code>seekbackward / seekforward</code>（锁屏显示上一集 / 下一集），调用 <code>nexttrack</code> / <code>previoustrack</code> 真实切换上下集并更新元数据，自动连播与缓冲（<code>ended</code> / <code>waiting</code>）全过程 <code>playbackState</code> 不出现 <code>none</code>；⑤ 历史页每书一条且显示「正在播放」、点击记录展开播放页继续播放、无删除 / 清空入口；⑥ 设置页在 390 / 360 / 320 宽为独立页面（与内容区同宽、无任何 <code>.modal</code> / 弹窗 / 对话框）；⑦ <strong>播放页封面随分辨率动态收缩、操作区始终在首屏</strong>：手机 390×844 / 360×640 / 320×568 播放页恰好等于视口且无需滚动，封面高度 219 / 166 / 148px 依次递减并保持 3:4、首字等比缩小，横屏 844×390 与桌面 1440×620 / 1200×520 同样操作区完整可见；⑧ <strong>宽屏 / 窗口最大化</strong>：窄屏播放中把视口切到 1440×900 桌面后全屏播放页卸载、<code>.player-dock</code> 与页面无任何 <code>inert</code>、全部控件中心点可命中，用 CDP 真实鼠标点击暂停 / 播放均生效且音频与按钮标签同步切换；宽屏常驻面板打开浮层后再缩回窄屏，浮层自动收起且无残留 <code>inert</code>；⑨ <strong>全屏播放页内嵌浮层焦点</strong>：定时浮层打开后焦点在默认选项，连续 Tab 只在浮层内移动（不被外层播放页陷阱卡死），Esc 只关闭浮层并保留全屏播放页与背景 <code>inert</code>，焦点回到定时按钮，点击遮罩同样只关浮层；⑩ <strong>已听完重播</strong>：详情页「重新播放」、播放器主按钮重播、历史页点击「已听完」记录三种入口，均在 800ms 内把历史与续听进度更新为未听完（位置回到开头并保留 19s 时长）；⑪ 书架 / 历史 / 设置三页在 360 / 320 宽均不横向溢出；⑫ 普通成员只读且书架与设置页均无添加 / 移除书库入口、无用户管理入口、可正常播放与查看历史 / 设置、历史仅含本人记录</td>
    </tr>
    <tr>
      <td width="22%" align="left">无头 Chrome 端到端（第八轮回归记录）</td>
      <td width="78%" align="left"><strong>50 / 50 项通过</strong>：桌面（跳过头尾 / 定时弹窗 Portal 挂 body、最上层 <code>z-index:130</code>、底部对齐、不挤动播放器；数字输入框 2 个无滑杆、0–600 失焦限幅、保存与另一本书独立回填；定时默认 30 分钟与倒计时；刷新 / 重开后自动恢复曲目 / 位置 / 倍速 / 倒计时且定时截止时间不变；模拟后台 <code>timeupdate</code> 到期自动暂停并清除定时；退出登录清除播放快照）；手机 390×844 触摸（底部弹窗全宽对齐、数字输入、Esc / 遮罩关闭；封面下滑跟随位移、过阈值最小化到迷你播放器且音频继续、未过阈值回弹；后台到点暂停）。前几轮 11 / 11（第七轮独立端口）、47 / 47（第六轮）、30 / 30（第五轮）记录保留</td>
    </tr>
    <tr>
      <td width="22%" align="left">构建产物</td>
      <td width="78%" align="left">运行目录 599.7 KB，<code>audiobook.fpk</code> 511.0 KB（<code>--nosign</code> 调试包）；前端 <code>main-*.css 58.45 kB</code>、<code>main-*.js 242.76 kB</code></td>
    </tr>
    <tr>
      <td width="22%" align="left">飞牛 fnOS 真机</td>
      <td width="78%" align="left"><strong>未验证</strong>（构建环境无设备），待确认项与验收用例见<a href="docs/测试文档.md#7-真机验收与未覆盖项">测试文档 §7</a>与<a href="docs/部署文档.md#11-真机部署待确认项">部署文档 §11</a></td>
    </tr>
  </tbody>
</table>

已知限制：`m4b` 按整文件单集处理（不解析章节）；`ogg / opus / flac` 等解码依赖宿主 WebView；单书库最多扫描 20000 个音频，书内子目录最多向下 8 层；只有授权根目录的第一级文件夹会成书，根目录散落音频不参与归类；每本书只记录一个续听位置；**关闭浏览器标签页 / 销毁 WebView 由 fnOS 或浏览器控制，应用无法把系统关闭动作改为“最小化窗口”**——窗口最小化 / 切后台时音频与定时继续运行，真正关闭后重新打开会按播放快照恢复（浏览器拦截自动播放时停在原位等待点击，定时在关闭期间已到期则不续播）；定时与播放恢复快照仅存于当前浏览器 `localStorage`，退出登录或会话失效即清除；**系统媒体控制（锁屏 / 通知栏媒体卡片 / 系统媒体键）**：浏览器（Chrome / Edge / Safari）、iOS 飞牛 App 的 WKWebView（支持 Media Session 透传）由网页侧直接生效，锁屏按钮为上一集 / 下一集（进度条可拖动），且已针对 iPhone 锁屏偶发不显示媒体组件做了防护（加载 / 缓冲 / 切集 / 连播不写 <code>none</code>、锁屏与回前台重写元数据、音频元素保留在视口内）；若 iPhone 系统级“正在播放”仍不出现，还取决于宿主 App 的音频会话类别（需为播放类别且允许后台音频），这属于宿主能力边界；Android 飞牛 App 的系统 WebView 没有 `navigator.mediaSession` 实现，网页侧已提供挂载音频、媒体元数据、`document.title` / `audio.title` 与媒体键键盘事件兜底，但**通知栏媒体卡片与系统媒体键仍需宿主 App 接入原生 MediaSession / JS 桥接**（纯网页无法在 Android WebView 中创建系统媒体会话）——这一项需飞牛 App 侧配合；自定义账号共享创建者书库目录，不提供自行注册、找回密码或第三方登录；**独立端口 `5001` 仅支持自定义账号登录**（不经过网关，无法使用 NAS 授权登录），且默认明文 HTTP，建议仅在可信局域网使用或前置 HTTPS 反代；会话 Cookie 未加 `Secure` 以兼容局域网 HTTP，HTTPS 由统一网关提供。

## 参考文档

- [飞牛应用开放平台 · 文档索引 llms.txt](https://developer.fnnas.com/llms.txt) · [AI 辅助开发](https://developer.fnnas.com/docs/ai-guide)
- [Native 应用案例](https://developer.fnnas.com/docs/examples/native) · [统一网关](https://developer.fnnas.com/docs/core-concepts/gateway-registration) · [用户个人授权路径](https://developer.fnnas.com/api/authorization/user-access) · [调用方式](https://developer.fnnas.com/api/calling) · [fnpack](https://developer.fnnas.com/docs/cli/fnpack)
- [`@trimjs/web-app`](https://www.npmjs.com/package/@trimjs/web-app)（固定使用 `0.7.0`） · [pnpm workspace 设置](https://pnpm.io/settings)

## 开源协议

本项目基于 **Apache License 2.0** 开源，完整协议文本见根目录 [`LICENSE`](LICENSE)。

- 允许个人与商业使用、修改、分发与再许可，需保留版权、专利、商标与归属声明及协议副本；
- 修改过的文件需附带显著变更说明；
- 若涉及专利诉讼，协议第 3 条下的专利授权自起诉之日起终止；
- 软件按「现状」提供，不附带任何明示或暗示的担保（见协议第 7、8 条）；
- 除非另有书面约定，你提交的贡献将按同一协议授权（见协议第 5 条）。
