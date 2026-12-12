import { lineIndexAt, lineProgress } from '../lib/lrc.mjs';
import { estimate as estimateClock, sync as syncClock } from '../lib/sync.mjs';
import { dockPosition, springStep } from '../lib/spring.mjs';

const HOST_MODE = window.parent !== window;
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo') || !HOST_MODE;

const DEFAULT_SETTINGS = {
  fontSize: 24,
  translation: true,
  karaoke: true,
  covers: true,
  offsetMs: 0,
  providers: ['netease', 'qq', 'kugou'],
  allowAnyMedia: false,
  ambientOpacity: 0.34,
  matchMode: 'fast',
  motion: 'full',
  dock: 'auto',
  style: 'capsule',
};

const PROVIDER_LABELS = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
const PROVIDER_COLORS = { netease: '#e6404a', qq: '#31c27c', kugou: '#2ba4f7', lrclib: '#6b7280' };

const DEMO_LINES = [
  { t: 0, text: '夜色落在肩上', tr: 'Night settles on your shoulders', end: 4200 },
  { t: 4200, text: '风把城市调成柔光', tr: 'The wind softens every light', end: 8600 },
  { t: 8600, text: '我们沿着回声走', tr: 'We follow the echo down', end: 12800 },
  { t: 12800, text: '把没说完的话轻轻唱', tr: 'Singing what we left unsaid', end: 17400 },
  { t: 17400, text: '星幕慢慢降下来', tr: 'The star curtain falls slowly', end: 21600 },
  { t: 21600, text: '盖住奔忙的白天', tr: 'Covering the hurried day', end: 26000 },
  { t: 26000, text: '这一刻不必回答', tr: 'No answer needed now', end: 30200 },
  { t: 30200, text: '只要听见彼此的呼吸', tr: 'Just hear each other breathe', end: 34600 },
  { t: 34600, text: '就让旋律替我们记得', tr: 'Let the melody remember', end: 39000 },
  { t: 39000, text: '那些闪亮的瞬间', tr: 'Those shining moments', end: 43400 },
  { t: 43400, text: '等明天再出发', tr: 'We leave again tomorrow', end: 47600 },
  { t: 47600, text: '今晚先交给星幕', tr: 'Tonight belongs to the stars', end: 52000 },
];

for (const line of DEMO_LINES) {
  const chars = [...line.text];
  const step = (line.end - line.t) / Math.max(1, chars.length);
  line.words = chars.map((char, index) => ({ t: line.t + index * step, d: step, text: char }));
}

const state = {
  mode: 'ambient',
  settings: { ...DEFAULT_SETTINGS },
  media: null,
  lyric: { status: 'idle', lines: [] },
  sidecar: { state: 'idle', message: '' },
  cache: { entries: 0 },
  providers: [
    { id: 'netease', label: PROVIDER_LABELS.netease, enabled: true, color: PROVIDER_COLORS.netease },
    { id: 'qq', label: PROVIDER_LABELS.qq, enabled: true, color: PROVIDER_COLORS.qq },
    { id: 'kugou', label: PROVIDER_LABELS.kugou, enabled: true, color: PROVIDER_COLORS.kugou },
  ],
};

const el = {
  body: document.body,
  ambientView: document.getElementById('ambientView'),
  ambientStage: document.getElementById('ambientStage'),
  ambientCard: document.getElementById('ambientCard'),
  ambientCover: document.getElementById('ambientCover'),
  ambientTitle: document.getElementById('ambientTitle'),
  ambientSub: document.getElementById('ambientSub'),
  ambientCur: document.getElementById('ambientCur'),
  ambientTr: document.getElementById('ambientTr'),
  ambientNext: document.getElementById('ambientNext'),
  ambientBar: document.getElementById('ambientBar'),
  ambientTime: document.getElementById('ambientTime'),
  ambientIdle: document.getElementById('ambientIdle'),
  tuneView: document.getElementById('tuneView'),
  player: document.getElementById('player'),
  tuneCover: document.getElementById('tuneCover'),
  tuneTitle: document.getElementById('tuneTitle'),
  tuneSub: document.getElementById('tuneSub'),
  tuneCur: document.getElementById('tuneCur'),
  tuneTr: document.getElementById('tuneTr'),
  tuneNext: document.getElementById('tuneNext'),
  tuneBar: document.getElementById('tuneBar'),
  refreshBtn: document.getElementById('refreshBtn'),
  tabInk: document.getElementById('tabInk'),
  providerChips: document.getElementById('providerChips'),
  searchTitle: document.getElementById('searchTitle'),
  searchArtist: document.getElementById('searchArtist'),
  searchBtn: document.getElementById('searchBtn'),
  searchHint: document.getElementById('searchHint'),
  clearOverride: document.getElementById('clearOverride'),
  sidecarText: document.getElementById('sidecarText'),
  cacheText: document.getElementById('cacheText'),
  diagnoseBtn: document.getElementById('diagnoseBtn'),
  clearCacheBtn: document.getElementById('clearCacheBtn'),
  diag: document.getElementById('diag'),
  calibLines: document.getElementById('calibLines'),
  calibOffset: document.getElementById('calibOffset'),
  calibHint: document.getElementById('calibHint'),
  calibReset: document.getElementById('calibReset'),
};

