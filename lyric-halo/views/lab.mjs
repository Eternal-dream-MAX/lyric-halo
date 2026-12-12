import { createTpiViewClient } from '../tpi-view.mjs';
import { lineIndexAt } from '../lib/lrc.mjs';

const HOST_MODE = window.parent !== window;
const DEMO = new URLSearchParams(location.search).has('demo') || !HOST_MODE;
let view = null;

const LABELS = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
const el = {
  livePill: document.getElementById('livePill'),
  sidecarPill: document.getElementById('sidecarPill'),
  cover: document.getElementById('cover'),
  title: document.getElementById('title'),
  sub: document.getElementById('sub'),
  sourceBadge: document.getElementById('sourceBadge'),
  line: document.getElementById('line'),
  tr: document.getElementById('tr'),
  next: document.getElementById('next'),
  bar: document.getElementById('bar'),
  pos: document.getElementById('pos'),
  idx: document.getElementById('idx'),
  clockMode: document.getElementById('clockMode'),
  sidecar: document.getElementById('sidecar'),
  playing: document.getElementById('playing'),
  clock: document.getElementById('clock'),
  cache: document.getElementById('cache'),
  matchMode: document.getElementById('matchMode'),
  chip: document.getElementById('chip'),
  provider: document.getElementById('provider'),
  lines: document.getElementById('lines'),
  timing: document.getElementById('timing'),
  cached: document.getElementById('cached'),
  coverState: document.getElementById('coverState'),
  attempts: document.getElementById('attempts'),
  log: document.getElementById('log'),
  refreshBtn: document.getElementById('refreshBtn'),
  diagnoseBtn: document.getElementById('diagnoseBtn'),
  demoBtn: document.getElementById('demoBtn'),
  cacheBtn: document.getElementById('cacheBtn'),
  copyBtn: document.getElementById('copyBtn'),
};

const state = {
  media: null,
  lyric: { status: 'idle', lines: [] },
  settings: { matchMode: 'fast', translation: true, karaoke: true },
  sidecar: { state: 'idle' },
  cache: { entries: 0 },
  providers: [],
  loopId: 0,
  lastLogPos: 0,
  lastTrackKey: '',
  lastLyricKey: '',
  index: -2,
  words: [],
  wordIndex: -2,
  logs: [],
};

