# 视频资源嗅探与下载 (Video Resource Sniffer)

油猴脚本：在任意网页以悬浮按钮嗅探 `MP4/WebM/MOV`、`HLS(m3u8)`、`DASH(mpd)` 及内联 `JSON-LD` 中的视频资源，支持一键下载、复制链接/FFmpeg 命令、清单解析与 Via 移动端适配。

## 特性

- **全链路嗅探**：`fetch`/`XHR` Hook、`PerformanceObserver`、`MutationObserver`、媒体标签与 `og:video` 元信息，覆盖 51cwc/4kvms/imoviebot 等站点
- **HLS 增强**：主清单展开变体、音轨和 I 帧列表，展示实际声明的分辨率、编码和带宽，用户选择具体画质。支持 `EXT-X-MAP/BYTERANGE`、WebCrypto AES-128、PNG/GIF/JPG 等图片包裹的 TS、无 `ENDLIST` 但声明 `VOD` 的清单。独立音轨不会自动混入视频。
- **DASH 增强**：`BaseURL` 非目录过滤、`Representation` 带宽/分辨率聚合
- **下载与播放**：
  - **Via/移动端**：识别到 Via 等浏览器时不自动提交合并的 Blob。手动保存优先系统分享，若下载器仍显示 0 B 可用外部下载。支持情况取决于 WebView 和脚本管理器；
  - **内置在线播放**：在 `loadedmetadata`、`window.resize` 与 `visualViewport.resize` 时按真实 `videoWidth/videoHeight` 与可用视口像素直接计算弹窗、容器与 `<video>` 尺寸，避免依赖 `--vrd-ratio`、`dvh` 或 `calc(var())`；支持在播放器顶栏一键切换「原始比例（无裁切贴合）」与「填充画面（`object-fit: cover` 铺满预览区域）」，不修改下载文件，也不自动转码。HLS 使用浏览器原生能力或页面已有的 Hls.js；
  - **外部下载器唤起**：一键调用 1DM、ADM 及 Android 系统播放器 Intent；
  - **多协议命令复制**：支持一键复制 `FFmpeg`、`N_m3u8DL-RE` 下载命令及原始媒体直链。
- **交互**：可拖拽四档吸附、全屏弹窗、清空和重扫。同一页面可在 2 分钟内重用 VOD 清单（最多 50 条、合计 8 Mi 字符，不跨任务缓存密钥）。直播不进入恢复缓存。
- **分类优化**：`febspot.com` 的 `preview_720p.mp4.jpg` 等 `IMAGE_EXTENSIONS` 误判为 `视频` 已修复，现显示 `图片` 且排序置底（`video/audio > 可下载HLS > HLS > DASH > 图片`）

## 安装

1. 浏览器安装 Tampermonkey / Violentmonkey / Via 内置脚本管理器
2. 访问 Raw 链接安装：`https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/%E8%A7%86%E9%A2%91%E8%B5%84%E6%BA%90%E5%97%85%E6%8E%A2%E4%B8%8B%E8%BD%BD.user.js`
3. Via：脚本列表 → 右上角 `⋮` → `自动更新` 勾选后，每日按 `updateURL` 检查；若曾手动导入过旧版，请先停用或删除旧条目再刷新页面，打开面板后可在底部核对当前版本号（如 `v1.2.11`）

## 自动更新

脚本头已内置标准 ASCII 百分号编码的更新地址：

```js
// @updateURL   https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/%E8%A7%86%E9%A2%91%E8%B5%84%E6%BA%90%E5%97%85%E6%8E%A2%E4%B8%8B%E8%BD%BD.user.js
// @downloadURL https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/%E8%A7%86%E9%A2%91%E8%B5%84%E6%BA%90%E5%97%85%E6%8E%A2%E4%B8%8B%E8%BD%BD.user.js
// @homepage    https://github.com/heyheyhey3131/video-resource-sniffer
```

Via 开启自动更新后无需手动操作；Tampermonkey 默认检查间隔为 1 天。

## 使用

- 悬浮按钮显示数量徽标，点击打开面板
- `下载 GIF`（X GIF 主按钮 / 短 MP4，浏览器内自动检边去黑边并导出动画 GIF89a）/ `去黑边 MP4`（浏览器内自动检边并重编码导出无黑边 MP4）/ `下载`（原始字节直链）/ `下载视频`（可解密 HLS）/ `保存视频` / `保存结果` / `在线播放` / `适配外部播放器` / `自动去黑边`（本地 FFmpeg 命令兜底）/ `外部下载` / `复制 FFmpeg` / `复制 N_m3u8DL` / `解析清单` / `打开` / `复制链接`
- 无法解析时查看错误信息；不支持 DRM、SAMPLE-AES 或非 identity 密钥格式，不提供绕过保护的功能。

