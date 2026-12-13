import { estimate, sync, PlaybackRecovery } from '../lyric-halo/lib/sync.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MediaWatcher, pickSession, stripTrackSuffix } from '../lyric-halo/lib/media.mjs';
import { PROVIDERS } from '../lyric-halo/lib/providers.mjs';

function runTicks({ start = 0, ticks = 40, gap = 100, jitter = 4, drift = 0, playing = true }) {
  let clock = { pos: start, at: 0, playing };
  let truth = start;
  let maxError = 0;
  for (let i = 0; i < ticks; i++) {
    const measured = truth + (i % 2 === 0 ? jitter : -jitter);
    clock = sync(clock, { posMs: measured, playing }, i * gap, { snapThreshold: 400, gain: 0.35 });
    truth += gap + drift;
    const predicted = estimate(clock, (i + 1) * gap);
    maxError = Math.max(maxError, Math.abs(predicted - truth));
  }
  return { maxError, clock, truth };
}

const steady = runTicks({ jitter: 4 });
const drifting = runTicks({ jitter: 4, drift: 1 });
const jump = (() => {
  let clock = { pos: 10000, at: 0, playing: true };
  clock = sync(clock, { posMs: 42000, playing: true }, 100, { snapThreshold: 400 });
  return Math.abs(estimate(clock, 100) - 42000);
})();
const paused = (() => {
  let clock = { pos: 1000, at: 0, playing: true };
  clock = sync(clock, { posMs: 1500, playing: false }, 500, { snapThreshold: 400 });
  return { pos: clock.pos, playing: clock.playing };
})();

console.log('jitter ±4ms  max error:', steady.maxError.toFixed(1), 'ms');
console.log('drift 1ms/tick max error:', drifting.maxError.toFixed(1), 'ms');
console.log('seek 32s snap error:', jump.toFixed(1), 'ms');
console.log('pause state:', JSON.stringify(paused));

if (steady.maxError > 30 || drifting.maxError > 30 || jump > 1 || paused.playing || paused.pos !== 1500) {
  console.error('SYNC TEST FAILED');
  process.exit(1);
}
console.log('SYNC TEST OK');

// Replay a sparse real-world trace, with no song metadata or audio.
const sparse = new PlaybackRecovery(false, 0);
let prev;
for (const [at, pos] of [[19547, 153000], [28685, 162000], [33756, 168000], [39850, 174000], [45943, 180000]]) {
  const s = { at, source: 'kugou', posMs: 0, endMs: 0, playing: true };
  sparse.apply(s, { playerAtMs: at - 101, playerPosMs: pos, playerEndMs: 217000 }, prev,
    prev ? prev.posMs + at - prev.at : 0);
  if (prev) {
    assert.equal(s.clockSource, 'display', 'allow missed reads between coherent samples');
    assert.ok(Math.abs(s.posMs - pos - 601) < 1000);
  }
  prev = s;
}
const follow = { ...prev, posMs: 0, endMs: 0, at: prev.at + 8000 };
sparse.apply(follow, { resumeAtMs: follow.at, resumePosMs: 186000 }, prev, prev.posMs + 8000);
assert.equal(follow.posMs, prev.posMs + 8000, 'a lagging file must not pull a display clock back');

// Hide the true playback time and vary its sub-second phase. The plugin sees
// only floored whole seconds plus independently varying delivery latency.
const errors = [];
for (let phase = 0; phase < 1000; phase++) {
  const recovery = new PlaybackRecovery(false, 0);
  const truth = (phase % 2 ? 30000 : 150000) + phase;
  let last;
  for (const elapsed of [0, 1030]) {
    const at = 100000 + elapsed;
    const delay = (phase * 17 + elapsed) % 200;
    const sample = { at: at + delay, posMs: 0, endMs: 0, source: 'kugou', playing: true };
    recovery.apply(sample, {
      playerAtMs: at, playerEndMs: 220000, playerPosMs: Math.floor((truth + elapsed) / 1000) * 1000,
    }, last, last ? sample.at - last.at : 0);
    assert.equal(sample.clockSource, last ? 'display' : 'waiting');
    if (last) errors.push(Math.abs(sample.posMs - truth - elapsed - delay));
    last = sample;
  }
}
errors.sort((a, b) => a - b);
assert.equal(errors.length, 1000);
assert.ok(errors.at(-1) <= 500);
console.log('Whole-second simulation, absolute error (ms):', { p50: errors[499], p95: errors[949], max: errors.at(-1) });