let view = null;
let hello = null;
let clock = { pos: 0, at: performance.now(), playing: false };
let rafId = 0;
let lastPaint = 0;
let lastIndex = -2;
let lastCalibIndex = -3;
let renderFlags = '';
let playerTab = 'display';
const layout = { x: 0, y: 0, vx: 0, vy: 0, targetX: 0, targetY: 0, ready: false };
let layoutRaf = 0;

/* ---------- clock ---------- */

function resetClock(media, smooth = true) {
  clock = syncClock(clock, {
    posMs: media?.posMs,
    playing: media?.playing,
    transitMs: media?.playing ? Math.max(0, Date.now() - (media?.at || Date.now())) : 0,
  }, performance.now(), { snapThreshold: smooth ? 400 : 0 });
}

function currentTime() {
  if (!state.media) return 0;
  return estimateClock(clock, performance.now());
}

/** Global slider offset plus this track's saved calibration. */
function currentOffset() {
  return (Number(state.settings.offsetMs) || 0) + (Number(state.lyric?.trackOffset) || 0);
}

function duration() {
  if (state.media?.endMs > 0) return state.media.endMs;
  const lines = state.lyric.lines || [];
  return lines.length ? lines[lines.length - 1].end + 800 : 0;
}

/* ---------- host bridge ---------- */

async function send(action, payload = {}) {
  if (!view) return demoReply(action, payload);
  try {
    return await view.ask({ action, ...payload });
  } catch (error) {
    el.searchHint.textContent = String(error?.message || error);
    return null;
  }
}

function demoReply(action, payload) {
  if (action === 'settings:set') {
    Object.assign(state.settings, payload.settings || {});
    applySettings(state.settings);
    return { settings: state.settings };
  }
  if (action === 'lyric:search') {
    const title = String(payload.title || '夜色降落');
    state.media = { title, artist: payload.artist || '星幕计划', playing: true, posMs: 26800, endMs: 52000, source: 'netease', sourceLabel: '演示', at: Date.now() };
    state.lyric = { status: 'ready', provider: 'netease', providerLabel: '网易云音乐', lines: DEMO_LINES, offsetMs: 0, cached: false, cover: demoCover() };
    resetClock(state.media, false);
    renderAll();
    return state.lyric;
  }
  if (action === 'diagnose') {
    return {
      ok: true,
      provider: 'kugou',
      lines: DEMO_LINES.length,
      elapsedMs: 188,
      attempts: [
        { provider: 'netease', ok: true, ms: 226 },
        { provider: 'qq', ok: true, ms: 392 },
        { provider: 'kugou', ok: true, ms: 175 },
      ],
    };
  }
  if (action === 'cache:clear') return { ok: true };
  if (action === 'lyric:calibrate') {
    const lines = state.lyric?.lines || [];
    if (payload.reset) {
      state.lyric.trackOffset = 0;
      return { ...state.lyric, ok: true };
    }
    const line = lines[Number(payload.lineIndex)];
    if (!line) return { ok: false, error: '目标句不存在' };
    const raw = currentTime();
    state.lyric.trackOffset = Math.max(-180000, Math.min(180000,
      Math.round((line.t - raw - (state.settings.offsetMs || 0)) / 10) * 10));
    return { ...state.lyric, ok: true };
  }
  return { ok: true };
}

