import { lineIndexAt } from '../lib/lrc.mjs';
import { fillPercent } from '../lib/highlight.mjs';
import { DEFAULT_SETTINGS } from '../lib/settings.mjs';
import { clockLabels, estimate as estimateClock, sync as syncClock } from '../lib/sync.mjs';
import { dockPosition, springStep } from '../lib/spring.mjs';
import { startup } from '../lib/startup.mjs';

const HOST_MODE = window.parent !== window;
const params = new URLSearchParams(location.search);
const DEMO = !HOST_MODE && params.get('demo') === '1';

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

// Keep both views inert until the host selects one.
const views = document.getElementById('views').content;
const el = {
  body: document.body,
  ...Object.fromEntries(Array.from(views.querySelectorAll('[id]'), node => [node.id, node])),
};

let view = null;
let visible = true;
let clock = { pos: 0, at: performance.now(), playing: false };
let rafId = 0;
let lastPaint = 0;
let lastIndex = -2;
let playerTab = 'display';
const layout = { x: 0, y: 0, vx: 0, vy: 0, targetX: 0, targetY: 0, ready: false };
let layoutRaf = 0;
let playbackCheck;

function setMedia(media, smooth = false) {
  const prev = state.media;
  const same = prev && media && prev.title === media.title && prev.artist === media.artist && prev.app === media.app;
  state.media = media;
  clock = syncClock(clock, {
    posMs: media?.posMs,
    playing: media?.playing,
    transitMs: media?.playing ? Math.max(0, Date.now() - (media.at || Date.now())) : 0,
  }, performance.now(), { snapThreshold: smooth && same ? 400 : 0 });
  clearTimeout(playbackCheck);
  if (media?.playing && !DEMO && visible) playbackCheck = setTimeout(checkPlayback, 1500);
}

// A pause may be the last event from the player. Never extrapolate indefinitely if that event was lost.
async function checkPlayback() {
  const sample = state.media;
  if ((!sample?.playing && !sample?.stale) || !visible) return;
  try {
    const { value } = await view.call({ action: 'playback' }, { timeoutMs: 1200 });
    if (state.media !== sample || !visible) return;
    if (value.revision !== undefined && value.revision !== state.lyric.revision) {
      setMedia(null);
      renderIdle();
      await refreshSnapshot();
      return;
    }
    handlePush({ type: 'tick', media: value.media });
  } catch {
    if (state.media !== sample || !visible) return;
    handlePush({ type: 'tick', media: { ...sample, posMs: currentTime(), playing: false, stale: true } });
    playbackCheck = setTimeout(checkPlayback, 3000);
  }
}

function currentTime() {
  if (!state.media) return 0;
  const pos = estimateClock(clock, performance.now());
  return state.media.endMs > 0 ? Math.min(pos, state.media.endMs) : pos;
}

function currentOffset() {
  return state.settings.offsetMs + (state.lyric.trackOffset || 0);
}

function offsetLabel(value) {
  return value ? `${value > 0 ? '提前' : '延后'} ${Math.abs(value)} ms` : '0 ms';
}

let noticeTimer;
function notify(text) {
  el.notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.notice.textContent = ''; }, 2600);
}

async function send(action, payload = {}) {
  try {
    if (DEMO) return demoReply(action, payload);
    if (action === 'snapshot' && state.mode === 'tune') return (await view.call({ action }, { timeoutMs: 6000 })).value;
    return await view.ask({ action, ...payload });
  } catch (error) {
    if (action !== 'snapshot') notify(error?.message || '未能连接天枢，请重新打开歌词设置。');
    return null;
  }
}

function demoReply(action, payload) {
  switch (action) {
    case 'settings:set': return { settings: state.settings };
    case 'lyric:search':
    case 'override:clear': {
      const manual = action === 'lyric:search';
      setMedia({ ...state.media, title: payload.title || '夜色降落', artist: payload.artist || '星幕计划',
        posMs: currentTime(), at: Date.now() });
      return { ...state.lyric, manual, trackOffset: 0 };
    }
    case 'lyric:refresh':
      return state.lyric;
    case 'lyric:calibrate': {
      const raw = state.lyric.lines[payload.lineIndex]?.t - currentTime() - state.settings.offsetMs;
      return { ...state.lyric, ok: true, trackOffset: payload.reset ? 0 : Math.ceil(raw) };
    }
    case 'diagnose':
      return { ok: true, provider: state.settings.providers[0], lines: DEMO_LINES.length, elapsedMs: 226,
        attempts: state.settings.providers.map((provider, i) => ({ provider, ok: true, ms: [226, 392, 175][i] })) };
    case 'cache:clear': return { ok: true, cache: { entries: 0 } };
  }
}

