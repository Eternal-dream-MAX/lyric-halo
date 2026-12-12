const APP_LABELS = [
  { match: /qqmusic|qq音乐/i, id: 'qq', label: 'QQ 音乐' },
  { match: /kugou|酷狗/i, id: 'kugou', label: '酷狗音乐' },
  { match: /cloudmusic|netease|163|网易云/i, id: 'netease', label: '网易云音乐' },
];

const SELF_APP = /tianshu|dsh|deepseek|electron|chrome|msedge|firefox/i;

export function appInfo(rawApp = '') {
  const found = APP_LABELS.find(item => item.match.test(rawApp));
  return found
    ? { provider: found.id, label: found.label }
    : { provider: null, label: rawApp || '系统媒体' };
}

function cleanField(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function stripTrackSuffix(title) {
  return cleanField(title)
    .replace(/\s*[-–—]\s*(QQ音乐|酷狗音乐|网易云音乐|QQMusic|KuGou|CloudMusic).*$/i, '');
}

export function pickSession(sessions, { allowAnyMedia = false, currentApp } = {}) {
  if (!Array.isArray(sessions) || !sessions.length) return null;
  const usable = sessions.filter(session => cleanField(session.title) && !SELF_APP.test(session.app || ''));
  const eligible = allowAnyMedia ? usable : usable.filter(session => appInfo(session.app).provider);
  const playing = eligible.filter(session => session.playing);
  const audible = playing.filter(session => !session.windowSilent);
  const pool = audible.length ? audible : playing.length ? playing : eligible;
  return pool.find(session => session.app === currentApp)
    || pool.find(session => appInfo(session.app).provider)
    || pool[0] || null;
}

export class MediaWatcher {
  constructor(host, { onMedia, onStatus, log } = {}) {
    this.host = host;
    this.onMedia = onMedia || (() => {});
    this.onStatus = onStatus || (() => {});
    this.log = log || (() => {});
    this.proc = null;
    this.stopped = false;
    this.restarts = 0;
    this.status = { state: 'idle', message: '' };
  }

  setStatus(state, message = '') {
    this.status = { state, message };
    this.onStatus(this.status);
  }

  async start() {
    if (this.proc || this.stopped) return;
    if (!this.host.sidecars) {
      this.setStatus('unavailable', '宿主未开放伴生进程能力');
      return;
    }
    if (process.platform !== 'win32') {
      this.setStatus('unsupported', '当前平台暂只提供 Windows SMTC 伴生进程');
      return;
    }
    try {
      const proc = await this.host.sidecars.spawn('smtc', []);
      if (this.stopped) {
        await proc.kill();
        return;
      }
      this.proc = proc;
      this.setStatus('running', 'SMTC 已连接');
      void this.readStdout(proc);
      void this.readStderr(proc);
      proc.wait().catch(() => ({ exitCode: '?' })).then(({ exitCode }) => {
        this.proc = null;
        if (this.stopped) return;
        this.onMedia([]);
        this.setStatus('restarting', `伴生进程退出（${exitCode}），正在重试`);
        this.restarts += 1;
        const delay = Math.min(15_000, 500 * 2 ** Math.min(this.restarts, 5));
        this.retry = setTimeout(() => void this.start(), delay);
        this.retry.unref?.();
      });
    } catch (error) {
      if (this.stopped) return;
      this.setStatus('error', `伴生进程启动失败：${error?.message || error}`);
    }
  }

  async readStdout(proc) {
    let buffer = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of proc.stdout) {
        if (proc !== this.proc) break;
        buffer += decoder.decode(chunk, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          try {
            const payload = JSON.parse(line);
            if (Array.isArray(payload.sessions)) {
              this.restarts = 0;
              this.onMedia(payload.sessions);
            }
          } catch {
            // ignore malformed sidecar lines
          }
        }
      }
    } catch (error) {
      this.log('stdout closed', String(error?.message || error));
    }
  }

  async readStderr(proc) {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of proc.stderr) {
        const text = decoder.decode(chunk, { stream: true }).trim();
        if (text) this.log('sidecar stderr', text.slice(0, 400));
      }
    } catch {
      // ignore
    }
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try { await proc.kill(); } catch { /* already gone */ }
    }
    this.setStatus('stopped');
  }
}