async function boot() {
  if (HOST_MODE) {
    const { createTpiViewClient } = await import('../tpi-view.mjs');
    view = createTpiViewClient();
    hello = await view.ready();
    state.mode = hello.view === 'tune' ? 'tune' : 'ambient';
    view.onPush(message => handlePush(message));
    view.onVisibilityChange(({ visible }) => {
      if (visible) {
        if (state.media) resetClock(state.media, false);
        void refreshSnapshot();
        if (state.media?.playing) startLoop(); else paint();
      } else {
        stopLoop();
      }
    });
  } else {
    state.mode = params.get('mode') === 'tune' ? 'tune' : 'ambient';
  }

  el.body.dataset.mode = state.mode;
  syncTuneHeight();
  applySettings(state.settings);
  renderProviderChips();

  if (DEMO) {
    buildDemoShell();
    state.media = {
      title: '夜色降落',
      artist: '星幕计划',
      playing: true,
      posMs: 26800,
      endMs: 52000,
      source: 'netease',
      sourceLabel: '演示',
      at: Date.now(),
    };
    state.lyric = { status: 'ready', provider: 'netease', providerLabel: '网易云音乐', lines: DEMO_LINES, offsetMs: 0, cached: false, cover: demoCover() };
    state.sidecar = { state: 'running', message: '演示模式' };
    state.cache = { entries: 1 };
    resetClock(state.media, false);
    renderAll();
  }

  await refreshSnapshot();
  layoutAmbient(true);
  if (el.ambientCard && typeof ResizeObserver === 'function') {
    new ResizeObserver(() => layoutAmbient()).observe(el.ambientCard);
  }
  startLoop();
}

async function refreshSnapshot() {
  const snapshot = await send('snapshot');
  if (snapshot) applySnapshot(snapshot);
}

function applySnapshot(snapshot) {
  if (snapshot.settings) {
    state.settings = { ...DEFAULT_SETTINGS, ...snapshot.settings };
    applySettings(state.settings);
  }
  if (snapshot.media !== undefined) {
    state.media = snapshot.media;
    resetClock(snapshot.media, false);
  }
  if (snapshot.lyric) state.lyric = snapshot.lyric;
  if (snapshot.sidecar) state.sidecar = snapshot.sidecar;
  if (snapshot.cache) state.cache = snapshot.cache;
  if (snapshot.providers) state.providers = snapshot.providers;
  renderAll();
  if (state.media?.playing) startLoop();
}

function handlePush(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'tick') {
    state.media = message.media;
    if (message.settings) state.settings = { ...state.settings, ...message.settings };
    if (message.sidecar) state.sidecar = message.sidecar;
    resetClock(message.media);
    renderHeader();
    renderIdle();
    renderStatus();
    if (state.media?.playing) startLoop(); else { stopLoop(); paint(); }
    return;
  }
  if (message.type === 'lyric') {
    state.lyric = message.lyric || { status: 'idle', lines: [] };
    renderAll();
    if (state.media?.playing) startLoop(); else paint();
    return;
  }
  if (message.type === 'settings') {
    state.settings = { ...state.settings, ...message.settings };
    applySettings(state.settings);
  }
}

/* ---------- render ---------- */

function renderAll() {
  renderHeader();
  renderIdle();
  renderStatus();
  renderCurrent(true);
  renderCalib(true);
  paint();
}

function renderHeader() {
  const media = state.media;
  const title = media?.title || '等待播放';
  const sub = media
    ? [media.artist, media.sourceLabel].filter(Boolean).join(' · ')
    : 'QQ 音乐 · 酷狗音乐 · 网易云音乐';
  el.ambientTitle.textContent = title;
  el.ambientSub.textContent = sub || '系统媒体';
  el.tuneTitle.textContent = title;
  el.tuneSub.textContent = sub || '系统媒体';
  applyCover(el.ambientCover, state.lyric.cover, media?.source);
  applyCover(el.tuneCover, state.lyric.cover, media?.source);
}

function applyCover(node, cover, provider) {
  if (!node) return;
  node.style.setProperty('--cover-color', PROVIDER_COLORS[provider] || '#10a37f');
  const key = `${cover || ''}|${state.settings.covers ? 1 : 0}`;
  if (node.__coverKey === key) return;
  node.__coverKey = key;
  const token = (node.__coverToken || 0) + 1;
  node.__coverToken = token;
  if (!state.settings.covers || !cover) {
    node.classList.remove('has-cover');
    node.style.removeProperty('--cover-image');
    return;
  }
  const probe = new Image();
  probe.onload = () => {
    if (node.__coverToken !== token) return;
    node.style.setProperty('--cover-image', `url("${cover}")`);
    node.classList.add('has-cover');
  };
  probe.onerror = () => {
    if (node.__coverToken !== token) return;
    node.classList.remove('has-cover');
    node.style.removeProperty('--cover-image');
  };
  probe.src = cover;
}

