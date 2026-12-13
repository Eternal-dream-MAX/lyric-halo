const states = {
  idle: { title: '正在连接播放器', hint: '正在读取系统媒体状态' },
  running: { title: '等待播放', hint: '在 QQ 音乐、酷狗或网易云播放歌曲，歌词会自动显示。', chip: '♪ 播放歌曲自动显示歌词' },
  unavailable: { title: '客户端未开放媒体读取', hint: '缺少伴生进程接口，请更新客户端并重新启用星幕歌词。', chip: '歌词 · 请更新客户端' },
  unsupported: { title: '当前平台不支持', hint: '自动识别播放进度需要 Windows x64 客户端。', chip: '歌词 · 仅支持 Windows x64' },
  error: { title: '媒体读取启动失败', hint: '请检查插件的伴生进程授权，重新启用后在「歌词测试」查看连接状态。', chip: '歌词 · 连接失败，查看诊断' },
  restarting: { title: '正在重连播放器', hint: '连接恢复后会自动继续同步。', chip: '歌词 · 正在重连' },
  disconnected: { title: '未收到插件响应', hint: '请检查星幕歌词是否已启用，再重新打开此面板。' },
  stopped: { title: '媒体读取已停止', hint: '请重新启用星幕歌词。' },
};

export function startup(state) {
  return states[state] || states.idle;
}