### 预览黑边与播放器路径边界（v1.2.7）

不同播放路径由不同组件渲染，脚本能控制的范围不同：

1. **脚本内置「▶ 在线播放」弹窗（脚本可控）**：v1.2.5/v1.2.6 依赖 CSS 变量 `--vrd-ratio`、`75dvh`/`100dvw` 与 `calc(75dvh * var(--vrd-ratio) + 2px)`，且未覆盖 `<dialog>` 默认 `max-height`。在不支持 `dvw`/`dvh` 或 `calc(var())` 的旧 WebView、长文件名标题或横屏矮视口下，会出现横向黑边、弹窗撑宽溢出或底部控制条裁切。v1.2.7 改为由 JS 在元数据加载和视口变化时直接计算 `dialog`/`wrap`/`video` 像素宽高（缺元数据时使用 16:9 安全初值），并新增顶栏「原始比例 / 填充画面」切换。该切换仅影响脚本内预览，不改动下载文件，不进行自动转码。
2. **Via 自带视频页 / 独立播放器与外部 Android 播放器（脚本不可控）**：通过「下载」「打开」「外部下载」交由 Via 原生播放器、系统相册或第三方本地播放器（如 MX Player、VLC 等）播放时，油猴脚本无法接管其原生界面与缩放策略。下载保存的 MP4 与源站字节一致，未写入黑列；若外部播放器区域比例与视频原始比例（如 544×428）不一致，请在对应播放器内使用其自带的缩放/铺满手势或比例切换。

> 验证情况：v1.2.7 的自动化测试在桌面 Edge（含移动端视口、DPR 2.75、剥离 `dvh`/`dvw`/CSS 变量/`calc(var())`/`showModal()` 模拟旧 WebView）中通过像素级回归验证；另已在 MuMu 模拟器的 Via 7.6.1（Android 15，WebView UA 为 Chrome/110.0.5481.154）中注入 v1.2.7，直接播放同一份 `544×428` 样本。内置弹窗在「原始比例」与「填充画面」两种模式下，截图像素扫描左右黑列均为 `0px`，弹窗未超出视口。该结果是模拟器实测，不等同于物理真机；外部 Android 播放器仍需在对应播放器内调整缩放。

### 适配外部播放器（v1.2.6）

外部播放器为了等比显示完整画面，会在视频与播放区域宽高比不一致时留空。例如，544×428 的原件在 552×428 的播放区域中按高度铺满，剩下的 8 像素就是左右各 4 列黑边。这是播放器的背景，不是下载时写进视频的黑列。

**仅当你明确知道目标播放区域的尺寸或比例，并且愿意舍弃部分画面时才使用。** 如果要保留完整画面，优先调整窗口比例或直接播放原件。换播放器、改变窗口比例或切换全屏后仍可能留空。

1. 先保存 MP4 原件，或保存已合并的 HLS 视频（MP4/TS）。在对应资源上点击 `适配外部播放器`。
2. 填写实际播放区域的宽和高（像素，含留空，不含工具栏），两项均为 16 至 4096 的偶数。若只知道比例，选择该比例下所需的输出尺寸，例如 4:3 可填 544×408。
3. 按弹窗提示核对本地文件名，点击 `复制 FFmpeg 命令`，在原件所在目录用 FFmpeg 8+ 运行。与 `复制 FFmpeg` 下载命令不同，这条命令只用本地文件名，不含媒体 URL 或查询参数。输出另存为 `原文件名-fit-宽x高.mp4`，`-n` 禁止覆盖已有文件。

FFmpeg 先等比缩放至覆盖目标区域（`scale` 的 `force_original_aspect_ratio=increase`），再居中 `crop`。左右留空时会裁掉上下画面，上下留空时会裁掉左右画面，边缘字幕也可能丢失。视频经 H.264 有损重编码，音轨如有则直接复制。此功能不检测或去除原件中已有的黑边。

**本地实测**：在 Edge 159 中填写两组尺寸，执行从剪贴板读回的命令（FFmpeg 9.0.2）。两份输出分别为 552×428、544×408，均为 3.52 秒、88 帧、SAR 1:1。逐帧检查左右各 4 列，均未检出黑列（单列至少 98% 的像素亮度 Y ≤ 24 判黑）。导出前后原件 SHA-256 一致。

### 浏览器内直下：去黑边 MP4 与 X GIF 动画导出（v1.2.9）

针对用户反馈的“脚本下载 MP4 有黑边，而通过 TapDL Twitter GIF Downloader 下载同一 X 帖子无黑边”问题，v1.2.9 通过真实浏览器抓包与逐字节/逐像素实测还原了 TapDL 的真实链路，并将去黑边与动画 GIF 导出直接重构进脚本浏览器端，用户点击即可直接保存结果，无需再手动复制运行外部 FFmpeg 命令：

