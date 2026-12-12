# 星幕歌词 · Lyric Halo

星幕歌词是天枢 TPI 3.0 的 Windows x64 插件。在会话背景和输入区查看当前歌词，点「歌词」可调整显示位置、切换词源和校准进度。

插件通过 Windows 系统媒体传输控件（SMTC）读取播放信息，优先从当前播放器对应的音乐平台获取歌词。支持 QQ 音乐、酷狗音乐和网易云音乐。歌词包含逐字时间戳时，可跟随演唱进度高亮。

如果播放器没有提供进度，打开「同步」，点「按当前句对齐」，再选择正在听到的那一句。插件会在本地记住这首歌的校准值。

## 预览

在仓库根目录使用 Node.js 24 或更高版本运行以下命令。

```powershell
node scratch/static-server.mjs lyric-halo 8787
```

打开[会话歌词](http://127.0.0.1:8787/views/app.html?demo=1&mode=ambient)或[设置卡](http://127.0.0.1:8787/views/app.html?demo=1&mode=tune)查看示例数据。预览无需运行天枢或编译伴生程序。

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

以下两项离线测试分别检查播放时钟和悬浮布局。

```powershell
node scratch/sync-test.mjs
node scratch/spring-test.mjs
```

另有联网测试覆盖宿主交互、歌词校准、词源优先级和取词延迟。运行这些测试会请求音乐平台的公开接口。

## 数据使用

播放状态由本机读取。检索歌词和封面时，插件会向音乐平台或备用服务 LRCLIB 发送歌名、歌手等查询信息，部分请求还会使用歌曲标识和时长。设置、歌词缓存和单曲校准保存在宿主的本地数据库中。可在「歌词测试」清空歌词缓存，在「同步」重置单曲校准。

## 许可证

[Apache License 2.0](LICENSE)
