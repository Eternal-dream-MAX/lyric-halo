import { DatabaseSync } from 'node:sqlite';

const messages = [];
const statuses = [];
globalThis.__tianshuTPI = {
  version: '3.0',
  defineTianshuPlugin: spec => spec,
  definePlugin: spec => spec,
};

const db = new DatabaseSync(':memory:');
const host = {
  tpiVersion: '3.0',
  pluginId: 'lyric-halo',
  devMode: true,
  log: {
    debug: (...args) => console.log('[host.log]', ...args),
    warn: (...args) => console.warn('[host.warn]', ...args),
  },
  storage: { openDatabase: () => db, dataDir: async () => null },
  net: { fetch: (url, init) => fetch(url, init) },
  ui: {
    post: (view, message) => { messages.push({ view, message }); return Promise.resolve(null); },
    setStatus: (item, text) => { statuses.push({ item, text }); return Promise.resolve(null); },
  },
  sidecars: null,
};

const plugin = (await import('../lyric-halo/index.mjs')).default;
console.log('plugin id:', plugin.id);
const contribution = await plugin.activate(host);
console.log('tools:', contribution.tools.map(tool => tool.name).join(', '));

const started = performance.now();
const reply = await contribution.ui.onMessage('panel', {
  action: 'media:demo',
  title: '晴天', app: 'QQMusic.exe',
  artist: '周杰伦',
  playing: true,
  posMs: 30000,
  endMs: 269000,
});
console.log('media:demo reply:', JSON.stringify(reply));

let ready = null;
for (let i = 0; i < 60; i++) {
  await new Promise(resolve => setTimeout(resolve, 100));
  const lyricPushes = messages.filter(entry => entry.message?.type === 'lyric');
  const last = lyricPushes[lyricPushes.length - 1]?.message?.lyric;
  if (last?.status === 'ready') {
    ready = last;
    break;
  }
  if (last?.status === 'notfound') {
    ready = last;
    break;
  }
}
const elapsed = Math.round(performance.now() - started);
if (!ready) {
  console.log('TIMEOUT waiting for lyric');
  process.exit(1);
}
console.log('status:', ready.status, 'provider:', ready.provider, 'lines:', ready.lines.length, 'elapsed:', elapsed + 'ms');
console.log('cache flag:', ready.cached, 'timing:', JSON.stringify(ready.timings));
console.log('first line:', ready.lines[0]?.text, '| last:', ready.lines[ready.lines.length - 1]?.text);

const snapshot = (await contribution.ui.onMessage('panel', { action: 'snapshot' }));
console.log('snapshot media:', snapshot.media?.title, snapshot.media?.artist, 'sidecar:', snapshot.sidecar.state, 'cache:', JSON.stringify(snapshot.cache));
await new Promise(resolve => setTimeout(resolve, 1200));
const latest = [...messages].reverse().find(entry => entry.message?.type === 'lyric')?.message?.lyric;
console.log('word level:', snapshot.lyric.wordLevel, 'source:', snapshot.lyric.source?.provider, 'cover chars:', latest?.cover?.length || 0, 'coverUrl:', latest?.source?.coverUrl || '');

const nowPlaying = await contribution.tools.find(tool => tool.name === 'lyric_now_playing').execute({ args: {}, cwd: process.cwd() });
console.log('now playing tool:\n' + nowPlaying.content);

const tune = await contribution.tools.find(tool => tool.name === 'lyric_tune').execute({ args: { offsetMs: 300, fontSize: 30 }, cwd: process.cwd() });
console.log('tune:', tune.content);

const snapshot2 = (await contribution.ui.onMessage('panel', { action: 'snapshot' }));
console.log('settings persisted:', snapshot2.settings.offsetMs, snapshot2.settings.fontSize);

const cached = (await contribution.ui.onMessage('panel', { action: 'lyric:refresh' }));
console.log('refresh status:', cached.status, 'lines:', cached.lines.length, 'cached:', cached.cached);

const diag = (await contribution.ui.onMessage('panel', { action: 'diagnose', title: '十年', artist: '陈奕迅' }));
console.log('diagnose:', diag.ok, diag.provider, diag.lines, 'attempts:', (diag.attempts || []).map(item => `${item.provider}:${item.ms}${item.ok ? '' : '(' + item.error + ')'}`).join(', '));

await contribution.ui.onMessage('panel', { action: 'override:clear' });
await contribution.ui.onMessage('panel', { action: 'media:demo', title: '晴天', artist: '周杰伦', app: 'QQMusic.exe', playing: true, posMs: 30000, endMs: 269000 });
await new Promise(resolve => setTimeout(resolve, 300));
const cachePush = [...messages].reverse().find(entry => entry.message?.type === 'lyric')?.message?.lyric;
console.log('cache hit:', cachePush?.cached, 'lines:', cachePush?.lines?.length, 'source:', cachePush?.source?.provider);

const lastStatuses = statuses.slice(-6).map(entry => `${entry.item}:${entry.text}`);
console.log('status chip samples:', JSON.stringify(lastStatuses));
console.log('ambient pushes:', messages.filter(m => m.view === 'ambient').length, 'tune pushes:', messages.filter(m => m.view === 'tune').length);
await contribution.dispose();
console.log('total pushes:', messages.length, 'tick:', messages.filter(m => m.message?.type === 'tick').length, 'lyric:', messages.filter(m => m.message?.type === 'lyric').length);
