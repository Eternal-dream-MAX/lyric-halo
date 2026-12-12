// Deterministic check that the lyric offset is applied exactly once and that
// per-track calibration snaps playback to the chosen line.
import { DatabaseSync } from 'node:sqlite';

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
  log: { debug() {}, warn() {} },
  storage: { openDatabase: () => db, dataDir: async () => null },
  net: { fetch: (url, init) => fetch(url, init) },
  ui: {
    post: () => Promise.resolve(null),
    setStatus: () => Promise.resolve(null),
  },
  sidecars: null,
};

const plugin = (await import('../lyric-halo/index.mjs')).default;
const contribution = await plugin.activate(host);
const ask = (action, payload = {}) => contribution.ui.onMessage('panel', { action, ...payload });

const POS = 40000;
let lyric = null;
await ask('media:demo', { title: '晴天', artist: '周杰伦', app: 'QQMusic.exe', playing: false, posMs: POS, endMs: 269000 });
for (let i = 0; i < 80 && !lyric; i += 1) {
  await new Promise(resolve => setTimeout(resolve, 100));
  const reply = await ask('snapshot');
  if (reply.lyric?.status === 'ready') lyric = reply.lyric;
  if (reply.lyric?.status === 'notfound') throw new Error('no lyrics for the test track');
}
if (!lyric) throw new Error('lyrics did not load');

const lines = lyric.lines;
const at = extra => {
  const time = POS + extra;
  let index = -1;
  for (let i = 0; i < lines.length; i += 1) if (lines[i].t <= time) index = i;
  return index;
};
const nowPlaying = contribution.tools.find(tool => tool.name === 'lyric_now_playing');
const indexOfLine = line => (line ? lines.findIndex(item => item.t === line.t && item.text === line.text) : -1);
const current = async () => (await nowPlaying.execute({} , {})).structuredContent.lyric;

const failures = [];
const expect = async (name, extra) => {
  const want = at(extra);
  const got = await current();
  const gotIndex = indexOfLine(got);
  const ok = gotIndex === want;
  if (!ok) failures.push(`${name}: expected line ${want}, got ${gotIndex}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} → line ${gotIndex} «${got ? got.text : '—'}»`);
  return gotIndex;
};

try {
  await expect('offset 0', 0);

  await ask('settings:set', { settings: { offsetMs: 6000 } });
  await expect('offset +6000 applied once', 6000);
  const single = indexOfLine(await current());
  const doubled = at(12000);
  const notDoubled = single !== doubled;
  if (!notDoubled) failures.push('offset looks doubled: current line equals the +12000 line');
  console.log(`${notDoubled ? 'ok  ' : 'FAIL'} offset is not doubled → line ${single} stays before line ${doubled}`);

  await ask('settings:set', { settings: { offsetMs: -6000 } });
  await expect('offset -6000 applied once', -6000);

  await ask('settings:set', { settings: { offsetMs: 0 } });

  const target = Math.min(lines.length - 1, at(0) + 4);
  const reply = await ask('lyric:calibrate', { lineIndex: target });
  console.log(`calibrated: trackOffset ${reply.trackOffset}ms, calibrated ${reply.calibrated}`);
  const gotIndex = indexOfLine(await current());
  const ok = gotIndex === target;
  if (!ok) failures.push(`calibrate: expected line ${target}, got ${gotIndex}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} calibrate → line ${gotIndex} «${gotIndex >= 0 ? lines[gotIndex].text : '—'}»`);

  await ask('settings:set', { settings: { offsetMs: 2000 } });
  const shifted = indexOfLine(await current());
  const wantShifted = at(2000 + Number(reply.trackOffset));
  const shiftOk = shifted === wantShifted;
  if (!shiftOk) failures.push(`compose: expected line ${wantShifted}, got ${shifted}`);
  console.log(`${shiftOk ? 'ok  ' : 'FAIL'} global + per-track compose → line ${shifted} (expected ${wantShifted})`);

  const cleared = await ask('lyric:calibrate', { reset: true });
  if (Number(cleared.trackOffset) !== 0) failures.push('reset did not clear the track offset');
  console.log(`ok   reset → trackOffset ${cleared.trackOffset}`);
} catch (error) {
  failures.push(String(error?.message || error));
}

await contribution.dispose?.();

if (failures.length) {
  console.error(`OFFSET TEST FAILED\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('OFFSET TEST OK');
