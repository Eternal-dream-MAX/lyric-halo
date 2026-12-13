# 星幕歌词 · Lyric Halo

星幕歌词是天枢 TPI 3.0 的 Windows x64 插件。在会话背景和输入区查看当前歌词，点「歌词」可调整显示位置、切换词源和校准进度。

**首次使用**　在「插件中心 → 社区插件 → 已安装」启用星幕歌词，回到主会话，播放一首有同步歌词的歌曲。识别到播放进度并取到歌词后会自动显示。点输入框下方的「歌词」打开设置，右上角的眼睛按钮可恢复已隐藏的会话歌词。

**1.4.11 位置与暂停**　侧栏「歌词设置」和输入区正在显示的歌词都能打开设置页。打开「显示」，拖动预览中的小胶囊调整位置，或选中它后按方向键微调。点击「自动」恢复自动避让。直接拖动会话里的胶囊需要 Lyra 客户端支持。若原版客户端裁掉了底部「歌词」弹窗，请从侧栏进入设置。

**连接诊断**　打开「歌词设置 → 诊断」查看媒体连接和处理建议。「歌词测试」会记录连接变化。提示缺少伴生进程接口时，请更新客户端后重新启用插件。若启用后整屏变灰，请先停用插件。原版 Lyra 1.0.7 可能在插件加载前拦截视图，需安装含修复的客户端才能解除拦截。

插件通过 Windows 系统媒体传输控件（SMTC）读取播放信息，优先从当前播放器对应的音乐平台获取歌词。支持 QQ 音乐、酷狗音乐和网易云音乐。歌词包含逐字时间戳时，可跟随演唱进度高亮。

点设置页上方的眼睛图标，可随时收起会话歌词并保留输入区提示。默认开启「暂停时隐藏」，关闭后会停在暂停的那一句。升级会保留已保存的偏好，需要时可在「显示」中重新开启。播放消息中断时，插件会向后台核对播放状态。

### 自动跟随播放进度

系统进度有效时直接跟随，暂停时冻结。酷狗 Windows 桌面版缺少进度时，会自动尝试读取播放栏时间和近期同曲续播记录。连续读数吻合后，可以在歌曲中途加入，快进或回退后也会重新定位。窗口最小化、非标准皮肤或系统文字识别不可用时，续播记录的刷新可能要等约 30 秒。可在「歌词测试」查看当前依据。

QQ 音乐切歌时，若歌名先变、时间轴仍属于上一首，先从新曲开头走时，等新进度到达后再跟随。若插件已观察到暂停，恢复时播放器仍提供暂停时的时间戳，插件会从暂停位置继续，避免把暂停时长计入播放进度。

网易云音乐缺少系统进度时，插件核对当前窗口、播放流与最新曲目。曲长匹配且标准播放栏可读时，连续两次读数确认后自动纠正快进和回退。此时「歌词测试」显示「网易云进度条」。窗口最小化、界面停止刷新或皮肤不匹配时，只能沿用已知位置或按开播时间估算，无法保证跟随拖动。

三个播放器都能在系统进度暂时中断时沿用已知位置。观察到同一播放器切歌时从头计时。若中途加入且没有可用的位置线索，输入区只显示曲名，悬浮歌词等待进度恢复。

「同步」中的微调可选。所有歌曲都偏慢时点「早 300 ms」，偏快时点「晚 300 ms」。全局偏移与单曲校准分别保存。等待进度时点选歌词只临时定位，收到进度后恢复自动跟随。旧版在缺少时间轴时保存的校准值会保留在本地，自动定位时不会再叠加这些旧值。

匹配错误时，在「词源」输入歌名和歌手，按回车手动配词。播放进度保留，切歌时恢复自动识别。诊断侧栏的模拟播放只影响该页面。

## 预览

在仓库根目录使用 Node.js 24 或更高版本运行以下命令。

```powershell
node scratch/static-server.mjs lyric-halo 8787
```