function renderIdle() {
  const lines = state.lyric?.lines || [];
  const ready = state.lyric?.status === 'ready' && lines.length > 0;
  el.ambientView.classList.toggle('is-idle', !ready);
  if (ready) {
    requestAnimationFrame(() => layoutAmbient(!layout.ready));
    return;
  }
  const idleTitle = el.ambientIdle.querySelector('.idle-title');
  const idleCopy = el.ambientIdle.querySelector('.idle-copy');
  if (state.lyric?.status === 'loading') {
    idleTitle.textContent = '正在取词';
    idleCopy.textContent = '三源并发检索，先返回的合格结果优先。';
  } else if (state.lyric?.status === 'notfound') {
    idleTitle.textContent = '没有匹配到歌词';
    idleCopy.textContent = '可点输入框上方「歌词」手动检索。';
  } else {
    idleTitle.textContent = '星幕待机';
    idleCopy.textContent = '在 QQ 音乐、酷狗音乐或网易云音乐播放歌曲，歌词会浮现在会话里。';
  }
}

let playerHeight = 0;

/** The settings card is a fixed frame: it is sized once for this window and only ever shrinks. */
function syncTuneHeight() {
  if (state.mode !== 'tune') return;
  const available = Math.max(300, window.innerHeight - 16);
  const next = playerHeight
    ? Math.min(playerHeight, Math.min(520, available))
    : Math.min(520, available);
  if (next === playerHeight) return;
  playerHeight = next;
  document.documentElement.style.setProperty('--player-h', `${next}px`);
}

function applyStage() {  if (el.ambientStage) el.ambientStage.style.transform = `translate3d(${layout.x.toFixed(2)}px, ${layout.y.toFixed(2)}px, 0)`;
}

function layoutAmbient(instant = false) {
  if (state.mode !== 'ambient' || !el.ambientCard || !el.ambientStage) return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const thread = Math.min(780, width * 0.62);
  const side = Math.max(0, (width - thread) / 2);
  const style = state.settings.style === 'card' ? 'card' : 'capsule';
  const dock = state.settings.dock || 'auto';
  const autoSide = dock === 'auto' && style === 'capsule' && side >= 316;

  // The capsule is a fixed-width frame: only the window size may change it, never the lyric
  // text, so the card cannot slide sideways when lines swap.
  if (style === 'capsule') {
    const room = autoSide || dock === 'right' ? side - 16 : width - 40;
    const target = Math.round(Math.max(240, Math.min(420, room)));
    if (el.ambientCard.__w !== target) {
      el.ambientCard.__w = target;
      el.ambientCard.style.setProperty('--capsule-w', `${target}px`);
    }
  } else if (el.ambientCard.__w) {
    el.ambientCard.__w = 0;
    el.ambientCard.style.removeProperty('--capsule-w');
  }

  const cardW = el.ambientCard.offsetWidth;
  const cardH = el.ambientCard.offsetHeight;
  if (!cardW || !cardH) return;
  const pos = dockPosition({
    width,
    height,
    cardW,
    cardH,
    mode: autoSide ? 'right' : dock,
    reserveTop: 72,
    reserveBottom: 140,
    margin: 20,
  });
  if (!instant && layout.ready
    && Math.abs(layout.targetX - pos.x) < 0.5
    && Math.abs(layout.targetY - pos.y) < 0.5) return;
  layout.targetX = pos.x;
  layout.targetY = pos.y;
  if (!layout.ready || instant || state.settings.motion === 'off') {
    layout.ready = true;
    layout.x = pos.x;
    layout.y = pos.y;
    layout.vx = 0;
    layout.vy = 0;
    applyStage();
    return;
  }
  if (layoutRaf) return;
  let last = performance.now();
  const tick = now => {
    const dt = Math.min(0.05, Math.max(0.004, (now - last) / 1000));
    last = now;
    const sx = springStep(layout.x, layout.vx, layout.targetX, dt, { stiffness: 190, damping: 14 });
    const sy = springStep(layout.y, layout.vy, layout.targetY, dt, { stiffness: 190, damping: 14 });
    layout.x = sx.value;
    layout.vx = sx.velocity;
    layout.y = sy.value;
    layout.vy = sy.velocity;
    applyStage();
    const settled = Math.abs(layout.x - layout.targetX) < 0.3
      && Math.abs(layout.y - layout.targetY) < 0.3
      && Math.abs(layout.vx) < 3
      && Math.abs(layout.vy) < 3;
    if (settled) {
      layout.x = layout.targetX;
      layout.y = layout.targetY;
      layout.vx = 0;
      layout.vy = 0;
      applyStage();
      layoutRaf = 0;
    } else {
      layoutRaf = requestAnimationFrame(tick);
    }
  };
  layoutRaf = requestAnimationFrame(tick);
}