#### 1. TapDL 真实下载链路与根因实测（目标帖子 `2133514538620465587`）

在 Edge 中打开 `https://www.tapdl.com/twitter-gif-downloader/` 并提交 `https://x.com/handz18/status/2133514538620465587?a=a9WfsGNYqZQVMthaV0s&s=19`，完整抓包结果如下：

- **接口调用**：`POST https://www.tapdl.com/wp-json/svd/v1/fetch`，请求体 `{"url":"...","lang":"en","tool":"twittergif"}`，返回 3 条条目，每条提供两个令牌代理端点 `GET /wp-json/svd/v1/download?t=...`：
  - **次按钮 `Video`（MP4）**：响应头带 `x-svd-via: nginx`、`x-tw-cdn: CF`、`x-served-by: t4_a`、`last-modified: Thu, 17 Dec 2026 10:45:37 GMT`，实质是 Nginx 直接透传 X 源站 `video.twimg.com/tweet_video/*.mp4` 原始字节。三条 MP4 与 X 公开接口（`fxtwitter`/`vxtwitter`/`cdn.syndication.twimg.com`）及本脚本直链下载**逐字节完全一致**：
    - 第 1 条（`HZvEFiIbcAAM9cO.mp4`）：`111,979` B，SHA-256 `dce3bfd4c9457bbe02b1d31efc53cd57385f15e634d285a4e9d9daae7bbfcac5`，`320×340`、`73` 帧、`4.87s`，`cropdetect=320:338:0:2`（顶部 `y=0` 均值 `Y=16.95`）；
    - 第 2 条（`HZvEFiFbAAApBFW.mp4`）：`86,993` B，SHA-256 `081e04d245fa8cc539465cf091aaa9e896d7a11fbdea872326196e70324d797a`，`320×320`、`69` 帧、`4.59s`，`cropdetect=320:320:0:0`（无黑边）；
    - 第 3 条（`HZvEFiIb0AAo3J-.mp4`）：`53,801` B，SHA-256 `4ffe5293765515e11dc3758243dcbcb85971aba40241c1eed4ce2192014453a7`，`334×320`、`72` 帧、`4.79s`，`cropdetect=332:320:0:0`（右侧 `x=333` 列均值 `Y=20.61`）。
  - **主按钮 `Download GIF`（`.gif`）**：前端 `svd.js` 在 `twittergif` 页面将 `ext: "gif"` 置为主按钮；服务端由 PHP（`x-runcache-type: PHP`、`content-type: image/gif`、`transfer-encoding: chunked`）即时把同一条 MP4 转码为动画 `GIF89a`（`NETSCAPE2.0` 无限循环、256 色调色板、`PAR=49`）。实测第 1 条 `twitter-2133514447830609920.gif` 为 `4,215,027` B、`320×340`、`72` 帧、`4.80s`，**并未裁去源帧顶黑边**（`cropdetect=320:338:0:2`，`y=0` 行平均 `Y=17.65`、RGB `[2.42, 1.65, 2.80]`）。
- **根因结论**：X 对每条 `animated_gif` 仅托管唯一的 `tweet_video/*.mp4`，不存在无黑边备用 CDN 或分辨率变体；TapDL 之所以在用户侧看起来“没有黑边”，核心原因是 `/twitter-gif-downloader/` 主按钮默认导出**动画 `.gif` 图片**，在手机相册、图片查看器或聊天应用中按原画幅直接呈现，避免了视频播放器对 `320×340` 施加黑底留空，但 TapDL 本身仍残留源帧顶部 2 px 暗边。

#### 2. v1.2.9 新下载行为与实现

- **识别 `X GIF`**：嗅探到 `https://video.twimg.com/tweet_video/*.mp4` 时标记 `X GIF` 徽标，提供三项独立按钮：`下载 GIF`（主按钮）、`去黑边 MP4` 与原始 `下载`（字节级保留原件）。普通 MP4 与已合并的 HLS MP4 同样提供 `去黑边 MP4`（时长 ≤20 秒的短 MP4 也提供 `下载 GIF`）。
- **浏览器内全帧 `cropdetect` + 无偏色裁切**：纯 JS 解析 ISO BMFF（兼容标准 MP4 与 fMP4 `moof/trun`），使用 WebCodecs `VideoDecoder` 以 O(1) 帧缓冲逐帧流式扫描全部帧的原始 Y 平面（等价 `cropdetect=limit=24:round=2:reset=0`，避免移动端 MediaCodec 缓冲池阻塞）；按 PTS 增量计算 VFR/B-frame 的展示帧时长，避免沿用解码顺序的 `stts` 造成帧时序漂移。
  - **去黑边 MP4**：若未检出固定黑边（如第 2 条 `320×320`），跳过重编码直接保存原始字节，另存为 `原名-untrimmed.mp4` 以避免覆盖本地同名文件；若检出固定黑边（如第 1 条 `320×340 → 320×338`，第 3 条 `334×320 → 332×320`），直接在原生 `I420/NV12` YUV 平面裁切（保留 `yuv420p` 与 TV 亮度范围，无 RGB 往返偏色），经 WebCodecs `VideoEncoder` 编码为 H.264 并纯 JS 封装 `+faststart` MP4（保留原始帧率/时长、原始 SAR、`tkhd` 矩阵与原音轨直拷），另存为 `原名-trimmed.mp4`。
  - **下载 GIF**：先自动执行全帧去黑边，再用纯 JS 中位切分 256 色调色板 + 2×2 Bayer 轻微抖动 + 哈希表 LZW 编码为标准 `GIF89a`（`NETSCAPE2.0` 无限循环、`PAR=49`），另存为 `原名.gif`；在无 WebCodecs 的旧浏览器中自动降级为 `<video>` seek + `<canvas>` 采样。Via/移动端保存后支持系统分享（`navigator.share`）与 `保存结果` 按钮。
