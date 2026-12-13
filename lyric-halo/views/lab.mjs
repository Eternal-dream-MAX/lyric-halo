import { createTpiViewClient } from '../tpi-view.mjs';
import { lineIndexAt } from '../lib/lrc.mjs';
import { fillPercent } from '../lib/highlight.mjs';
import { clockLabels } from '../lib/sync.mjs';
import { startup } from '../lib/startup.mjs';

const standalone = window.parent === window || new URLSearchParams(location.search).has('demo');
const view = standalone ? null : createTpiViewClient();
const el = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const labels = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
const sidecars = {
  running: 'SMTC 已连接', restarting: '正在重新连接', unsupported: '仅支持 Windows',
  unavailable: '缺少伴生进程接口', error: '连接失败', stopped: '已停止', disconnected: '插件未响应',
};
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let state = { media: null, lyric: {}, settings: {}, cache: {}, sidecar: {} };
let preview = standalone;
let diagnosis = null;
let visible = true;
let hostReduced = false;
let timer = 0;
let index = -2;
let busy = false;
const logs = [];

function log(message, fail = false) {
  const time = new Date().toTimeString().slice(0, 8);
  logs.push({ time, message });
  if (logs.length > 120) logs.shift();
  const list = el.log;
  const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 8;
  const row = document.createElement('div');
  row.className = fail ? 'log-row fail' : 'log-row';
  const stamp = document.createElement('time');
  stamp.textContent = time;
  row.append(stamp, message);
  list.append(row);
  if (list.childElementCount > 120) list.firstElementChild.remove();
  if (follow) list.scrollTop = list.scrollHeight;
}

function feedback(message, fail = false, node = el.feedback) {
  node.textContent = message;
  node.classList.toggle('fail', fail);
  if (message) log(message, fail);
}