async function boot() {
  if (!HOST_MODE && !DEMO) return;
  // Edge may expose a CSSStyleSheet even when the request failed.
  if (!getComputedStyle(document.documentElement).getPropertyValue('--island')) throw new Error('歌词样式加载失败');
  if (!DEMO) {
    const { createTpiViewClient } = await import('../tpi-view.mjs');
    view = createTpiViewClient();
    const hello = await view.ready();
    state.mode = hello.view === 'tune' ? 'tune' : 'ambient';
    if (state.mode === 'ambient' && hello.context?.lyricHandleOrigin) {
      connectLyricHandle(hello.context.lyricHandleOrigin);
    }
    if (state.mode === 'ambient' && hello.context?.followsHostColorScheme === true) {
      document.documentElement.classList.add('adaptive-canvas');
    }
    view.onPush(handlePush);
    view.onVisibilityChange(event => {
      visible = event.visible;
      if (visible) void refreshSnapshot();
      else { stopLoop(); void flushSettings(); }
    });
  } else {
    state.mode = params.get('mode') === 'tune' ? 'tune' : 'ambient';
    buildDemoShell();
    setMedia({ title: '夜色降落', artist: '星幕计划', playing: true, posMs: 26800,
      endMs: 52000, source: 'netease', sourceLabel: '演示', at: Date.now() });
    state.lyric = { status: 'ready', provider: 'netease', providerLabel: '网易云音乐', lines: DEMO_LINES,
      trackOffset: 0, cached: false, cover: demoCover() };
    state.sidecar = { state: 'running', message: '演示模式' };
    state.cache = { entries: 1 };
  }
  el.body.dataset.mode = state.mode;
  el.ambientView.hidden = true;
  document.querySelector('.app').append(state.mode === 'tune' ? el.tuneView : el.ambientView);
  if (state.mode === 'ambient') {
    new ResizeObserver(() => layoutAmbient()).observe(el.ambientCard);
  }
  if (DEMO) applySettings(state.settings);
  else if (!(await refreshSnapshot())) return false;
  return state.mode === 'ambient';
}

async function refreshSnapshot() {
  const snapshot = await send('snapshot');
  if (!snapshot) {
    if (state.mode === 'tune' && !state.media) {
      state.sidecar = { state: 'disconnected' };
      renderAll();
    }
    return false;
  }
  if (snapshot.lyric?.revision < state.lyric.revision) return true;
  setMedia(snapshot.media);
  if (snapshot.lyric) state.lyric = snapshot.lyric;
  if (snapshot.sidecar) state.sidecar = snapshot.sidecar;
  if (snapshot.cache) state.cache = snapshot.cache;
  if (snapshot.providers) state.providers = snapshot.providers;
  applySettings(snapshot.settings, snapshot.settingsPersisted);
  return true;
}

function handlePush(message) {
  if (!message || !visible) return;
  if (message.type === 'tick') {
    const prev = state.media;
    const media = message.media;
    if (media?.at && prev?.at && media.at < prev.at) return;
    const connectionChanged = message.sidecar?.state && state.sidecar.state !== message.sidecar.state;
    const changed = connectionChanged || prev?.title !== media?.title || prev?.artist !== media?.artist ||
      prev?.sourceLabel !== media?.sourceLabel || prev?.playing !== media?.playing ||
      prev?.clockSource !== media?.clockSource;
    setMedia(media, true);
    if (connectionChanged) state.sidecar = message.sidecar;
    if (changed) {
      renderStatus();
      renderHeader();
      renderIdle();
      paint(true);
      if (!el.ambientView.hidden) measureLine();
    }
    if (state.media?.playing) startLoop();
    else { stopLoop(); paint(); }
  } else if (message.type === 'lyric') {
    acceptLyric(message.lyric);
  } else if (message.type === 'cache') {
    state.cache = message.cache;
    el.cacheText.textContent = `${state.cache.entries} 首`;
  } else if (message.type === 'settings') {
    applySettings(message.settings, message.persisted);
  }
}

function acceptLyric(lyric) {
  if (!lyric || lyric.revision < state.lyric.revision) return;
  state.lyric = lyric;
  renderAll();
}

function renderAll() {
  renderHeader();
  renderIdle();
  renderStatus();
  paint(true);
  if (state.media?.playing) startLoop();
  else stopLoop();
}