- **透明与边界**：状态栏与 Toast 明确告知原/新尺寸、裁切坐标、帧数、有损重编码/256 色转码及“原件保留不变”，绝不静默覆盖原件；DRM/直播拒绝处理；MP4 输入/输出上限 64 MiB，GIF 输入上限 32 MiB、300 帧、32 Mi 像素且输出上限 64 MiB。MP4 导出会保留非 1:1 SAR 与旋转/变换矩阵；含编辑列表/priming 的音轨不使用浏览器内 MP4 重封装，避免破坏时间轴；超过限制或浏览器不支持 H.264 `VideoEncoder` 时，仍可使用「自动去黑边」本地 FFmpeg 命令兜底。

#### 3. 浏览器内直下实测对比（Edge 159，`2133514538620465587`）

| 样本 / 路径 | 格式与编码 | 尺寸（SAR / DAR） | 帧数 / 时长 | `cropdetect` | 顶/右首边亮度（Y） |
| --- | --- | --- | --- | --- | --- |
| X 源站 / 本脚本「下载」 / TapDL `Video` | MP4 `h264` `yuv420p` | `320×340` (`1:1` / `16:17`) | `73` 帧 / `4.87s` | `320:338:0:2` | 顶行 `16.95`（暗边） |
| TapDL 主按钮 `Download GIF` | `GIF89a` `image/gif` | `320×340` (`1:1` / `16:17`) | `72` 帧 / `4.80s` | `320:338:0:2` | 顶行 `17.65`（仍含暗边） |
| 本脚本 v1.2.9「去黑边 MP4」（条目 1） | MP4 `h264` `yuv420p` | `320×338` (`1:1` / `160:169`) | `73` 帧 / `4.87s` | `320:338:0:0` | 顶行 `43.77`（`0/73` 暗帧） |
| 本脚本 v1.2.9「下载 GIF」（条目 1） | `GIF89a` `image/gif` | `320×338` (`1:1` / `160:169`) | `73` 帧 / `4.87s` | `320:338:0:0` | 顶行 `42.76`（`0/73` 暗帧） |
| 本脚本 v1.2.9「去黑边 MP4」（条目 2） | MP4 原件字节直出 | `320×320` (`1:1` / `1:1`) | `69` 帧 / `4.59s` | `320:320:0:0` | 字节与源站完全一致 |
| 本脚本 v1.2.9「去黑边 MP4」（条目 3） | MP4 `h264` `yuv420p` | `332×320` (`1:1` / `83:80`) | `72` 帧 / `4.79s` | `332:320:0:0` | 右列 `82.86`（`0/72` 暗帧） |

### X GIF 元数据与更新链路修复（v1.2.10 – v1.2.11）