打开[会话歌词](http://127.0.0.1:8787/views/app.html?demo=1&mode=ambient)、[设置卡](http://127.0.0.1:8787/views/app.html?demo=1&mode=tune)或[诊断侧栏](http://127.0.0.1:8787/views/lab.html?demo=1)查看示例数据。预览无需运行天枢或编译伴生程序。各预览页相互独立。

## 构建 Windows 伴生程序

插件目录为 [lyric-halo](lyric-halo/)，清单为 [tianshu.plugin.json](lyric-halo/tianshu.plugin.json)。仓库提供 [SMTC 读取器源码](scratch/smtc-bridge/)，在天枢中读取真实播放信息前需要先编译。

安装 Rust、Visual Studio C++ 构建工具和 Windows SDK 后，在仓库根目录的 PowerShell 中运行以下命令。复制步骤会替换插件目录中的同名程序。

```powershell
rustup target add x86_64-pc-windows-msvc
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$HOME=."
cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path scratch/smtc-bridge/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw "构建失败" }
New-Item -ItemType Directory -Force -Path lyric-halo/sidecars | Out-Null
Copy-Item scratch/smtc-bridge/target/x86_64-pc-windows-msvc/release/smtc-bridge.exe lyric-halo/sidecars/smtc-win32-x64.exe
```

## 验证

在根目录运行离线测试，检查取词与解析、播放时钟、设置保存、单曲校准和悬浮布局。

```powershell
node --test scratch/lyrics-test.mjs
cargo test --locked --release --target x86_64-pc-windows-msvc --manifest-path scratch/smtc-bridge/Cargo.toml
node scratch/sync-test.mjs
node scratch/spring-test.mjs
```

已配备 `playwright-core` 与配套 Chromium 的开发环境还可执行 `node scratch/view-test.cjs`，通过 TPI 模拟宿主验证设置和歌词交互。插件运行不依赖 Playwright。

在已安装 Microsoft Edge、`playwright-core` 和 `pngjs` 的环境中运行 `node tests/wallpaper.cjs`，可验证透明背景、主题切换和加载异常。脚本使用的 [独立测试宿主模块](host/ambient-frame.mjs) 不随插件分发。

另有联网测试覆盖[宿主交互](scratch/host-test.mjs)、[歌词校准](scratch/offset-test.mjs)、[词源优先级](scratch/affinity-test.mjs)和[取词延迟](scratch/provider-test.mjs)。运行这些测试会请求音乐平台的公开接口。

## 数据使用

播放状态由本机读取。仅在酷狗正在播放且系统缺少进度时，Windows 伴生进程会核验酷狗进程和窗口，在播放栏定位时间标签，使用 Windows 本地文字识别读取其小区域。同时按键读取 `%APPDATA%\KuGou8\KuGou.ini` 中的 `LastPlayingTitleName`、`LastPlayingSongPos` 和文件修改时间。不会改写播放器文件，不录音，不保存或上传图像、识别文本和续播记录。

网易云缺少系统进度时，读取 `cloudmusic.exe` 主窗标题与同进程的播放流状态。没有系统媒体会话时，若已跟上进度条，插件会结合播放流峰值是否为零和进度条是否持续静止来识别暂停。窗口最小化时可能要等系统报告播放流停止。仅在确认播放后，以只读方式打开 `%LOCALAPPDATA%\NetEase\CloudMusic\Library\webdb.dat`，在 `historyTracks` 的最新一条中核对曲名和第一位歌手。查询仅返回匹配曲目的开播时间和曲长。数据库缺失、无法读取或不匹配时放弃此项定位。不会改写、导出或上传播放记录。

曲目匹配且播放器窗口可用时，Windows 在内存中临时渲染该窗口的客户区。伴生程序只取播放栏的一行像素计算进度，立即释放位图。不会捕获桌面、录制音频、保存或上传窗口图像。无需改装网易云客户端。

检索歌词和封面时，插件会向音乐平台或备用服务 LRCLIB 发送歌名、歌手等查询信息，部分请求还会使用歌曲标识和时长。设置、歌词缓存和单曲校准保存在宿主的本地数据库中。可在「歌词测试」清空歌词缓存，在「同步」重置单曲校准。

## 许可证

[Apache License 2.0](LICENSE)