function renderHeader() {
  const media = state.media;
  const title = media?.title || startup(state.sidecar.state).title;
  const sub = media
    ? [media.artist, media.sourceLabel, state.lyric.manual ? '手动配词' : '', media.playing ? '' : '已暂停'].filter(Boolean).join(' · ')
    : 'QQ 音乐 · 酷狗音乐 · 网易云音乐';
  el.body.classList.toggle('paused', !media?.playing);
  const tune = state.mode === 'tune';
  const heading = tune ? el.tuneTitle : el.ambientTitle;
  heading.textContent = heading.title = title;
  (tune ? el.tuneSub : el.ambientSub).textContent = sub;
  const cover = tune ? el.tuneCover : el.ambientCover;
  cover.hidden = !state.settings.covers;
  applyCover(cover, state.lyric.cover, media?.source);
  el.ambientCard.querySelector('.now-label').textContent = media?.playing ? '播放中' : '已暂停';
}

function applyCover(node, cover, provider) {
  if (!node) return;
  node.style.setProperty('--cover-color', PROVIDER_COLORS[provider] || '#10a37f');
  if (!state.settings.covers || (!DEMO && !/^data:image\/(jpeg|png|webp|gif|avif);base64,/i.test(cover))) cover = null;
  if (node.__coverKey === cover) return;
  node.__coverKey = cover;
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
  if (state.mode !== 'ambient') return;
  const ready = state.media?.clockSource !== 'waiting' && state.lyric.status === 'ready' && state.lyric.lines?.length;
  const hidden = !state.media || !ready || !state.settings.enabled || (state.settings.hideWhenPaused && !state.media.playing);
  if (el.ambientView.hidden === hidden) return;
  el.ambientView.hidden = hidden;
  if (hidden) { stopLoop(); reportCapsule(); }
  else layoutAmbient(true);
}

// The background iframe stays pointer-transparent. Only a supporting host owns the drag target.
let reportCapsule = () => {};
function connectLyricHandle(origin) {
  let last;
  reportCapsule = () => {
    const shown = !el.ambientView.hidden && state.settings.style === 'capsule';
    const rect = shown ? el.ambientCard.getBoundingClientRect() : null;
    const bounds = rect && { x: rect.x, y: rect.y, width: Math.round(rect.width), height: Math.round(rect.height) };
    const key = JSON.stringify(bounds);
    if (last === key) return;
    last = key;
    window.parent.postMessage({ type: 'lyric-halo:bounds', bounds }, origin);
  };
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== origin || event.data?.type !== 'lyric-halo:move') return;
    const { x, y, commit } = event.data;
    if (!Number.isFinite(x) || !Number.isFinite(y) || el.ambientView.hidden) return;
    const patch = customDock(x, y);
    if (commit) patchSettings(patch);
    else layoutAmbient(true, patch);
  });
}

function applyStage() {
  el.ambientStage.style.transform = `translate3d(${layout.x.toFixed(2)}px, ${layout.y.toFixed(2)}px, 0)`;
  reportCapsule();
}