function renderStatus() {
  const sidecar = state.sidecar?.state;
  el.sidecarText.textContent = sidecar === 'running'
    ? '已连接'
    : sidecar === 'unsupported'
      ? '平台不支持'
      : sidecar === 'error'
        ? '启动失败'
        : sidecar === 'unavailable'
          ? '宿主未开放'
          : '检测中';
  el.cacheText.textContent = `${state.cache?.entries ?? 0} 首`;
  if (state.lyric?.status === 'loading') el.searchHint.textContent = '取词中…';
}

function currentLineData() {
  const lines = state.lyric?.lines || [];
  if (!lines.length) return { index: -1, line: null, next: null };
  const index = lineIndexAt(lines, currentTime() + currentOffset());
  return {
    index,
    line: index >= 0 ? lines[index] : null,
    next: index >= 0 ? lines[index + 1] : lines[0],
  };
}

function renderCurrent(force = false) {
  const { index, line, next } = currentLineData();
  if (!force && index === lastIndex) return;
  const changed = index !== lastIndex;
  lastIndex = index;

  const text = line?.text || (state.lyric.status === 'ready' ? '♪ 前奏' : '歌词会出现在这里');
  const fallbackSub = [state.media?.title, state.media?.artist].filter(Boolean).join(' · ');
  let tr = state.settings.translation && line?.tr
    ? line.tr
    : (state.settings.style === 'capsule' ? fallbackSub : '');
  if (!line && state.lyric.status === 'ready' && state.lyric.lines?.[0]?.text) {
    tr = `即将 · ${state.lyric.lines[0].text}`;
  }
  const nextText = next?.text ? `下一句 · ${next.text}` : '';
  for (const node of [el.ambientCur, el.tuneCur]) {
    if (!node) continue;
    node.textContent = text;
    node.dataset.text = text;
    node.style.setProperty('--p', '0%');
  }
  el.ambientTr.textContent = tr;
  el.tuneTr.textContent = tr;
  el.ambientNext.textContent = nextText;
  el.tuneNext.textContent = nextText;

  if (changed && line) {
    for (const node of [el.ambientCur, el.tuneCur]) {
      node.classList.remove('swap');
      void node.offsetWidth;
      node.classList.add('swap');
    }
  }
}

const calibRange = { from: -1, to: -1, index: -2 };

function renderCalib(force = false) {
  if (!el.calibLines) return;
  const lines = state.lyric?.lines || [];
  const ready = state.lyric?.status === 'ready' && lines.length > 0;
  if (el.calibOffset) el.calibOffset.textContent = `${Number(state.lyric?.trackOffset) || 0} ms`;
  if (!ready) {
    calibRange.from = -1;
    el.calibLines.replaceChildren();
    if (el.calibHint) el.calibHint.textContent = '播放歌曲后可以按句校准。';
    return;
  }
  const index = lineIndexAt(lines, currentTime() + currentOffset());
  // Keep the list anchored while the song is running: only rebuild when the window
  // would clip the current line, otherwise just move the highlight so clicks stay stable.
  if (!force && calibRange.from >= 0 && index >= calibRange.from + 1 && index <= calibRange.to - 1) {
    if (calibRange.index !== index) {
      calibRange.index = index;
      for (const node of el.calibLines.children) {
        const active = Number(node.dataset.lineIndex) === index;
        if (active) node.setAttribute('aria-current', 'true');
        else node.removeAttribute('aria-current');
      }
    }
    paintCalibHint(index);
    return;
  }
  const from = Math.max(0, index - 3);
  const to = Math.min(lines.length - 1, index + 3);
  calibRange.from = from;
  calibRange.to = to;
  calibRange.index = index;
  el.calibLines.replaceChildren();
  for (let i = from; i <= to; i += 1) {
    const line = lines[i];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'calib-line';
    button.dataset.lineIndex = String(i);
    if (i === index) button.setAttribute('aria-current', 'true');
    const stamp = document.createElement('span');
    stamp.className = 'calib-t';
    stamp.textContent = formatTime(line.t);
    const text = document.createElement('span');
    text.className = 'calib-text';
    text.textContent = line.text;
    button.append(stamp, text);
    button.addEventListener('click', () => void calibrate(i));
    el.calibLines.appendChild(button);
  }
  paintCalibHint(index);
}