// Run the actual plugin against deterministic SMTC samples, lyric providers and clock.
globalThis.__tianshuTPI = { version: '3.0', defineTianshuPlugin: spec => spec };
const plugin = (await import('../lyric-halo/index.mjs')).default;
let now = 10000;
Date.now = () => now;
let sessions;
MediaWatcher.prototype.start = function () { sessions = this.onMedia; };
const db = new DatabaseSync(':memory:');
const pushes = [];
const statuses = [];
const requests = [];
let release;
for (const provider of ['qq', 'netease']) {
  const get = async song => {
    requests.push([provider, song.title]);
    if (song.title === '慢请求') await new Promise(resolve => { release = resolve; });
    const source = { title: song.title, artist: song.artist, provider, id: '1', coverUrl: 'https://example.invalid/cover', accesskey: 'private' };
    const lines = Array.from({ length: 20 }, (_, i) => ({
      t: i * 10000 + 4, end: (i + 1) * 10000 + 4, text: song.title + i,
    }));
    return { provider, source, song: source, lines };
  };
  PROVIDERS[provider].resolve = PROVIDERS[provider].byId = get;
}
const c = await plugin.activate({
  storage: { openDatabase: () => db },
  net: { fetch: async () => ({ status: 200, bytes: new Uint8Array([1, 2]) }) },
  ui: { post: (view, message) => { if (view === 'ambient') pushes.push(message); }, setStatus: (_, text) => statuses.push(text) },
});
const ask = (action, payload) => c.ui.onMessage('tune', { action, ...payload });
const settings = patch => ask('settings:set', { settings: patch });
const snapshot = async () => {
  await new Promise(resolve => setImmediate(resolve));
  return ask('snapshot');
};
const song = { app: 'QQMusic.exe', title: '原曲', artist: '歌手', playing: true, posMs: 1000, endMs: 200000 };
const other = { ...song, app: 'MusicBee', title: '其他' };
const idle = { ...song, playing: false };
await settings({ providers: ['qq'], covers: false });
sessions([song]);
now += 327;
const first = await snapshot();
assert.equal(first.media.posMs, 1327);
assert.equal(first.lyric.cover, null);
assert.ok(!JSON.stringify(first).includes('private'));
await settings({ allowAnyMedia: true });
assert.equal((await snapshot()).media.posMs, 1327, 'changing app selection must not rewind the player');
assert.equal(pickSession([idle, other]), idle);
assert.equal(pickSession([idle, other], { allowAnyMedia: true }), other);
assert.equal(pickSession([other, song], { allowAnyMedia: true, currentApp: song.app }), song);
assert.equal(stripTrackSuffix('原曲 (Live) - QQ音乐'), '原曲 (Live)');
await settings({ covers: true });
assert.match((await snapshot()).lyric.cover, /^data:image/);
pushes.length = 0;
await settings({ fontSize: 33 });
assert.ok(!pushes.some(push => push.type === 'lyric'));
sessions([idle]);
assert.equal(statuses.at(-1), null, 'pause clears the status lyric by default');
const pausedReply = await ask('playback');
assert.equal(pausedReply.media.playing, false);
assert.equal(pausedReply.revision, first.lyric.revision);
await settings({ hideWhenPaused: false });
await settings({ offsetMs: 1000 });
const aligned = await ask('lyric:calibrate', { revision: first.lyric.revision, lineIndex: 2 });
assert.equal(aligned.effectiveOffsetMs, 19004);
assert.equal(statuses.at(-1), '♪ 原曲2');
assert.equal((await ask('lyric:calibrate', { lineIndex: 19 })).ok, false);
await ask('lyric:search', { title: '校对曲', artist: song.artist });
assert.equal((await snapshot()).lyric.manual, true);
assert.equal((await snapshot()).media.posMs, 1000);
await ask('lyric:refresh');
assert.deepEqual(requests.at(-1), ['qq', '校对曲']);
await settings({ providers: ['netease'] });
assert.equal((await snapshot()).lyric.provider, 'netease');
assert.deepEqual(requests.at(-1), ['netease', '校对曲']);
await ask('override:clear');
const restored = await snapshot();
assert.equal(restored.media.title, '原曲');
assert.equal(restored.lyric.manual, false);
assert.equal(restored.lyric.provider, 'netease');
assert.equal(restored.lyric.effectiveOffsetMs, 19004);
sessions([{ ...idle, posMs: 0, endMs: 0, updatedMs: 0 }]);
assert.equal((await snapshot()).lyric.effectiveOffsetMs, 19004, 'do not drop calibration on a timeline interruption');
sessions([idle]);
assert.equal((await ask('lyric:calibrate', { revision: first.lyric.revision, lineIndex: 3 })).ok, false);
await ask('lyric:search', { title: '校对曲' });
sessions([{ ...song, title: '原曲 (Live)' }]);
const live = await snapshot();
assert.equal(live.lyric.song.title, '原曲 (Live)');
assert.equal(live.lyric.trackOffset, 0);
assert.equal(live.lyric.manual, false);
const noClock = { ...song, title: '无时间轴', posMs: 0, endMs: 0 };
sessions([noClock]);
now += 1500;
sessions([{ ...noClock, playing: false }]);
now += 600;
assert.equal((await snapshot()).media.posMs, 1500);
sessions([noClock]);
now += 350;
assert.equal((await snapshot()).media.posMs, 1850);
sessions([]);
assert.equal((await snapshot()).media, null);
assert.equal(statuses.at(-1), null);
sessions([noClock]);
assert.equal((await snapshot()).media.posMs, 0);
assert.equal((await snapshot()).media.clockSource, 'waiting');
assert.equal(statuses.at(-1), '♪ 无时间轴', 'no false opening lyric when joining mid-song');
sessions([{ ...noClock, updatedMs: 0, endMs: 200000 }]);
assert.equal((await snapshot()).media.clockSource, 'waiting', 'duration alone is not a position');
sessions([{ ...noClock, title: '下一首' }]);
assert.equal((await snapshot()).media.clockSource, 'track');
now += 6040;
const known = { ...noClock, title: '下一首', posMs: 91000 };
sessions([known]);
now += 200;
sessions([{ ...known, posMs: 0 }]);
assert.equal((await snapshot()).media.posMs, 91200, 'missing position keeps the last native sample');
sessions([]);
now = 1000000;
const kg = { ...noClock, app: 'kugou' };
db.prepare('INSERT INTO track_offset (key, offset, updated_at) VALUES (?, ?, ?)').run('歌手|无时间轴|0', 87000, now - 80000);
const anchored = { ...kg, resumeAtMs: now - 14750, resumePosMs: 120000 };
sessions([anchored]);
const joined = await snapshot();
assert.equal(joined.media.posMs, 134750, 'mid-song join uses sample age');
assert.equal(joined.media.clockSource, 'kugou');
assert.equal(joined.lyric.trackOffset, 0, 'legacy manual elapsed time must not double an automatic position');
assert.equal(db.prepare('SELECT offset FROM track_offset WHERE key = ?').get('歌手|无时间轴|0').offset, 87000);
db.prepare('DELETE FROM track_offset WHERE key = ?').run('歌手|无时间轴|0');
assert.equal(statuses.at(-1), '♪ 无时间轴13');
now += 1000;
sessions([{ ...anchored, playing: false }]);
now += 11000;
sessions([anchored]);
assert.equal((await snapshot()).media.posMs, 135750, 'never count paused time twice');
now += 500;
sessions([kg]); // temporary read failure
sessions([{ ...anchored, resumeAtMs: now }]); // unrelated config rewrite
assert.equal((await snapshot()).media.posMs, 136250, 'no rollback on repeated position');
now += 3000;
const seek = { ...kg, resumeAtMs: now - 70, resumePosMs: 30000 };
sessions([seek]);
assert.equal((await snapshot()).media.posMs, 30070, 'new sample after a backward seek');
assert.equal(statuses.at(-1), '♪ 无时间轴3');
now += 31000;
sessions([{ ...kg, resumeAtMs: now, resumePosMs: 161200 }]);
assert.equal((await snapshot()).media.posMs, 161200, 'forward seek');
sessions([{ ...kg, posMs: 41000, endMs: 210000, resumeAtMs: now, resumePosMs: 89000 }]);
assert.equal((await snapshot()).media.clockSource, 'smtc');
assert.equal((await snapshot()).media.posMs, 41000);
for (const extra of [{ resumeAtMs: now + 1 }, { resumeAtMs: now - 41000 }, { resumeAtMs: now, resumePosMs: -1 }, { app: 'QQMusic.exe', resumeAtMs: now }]) {
  sessions([]);
  sessions([{ ...anchored, ...extra }]);
  assert.equal((await snapshot()).media.clockSource, 'waiting', 'reject invalid origin, time or position');
}
sessions([]);
sessions([kg]);
assert.equal((await snapshot()).media.clockSource, 'waiting');
const temporary = await ask('lyric:calibrate', { lineIndex: 5 });
assert.equal(temporary.temporary, true);
assert.equal((await snapshot()).media.clockSource, 'manual');
now += 2000;
sessions([{ ...kg, resumeAtMs: now, resumePosMs: 151000 }]);
assert.equal((await snapshot()).media.posMs, 151000, 'automatic late lock');
assert.equal(statuses.at(-1), '♪ 无时间轴15');
assert.equal((await snapshot()).lyric.trackOffset, 0, 'automatic recovery is not a saved correction');
sessions([{ ...kg, title: '新歌', resumeAtMs: now - 8000, resumePosMs: 149000 }]);
assert.equal((await snapshot()).media.posMs, 0, 'old position cannot follow a track change');
const display = (seconds, duration = 210) => {
  now += 1000;
  sessions([{ ...kg, title: '新歌', playerAtMs: now - 80, playerPosMs: seconds * 1000, playerEndMs: duration * 1000 }]);
};
display(88);
assert.equal((await snapshot()).media.clockSource, 'track', 'reject a single OCR reading');
display(89);
const timed = await snapshot();
assert.equal(timed.media.clockSource, 'display');
assert.ok(timed.media.posMs >= 89080 && timed.media.posMs < 90080);
assert.equal(timed.media.endMs, 210000);
display(163);
assert.ok((await snapshot()).media.posMs < 92000, 'one bad digit cannot seek');
display(90, 999);
display(91, 999);
assert.equal((await snapshot()).media.endMs, 210000, 'duration must remain consistent');
display(171);
display(172);
assert.equal(statuses.at(-1), '♪ 新歌17', 'seek follows two coherent observations');
// KuGou sometimes recognizes "00:32 / 03" without the last two digits.
const partial = (seconds, minutes = 3) => {
  now += 1000;
  sessions([{ ...kg, title: '新歌', playerAtMs: now - 80, playerPosMs: seconds * 1000, playerEndMinutes: minutes }]);
};
partial(30, 4);
partial(31);
assert.ok((await snapshot()).media.posMs > 173000, 'wrong minute or one partial cannot jump');
partial(32);
assert.equal((await snapshot()).media.posMs, 32580, 'two coherent elapsed labels use confirmed duration');
partial(33);
now += 6000;
sessions([{ ...kg, title: '新歌', resumeAtMs: now - 444, resumePosMs: 35041 }]);
assert.equal((await snapshot()).media.posMs, 39580, 'late resume file must not reverse the confirmed seek');
display(171);
display(172);
sessions([{ ...kg, title: '新歌', resumeAtMs: now, resumePosMs: 23000 }]);
assert.ok((await snapshot()).media.posMs > 172000, 'a fresh display has priority over a file');
display(23);
display(24);
assert.equal(statuses.at(-1), '♪ 新歌2');
now += 5000;
sessions([{ ...kg, title: '新歌', resumeAtMs: now, resumePosMs: 91000 }]);
assert.equal((await snapshot()).media.posMs, 91000, 'reacquire when player display disappears');
sessions([]);
partial(35);
partial(36);
assert.equal((await snapshot()).media.clockSource, 'waiting', 'partial labels cannot establish a new clock');
// QQ Music 22.61 replaced the title 1114 ms before replacing the timeline.
now += 10000;
const stopped = { ...idle, title: '曲目甲', updatedMs: now - 355, posMs: 214290, endMs: 215326 };
sessions([stopped]);
now += 811;
const rollover = { ...stopped, title: '曲目乙', playing: true, posMs: 215326 };
sessions([rollover]);
assert.equal((await snapshot()).media.posMs, 0, 'do not show the old ending on a new title');
assert.equal((await snapshot()).media.endMs, 0);
now += 500;
sessions([rollover]);
assert.equal((await snapshot()).media.posMs, 500);
now += 614;
sessions([{ ...rollover, updatedMs: now - 99, posMs: 1159, endMs: 218181 }]);
assert.equal((await snapshot()).media.posMs, 1159);
assert.equal((await snapshot()).media.clockSource, 'smtc');
sessions([]);
const cloud = { ...noClock, app: 'cloudmusic.exe', title: '云端' };
sessions([idle, cloud]);
assert.equal((await snapshot()).media.source, 'netease');
assert.equal((await snapshot()).media.clockSource, 'waiting');
const cloudStart = { ...cloud, windowSession: true, playStartMs: now - 91575, trackLengthMs: 191000 };
for (const bad of [{ playStartMs: now + 1 }, { playStartMs: now - 195000 }, { trackLengthMs: 0 }, { windowSession: false }]) {
  sessions([idle, { ...cloudStart, ...bad }]);
  assert.equal((await snapshot()).media.clockSource, 'waiting');
}
sessions([idle, cloudStart]);
assert.equal((await snapshot()).media.clockSource, 'cloud');
assert.equal((await snapshot()).media.posMs, 91575);
assert.equal((await snapshot()).media.endMs, 191000);
assert.equal(statuses.at(-1), '♪ 云端9');
sessions([{ ...cloudStart, playing: false }, idle]);
now += 5000;
sessions([cloudStart, idle]);
assert.equal((await snapshot()).media.posMs, 91575);
now += 220;
sessions([cloudStart]);
assert.equal((await snapshot()).media.posMs, 91795);
now += 100000;
assert.equal((await snapshot()).media.clockSource, 'waiting', 'an exhausted time estimate must not stick on the last line');
sessions([cloudStart]);
assert.equal(statuses.at(-1), '♪ 云端');
const bar = (barPosMs, extra = {}) => {
  now += 700;
  sessions([{ ...cloudStart, barAtMs: now - 80, barPosMs, ...extra }]);
};
bar(31000);
assert.equal((await snapshot()).media.clockSource, 'waiting', 'reject a lone bar reading');
bar(31700);
assert.equal((await snapshot()).media.clockSource, 'bar', 'recover from an exhausted start estimate');
assert.equal((await snapshot()).media.posMs, 31780);
sessions([{ ...cloudStart, posMs: 35120, endMs: 191000, updatedMs: now, barAtMs: now, barPosMs: 31800 }]);
assert.equal((await snapshot()).media.clockSource, 'smtc');
assert.equal((await snapshot()).media.posMs, 35120);
// Replay the two observed jumps with an unchanged playback event.
sessions([]);
const playingCloud = { ...cloudStart, playStartMs: now - 104000, trackLengthMs: 235505 };
sessions([playingCloud]);
assert.equal((await snapshot()).media.posMs, 104000);
bar(179000, playingCloud);
assert.equal((await snapshot()).media.clockSource, 'cloud');
bar(179680, playingCloud);
assert.equal((await snapshot()).media.posMs, 179760);
assert.equal(statuses.at(-1), '♪ 云端18');
bar(30000, playingCloud);
bar(30700, playingCloud);
assert.equal((await snapshot()).media.posMs, 30780);
assert.equal(statuses.at(-1), '♪ 云端3');
bar(95000, playingCloud);
bar(95000, playingCloud);
bar(95700, { ...playingCloud, barAtMs: now - 200 });
now += 2300;
bar(96400, { ...playingCloud, barAtMs: now - 1680 });
bar(97100, { ...playingCloud, trackLengthMs: 235805 });
bar(97800, { ...playingCloud, trackLengthMs: 235805 });
assert.equal((await snapshot()).media.posMs, 37280, 'frozen, stale, reordered or mismatched samples cannot seek');
sessions([{ ...playingCloud, playing: false }]);
now += 5000;
sessions([playingCloud]);
bar(98600, { ...playingCloud, barAtMs: now - 100 });
bar(100000, playingCloud);
assert.equal((await snapshot()).media.posMs, 38680, 'pause invalidates the previous pair');
bar(100700, playingCloud);
assert.equal((await snapshot()).media.posMs, 100780);
now += 13000;
assert.equal((await snapshot()).media.clockSource, 'coast');
now += 130000;
assert.equal((await snapshot()).media.clockSource, 'waiting', 'a bar clock also expires at the end');
// Join after the nominal end. Only the final target of rapid scrubbing is stable.
sessions([]);
sessions([playingCloud]);
assert.equal((await snapshot()).media.clockSource, 'waiting');
for (const pos of [141000, 10000, 79000]) {
  bar(pos, playingCloud);
  assert.equal((await snapshot()).media.clockSource, 'waiting');
}
bar(79700, playingCloud);
assert.equal((await snapshot()).media.posMs, 79780);
assert.equal(statuses.at(-1), '♪ 云端8');
// Playback continued while minimized. A late play event must not rewind the song.
const hidden = { ...cloud, windowSession: true, title: '后台换歌' };
sessions([hidden]);
now += 27000;
const restoredCloud = { ...hidden, playStartMs: now, trackLengthMs: 253735 };
sessions([restoredCloud]);
assert.equal((await snapshot()).media.clockSource, 'track');
assert.equal((await snapshot()).media.posMs, 27000);
bar(28900, restoredCloud);
bar(29600, restoredCloud);
assert.equal((await snapshot()).media.clockSource, 'bar');
assert.equal((await snapshot()).media.posMs, 29680);
// CloudMusic can keep the audio stream active for 20 seconds after pausing.
const silence = { ...restoredCloud, windowSilent: true };
bar(30300, silence);
bar(31000, silence);
assert.equal((await snapshot()).media.playing, true, 'silent but advancing music is still playing');
bar(31000, silence);
assert.equal((await snapshot()).media.playing, false, 'the playhead also stopped');
now += 18000;
sessions([silence]);
assert.equal((await snapshot()).media.posMs, 31000);
bar(31700, restoredCloud);
bar(32400, restoredCloud);
assert.equal((await snapshot()).media.playing, true);
bar(33100, restoredCloud);
assert.equal((await snapshot()).media.posMs, 33180);
bar(33100, restoredCloud);
assert.equal((await snapshot()).media.playing, true, 'frozen redraws alone cannot pause the clock');
bar(33100, silence);
bar(33100, silence);
assert.equal((await snapshot()).media.playing, false);
sessions([silence, { ...song, app: 'QQMusic', playing: true }]);
assert.equal((await snapshot()).media.source, 'qq', 'a paused audio stream cannot block a new player');
sessions([{ ...song, title: '慢请求' }]);
sessions([]);
release();
assert.equal((await snapshot()).lyric.status, 'idle');
await ask('lyric:search', { title: '独立检索' });
assert.equal((await snapshot()).media.title, '独立检索');
await ask('override:clear');
assert.equal((await snapshot()).media, null);
await settings({ providers: ['netease', 'qq'] });
const diagnosis = await ask('diagnose', { title: '检查词源' });
assert.deepEqual(diagnosis.attempts.map(a => a.provider).sort(), ['netease', 'qq']);
assert.ok(!JSON.stringify(diagnosis).includes('private'));
sessions([{ ...song, posMs: song.endMs - 5 }]);
now += 350;
assert.equal((await snapshot()).media.posMs, song.endMs);
const stats = await ask('cache:stats');
assert.ok(stats.entries > 0 && stats.offsets === 1);
db.exec('PRAGMA query_only = ON');
assert.equal((await settings({ translation: false })).persisted, false);
assert.equal((await snapshot()).settings.translation, false);
assert.equal((await ask('cache:clear')).ok, false);
assert.equal((await ask('lyric:calibrate', { reset: true })).ok, false);
assert.equal((await snapshot()).lyric.effectiveOffsetMs, 19004);
assert.deepEqual(await ask('cache:stats'), stats);
assert.deepEqual(pushes.findLast(m => m.type === 'cache').cache, stats);
db.exec('PRAGMA query_only = OFF');
assert.equal((await settings({ translation: true })).persisted, true);
const cleared = await ask('cache:clear');
assert.ok(cleared.ok && cleared.cache.entries === 0 && cleared.cache.offsets === 1);
assert.deepEqual(pushes.findLast(m => m.type === 'cache').cache, cleared.cache);
await c.dispose();
db.close();
console.log('PLAYBACK STATE TEST OK');