function log(kind, message) {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`;
  state.logs.push({ kind, time, message });
  if (state.logs.length > 120) state.logs.shift();
  const row = document.createElement('div');
  row.className = `log-row ${kind}`.trim();
  const t = document.createElement('time');
  t.textContent = time;
  const msg = document.createElement('span');
  msg.className = 'msg';
  msg.textContent = message;
  row.append(t, msg);
  el.log.appendChild(row);
  while (el.log.childElementCount > 120) el.log.firstElementChild.remove();
  el.log.scrollTop = el.log.scrollHeight;
}

function fmt(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function nowMs() {
  if (!state.media) return 0;
  return state.media.playing
    ? (state.media.posMs || 0) + Math.max(0, Date.now() - (state.media.at || Date.now()))
    : (state.media.posMs || 0);
}

function duration() {
  if (state.media?.endMs > 0) return state.media.endMs;
  const lines = state.lyric?.lines || [];
  return lines.length ? lines[lines.length - 1].end + 800 : 0;
}

function applySnapshot(snapshot) {
  if (snapshot.settings) state.settings = { ...state.settings, ...snapshot.settings };
  if (snapshot.media !== undefined) state.media = snapshot.media;
  if (snapshot.lyric) state.lyric = snapshot.lyric;
  if (snapshot.sidecar) state.sidecar = snapshot.sidecar;
  if (snapshot.cache) state.cache = snapshot.cache;
  if (snapshot.providers) state.providers = snapshot.providers;
  renderAll();
}

function handlePush(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'tick') {
    state.media = message.media;
    if (message.settings) state.settings = { ...state.settings, ...message.settings };
    if (message.sidecar) state.sidecar = message.sidecar;
    renderMedia();
    renderStatus();
    const key = `${state.media?.title}|${state.media?.artist}`;
    if (key !== state.lastTrackKey) {
      state.lastTrackKey = key;
      if (state.media) log('track', `TRACK ${state.media.title} — ${state.media.artist || '未知歌手'} [${state.media.sourceLabel || '系统媒体'}]`);
    }
    return;
  }
  if (message.type === 'lyric') {
    state.lyric = message.lyric || { status: 'idle', lines: [] };
    state.index = -2;
    renderAll();
    const lyric = state.lyric;
    if (lyric.status === 'ready') {
      const key = `${lyric.provider}|${lyric.song?.title}|${lyric.lines?.length}`;
      if (key !== state.lastLyricKey) {
        state.lastLyricKey = key;
        log('lyric', `LYRIC ${LABELS[lyric.provider] || lyric.provider} · ${lyric.lines.length} 行 · ${lyric.timings?.totalMs || '?'}ms${lyric.cached ? ' · cache' : ''}`);
      }
    } else if (lyric.status === 'notfound') {
      log('fail', `LYRIC 失败：${lyric.error || '无匹配'}`);
    }
    return;
  }
  if (message.type === 'settings') {
    state.settings = { ...state.settings, ...message.settings };
    renderStatus();
  }
}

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

function initDemo() {
  state.media = {
    title: '夜色降落',
    artist: '星幕计划',
    album: '演示曲目',
    playing: true,
    posMs: 26800,
    endMs: 52000,
    source: 'netease',
    sourceLabel: '网易云音乐',
    at: Date.now(),
    clockFallback: false,
  };
  state.lyric = {
    status: 'ready',
    provider: 'netease',
    lines: DEMO_LINES,
    timings: { totalMs: 214 },
    attempts: [
      { provider: 'netease', ok: true, ms: 214 },
      { provider: 'qq', ok: true, ms: 386 },
      { provider: 'kugou', ok: true, ms: 441 },
    ],
    cached: false,
    cover: null,
  };
  state.sidecar = { state: 'running' };
  state.cache = { entries: 1 };
  state.providers = [
    { id: 'netease', label: '网易云音乐' },
    { id: 'qq', label: 'QQ 音乐' },
    { id: 'kugou', label: '酷狗音乐' },
  ];
  state.index = -2;
  renderAll();
}

function demoReply(action) {
  if (action === 'snapshot') {
    return {
      media: state.media,
      lyric: state.lyric,
      settings: state.settings,
      sidecar: state.sidecar,
      cache: state.cache,
      providers: state.providers,
    };
  }
  if (action === 'lyric:refresh' || action === 'lyric:search') return state.lyric;
  if (action === 'diagnose') {
    return {
      ok: true,
      provider: 'netease',
      lines: DEMO_LINES.length,
      elapsedMs: 214,
      attempts: state.lyric.attempts,
    };
  }
  if (action === 'cache:clear') {
    state.cache = { entries: 0 };
    return { ok: true, cache: state.cache };
  }
  if (action === 'media:demo') {
    initDemo();
    return { ok: true };
  }
  return { ok: true };
}

function renderAll() {
  renderMedia();
  renderLyric(true);
  renderStatus();
  renderAttempts(state.lyric?.attempts);
}

function renderMedia() {
  const media = state.media;
  el.title.textContent = media?.title || '等待播放';
  el.sub.textContent = media
    ? [media.artist, media.album, media.sourceLabel].filter(Boolean).join(' · ')
    : '在 QQ 音乐、酷狗或网易云播放歌曲';
  el.sourceBadge.textContent = media?.sourceLabel || '--';
  el.playing.textContent = media ? (media.playing ? '播放中' : '暂停') : '--';
  el.clockMode.textContent = media?.clockFallback ? '本地兜底时钟' : media ? 'SMTC 时间轴' : '';
  el.livePill.classList.toggle('live', Boolean(media?.playing));
  el.livePill.classList.toggle('warn', Boolean(media && !media.playing));
  el.livePill.replaceChildren();
  const dot = document.createElement('i');
  const text = document.createElement('span');
  text.textContent = media ? (media.playing ? 'LIVE' : 'PAUSED') : 'WAIT';
  el.livePill.append(dot, text);

  const sidecar = state.sidecar?.state;
  el.sidecar.textContent = sidecar === 'running' ? '已连接' : sidecar === 'unsupported' ? '平台不支持' : sidecar === 'error' ? '启动失败' : sidecar === 'unavailable' ? '宿主未开放' : '检测中';
  el.sidecarPill.textContent = sidecar === 'running' ? 'SMTC 已连接' : 'SMTC ' + (state.sidecar?.state || '检测中');

  if (state.settings.covers && state.lyric?.cover) {
    el.cover.style.backgroundImage = `url("${state.lyric.cover}")`;
    el.cover.classList.add('has-cover');
    el.coverState.textContent = `${Math.round(state.lyric.cover.length / 1024)} KB`;
  } else {
    el.cover.style.backgroundImage = '';
    el.cover.classList.remove('has-cover');
    el.coverState.textContent = state.lyric?.source?.coverUrl ? '已取地址' : '无';
  }

  el.cache.textContent = `${state.cache?.entries ?? 0} 首`;
  el.matchMode.textContent = state.settings.matchMode || 'fast';
}

function renderStatus() {
  const lyric = state.lyric || {};
  el.provider.textContent = lyric.provider ? (LABELS[lyric.provider] || lyric.provider) : '--';
  const words = (lyric.lines || []).reduce((n, line) => n + (line.words?.length || 0), 0);
  el.lines.textContent = lyric.lines?.length ? `${lyric.lines.length} 行 / ${words} 字` : '--';
  el.timing.textContent = lyric.timings ? `${lyric.timings.totalMs} ms` : '--';
  el.cached.textContent = lyric.status === 'ready' ? (lyric.cached ? '是' : '否') : '--';
  el.clock.textContent = state.media?.clockFallback ? 'SMTC 无时间轴 · 本地走时' : 'SMTC';
  const idx = state.index >= 0 ? state.index + 1 : 0;
  const total = lyric.lines?.length || 0;
  el.idx.textContent = total ? `第 ${idx} / ${total} 行` : '--';
  const line = state.index >= 0 ? lyric.lines[state.index] : null;
  el.chip.textContent = line?.text ? `♪ ${line.text}` : `♪ ${state.media?.title || '--'}`;
}

function renderLyric(force = false) {
  const time = nowMs();
  const lines = state.lyric?.lines || [];
  const index = lineIndexAt(lines, time);
  if (!force && index === state.index) return;
  state.index = index;
  state.wordIndex = -2;
  const line = index >= 0 ? lines[index] : null;
  const next = index >= 0 ? lines[index + 1] : lines[0];
  const text = line?.text || (state.lyric.status === 'ready' ? '♪ 前奏' : '歌词会出现在这里');
  el.line.textContent = '';
  state.words = [];
  if (line?.words?.length && state.settings.karaoke) {
    for (const word of line.words) {
      const span = document.createElement('span');
      span.className = 'w';
      span.textContent = word.text;
      el.line.appendChild(span);
      state.words.push(span);
    }
  } else {
    el.line.textContent = text;
  }
  el.tr.textContent = state.settings.translation ? line?.tr || '' : '';
  el.next.textContent = next?.text ? `下一句 · ${next.text}` : '';
}

function paint() {
  if (!state.media) {
    el.bar.style.transform = 'scaleX(0)';
    el.pos.textContent = '0:00 / 0:00';
    return;
  }
  const time = nowMs();
  const total = duration();
  el.bar.style.transform = `scaleX(${total > 0 ? Math.min(1, time / total).toFixed(4) : 0})`;
  el.pos.textContent = `${fmt(time)} / ${fmt(total)}`;
  renderLyric();
  const line = state.index >= 0 ? state.lyric.lines[state.index] : null;
  if (line?.words?.length && state.words.length) {
    let wordIndex = -1;
    for (let i = 0; i < line.words.length; i++) if (line.words[i].t <= time) wordIndex = i;
    if (wordIndex !== state.wordIndex) {
      state.wordIndex = wordIndex;
      state.words.forEach((node, i) => node.classList.toggle('done', i <= wordIndex));
    }
  }
  if (state.media.playing && Date.now() - state.lastLogPos > 2000) {
    state.lastLogPos = Date.now();
    log('', `POS ${fmt(time)} · fallback=${Boolean(state.media.clockFallback)} · idx=${state.index}`);
  }
}

function renderAttempts(attempts) {
  el.attempts.replaceChildren();
  for (const attempt of attempts || []) {
    const row = document.createElement('div');
    row.className = `attempt ${attempt.ok ? 'ok' : 'fail'}`;
    const dot = document.createElement('span');
    dot.className = 'dot';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = LABELS[attempt.provider] || attempt.provider;
    const ms = document.createElement('span');
    ms.className = 'ms';
    ms.textContent = attempt.ok ? `${attempt.ms} ms` : `失败 ${attempt.ms} ms`;
    row.append(dot, name, ms);
    el.attempts.appendChild(row);
  }
  if (!attempts?.length) {
    const empty = document.createElement('div');
    empty.className = 'attempt';
    empty.textContent = '暂无尝试记录';
    el.attempts.appendChild(empty);
  }
}

async function send(action, payload = {}) {
  if (!view) return demoReply(action, payload);
  try {
    return await view.ask({ action, ...payload });
  } catch (error) {
    log('fail', `${action} 失败：${error.message}`);
    return null;
  }
}

el.refreshBtn.addEventListener('click', async () => {
  log('', '手动刷新歌词');
  const lyric = await send('lyric:refresh');
  if (lyric) {
    state.lyric = lyric;
    state.index = -2;
    renderAll();
  }
});

el.diagnoseBtn.addEventListener('click', async () => {
  log('', '测试三源延迟…');
  const result = await send('diagnose');
  if (!result?.ok) {
    log('fail', `三源测试失败：${result?.error || '未知'}`);
    return;
  }
  renderAttempts(result.attempts);
  log('lyric', `DIAG ${LABELS[result.provider] || result.provider} · ${result.lines} 行 · ${result.elapsedMs}ms`);
});

el.demoBtn.addEventListener('click', async () => {
  log('', '模拟播放：晴天 — 周杰伦');
  await send('media:demo', { title: '晴天', artist: '周杰伦', playing: true, posMs: 30000, endMs: 269000 });
});

el.cacheBtn.addEventListener('click', async () => {
  await send('cache:clear');
  state.cache = { entries: 0 };
  renderMedia();
  log('', '本地歌词缓存已清空');
});

el.copyBtn.addEventListener('click', async () => {
  const report = {
    at: new Date().toISOString(),
    media: state.media,
    lyric: { status: state.lyric.status, provider: state.lyric.provider, lines: state.lyric.lines?.length, timings: state.lyric.timings, cached: state.lyric.cached, attempts: state.lyric.attempts },
    sidecar: state.sidecar,
    cache: state.cache,
    logs: state.logs.slice(-40),
  };
  const text = JSON.stringify(report, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    log('', '诊断 JSON 已复制');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    log('', '诊断 JSON 已复制（兼容模式）');
  }
});

if (HOST_MODE) {
  view = createTpiViewClient();
  await view.ready();
  view.onPush(handlePush);
  view.onVisibilityChange(({ visible }) => {
    if (visible) {
      void send('snapshot').then(snapshot => snapshot && applySnapshot(snapshot));
      startLoop();
    } else {
      stopLoop();
    }
  });
}

function startLoop() {
  if (state.loopId) return;
  state.loopId = requestAnimationFrame(loop);
}
function stopLoop() {
  if (state.loopId) cancelAnimationFrame(state.loopId);
  state.loopId = 0;
}
function loop() {
  if (DEMO && state.media?.playing && nowMs() > duration() + 600) {
    state.media.posMs = 0;
    state.media.at = Date.now();
    state.index = -2;
  }
  paint();
  state.loopId = requestAnimationFrame(loop);
}

if (DEMO) {
  initDemo();
  log('', '本地演示模式：示例歌曲 + 模拟推进');
} else {
  const snapshot = await send('snapshot');
  if (snapshot) applySnapshot(snapshot);
  else renderAll();
  log('', '实时测试页已连接');
}
startLoop();