function layoutAmbient(instant = false, position = state.settings) {
  if (state.mode !== 'ambient' || !el.ambientCard || !el.ambientStage) return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const thread = Math.min(780, width * 0.62);
  const side = Math.max(0, (width - thread) / 2);
  const style = state.settings.style === 'card' ? 'card' : 'capsule';
  const dock = position.dock || 'auto';
  const autoSide = dock === 'auto' && style === 'capsule' && side >= 316;

  // The capsule is a fixed-width frame: only the window size may change it, never the lyric
  // text, so the card cannot slide sideways when lines swap.
  if (style === 'capsule') {
    const room = side >= 316 && (autoSide || dock === 'custom') ? side - 20 : width - 40;
    const target = Math.round(Math.min(width - 24, Math.max(240, Math.min(420, room))));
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
    dockX: position.dockX,
    dockY: position.dockY,
    reserveTop: 72,
    reserveBottom: 140,
    margin: width < 280 ? 12 : 20,
  });
  if (!instant && layout.ready
    && Math.abs(layout.targetX - pos.x) < 0.5
    && Math.abs(layout.targetY - pos.y) < 0.5) return;
  layout.targetX = pos.x;
  layout.targetY = pos.y;
  if (!layout.ready || instant || state.settings.motion === 'off') {
    cancelAnimationFrame(layoutRaf);
    layoutRaf = 0;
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
    const sx = springStep(layout.x, layout.vx, layout.targetX, dt, { stiffness: 190, damping: state.settings.motion === 'full' ? 14 : 27 });
    const sy = springStep(layout.y, layout.vy, layout.targetY, dt, { stiffness: 190, damping: state.settings.motion === 'full' ? 14 : 27 });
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
  if (state.mode !== 'tune') return;
  const status = { running: '已连接', restarting: '重新连接中', unsupported: '平台不支持', error: '启动失败', unavailable: '缺少伴生进程接口', stopped: '已断开', disconnected: '插件未响应' };
  el.sidecarText.textContent = status[state.sidecar?.state] || '检测中';
  el.startupHint.textContent = state.sidecar.state !== 'running' ? startup(state.sidecar.state).hint
    : !state.settings.enabled ? '会话歌词已隐藏，点右上角的眼睛图标开启。'
    : !state.media ? startup('running').hint
    : state.media.stale ? '连接中断，正在重新核对播放状态。'
    : !state.media.playing && state.settings.hideWhenPaused ? '已暂停，恢复播放后会自动显示歌词。'
    : state.media.clockSource === 'waiting' ? '已识别歌曲，正在等待播放器进度。'
    : '已识别歌曲。可在「歌词测试」查看进度来源和取词记录。';
  el.cacheText.textContent = `${state.cache?.entries ?? 0} 首`;
  const lyric = state.lyric;
  el.refreshBtn.disabled = !state.media || lyric.status === 'loading';
  el.clearOverride.hidden = !lyric.manual;
  el.activeSource.textContent = lyric.providerLabel ? '当前 · ' + lyric.providerLabel : '';
  el.searchHint.textContent = lyric.status === 'loading' ? '正在查找歌词…'
    : lyric.status === 'error' || lyric.status === 'notfound' ? '未找到歌词，请检查歌名和歌手。'
      : lyric.manual ? '手动配词中，切歌后恢复自动识别。' : '匹配有误时，可为当前歌曲手动配词。';
}

function lineText() {
  if (!state.media && state.mode === 'tune') {
    if (state.sidecar.state === 'unavailable') return '请更新客户端并重新启用';
    if (state.sidecar.state === 'disconnected') return '请检查插件是否已启用';
    if (state.sidecar.state === 'error') return '打开「诊断」查看处理方法';
    if (state.sidecar.state !== 'running') return startup(state.sidecar.state).hint;
    return state.settings.enabled ? '播放歌曲后自动显示歌词' : '点右上角眼睛开启会话歌词';
  }
  switch (state.lyric.status) {
    case 'ready': return state.media?.clockSource === 'waiting' ? '等待播放器进度' : '前奏';
    case 'loading': return '正在查找歌词…';
    case 'error': return '暂时无法获取歌词';
    case 'notfound': return '没有匹配到歌词';
    default: return '播放音乐后，歌词会出现在这里';
  }
}

function renderCurrent(index, line, next) {
  const ambient = state.mode === 'ambient';
  const cur = ambient ? el.ambientCur : el.tuneCur;
  const tr = ambient ? el.ambientTr : el.tuneTr;
  const following = ambient ? el.ambientNext : el.tuneNext;
  const text = line?.text || lineText();
  const ink = document.createElement('span');
  ink.textContent = text;
  cur.replaceChildren(ink);
  cur.title = text;
  const fallback = ambient && state.settings.style === 'capsule'
    ? [state.media?.title, state.media?.artist].filter(Boolean).join(' · ') : '';
  tr.textContent = state.settings.translation && line?.tr ? line.tr : fallback;
  following.textContent = next ? '下一句 · ' + next.text : '';
  if (!ambient && !line && !next) {
    tr.textContent = ['notfound', 'error'].includes(state.lyric.status) ? '在「词源」中输入歌名和歌手重试' : '';
  }
  if (!line && next && ambient) tr.textContent = '即将 · ' + next.text;
  if (index !== lastIndex && line) ink.classList.add('swap');
  lastIndex = index;
  measureLine();
}

// Keep a fixed frame. A long line can borrow the translation row before clipping.
function measureLine() {
  const cur = state.mode === 'ambient' ? el.ambientCur : el.tuneCur;
  if (!cur.firstElementChild || !cur.clientWidth) return;
  cur.classList.remove('wrap');
  if (cur.scrollWidth > cur.clientWidth + 1) cur.classList.add('wrap');
}