- **v1.2.10**：v1.2.9 对非 1:1 SAR 或非单位 `tkhd` 矩阵采取直接拒绝策略，且在第一遍解码中以 `frame.displayWidth !== origW || frame.displayHeight !== origH` 抛出“当前 MP4 使用非 1:1 像素宽高比，请改用本地 FFmpeg 命令”。v1.2.10 移除 MP4 导出路径中的拒绝并改为保留 `pasp` 与 `tkhd` 矩阵。
- **v1.2.11**：
  1. **补齐真实非 1:1 SAR 与 `visibleRect` 导出链路**：支持在无 `pasp` 盒时从 `tkhd` 显示尺寸或解码帧 `displayWidth/displayHeight`（纯 H.264 VUI SAR）恢复原始 SAR；封装 MP4 时同步写入 `pasp` 与按 SAR 换算的 `tkhd` 显示宽高；检边与裁切改用 `frame.visibleRect`（避免硬件解码器宏块对齐填充干扰），并修复非 `I420/NV12` 帧走 Canvas 裁切兜底时未按显示宽高比缩放源坐标的问题。
  2. **修复更新地址与多实例排查**：`@updateURL`/`@downloadURL` 改为标准 ASCII 百分号编码，避免部分移动浏览器/脚本管理器更新失败或产生重复条目；面板底部展示当前运行版本号（`v1.2.11`），并在检测到旧版重复实例已占坑时输出明确警告。若升级后仍看到“当前 MP4 使用非 1:1 像素宽高比，请改用本地 FFmpeg 命令”，说明页面实际仍在执行旧版 v1.2.9，请删除旧脚本实例并刷新页面后确认面板底部显示 `v1.2.11`。
  3. **真实 Edge UI 回归**：`tests/metadata-regression.cjs` 升级为完整封闭 Shadow DOM UI 点击「去黑边 MP4」真实下载回归，覆盖普通 X GIF、`pasp` SAR 2:1、完整 FFmpeg SAR 2:1、纯 VUI SAR 2:1 及 90° 旋转矩阵样本，逐一验证下载文件裁切（`320×338`、`cropdetect` 无黑边）、`pasp`/`tkhd`/显示矩阵元数据与旧版重复实例告警。

### X 页面悬浮按钮持久化（v1.2.12）

X/React 在首屏水合或路由更新时可能移除注入到页面中的悬浮宿主节点，导致 Via 看不到脚本按钮，但脚本实例与媒体嗅探仍在运行。v1.2.12 增加宿主节点持久化：检测到节点被移除时自动重新挂载，不重复创建资源列表或面板状态。已在 `https://x.com/Miduowa/status/2135415634955825379?s=09` 的移动 Via UA 环境验证悬浮按钮恢复显示；`tests/ui-persistence-regression.cjs` 连续三次模拟 X 删除宿主节点，均成功重新挂载并打开封闭 Shadow DOM 面板。

### GIF 解码死锁与 Via 保存修复（v1.2.13）

针对 `https://x.com/Miduowa/status/2135415634955825379?s=09` 点击「下载 GIF」后一直停在「检测黑边中…」的问题：旧实现一次性喂入全部 98 个 H.264 chunk，且在 `decoder.flush()` 完成后才消费 `VideoFrame`，真实 GPU/Android MediaCodec 的表面池耗尽后会与 `flush()` 互相等待，形成永久死锁。v1.2.13 改为解码与 flush 期间并发消费并及时 `close()` 帧，限制解码背压，加入有限超时、取消、软件解码重试及 `<video>` + `<canvas>` 自动降级。

同一帖子实测现已成功生成 `HaJmXIvbgAAAPtI.gif`（512×512、98 帧、3.92 秒）并调用 Via 系统分享；若耗时导致用户手势失效，面板会先显示「保存结果」，可用新鲜点击手势再次唤起保存。新增 `tests/gif-fallback-regression.cjs`，覆盖正常硬件解码、flush 卡死、解码错误、立即取消、自动分享被拒绝后手动保存及无 `navigator.share` 回退。

### 自动去黑边 · 本地 FFmpeg 兜底（v1.2.8 保留）

部分视频源帧本身自带窄黑边（例如录制或裁剪偏移导致的顶部/四周固定暗条）。由于脚本的原始下载路径始终保留源站字节、不做自动转码，这类源帧固有黑边会原样保留在原始下载的 MP4 中；而外部播放器因画面比例不一致产生的留空仍由外部播放器自身控制，需在对应播放器内切换缩放/铺满或使用「适配外部播放器」。

**仅当你确认黑边来自视频源文件本身，并且接受重编码与边缘裁切时才使用。**

1. 先保存 MP4 原件，或保存已合并的 HLS 视频（MP4/TS）。在对应资源上点击 `自动去黑边`（与「适配外部播放器」复用同一安全白名单；DRM、直播、下载中及未保存的 HLS 清单、独立音轨、I-Frame 均不提供）。
2. 按弹窗提示核对本地文件名，选择 `复制 PowerShell 命令` 或 `复制 bash/Termux 命令`，在原件所在目录使用 FFmpeg 8+ 运行。两条命令均为纯本地脚本，不含页面 URL、Referer、token 或任意 shell 参数；危险文件名会自动回退为 `input.mp4`/`input.ts`。
3. 两段式流程先运行 `cropdetect=limit=24:round=2:reset=0` 扫描全片并提取最后一次 `crop=W:H:X:Y`，再用 `crop` 滤镜以 H.264（`libx264 -crf 16 -pix_fmt yuv420p`）重编码另存为 `原文件名-trimmed.mp4`。音轨如有则直接复制（`-c:a copy`），`-n` 禁止覆盖已有文件，原件始终保留不变。

