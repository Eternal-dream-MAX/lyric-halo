# lyric-halo · 星幕歌词

安静悬浮在工作会话里的低延迟同步歌词（TPI 3.0）。自动识别 QQ 音乐、酷狗音乐、网易云音乐的系统媒体会话，三源并发取词。

## 客户端形态

- `ambientLayers` → `ambient` 视图：会话背后的浅色动效歌词，对齐天枢 780px 正文栏。
- `statusItems`（composer）→ 输入区上方一行当前歌词，由宿主渲染，不新增页面。
- `composerActions` → `tune` 视图：点「歌词」打开的浮动设置卡。
- 没有导航页、侧栏入口或右侧面板。

配色取自天枢浅色令牌：画布 `#fcfcfb`、面板 `#fff`、次面板 `#f5f5f3`、正文 `#18181b`、次级 `#71717a`、主色 `#10a37f`，字体 Inter / PingFang SC。

## 结构

- `index.mjs`：守护进程入口。媒体状态机、取词调度、`host.ui.setStatus` 输入区歌词、视图 RPC（含 `lyric:calibrate`）、三个 AI 工具。
- 关键约定：`ui.onMessage` 的返回值会被宿主原样放进 `reply.value`，**必须直接返回 payload**，不能再包 `{ reply: ... }`，否则视图拿到空壳、页面无反应。
- `lib/providers.mjs`：网易云 / QQ / 酷狗取源与竞速，含按 ID 直取、准确优先模式、封面地址与时间轴质量门。兼容宿主 `host.net.fetch` 的 `{status, body, bytes}` 普通对象响应，也兼容浏览器 `Response`。
- `lib/krc.mjs`：酷狗 KRC 解密与逐字解析（密钥与格式参考 Lyricify-Lyrics-Helper）。
- `lib/sync.mjs`：播放时钟，按 EBU R37 的 −40/+60ms 容差做漂移平滑与跳转吸附。
- `lib/spring.mjs`：弹簧插值与自动避让布局；避开顶栏、输入区与窗口边缘，宽屏自动靠右。
- `lib/lrc.mjs`：LRC / 增强 LRC / YRC 解析，多时间戳、翻译合并、偏移；过滤作词/作曲/编曲等制作人员行、歌名行与酷狗版权广告行。
- `lib/match.mjs`：歌名歌手归一化与候选打分。
- `lib/cache.mjs`：宿主私有 SQLite 的 240 条 LRU 歌词缓存。
- `lib/settings.mjs`：设置校验与持久化（含 `ambientOpacity`）。
- `lib/media.mjs`：SMTC 伴生进程管理与音乐 App 识别；sidecar 每 100ms 采样，并用 `LastUpdatedTime` 外推当前位置。
- 无时间轴播放器（酷狗常见 `pos=0/end=0`）由 `index.mjs` 的本地锚点 + 200ms 心跳兜底走时，暂停冻结、恢复续走。
- 延迟只在渲染阶段叠加一次：`有效偏移 = 设置里的全局偏移 + 本曲校准`。解析与缓存的时间轴永远是平台原始时间，`lyric:calibrate` 只改本曲校准值，不再改行时间。
- 播放端同源优先：酷狗在播时优先等酷狗的 KRC（宽限 900ms），避免拿网易云的分行去对酷狗自己的显示；宽限内未返回则采用竞速赢家。
- 三源全部失败时回退到 LRCLIB（`lrclib.net/api/search`），不参与正常竞速；匹配权重参考 Lyricify 的标题/歌手/专辑/时长模型。
- `views/app.html` + `views/app.mjs` + `views/app.css`：两种模式共用一套渲染与设置；左上封面、当前句逐字填充、翻译、下一句、进度，设置分“显示 / 同步 / 词源 / 诊断”四个标签页。`?demo=1` 会生成会话预览背景与示例封面，正式宿主不会出现。
- `views/lab.html` + `views/lab.css` + `views/lab.mjs`：侧边栏「歌词测试」实时诊断页，展示媒体会话、SMTC/兜底时钟、当前行、三源尝试、耗时、缓存与事件日志，支持刷新、测试三源、模拟播放、清空缓存与复制诊断。
- `sidecars/smtc-win32-x64.exe`：Rust 编写的 Windows SMTC 读取器，200ms 输出一次 JSON 行。

## 本地验证

```bash
node --check index.mjs
node ../scratch/host-test.mjs        # 假宿主 + 真实三源歌词 + 输入区状态 + 缓存命中
node ../scratch/provider-test.mjs    # 三平台取词、逐字行数与竞速/准确模式延迟
node ../scratch/sync-test.mjs        # 抖动、漂移、seek、暂停的时钟单测
node ../scratch/offset-test.mjs      # 偏移只叠加一次、按句校准、清除校准
node ../scratch/affinity-test.mjs    # 播放端同源优先与宽限超时
node ../scratch/static-server.mjs .. 8787
# 动效层：http://127.0.0.1:8787/lyric-halo/views/app.html?demo=1&mode=ambient
# 设置卡：http://127.0.0.1:8787/lyric-halo/views/app.html?demo=1&mode=tune
```

## 伴生进程重新编译