function paintCalibHint(index) {
  if (!el.calibHint) return;
  el.calibHint.textContent = index < 0
    ? '还没到第一句，播到有歌词的位置再点。'
    : state.lyric.clockFallback
      ? '酷狗没有提供播放进度，插件用本地时钟兜底；点你此刻听到的那句就能对齐，本曲会记住。'
      : '点你此刻听到的那一句，本曲会记住这个校准。';
}

async function calibrate(lineIndex) {
  if (el.calibHint) el.calibHint.textContent = '校准中…';
  const lyric = await send('lyric:calibrate', { lineIndex });
  if (lyric?.lines) {
    state.lyric = lyric;
    lastIndex = -2;
    renderAll();
    if (el.calibHint) el.calibHint.textContent = `已对齐，本曲偏移 ${state.lyric.trackOffset || 0} ms`;
  } else if (el.calibHint) {
    el.calibHint.textContent = lyric?.error || '校准失败';
  }
}

function fillPercent(line, time) {
  if (!line) return 0;
  if (!line.words?.length) return lineProgress(line, time) * 100;
  const chars = [...line.text];
  const total = Math.max(1, chars.length);
  let filled = 0;
  for (const word of line.words) {
    const length = [...word.text].length;
    if (time >= word.t + word.d) {
      filled += length;
    } else if (time > word.t) {
      filled += length * Math.min(1, (time - word.t) / Math.max(1, word.d));
      break;
    } else {
      break;
    }
  }
  return Math.min(100, (filled / total) * 100);
}

function paint() {
  const { line, index } = currentLineData();
  const time = currentTime() + currentOffset();

  if (index !== lastIndex) renderCurrent();
  if (playerTab === 'sync' && index !== lastCalibIndex) {
    lastCalibIndex = index;
    renderCalib();
  }

  const percent = state.settings.karaoke && state.settings.motion !== 'off' ? fillPercent(line, time) : 100;
  if (el.ambientCur) el.ambientCur.style.setProperty('--p', `${percent.toFixed(2)}%`);
  if (el.tuneCur) el.tuneCur.style.setProperty('--p', `${percent.toFixed(2)}%`);

  const total = duration();
  const now = currentTime();
  const ratio = total > 0 ? Math.max(0, Math.min(1, now / total)) : 0;
  el.ambientBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  el.tuneBar.style.transform = `scaleX(${ratio.toFixed(4)})`;

  if (performance.now() - lastPaint > 240) {
    lastPaint = performance.now();
    el.ambientTime.textContent = `${formatTime(now)} / ${formatTime(total)}`;
  }
}

function demoCover() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#f6d7c8"/><stop offset=".5" stop-color="#e7c6d8"/>' +
    '<stop offset="1" stop-color="#bcd4ea"/></linearGradient></defs>' +
    '<rect width="300" height="300" fill="url(#g)"/>' +
    '<circle cx="210" cy="92" r="46" fill="#fff" opacity=".42"/>' +
    '<path d="M0 214c52-26 104-26 156 0s92 26 144 0v86H0z" fill="#fff" opacity=".28"/></svg>';
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

function buildDemoShell() {
  document.body.classList.add('demo');
  const bg = document.createElement('div');
  bg.className = 'demo-bg';
  const side = document.createElement('div');
  side.className = 'demo-side';
  const top = document.createElement('div');
  top.className = 'demo-top';
  const composer = document.createElement('div');
  composer.className = 'demo-composer';
  const bubbles = [0, 1, 2].map(index => {
    const node = document.createElement('div');
    node.className = `demo-bubble b${index}`;
    return node;
  });
  bg.append(side, top, composer, ...bubbles);
  document.body.prepend(bg);
}