> 限制与说明：自动去黑边属于有损重编码，耗时耗电；暗场或夜景边缘可能被 `cropdetect` 误判裁切，建议先检查输出后再决定是否保留原件。它只去除源帧自带黑边，不会改变外部播放器因比例不同添加的留空背景。

## X 帖子 `2133514538620465587` 实测（v1.2.8）

2026-12-18 检查状态 `2133514538620465587`（含 3 条 `animated_gif` MP4）。在 X 页面 HTML、桌面 Edge 与移动端 Via 视口下，面板首个直链资源均为 `https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4`（无 HLS/DASH、无音轨、无 DRM，未混入页面其他 `amplify_video`）。

- **下载字节**：`curl` 源站直链与 Edge 经脚本下载按钮保存的结果完全一致，均为 `111,979` 字节，SHA-256 `dce3bfd4c9457bbe02b1d31efc53cd57385f15e634d285a4e9d9daae7bbfcac5`。下载链路未损坏文件，也未下载错资源。
- **元数据与编码对齐**：MP4 `iso5`，单路 H.264 Main L2.1 `avc1.4d4015`，逐行 `yuv420p`，`320×340`，SAR `1:1`，DAR `16:17`，无旋转标记或显示矩阵，时长 `4.87` 秒、`73` 帧（标称 `15 fps`）。编码宏块为 `320×352`，SPS `frame_crop_bottom_offset = 6`（底部 12 像素编码对齐填充由解码器正常裁除，并非底部黑边）。
- **逐帧像素与 `cropdetect`**：逐帧提取原始 Y 平面（TV 范围 16–235），顶部 `y=0` 全片 `73/73` 帧均值 ≤20（全片均值 `16.95`，转换全范围灰度均值 `1.61`），`y=1` 为紧邻暗过渡行（均值 `30.34`，全范围灰度均值 `16.65` 且 `72/73` 帧均值 ≤20），`y=2` 起恢复正常夜空画面（均值 `43.52`）；底部 `y=339` 均值 `43.68`（`0/73` 帧判黑），无稳定底部黑条。`ffmpeg -vf cropdetect=limit=24:round=2:reset=0` 稳定输出 `crop=320:338:0:2`。
- **播放器边界与实测验证**：X 页面自身以 `object-fit: cover` 渲染；脚本内置播放器 `contain` 模式对该样本的垂直舍入空隙仅约 `0.06–0.5 CSS px`，已在 Edge 159 与 MuMu 模拟器 Via 7.6.1（Android 15，Chrome/110.0.5481.154）实测。对源样本执行从 Edge 剪贴板复制的本地去黑边命令后，输出 `HZvEFiIbcAAM9cO-trimmed.mp4` 为 `320×338`、`73` 帧、`4.87` 秒、SAR `1:1`，输出顶部 `y=0` 均值提升至正常画面水平（`0/73` 帧判黑），底部无黑条，原件 SHA-256 保持不变且二次执行因 `-n` 拒绝覆盖。

## X 视频窄黑边实测

2026-12-17 检查状态 `2133097063000805634`。原分享链接经 curl 返回 HTTP 200，HTML 126,489 字节；去掉分享参数也获取过完整 HTML。两版脚本从内联内容提取到同一条 `video.twimg.com/tweet_video/HZpIdxJakAEpOzg.mp4`。公开元数据为 GIF 类型、单个 `video/mp4`，未发现 HLS 主清单或多档变体。无登录 Edge 访问 X 曾返回 403，curl 也曾收到不含媒体的短页面。以下验证区分页面解析、实际下载和预览，不依赖登录状态。

- **下载字节**：curl 直取 CDN、Edge 159 打开同源 CDN 视频文档后用旧版和新版的下载按钮实际保存（原生 `<a download>`，不是 GM_download），三份均为 57,719 字节，SHA-256 `b5830ab543b62d331f845d24c95b217fa057f1a1cc99a96feccbdd730a21c6a4`。此路径不涉及 HLS、拼接、AES、图片壳或转码。
- **FFmpeg/ffprobe 9.0.2**：MP4 `iso5`，仅一个 H.264 Main L1.2 `avc1.4d400c` 视频流，逐行 `yuv420p`，258×240，SAR 1:1，DAR 43:40，无旋转标记或显示矩阵。4.13 秒、62 帧，标称 15 fps，平均 6200/413 fps，流码率 108,276 bit/s，容器 111,804 bit/s。
- **编码对齐**：`trace_headers` 显示 17×15 个宏块即 272×240，SPS `frame_crop_left/right/top/bottom_offset = 0/7/0/0`。逐行 4:2:0 水平单位为 2 像素，解码器已排除右侧 14 像素。它不是左右各 7 像素的可见黑边。不要再次裁去 14 像素，也不要强制改为 16:9。
- **实际画面**：逐帧提取 Y 平面，最左/右列平均亮度 97.45/89.88；Y≤24 的像素占 2.92%/6.08%。按一列至少 98% 像素为暗判定，两边均为 0/62 帧。`cropdetect=limit=24:round=2:reset=1` 从第 3 帧起的 60 次结果均为 `258:240:0:0`。
- **内置预览**：在普通 HTML 中播放真实 CDN 文件。旧版黑色容器铺满弹窗，而视频受 `75dvh` 和 `object-fit: contain` 限制。900×1060 视口下内容宽 854.625、容器宽 858，每侧空隙 1.6875 CSS px；900×900 时为 66.1875 px。新版响应 `loadedmetadata`/`resize`，用 `videoWidth/videoHeight` 限制弹窗宽度，两种视口空隙均为 0；另测 390×844、844×390 均不足 0.01 px。数值由布局尺寸计算，未对视频做缩放填满或裁切。