let calibRevision;
let calibActive;
function renderCalib(index, follow = false) {
  if (state.mode !== 'tune' || playerTab !== 'sync') return;
  const { lines, trackOffset, revision } = state.lyric;
  const list = el.calibLines;
  el.calibOffset.textContent = trackOffset ? '本曲' + offsetLabel(trackOffset) : '';
  el.calibReset.disabled = !trackOffset;
  if (!lines?.length) {
    list.replaceChildren();
    el.calibHint.textContent = '歌词加载后自动跟随播放进度。';
    return;
  }
  if (calibRevision !== revision || list.childElementCount !== lines.length) {
    calibRevision = revision;
    const items = lines.map((line, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'calib-line';
      button.dataset.lineIndex = String(i);
      const stamp = document.createElement('span');
      stamp.className = 'calib-t';
      stamp.textContent = formatTime(line.t);
      const text = document.createElement('span');
      text.className = 'calib-text';
      text.textContent = line.text;
      button.title = line.text;
      button.append(stamp, text);
      button.tabIndex = -1;
      return button;
    });
    list.replaceChildren(...items);
    follow = true;
  }
  const active = list.children[Math.max(index, 0)];
  if (calibActive !== active || follow || (index >= 0) !== active.hasAttribute('aria-current')) {
    calibActive?.removeAttribute('aria-current');
    if (calibActive) calibActive.tabIndex = -1;
    calibActive = active;
    active.tabIndex = 0;
    if (index >= 0) active.setAttribute('aria-current', 'true');
    if (follow || !list.matches(':hover, :focus-within')) {
      list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    }
  }
  const source = state.media?.clockSource;
  const hint = source === 'waiting' ? '收到进度后自动跟随，切歌时自动开始。'
    : source === 'manual' ? '收到播放器进度后恢复自动跟随。'
    : source && source !== 'smtc' ? `${clockLabels[source]} · 点选歌词可微调本曲`
    : '跟随系统进度 · 点选歌词可微调本曲';
  if (el.calibHint.textContent !== hint) el.calibHint.textContent = hint;
}

async function calibrate(payload) {
  const revision = state.lyric.revision;
  await flushSettings();
  const lyric = await send('lyric:calibrate', { ...payload, revision });
  if (!lyric) return;
  if (!lyric.ok || !lyric.lines) return notify(lyric.error || '校准失败');
  if (revision !== state.lyric.revision) return;
  acceptLyric(lyric);
  notify(lyric.temporary ? '本次播放已临时定位' : payload.reset ? '已清除本曲校准' : '已对齐 · 本曲' + offsetLabel(lyric.trackOffset));
}

function paint(force = false) {
  const now = currentTime();
  const time = now + currentOffset();
  const waiting = state.media?.clockSource === 'waiting';
  const lines = waiting ? [] : state.lyric.lines || [];
  const index = lineIndexAt(lines, time);
  const line = lines[index];
  const ambient = state.mode === 'ambient';
  if (force || index !== lastIndex) {
    renderCurrent(index, line, lines[index + 1]);
    renderCalib(index);
  }
  const sweep = state.settings.karaoke && state.settings.motion !== 'off' && line?.words?.length;
  const cur = ambient ? el.ambientCur : el.tuneCur;
  if (force || sweep || cur.style.getPropertyValue('--p') !== '100%') {
    cur.style.setProperty('--p', sweep ? fillPercent(line, time).toFixed(2) + '%' : '100%');
  }
  if (!force && state.media?.playing && performance.now() - lastPaint < 220) return;
  lastPaint = performance.now();
  const total = state.media?.endMs || 0;
  const ratio = total && !waiting ? Math.min(1, now / total) : 0;
  const bar = ambient ? el.ambientBar : el.tuneBar;
  bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  const end = total ? formatTime(total) : '–:––';
  if (ambient) el.ambientTime.textContent = `${formatTime(now)} / ${end}`;
  else {
    el.elapsed.textContent = waiting ? '–:––' : formatTime(now);
    el.total.textContent = !total && state.media?.clockFallback ? clockLabels[state.media.clockSource] || '等待进度' : end;
  }
}