function diagRow(state, name, right) {
  const row = document.createElement('div');
  row.className = `diag-row ${state}`.trim();
  const dot = document.createElement('span');
  dot.className = 'pdot';
  const label = document.createElement('span');
  label.className = 'name';
  label.textContent = name;
  row.append(dot, label);
  if (right !== undefined) {
    const value = document.createElement('span');
    value.className = 'ms';
    value.textContent = right;
    row.appendChild(value);
  }
  return row;
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function loop() {
  paint();
  if (DEMO && state.media?.playing && currentTime() > duration() + 1200) {
    state.media.posMs = 0;
    resetClock(state.media, false);
    lastIndex = -2;
  }
  if (!state.media?.playing) { rafId = 0; return; }
  rafId = requestAnimationFrame(loop);
}

function startLoop() {
  if (!rafId) rafId = requestAnimationFrame(loop);
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/* ---------- settings ---------- */

function applySettings(settings) {
  state.settings = { ...DEFAULT_SETTINGS, ...settings };
  document.documentElement.style.setProperty('--ambient-alpha', String(state.settings.ambientOpacity));
  document.documentElement.style.setProperty('--lyric-size', `${state.settings.fontSize}px`);
  el.body.dataset.motion = state.settings.motion || 'full';
  if (el.ambientCard) el.ambientCard.dataset.style = state.settings.style || 'capsule';

  for (const input of document.querySelectorAll('[data-setting]')) {
    const key = input.dataset.setting;
    if (!(key in state.settings)) continue;
    const value = state.settings[key];
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = value;
    if (input.type === 'range') paintRange(input);
  }
  for (const output of document.querySelectorAll('[data-output]')) {
    const key = output.dataset.output;
    if (!(key in state.settings)) continue;
    const value = state.settings[key];
    output.textContent = key === 'offsetMs' ? `${value} ms`
      : key === 'ambientOpacity' ? `${Math.round(Number(value) * 100)}%`
        : String(value);
  }
  for (const button of document.querySelectorAll('[data-motion]')) {
    button.setAttribute('aria-pressed', String(button.dataset.motion === state.settings.motion));
  }
  for (const button of document.querySelectorAll('[data-match]')) {
    button.setAttribute('aria-pressed', String(button.dataset.match === state.settings.matchMode));
  }
  for (const button of document.querySelectorAll('[data-dock]')) {
    button.setAttribute('aria-pressed', String(button.dataset.dock === state.settings.dock));
  }
  for (const button of document.querySelectorAll('[data-style]')) {
    button.setAttribute('aria-pressed', String(button.dataset.style === state.settings.style));
  }
  if (state.mode === 'ambient') requestAnimationFrame(() => layoutAmbient(true));

  const flags = `${state.settings.translation ? 1 : 0}${state.settings.karaoke ? 1 : 0}${state.settings.covers ? 1 : 0}${state.settings.style}`;
  if (flags !== renderFlags) {
    renderFlags = flags;
    renderCurrent(true);
    renderHeader();
  }
  renderProviderChips();
}

function paintRange(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const value = Number(input.value);
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  input.style.setProperty('--fill', `${pct}%`);
}

function moveTabInk() {
  if (!el.tabInk) return;
  const active = document.querySelector('.tabs button.active');
  if (!active) return;
  el.tabInk.style.width = `${active.offsetWidth}px`;
  el.tabInk.style.transform = `translateX(${active.offsetLeft}px)`;
}

let saveTimer = 0;
function patchSettings(patch) {
  Object.assign(state.settings, patch);
  applySettings(state.settings);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void send('settings:set', { settings: patch }), 120);
  if (!state.media?.playing) paint();
}

function renderProviderChips() {
  const enabled = new Set(state.settings.providers || []);
  el.providerChips.replaceChildren();
  for (const provider of state.providers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.textContent = provider.label;
    button.style.setProperty('--chip-color', PROVIDER_COLORS[provider.id] || 'var(--accent)');
    button.setAttribute('aria-pressed', String(enabled.has(provider.id)));
    button.addEventListener('click', () => {
      const next = new Set(state.settings.providers || []);
      if (next.has(provider.id)) next.delete(provider.id);
      else next.add(provider.id);
      if (!next.size) return;
      patchSettings({ providers: [...next] });
    });
    el.providerChips.appendChild(button);
  }
}

/* ---------- events ---------- */

document.addEventListener('input', event => {
  const input = event.target.closest('[data-setting]');
  if (!input) return;
  const key = input.dataset.setting;
  const value = input.type === 'checkbox' ? input.checked
    : input.type === 'range' ? Number(input.value)
      : input.value;
  if (input.type === 'range') paintRange(input);
  const output = document.querySelector(`[data-output="${key}"]`);
  if (output) {
    output.textContent = key === 'offsetMs' ? `${value} ms`
      : key === 'ambientOpacity' ? `${Math.round(value * 100)}%`
        : String(value);
  }
  patchSettings({ [key]: value });
});

for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => {
    playerTab = button.dataset.tab;
    el.player.dataset.tab = playerTab;
    for (const item of document.querySelectorAll('[data-tab]')) item.classList.toggle('active', item === button);
    for (const panel of document.querySelectorAll('[data-panel]')) panel.classList.toggle('active', panel.dataset.panel === playerTab);
    const scroller = el.player?.querySelector('.panels');
    if (scroller) scroller.scrollTop = 0;
    if (playerTab === 'sync') renderCalib(true);
    requestAnimationFrame(moveTabInk);
  });
}