function fmt(ms) {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function offset() {
  return (state.settings.offsetMs ?? state.lyric.offsetMs ?? 0) + (state.lyric.trackOffset || 0);
}

function nowMs() {
  const m = state.media;
  if (!m) return 0;
  const elapsed = m.playing ? Math.max(0, Date.now() - m.at) : 0;
  const pos = (m.posMs || 0) + (elapsed || 0);
  if (!m.endMs) return pos;
  return preview ? pos % m.endMs : Math.min(pos, m.endMs);
}

function reason(error) {
  const http = String(error).match(/HTTP \d{3}/);
  if (http) return http[0];
  if (/timeout|timed out|abort|超时/i.test(error)) return '请求超时';
  if (/match|candidate|empty/i.test(error)) return '没有匹配的歌词';
  if (/timeline|few lines/i.test(error)) return '歌词时间轴不匹配';
  if (/代理|网络|network|fetch/i.test(error)) return '网络不可用';
  return '请求失败';
}

function renderAttempts() {
  const { lyric } = state;
  const attempts = (diagnosis || lyric).attempts;
  el.attemptKind.textContent = preview ? '示例数据' : diagnosis ? '本次测试' : lyric.cached ? '缓存记录' : '本次取词';
  el.attempts.replaceChildren();
  if (!attempts?.length) {
    el.attempts.textContent = lyric.status === 'loading' ? '正在取词…' : '暂无响应记录';
    return;
  }
  for (const attempt of attempts) {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = labels[attempt.provider] || attempt.provider;
    const result = document.createElement('span');
    result.className = attempt.ok ? 'ok' : 'fail';
    result.textContent = attempt.ok ? '成功' : '失败';
    const ms = document.createElement('span');
    ms.className = 'ms';
    ms.textContent = Number.isFinite(attempt.ms) ? `${attempt.ms} ms` : '—';
    row.append(name, result, ms);
    if (!attempt.ok) {
      const detail = document.createElement('small');
      detail.textContent = reason(attempt.error);
      row.append(detail);
    }
    el.attempts.append(row);
  }
}

function paint() {
  clearTimeout(timer);
  if (!visible || document.hidden) return;
  const { media, lyric, settings } = state;
  const pos = nowMs();
  const time = pos + offset();
  const total = media?.endMs;
  const waiting = media?.clockSource === 'waiting';
  const lines = media && !waiting && lyric.status === 'ready' ? lyric.lines : [];
  const current = lineIndexAt(lines, time);
  const line = lines[current];
  const animated = settings.motion !== 'off' && !hostReduced && !reduced.matches;
  const sweep = animated && settings.karaoke && line?.words?.length;
  if (index !== current) {
    index = current;
    const empty = { loading: '正在查找歌词…', error: '取词失败', notfound: '未找到同步歌词', ready: waiting ? '等待播放器进度' : '前奏' };
    el.line.textContent = media ? line?.text || empty[lyric.status] || '等待歌词' : sidecars[state.sidecar.state] || '正在连接';
    el.tr.textContent = settings.translation ? line?.tr || '' : '';
    el.next.textContent = lines[index + 1]?.text ? `下一句 · ${lines[index + 1].text}` : '';
    el.idx.textContent = line ? `第 ${index + 1} / ${lines.length} 行` : '';
    el.chip.textContent = !media ? '—' : `♪ ${line?.text?.slice(0, 60) || media.title.slice(0, 48)}`;
    el.line.classList.toggle('sweep', Boolean(sweep));
  }
  if (sweep) el.line.style.setProperty('--p', `${fillPercent(line, time).toFixed(2)}%`);
  el.bar.style.transform = `scaleX(${total && !waiting ? (pos / total).toFixed(4) : 0})`;
  const label = `${waiting ? '—' : fmt(pos)} / ${total ? fmt(total) : '—'}`;
  if (el.pos.textContent !== label) el.pos.textContent = label;
  if (media?.playing && (preview || !total || pos < total)) timer = setTimeout(paint, sweep ? 32 : 125);
}

function renderCache() {
  const count = state.cache?.entries;
  el.cacheLabel.textContent = preview ? '示例缓存' : '本地缓存';
  el.cache.textContent = Number.isFinite(count) ? `${count} 首` : '—';
  el.cacheBtn.disabled = !count;
}

function render() {
  const { media, lyric, settings, sidecar } = state;
  document.documentElement.dataset.motion = hostReduced ? 'off' : settings.motion || 'full';
  el.demoLabel.textContent = standalone ? '重播示例' : preview ? '返回实时' : '模拟播放';
  const info = startup(sidecar.state);
  el.title.textContent = media?.title || info.title;
  el.sub.textContent = media ? [media.artist, media.album].filter(Boolean).join(' · ')
    : info.hint;
  el.playing.textContent = preview ? '模拟播放' : !media ? '' : media.stale ? '已断开' : media.playing ? '播放中' : '已暂停';
  el.playing.classList.toggle('active', Boolean(media?.playing));
  el.sourceBadge.textContent = media?.sourceLabel || '—';
  el.sidecar.textContent = preview ? '示例数据' : media?.windowSession ? '窗口与音频会话' : sidecars[sidecar.state] || '检测中';
  el.clock.textContent = preview ? '示例时间轴' : clockLabels[media?.clockSource] || '—';
  el.offset.textContent = offset() ? `${offset() > 0 ? '提前' : '延后'} ${Math.abs(offset())} ms` : '0 ms';
  el.matchMode.textContent = settings.matchMode === 'accurate' ? '准确优先' : '速度优先';
  el.provider.textContent = (lyric.manual ? '手动检索 · ' : '') + (lyric.providerLabel || labels[lyric.provider] || '—');
  const words = lyric.lines?.some(line => line.words?.length);
  el.lines.textContent = lyric.lines?.length ? `${lyric.lines.length} 行 · ${words ? '逐字' : '逐行'}` : '—';
  el.timing.textContent = lyric.cached ? '读取缓存' : Number.isFinite(lyric.timings?.totalMs) ? `${lyric.timings.totalMs} ms` : '—';
  el.cached.textContent = lyric.status === 'ready' ? (lyric.cached ? '是' : '否') : '—';
  const cover = settings.covers && /^data:image\/(jpeg|png|webp|gif|avif);base64,/i.test(lyric.cover) ? lyric.cover : null;
  if (cover !== el.cover.getAttribute('src')) {
    el.cover.hidden = true;
    if (cover) el.cover.src = cover;
    else el.cover.removeAttribute('src');
  }
  el.coverState.textContent = !settings.covers ? '已关闭' : !cover ? '无'
    : !el.cover.complete ? '加载中' : el.cover.naturalWidth ? '已加载' : '加载失败';
  el.refreshBtn.disabled = !media || media.stale || lyric.status === 'loading';
  el.diagnoseBtn.disabled = !media || media.stale;
  renderCache();
  renderAttempts();
  index = -2;
  paint();
}

el.cover.onload = () => { el.cover.hidden = false; el.coverState.textContent = '已加载'; };
el.cover.onerror = () => { el.cover.hidden = true; el.coverState.textContent = '加载失败'; };

const DEMO_LINES = [
  { t: 0, text: '夜色落在肩上', tr: 'Night settles on your shoulders', end: 4200 },
  { t: 4200, text: '风把城市调成柔光', tr: 'The wind softens every light', end: 8600 },
  { t: 8600, text: '我们沿着回声走', tr: 'We follow the echo down', end: 12800 },
  { t: 12800, text: '把没说完的话轻轻唱', tr: 'Singing what we left unsaid', end: 17400 },
  { t: 17400, text: '星幕慢慢降下来', tr: 'The star curtain falls slowly', end: 21600 },
  { t: 21600, text: '盖住奔忙的白天', tr: 'Covering the hurried day', end: 26000 },
  { t: 26000, text: '这一刻不必回答', tr: 'No answer needed now', end: 30200 },
  { t: 30200, text: '只要听见彼此的呼吸', tr: 'Just hear each other breathe', end: 34600 },
  { t: 34600, text: '就让旋律替我们记得', tr: 'The melody remembers', end: 39000 },
  { t: 39000, text: '那些闪亮的瞬间', tr: 'Those shining moments', end: 43400 },
  { t: 43400, text: '等明天再出发', tr: 'We leave again tomorrow', end: 47600 },
  { t: 47600, text: '今晚先交给星幕', tr: 'Tonight belongs to the stars', end: 52000 },
];
for (const line of DEMO_LINES) {
  const chars = [...line.text];
  const step = (line.end - line.t) / Math.max(1, chars.length);
  line.words = chars.map((char, index) => ({ t: line.t + index * step, d: step, text: char }));
}

function showDemo() {
  preview = true;
  el.report?.remove();
  el.eventFeedback.textContent = '';
  diagnosis = null;
  state = {
    media: {
      title: '夜色降落', artist: '星幕计划', album: '演示曲目', sourceLabel: '网易云音乐',
      playing: true, posMs: 0, endMs: 52000, at: Date.now(),
    },
    lyric: {
      status: 'ready', provider: 'netease', lines: DEMO_LINES, timings: { totalMs: 214 },
      attempts: [
        { provider: 'netease', ok: true, ms: 214 },
        { provider: 'qq', ok: true, ms: 386 },
        { provider: 'kugou', ok: true, ms: 441 },
      ],
    },
    settings: { translation: true, karaoke: true, covers: true, motion: state.settings.motion },
    cache: { entries: 1 },
    sidecar: { state: 'demo' },
  };
  render();
  feedback('示例数据，仅在此页面模拟。');
}

function applySnapshot(snapshot) {
  if (!preview && snapshot.lyric.revision < state.lyric.revision) return;
  if (preview || !logs.length) log('已连接天枢');
  if (preview || snapshot.sidecar.state !== state.sidecar.state) log(sidecars[snapshot.sidecar.state] || '检测媒体连接');
  if (preview) {
    el.report?.remove();
    el.eventFeedback.textContent = '';
  }
  state = snapshot;
  preview = false;
  diagnosis = null;
  el.feedback.textContent = '';
  render();
}

function handlePush(message) {
  if (!message || !visible || preview) return;
  const { media, lyric, sidecar, settings } = state;
  if (message.type === 'tick') {
    const next = message.media;
    state.media = next;
    if (message.sidecar) {
      state.sidecar = message.sidecar;
      if (sidecar.state === 'disconnected') el.feedback.textContent = '';
      if (sidecar.state !== state.sidecar.state) log(sidecars[state.sidecar.state] || '检测媒体连接');
    }
    if (message.settings) state.settings = message.settings;
    const changed = next?.title !== media?.title || next?.artist !== media?.artist || next?.app !== media?.app;
    if (changed) {
      state.lyric = { status: 'idle', revision: lyric.revision };
      diagnosis = null;
      el.feedback.textContent = '';
      log(next ? '检测到新曲目' : '播放已结束');
    } else if (next?.playing !== media?.playing) {
      log(next.playing ? '继续播放' : '播放暂停');
    } else if (next?.clockSource === media?.clockSource && next?.windowSession === media?.windowSession && next?.stale === media?.stale &&
        sidecar.state === state.sidecar.state && settings.offsetMs === state.settings.offsetMs &&
        next?.album === media?.album && next?.sourceLabel === media?.sourceLabel) {
      paint();
      return;
    }
  } else if (message.type === 'lyric') {
    const next = message.lyric;
    if (!next || next.revision < lyric.revision) return;
    state.lyric = next;
    if (next.status !== lyric.status || next.revision !== lyric.revision) {
      diagnosis = null;
      if (!busy) el.feedback.textContent = '';
      if (next.status === 'ready') {
        log(`${labels[next.provider] || '词源'} · ${next.lines.length} 行${next.cached ? ' · 读取缓存' : ''}`);
      } else if (next.status === 'error' || next.status === 'notfound') {
        feedback(`取词失败，${reason(next.error)}。请检查词源或刷新重试。`, true);
      }
    }
  } else if (message.type === 'cache') {
    state.cache = message.cache;
    renderCache();
    return;
  } else if (message.type === 'settings') {
    state.settings = { ...settings, ...message.settings };
  } else return;
  render();
}

async function run(button, task) {
  if (busy) return;
  busy = true;
  button.setAttribute('aria-busy', 'true');
  const group = [el.demoBtn, el.refreshBtn, el.diagnoseBtn, el.cacheBtn];
  group.forEach(item => item.setAttribute('aria-disabled', 'true'));
  try {
    await task();
  } catch {
    feedback('请求失败，请检查天枢连接后重试。', true, button === el.cacheBtn ? el.eventFeedback : el.feedback);
  } finally {
    busy = false;
    button.removeAttribute('aria-busy');
    group.forEach(item => item.removeAttribute('aria-disabled'));
  }
}

el.demoBtn.onclick = () => run(el.demoBtn, async () => {
  if (standalone || !preview) return showDemo();
  applySnapshot(await view.ask({ action: 'snapshot' }));
});

el.refreshBtn.onclick = () => run(el.refreshBtn, async () => {
  feedback('正在刷新歌词…');
  const media = state.media;
  const result = preview ? state.lyric : await view.ask({ action: 'lyric:refresh' });
  if (result.revision < state.lyric.revision || media.title !== state.media?.title || media.artist !== state.media?.artist) {
    feedback('曲目或歌词已变化，请重新刷新。');
    return;
  }
  state.lyric = result;
  diagnosis = null;
  render();
  if (result.status === 'ready') feedback(preview ? '已刷新示例歌词' : '已刷新歌词');
  else feedback(`未能刷新歌词，${reason(result.error)}。`, true);
});

el.diagnoseBtn.onclick = () => run(el.diagnoseBtn, async () => {
  feedback('正在测试已启用的词源…');
  const revision = state.lyric.revision;
  const result = preview
    ? { ok: true, provider: 'netease', attempts: state.lyric.attempts, elapsedMs: 441 }
    : await view.ask({ action: 'diagnose' });
  if (revision !== state.lyric.revision) {
    feedback('曲目或歌词已变化，请重新测试。');
    return;
  }
  diagnosis = result;
  renderAttempts();
  if (!result.ok) feedback(`未找到可用词源，${reason(result.error)}。`, true);
  else {
    const passed = result.attempts.filter(item => item.ok).length;
    feedback(`${preview ? '示例 · ' : ''}${passed} / ${result.attempts.length} 个词源可用，耗时 ${result.elapsedMs} ms`);
  }
});

el.cacheBtn.onclick = () => {
  if (busy) return;
  el.clearTitle.textContent = preview ? '清空示例缓存？' : '清空歌词缓存？';
  el.clearHint.textContent = preview ? '仅影响当前模拟，不会清空真实缓存。' : '保留单曲校准和设置。再次播放时需要联网取词。';
  el.confirmClear.returnValue = '';
  el.confirmClear.showModal();
};

el.confirmClear.onclose = () => {
  if (el.confirmClear.returnValue !== 'clear') return;
  run(el.cacheBtn, async () => {
    const reply = preview ? { ok: true, cache: { entries: 0 } } : await view.ask({ action: 'cache:clear' });
    if (!reply?.ok || reply.cache?.entries !== 0) {
      feedback('缓存未清空，请重试。', true, el.eventFeedback);
      return;
    }
    state.cache = reply.cache;
    renderCache();
    feedback(preview ? '示例缓存已清空' : '歌词缓存已清空', false, el.eventFeedback);
  });
};

el.copyBtn.onclick = async () => {
  const { media, lyric, cache, sidecar } = state;
  // Network errors can contain query URLs. Export only diagnostics, never tracks or raw errors.
  const attempts = (diagnosis || lyric).attempts?.map(({ provider, ok, ms, error }) => ({
    provider, ok, ms, reason: ok ? undefined : reason(error),
  }));
  const report = JSON.stringify({
    at: new Date().toISOString(), preview, sidecar: sidecar.state, cache,
    media: media && { source: media.source, playing: media.playing, clockSource: media.clockSource, posMs: media.clockSource === 'waiting' ? null : nowMs(), endMs: media.endMs },
    lyric: { status: lyric.status, provider: lyric.provider, lines: lyric.lines?.length, index, offsetMs: offset(), timings: lyric.timings, cached: lyric.cached },
    tested: Boolean(diagnosis), attempts, logs: logs.slice(-40),
  }, null, 2);
  try {
    await navigator.clipboard.writeText(report);
    el.report?.remove();
    feedback('诊断已复制，不含曲名和歌词。', false, el.eventFeedback);
  } catch {
    el.report ??= document.createElement('textarea');
    el.report.id = 'report';
    el.report.readOnly = true;
    el.report.setAttribute('aria-label', '诊断报告，按 Ctrl+C 复制');
    el.report.value = report;
    el.eventFeedback.after(el.report);
    el.report.focus();
    el.report.select();
    feedback('剪贴板不可用，请按 Ctrl+C 复制选中的诊断。', true, el.eventFeedback);
  }
};

async function resume() {
  if (!visible || document.hidden) return clearTimeout(timer);
  if (preview) return render();
  try {
    const { value: snapshot } = await view.call({ action: 'snapshot' }, { timeoutMs: 6000 });
    if (!preview && visible) applySnapshot(snapshot);
  } catch {
    if (!preview && visible) {
      state.sidecar = { state: 'disconnected' };
      log('插件未响应');
      render();
      feedback('未能读取播放状态，请重新打开歌词测试。', true);
    }
  }
}

reduced.addEventListener('change', render);
document.addEventListener('visibilitychange', resume);
if (standalone) {
  showDemo();
} else {
  el.demoBtn.disabled = true;
  const waiting = setTimeout(() => { el.sub.textContent = '仍在等待客户端连接，请确认星幕歌词已启用。'; }, 6000);
  await view.ready();
  clearTimeout(waiting);
  el.sub.textContent = '正在读取播放状态…';
  el.demoBtn.disabled = false;
  view.onPush(handlePush);
  view.onVisibilityChange(event => {
    visible = event.visible;
    hostReduced = event.reducedMotion;
    void resume();
  });
  await resume();
}