function demoCover() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">
    <defs><linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#152947"/><stop offset=".46" stop-color="#497f92"/>
      <stop offset=".7" stop-color="#f4bf99"/><stop offset="1" stop-color="#387d7d"/>
    </linearGradient></defs>
    <rect width="300" height="300" fill="url(#sky)"/>
    <circle cx="189" cy="117" r="43" fill="#ffeed2"/>
    <path d="M0 106L118 170L166 158L272 202L300 196V300H0" fill="#275369"/>
    <path d="M0 209L73 174L152 204L256 134L300 114V300H0" fill="#153c45"/>
    <path d="M0 250L95 215L154 226L244 207L300 188V300H0" fill="#102934"/>
    <path d="M68 42l4 14 14 4-14 4-4 14-4-14-14-4 14-4Z" fill="white"/>
  </svg>`;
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

function loop(now) {
  rafId = 0;
  if (!visible || !state.media?.playing) return;
  if (DEMO && currentTime() >= state.media.endMs) {
    setMedia({ ...state.media, posMs: 0, at: Date.now() });
  }
  const timed = state.settings.karaoke && state.settings.motion !== 'off' && state.lyric.lines?.[lastIndex]?.words?.length;
  if (now - lastFrame >= (timed ? 30 : 80)) {
    lastFrame = now;
    paint();
  }
  startLoop();
}

let lastFrame = 0;
function startLoop() {
  if (visible && !rafId && state.media?.playing && (state.mode === 'tune' || !el.ambientView.hidden)) {
    rafId = requestAnimationFrame(loop);
  }
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/* ---------- settings ---------- */

let pending = {};
let saving = null;
let saveTimer;
function applySettings(settings, persisted) {
  state.settings = { ...DEFAULT_SETTINGS, ...settings, ...saving?.patch, ...pending };
  const s = state.settings;
  const root = document.documentElement;
  root.style.setProperty('--ambient-alpha', String(s.ambientOpacity));
  root.style.setProperty('--lyric-size', s.fontSize + 'px');
  el.body.dataset.motion = s.motion;
  el.body.classList.toggle('no-progress', !s.showProgress);
  el.ambientCard.dataset.style = s.style;
  if (state.mode === 'tune') {
    if (persisted !== undefined) document.getElementById('storageHint').textContent = persisted
      ? '清空歌词缓存会保留设置和每首歌的校准。'
      : '本地存储不可写，设置仅在本次会话生效。';
    el.visibilityBtn.setAttribute('aria-pressed', String(s.enabled));
    el.visibilityBtn.title = s.enabled ? '隐藏会话歌词' : '显示会话歌词';
    renderPosition(s);
    for (const input of document.querySelectorAll('input[data-setting]')) {
      const key = input.dataset.setting;
      const value = s[key];
      if (input.type === 'checkbox') {
        input.checked = value;
        continue;
      }
      input.value = value;
      const percent = (input.valueAsNumber - input.min) / (input.max - input.min);
      input.style.setProperty('--fill', 100 * percent + '%');
      const label = key === 'offsetMs' ? offsetLabel(value)
        : key === 'ambientOpacity' ? Math.round(value * 100) + '%' : String(value);
      document.querySelector(`[data-output="${key}"]`).textContent = label;
      input.setAttribute('aria-valuetext', label);
    }
    for (const control of document.querySelectorAll('.segmented button')) {
      const [key, value] = Object.entries(control.dataset)[0];
      control.setAttribute('aria-pressed', String(value === s[key === 'match' ? 'matchMode' : key]));
    }
    renderProviderChips();
  }
  renderAll();
  if (state.mode === 'ambient') layoutAmbient(true);
}

async function flushSettings() {
  clearTimeout(saveTimer);
  if (saving) return saving.done;
  if (!Object.keys(pending).length) return;
  const patch = pending;
  pending = {};
  const done = send('settings:set', { settings: patch }).then(result => {
    saving = null;
    if (!result?.settings) {
      notify('设置未能保存，请重试');
      void refreshSnapshot();
    } else if (result.persisted === false) notify('无法写入本地存储，设置仅在本次会话生效');
    return flushSettings();
  });
  saving = { patch, done };
  return done;
}

function patchSettings(patch, dragging = false) {
  Object.assign(pending, patch);
  applySettings(state.settings);
  clearTimeout(saveTimer);
  if (dragging) saveTimer = setTimeout(flushSettings, 100);
  else void flushSettings();
}

function customDock(x, y) {
  const clamp = value => Math.max(0, Math.min(1, value));
  return { dock: 'custom', dockX: clamp(x), dockY: clamp(y) };
}

function positionOf(s) {
  if (s.dock === 'custom') return s;
  return customDock(s.dock === 'left' ? 0 : s.dock === 'center' ? 0.5 : 1, 1);
}

function renderPosition(s) {
  const { dockX, dockY } = positionOf(s);
  el.dockHandle.style.left = `calc((100% - 68px) * ${dockX})`;
  el.dockHandle.style.top = `calc((100% - 26px) * ${dockY})`;
  el.dockLabel.textContent = { auto: '自动', center: '居中', left: '靠左', right: '靠右' }[s.dock]
    || `${Math.round(dockX * 100)}% · ${Math.round(dockY * 100)}%`;
}

let grab;
function previewPosition(event) {
  const rect = el.dockMap.getBoundingClientRect();
  return customDock(
    (event.clientX - rect.left - grab.x) / Math.max(1, el.dockMap.clientWidth - el.dockHandle.offsetWidth),
    (event.clientY - rect.top - grab.y) / Math.max(1, el.dockMap.clientHeight - el.dockHandle.offsetHeight),
  );
}
el.dockMap.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary) return;
  const handle = el.dockHandle.getBoundingClientRect();
  grab = el.dockHandle.contains(event.target)
    ? { x: event.clientX - handle.left + 1, y: event.clientY - handle.top + 1 }
    : { x: handle.width / 2, y: handle.height / 2 };
  el.dockMap.setPointerCapture(event.pointerId);
  renderPosition(previewPosition(event));
});
el.dockMap.addEventListener('pointermove', event => {
  if (el.dockMap.hasPointerCapture(event.pointerId)) renderPosition(previewPosition(event));
});
el.dockMap.addEventListener('pointerup', event => {
  if (el.dockMap.hasPointerCapture(event.pointerId)) patchSettings(previewPosition(event));
});
el.dockMap.addEventListener('pointercancel', () => renderPosition(state.settings));
el.dockHandle.addEventListener('keydown', event => {
  const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!delta) return;
  event.preventDefault();
  const { dockX, dockY } = positionOf(state.settings);
  patchSettings(customDock(dockX + delta[0] * 0.02, dockY + delta[1] * 0.02), true);
});

function renderProviderChips() {
  for (const provider of state.providers) {
    let button = document.getElementById('source-' + provider.id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.id = 'source-' + provider.id;
      button.className = 'chip';
      button.textContent = provider.label;
      button.addEventListener('click', () => {
        const next = new Set(state.settings.providers);
        if (next.has(provider.id)) next.delete(provider.id);
        else next.add(provider.id);
        if (!next.size) return notify('请至少保留一个词源');
        patchSettings({ providers: [...next] });
      });
      el.providerChips.appendChild(button);
    }
    button.setAttribute('aria-pressed', String(state.settings.providers.includes(provider.id)));
  }
}

const tabs = [...el.player.querySelectorAll('.tabs button')];
function selectTab(button) {
  playerTab = button.dataset.tab;
  el.player.dataset.tab = playerTab;
  for (const tab of tabs) {
    tab.tabIndex = tab === button ? 0 : -1;
    tab.setAttribute('aria-selected', String(tab === button));
    tab.classList.toggle('active', tab === button);
    document.getElementById(tab.getAttribute('aria-controls')).classList.toggle('active', tab === button);
  }
  el.player.style.setProperty('--tab', tabs.indexOf(button));
  el.player.querySelector('.panels').scrollTop = 0;
  cancelClear();
  if (playerTab === 'sync') renderCalib(lastIndex, true);
}

for (const [i, button] of tabs.entries()) {
  button.addEventListener('click', () => selectTab(button));
  button.addEventListener('keydown', event => {
    const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (j === undefined) return;
    event.preventDefault();
    const next = tabs[(j + tabs.length) % tabs.length];
    next.focus();
    selectTab(next);
  });
}

document.addEventListener('input', event => {
  const input = event.target.closest('input[data-setting]');
  if (!input) return;
  const dragging = input.type === 'range';
  patchSettings({ [input.dataset.setting]: dragging ? input.valueAsNumber : input.checked }, dragging);
});

document.addEventListener('change', () => void flushSettings());
window.addEventListener('pagehide', () => void flushSettings());
for (const button of el.player.querySelectorAll('.segmented button')) {
  const [key, value] = Object.entries(button.dataset)[0];
  button.addEventListener('click', () => patchSettings({ [key === 'match' ? 'matchMode' : key]: value }));
}
for (const button of el.player.querySelectorAll('button[data-offset]')) {
  button.addEventListener('click', () => {
    const delta = Number(button.dataset.offset);
    patchSettings({ offsetMs: delta ? Math.max(-60000, Math.min(60000, state.settings.offsetMs + delta)) : 0 });
  });
}

el.visibilityBtn.addEventListener('click', () => {
  patchSettings({ enabled: !state.settings.enabled });
  notify(state.settings.enabled ? '已显示会话歌词' : '已隐藏会话歌词，保留输入区提示');
});
el.calibReset.addEventListener('click', () => void calibrate({ reset: true }));
el.calibLines.addEventListener('click', event => {
  const button = event.target.closest('button[data-line-index]');
  if (button) void calibrate({ lineIndex: Number(button.dataset.lineIndex) });
});
el.calibLines.addEventListener('keydown', event => {
  const button = event.target;
  const next = { ArrowUp: button.previousElementSibling, ArrowDown: button.nextElementSibling,
    Home: el.calibLines.firstElementChild, End: el.calibLines.lastElementChild }[event.key];
  if (next) { event.preventDefault(); next.focus(); }
});

async function loadLyrics(action, query) {
  el.searchBtn.disabled = el.refreshBtn.disabled = el.clearOverride.disabled = true;
  el.searchHint.textContent = '正在查找歌词…';
  await flushSettings();
  const lyric = await send(action, query);
  el.searchBtn.disabled = el.clearOverride.disabled = false;
  if (lyric?.status) acceptLyric(lyric);
  else renderStatus();
  if (lyric?.ok === false) return notify(lyric.error || '未能完成检索');
  if (lyric?.status === 'ready' && lyric.revision === state.lyric.revision) {
    notify(DEMO ? '演示模式 · 使用示例歌词' : '已加载 ' + lyric.lines.length + ' 行歌词');
  }
}

el.refreshBtn.addEventListener('click', () => void loadLyrics('lyric:refresh'));
el.searchForm.addEventListener('submit', event => {
  event.preventDefault();
  const title = el.searchTitle.value.trim();
  if (!title) {
    el.searchHint.textContent = '请先填写歌名。';
    el.searchTitle.focus();
    return;
  }
  void loadLyrics('lyric:search', { title, artist: el.searchArtist.value.trim() });
});

el.clearOverride.addEventListener('click', async () => {
  const result = await send('override:clear');
  if (DEMO) acceptLyric(result);
  else if (result?.ok) await refreshSnapshot();
});

let clearTimer = 0;
function cancelClear() {
  clearTimeout(clearTimer);
  clearTimer = 0;
  el.clearCacheBtn.textContent = '清空缓存';
}
el.clearCacheBtn.addEventListener('click', async () => {
  if (!clearTimer) {
    el.clearCacheBtn.textContent = '确认清空歌词？';
    clearTimer = setTimeout(cancelClear, 4000);
    return;
  }
  cancelClear();
  el.clearCacheBtn.disabled = true;
  const result = await send('cache:clear');
  el.clearCacheBtn.disabled = false;
  if (!result?.ok || result.cache?.entries !== 0) return notify(result?.error || '未能清空缓存');
  state.cache = result.cache;
  renderStatus();
  notify('已清空歌词缓存，保留单曲校准');
});

el.diagnoseBtn.addEventListener('click', async () => {
  el.diagnoseBtn.disabled = true;
  await flushSettings();
  const revision = state.lyric.revision;
  el.diag.replaceChildren();
  el.diag.appendChild(diagRow('', '正在测试已启用的词源…'));

  const result = await send('diagnose', {
    title: el.searchTitle.value.trim() || undefined,
    artist: el.searchArtist.value.trim() || undefined,
  });
  el.diag.replaceChildren();
  el.diagnoseBtn.disabled = false;
  if (revision !== state.lyric.revision) return notify('曲目或歌词已变化，请重新测试');
  for (const attempt of result?.attempts || []) {
    el.diag.appendChild(diagRow(
      attempt.ok ? 'ok' : 'fail',
      PROVIDER_LABELS[attempt.provider] || attempt.provider,
      attempt.ok ? `${attempt.ms} ms` : '失败',
    ));
  }
  if (!result?.ok) {
    el.diag.appendChild(diagRow('fail', result?.error || '测试失败'));
    return;
  }
  el.diag.appendChild(diagRow(
    'ok',
    `命中${PROVIDER_LABELS[result.provider] || result.provider} · ${result.lines} 行 · ${result.elapsedMs} ms`,
  ));
});

window.addEventListener('resize', () => {
  layoutAmbient();
  measureLine();
  if (playerTab === 'sync') renderCalib(lastIndex, true);
});

const ambientReady = boot().catch(error => {
  if (state.mode === 'tune') notify('无法加载歌词，请重新打开设置。');
  else el.ambientView.hidden = true;
  console.error(error);
  return false;
});

// An optional host probe uses a fresh reply port for each document load.
if (HOST_MODE) window.addEventListener('message', async event => {
  if (event.source !== window.parent || event.data?.type !== 'lyric-halo:probe' || !event.ports[0]) return;
  if (!(await ambientReady)) return;
  const port = event.ports[0];
  requestAnimationFrame(() => {
    port.postMessage('lyric-halo:ready');
    port.close();
  });
});