若外部播放器仍显示黑边，先用 `Get-FileHash .\video.mp4` 比对同一版本文件，再用 `ffplay -x 516 -y 480 video.mp4` 或原始比例窗口对照。哈希相同则文件没有新增像素；外部播放器的窗口比例、硬件解码和缩放需在设备上另测。`-c copy` 只复制压缩流，不能删除帧内像素，也不能改变播放器布局。此样本没有可裁黑列，不建议重编码。其他文件先逐帧验证，不能套用本样本的 SPS 偏移。

## 请求与下载策略

- 原生 Fetch 的 `Origin`、`Cookie`、`Referer` 是浏览器控制的请求头，脚本设值通常会被忽略或拒绝，不能据此断言必有预检。特权 GM 请求行为不同，手工复制页面 Cookie 或带查询参数的 Referrer 可能泄漏。新版清单、分片及密钥请求不读取 `document.cookie`，不注入这三个头。GM 跨源使用 `anonymous`，原生 Fetch 用 `same-origin`，不轮询多组凭据。跨源直链和导出命令最多传递当前页来源，不带页面查询参数。
- 原生跨源读取仍受 CORS 限制；现代浏览器单一合法 `Range` 通常可免预检，旧 WebView 可能不同。回退保留范围并检查 206、可见的 Content-Range 和实际长度。只接受跨站登录态或特殊防盗链头的站点可能失败，优先使用站点提供的授权下载。
- 嗅探使用原始 Fetch、XHR、增量 DOM 和 Resource Timing，只有 PerformanceObserver 不可用时才在前台轮询。重扫可重新读取内联配置并补拉未解析清单。解析收到的新清单时按最终地址解析相对 URL。
- HLS 采用最多 4 个在途分片的有序窗口，任务内共享 AES 密钥导入 Promise。缺片直接失败，不把不完整的文件报告为成功。优先文件选择器，再尝试 OPFS，最后内存合并（512 MiB 上限）。OPFS 是临时文件，不等于已导出；保存后再移除条目或清空。浏览器被强制结束时无法保证清理。

## 验证

Node 24，在仓库根目录运行。单元测试无需安装依赖；基准和旧版浏览器对比需要 Git 提交 `7b29773`。TapDL、播放器与本地 FFmpeg 回归需要 FFmpeg/ffprobe、可由 Node 加载的 `puppeteer-core` 及 Edge（其他 Chromium 可设 `BROWSER` 指向可执行文件），可选网络验证还需要 curl。测试不读取现有浏览器配置，媒体和报告仅保存在 `tests/.local/`。

```powershell
node --check 视频资源嗅探下载.user.js
node --test tests/sniffer.test.cjs
node tests/tapdl-regression.cjs
node tests/metadata-regression.cjs
node tests/ui-persistence-regression.cjs
node tests/gif-fallback-regression.cjs
node tests/player-regression.cjs
node tests/trim-regression.cjs
node tests/bench.cjs
node tests/edge.cjs --baseline
node tests/edge.cjs
node tests/media.cjs tests/.local/baseline.mp4 tests/.local/current.mp4
```

`media.cjs` 可不带参数单独检查公开源；若页面受限会提示跳过页面检查，仍验证固定 CDN 样本。它还会将源 MP4 无损转封装为本地 MPEG-TS 和 fMP4 HLS，交给脚本合并，对比解码后的所有 YUV 帧；这些不是 X 的实际变体。`edge.cjs` 只为测试将 Shadow DOM 改为开放，另用拦截的跨源测试响应检查 DOM、XHR 重用、DASH 和 HLS。Via 行为与 OPFS 错误路径有模拟测试，未连接物理 Android 真机。

本机 Node 24.13.0 微基准，每组预热后取 7 轮中位数（毫秒）。相同字符串的清单命中缓存、非图片二进制提前返回，不能据此推算真实网络下载倍速。