Windows x64 版本使用 Rust 的 `x86_64-pc-windows-msvc` 目标和锁定的 Cargo 依赖。请从源码仓库根目录按 [README 构建步骤](https://github.com/Eternal-dream-MAX/lyric-halo#构建-windows-伴生程序)编译并复制伴生程序。

## 发布

```bash
~/.local/bin/xiaosi check . --lane official_reviewed --platforms win32-x64 --remote --json
~/.local/bin/xiaosi pack . --platforms win32-x64 --out ../lyric-halo-win32-x64.zip --json
~/.local/bin/xiaosi publish . --lane official_reviewed --platforms win32-x64 \
  --source-url https://github.com/Eternal-dream-MAX/lyric-halo --license Apache-2.0 \
  --data-use "本机读取系统媒体信息。缺进度时识别酷狗底栏时码和同曲续播记录，或核对网易云窗口、音频会话、最新播放记录和进度条。不录音，不上传图像和播放记录。向音乐平台或 LRCLIB 发送歌名、歌手、曲目标识、时长等以获取歌词和封面。设置、缓存与偏移保存在本地。" \
  --release-notes "..." --json
```

只声明实际带伴生进程的 `win32-x64`；远程预检会额外检查 CI 工作流与隐藏 DOM 提示注入，提交前务必带 `--remote`。

## 封面链路

- QQ：`albummid` → `https://y.gtimg.cn/music/photo_new/T002R300x300M000{albummid}.jpg`
- 酷狗：搜索结果的 `Image` 模板替换 `{size}` 为 240
- 网易云：搜索/详情返回的 `picUrl` 追加 `?param=300y300`，避免原图 1MB
- 主进程把图片字节转成 data URL，随歌词推送；只缓存最近 24 张，不写 SQLite。
- 视图侧用 `Image` 预加载，成功才替换封面、失败回退到平台色渐变；同一封面只探测一次，避免 5Hz tick 重复解码。
- 封面尺寸固定、不参与任何漂移动画；图片通过 `::after` 做 0.34s 交叉淡入，避免换歌时硬切。

## 关键取舍（调研结论）

- 多源竞速与源切换参考 lx-music-desktop / YesPlayMusic；按 ID 直取、标题/歌手/专辑/时长加权参考 Lyricify-Lyrics-Helper 的 `CompareHelper`；LRCLIB 兜底参考 lrcget。
- 逐字时间轴使用酷狗 KRC 与网易云 YRC；QQ 标准接口只返回行级 LRC，因此不做伪逐字。
- 不做音频强制对齐（CTC / 音高联合检测）：精度更高但需要音频与模型推理，延迟与包体不适合常驻歌词；改用平台时间轴 + SMTC 毫秒位置。
- 同步容差参考 EBU R37（声音提前 ≤40ms、滞后 ≤60ms）；100ms 采样 + `LastUpdatedTime` 外推使实测抖动误差保持在 1–4ms。
- 动效提供“Q弹 / 轻柔 / 关闭”三档，由插件设置显式控制；不再用 `prefers-reduced-motion` 全局禁用，避免宿主或系统设置导致“完全没有动效”。
- 播放器/设置页的 Q 弹：面板砸落回弹、标签滑块、面板级联入场、滑杆弹性填充、开关过冲、按钮按压、卡片呼吸光。
- 歌词正文不使用放大回弹（避免切行时整行膨胀），只保留淡入、上移与模糊；Q 弹留给 UI 控件。
- 逐字进度使用文字渐变 + `background-clip:text` 连续扫色；填充比例按“已完成词字数 + 当前词内比例”计算，不再用逐词 `done` 跳变。
- 制作人员过滤覆盖中英文（含 Recording Studio / String Arrangement / Mixing Studio 等）与“歌手 - 歌名”首行。
- 持续动效包括：卡片极光漂移、星点滚动、封面浮动、NOW 均衡器、进度条流光、逐字错峰入场；切行另有回弹淡入。
- 卡片位置使用弹簧积分（stiffness 190 / damping 14），自动避让输入区与窗口边缘；“自动”按正文栏宽度动态判断：侧边余量能放下胶囊就靠右，否则居中。
- 胶囊是固定宽度框架（`--capsule-w`，240–420px，只随窗口尺寸变化）：换行、换歌、有无翻译都不改宽度，避免卡片左右滑动；翻译行始终预留 13px 高度，避免单行上下跳。封面不做漂移动画。
- 设置卡是定尺框架：`.player` 固定 420×520px，`hero`/`stage`/`tabs` 都 `flex: none`，只有 `.panels` 吃剩余高度并在内部滚动。四个标签页内容多少都不改变卡片尺寸；切页时把 `.panels` 滚回顶部。
- 切换形态/避让方式时立即落位、不走弹簧，只有窗口尺寸变化才做位移动画。
- `views/app.html` 的 css/js 引用带 `?v=` 版本串，改样式后同步加一，避免宿主或浏览器拿旧缓存。
- 默认形态是内容自适应的小长胶囊（封面 + 单行歌词 + 均衡器 + 底边进度），高度 50px，宽度 180–560px；短句自动收缩，不再留下大段空白。设置里可切回大卡片。