for (const button of document.querySelectorAll('[data-motion]')) {
  button.addEventListener('click', () => patchSettings({ motion: button.dataset.motion }));
}
for (const button of document.querySelectorAll('[data-match]')) {
  button.addEventListener('click', () => patchSettings({ matchMode: button.dataset.match }));
}
for (const button of document.querySelectorAll('[data-offset]')) {
  button.addEventListener('click', () => patchSettings({ offsetMs: Number(button.dataset.offset) }));
}
el.calibReset?.addEventListener('click', async () => {
  if (el.calibHint) el.calibHint.textContent = '清除中…';
  const lyric = await send('lyric:calibrate', { reset: true });
  if (lyric?.lines) {
    state.lyric = lyric;
    lastIndex = -2;
    renderAll();
    if (el.calibHint) el.calibHint.textContent = '已清除本曲校准。';
  }
});
for (const button of document.querySelectorAll('[data-dock]')) {
  button.addEventListener('click', () => patchSettings({ dock: button.dataset.dock }));
}
for (const button of document.querySelectorAll('[data-style]')) {
  button.addEventListener('click', () => patchSettings({ style: button.dataset.style }));
}

el.refreshBtn?.addEventListener('click', async () => {
  el.searchHint.textContent = '刷新中…';
  const lyric = await send('lyric:refresh');
  if (lyric) {
    state.lyric = lyric;
    lastIndex = -2;
    renderAll();
    el.searchHint.textContent = lyric.status === 'ready' ? '已刷新' : '刷新失败';
  }
});

el.searchBtn?.addEventListener('click', async () => {
  const title = el.searchTitle.value.trim();
  if (!title) {
    el.searchHint.textContent = '先填歌名。';
    return;
  }
  el.searchHint.textContent = '检索中…';
  const lyric = await send('lyric:search', { title, artist: el.searchArtist.value.trim() });
  if (lyric) {
    state.lyric = lyric;
    lastIndex = -2;
    renderAll();
    el.searchHint.textContent = lyric.status === 'ready'
      ? `已加载 ${lyric.lines?.length || 0} 行`
      : `未加载：${lyric.error || '无匹配'}`;
  }
});

el.clearOverride?.addEventListener('click', async () => {
  await send('override:clear');
  el.searchHint.textContent = '已恢复自动识别。';
});

el.clearCacheBtn?.addEventListener('click', async () => {
  await send('cache:clear');
  state.cache = { entries: 0 };
  renderStatus();
});

el.diagnoseBtn?.addEventListener('click', async () => {
  el.diag.replaceChildren();
  el.diag.appendChild(diagRow('', '正在并发测试三源…'));

  const result = await send('diagnose', {
    title: el.searchTitle.value.trim() || undefined,
    artist: el.searchArtist.value.trim() || undefined,
  });
  el.diag.replaceChildren();
  if (!result?.ok) {
    el.diag.appendChild(diagRow('fail', result?.error || '测试失败'));
    return;
  }
  for (const attempt of result.attempts || []) {
    el.diag.appendChild(diagRow(
      attempt.ok ? 'ok' : 'fail',
      PROVIDER_LABELS[attempt.provider] || attempt.provider,
      attempt.ok ? `${attempt.ms} ms` : '失败',
    ));
  }
  el.diag.appendChild(diagRow(
    'ok',
    `命中${PROVIDER_LABELS[result.provider] || result.provider} · ${result.lines} 行 · ${result.elapsedMs} ms`,
  ));
});

window.addEventListener('resize', () => {
  layoutAmbient();
  syncTuneHeight();
  moveTabInk();
});

boot().catch(error => {
  el.ambientView.classList.add('is-idle');
  el.ambientIdle.querySelector('.idle-title').textContent = '视图初始化失败';
  el.ambientIdle.querySelector('.idle-copy').textContent = String(error?.message || error);
  console.error(error);
});