| 批次 | 1.2.4 | 1.2.5 |
| --- | ---: | ---: |
| 832,001 字节非媒体 JSON ×10 | 67.675 | 3.791 |
| 重复 1,000 段清单 ×20 | 85.439 | 0.008 |
| 1 MiB 非图片二进制 ×50 | 395.004 | 0.016 |
| 同一 DOM 视频 URL ×3,000 | 56.079 | 18.299 |

## 版本

- `1.2.13` - 修复 X GIF 在真实 GPU/Android MediaCodec 表面池耗尽时卡死「检测黑边中…」的问题；解码/flush 并发消费帧并限制背压，加入超时、取消、软件解码重试与 `<video>` + `<canvas>` 自动降级；Via 自动分享受手势限制时提供可用的「保存结果」。
- `1.2.12` - 修复 X/React 首屏水合或路由更新移除悬浮宿主节点、导致 Via 看不到脚本按钮的问题；节点被删除时自动重新挂载，新增真实 X 帖子验证与 `tests/ui-persistence-regression.cjs` 连续删除/重挂载回归。
- `1.2.11` - 补齐纯 H.264 VUI SAR 与 `tkhd` 显示尺寸保留、基于 `frame.visibleRect` 检边/裁切及非 YUV 帧 Canvas 兜底 SAR 坐标换算；`@updateURL`/`@downloadURL` 改用 ASCII 百分号编码，面板底部显示版本号并检测旧版重复脚本实例；升级 `tests/metadata-regression.cjs` 为真实 Edge UI 下载全链路回归。
- `1.2.10` - 修复部分 X GIF 因非 1:1 SAR 或 `tkhd` 旋转/变换矩阵而被「去黑边 MP4」拒绝的问题；现在导出会保留原始 `pasp` 与矩阵，新增真实 Edge 元数据回归 `tests/metadata-regression.cjs`。
- `1.2.9` - 抓包复现并对比 TapDL 真实下载链路后，将去黑边与 X GIF 动画导出重构进脚本浏览器端：嗅探识别 `video.twimg.com/tweet_video/*.mp4` 为 `X GIF`，一键在浏览器内完成全帧 `cropdetect(limit=24, round=2)` 检测、原生 `I420/NV12` YUV 无偏色裁切 + WebCodecs H.264 `+faststart` MP4 封装（无黑边样本自动跳过重编码直出原件）及纯 JS 256 色 LZW `GIF89a` 导出（支持无 WebCodecs 降级与 Via 系统分享），始终保留原件且透明披露尺寸与有损变更；新增 TapDL 样本对比与浏览器直下回归测试 `tests/tapdl-regression.cjs`。
- `1.2.8` - 新增可选的「自动去黑边」本地 FFmpeg 导出（提供 PowerShell 与 bash/Termux 两个安全纯本地版本），先以 `cropdetect=limit=24:round=2:reset=0` 检测再按最后一次裁切区域重编码另存 `-trimmed.mp4`，`-n` 禁止覆盖并始终保留原件；补充目标 X 样本实测与回归测试。
- `1.2.7` - 内置播放器改为 JS 按真实 `videoWidth/videoHeight` 与可用视口像素直接计算尺寸，移除 `--vrd-ratio`/`dvh`/`calc(var())` 布局依赖，修复旧 WebView 横向黑边、长标题撑宽与横屏底部裁切；新增「原始比例 / 填充画面」预览切换并补充旧 WebView 像素回归测试。
- `1.2.6` - 新增可选的「适配外部播放器」，按指定播放区域生成本地 FFmpeg 居中裁切命令，另存 MP4，保留原件。
- `1.2.5` - 原比例预览、请求凭据隔离、响应和清单去重、有序并发合并、AES 导入复用、严格范围校验与 OPFS 清理。
- `1.2.4` - 引入清单 charset 解码及显式请求头透传（透传策略已由 1.2.5 替换）。
- `1.2.3` - 同步优化 HLS 变体展开与 DRM 提示
- `1.2.1` - 增强 Via 浏览器与移动端交互体验：将「▶ 在线播放」与「1DM 外部下载」提升为第一优先级推荐；针对 Via 弹出 0.0B 提供清晰引导；集成 Hls.js 直流预览
- `1.2.0` - 修复 Via 浏览器“保存视频”弹出 0.0B 且进度卡 0 问题；新增内置“在线播放”弹窗；新增 1DM/ADM 外部下载器调用与 N_m3u8DL-RE 命令复制
- `1.1.0` - 大文件 OPFS 流式落盘，突破 512MB 限制
- `1.0.0` - 首发：对齐 APK 的 ExoPlayer 能力（AES-128、TS 剥壳、VOD 判定）、4kvms/51cwc 跨域与重扫修复、febspot 图片分类

## 许可

MIT © OpenCode
