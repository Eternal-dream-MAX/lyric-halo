import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { parseLrc, mergeTranslation } from '../lyric-halo/lib/lrc.mjs';
import { parseKrc } from '../lyric-halo/lib/krc.mjs';
import { pickBest } from '../lyric-halo/lib/match.mjs';
import { resolveLyrics, timelineIssue } from '../lyric-halo/lib/providers.mjs';

import { fillPercent } from '../lyric-halo/lib/highlight.mjs';

const track = { title: '风与帆', artist: '示例乐团', durationMs: 45000 };
const raw = Array.from({ length: 8 }, (_, i) => '[00:' + (i * 5) + '.00]段落' + i).join('\n');
const json = data => ({ status: 200, body: JSON.stringify(data) });
const fallback = () => json([{ trackName: track.title, artistName: track.artist, duration: 45, syncedLyrics: raw }]);
const search = () => json({ result: { songs: [{ id: 32, name: track.title, artists: [{ name: track.artist }], album: { picUrl: 'cover' } }] } });

const qqSearch = () => json({ data: { song: { itemlist: [
  { mid: 'other', name: track.title, singer: '另一位歌手' },
  { mid: 'a', name: track.title, singer: track.artist },
] } } });
const qqDetails = () => json({ data: [{ mid: 'a', interval: 45, album: { mid: 'album1', name: '新专辑' } }] });

test('QQ 建议列表按歌手选曲，曲目元数据缺失时仍可读取歌词', async () => {
  for (const success of [true, false]) {
    const fetch = async url => {
      if (url.includes('smartbox_new')) return qqSearch();
      if (!url.includes('songmid=a')) return { status: 500 };
      if (url.includes('fcg_play_single_song')) return success ? qqDetails() : { status: 503 };
      return json({ lyric: raw });
    };
    const result = await resolveLyrics(track, { providers: ['qq'], fetch });
    assert.equal(result.source.id, 'a');
    assert.equal(result.source.coverUrl, success ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000album1.jpg' : '');
    if (success) assert.equal(result.song.durationMs, 45000);
  }
});

test('逐行不模拟扫色，逐字可暂停在词间空隙，非 BMP 字符只计一次', () => {
  const line = { words: [{ text: '星', t: 0, d: 400 }, { text: '🎵', t: 600, d: 400 }] };
  assert.equal(fillPercent({ text: '原文' }, 100), 100);
  assert.deepEqual([0, 200, 500, 800, 1000].map(t => fillPercent(line, t)), [0, 25, 50, 75, 100]);
});

test('逐字 LRC 以标签作为下一个词的起点，末尾标签给出结束时间', () => {
  const { lines } = parseLrc('[00:02.50]<00:02.60>星<00:03.90> 光<00:05.10>');
  assert.deepEqual(lines[0].words, [{ t: 2600, d: 1300, text: '星' }, { t: 3900, d: 1200, text: ' 光' }]);
  assert.equal(lines[0].end, 5100);
});

test('重复副歌的整行词时间轴一起平移，未给尾标时收束到下一行', () => {
  const { lines } = parseLrc('[00:01.00][00:10.00]春<00:01.20>风\n[00:12.00]远行\n[offset:100]');
  assert.deepEqual(lines.map(l => l.t), [900, 9900, 11900]);
  assert.deepEqual(lines[1].words, [{ t: 9900, d: 200, text: '春' }, { t: 10100, d: 1800, text: '风' }]);
});

test('增强标签倒序时保留文字、降级为逐行', () => {
  const [line] = parseLrc('[00:02.50]<00:03.00>Café <00:02.60>🎧').lines;
  assert.equal(line.text, 'Café 🎧');
  assert.equal(line.words, null);
});

test('YRC 保留和声括号和标点，并正确区分绝对时间与 KRC 相对时间', () => {
  const yrc = parseLrc('[2500,900](2500,300,0)沙 (2600,800,0)(hey!)').lines[0];
  assert.equal(yrc.text, '沙 (hey!)');
  assert.equal(yrc.words[1].t, 2600);
  const krc = parseKrc('[2500,900]<0,300,0>沙 <100,800,0>(hey!)').lines[0];
  assert.deepEqual(krc, yrc);
});

test('同时间双语歌词合为一行，缺少歌手元数据时保留包含歌名的歌词', () => {
  const { lines } = parseLrc('[ti:风]\n[00:01]风还在吹\n[00:05]Morning light\n[00:05]晨光');
  assert.deepEqual(lines.map(l => [l.text, l.tr]), [['风还在吹', undefined], ['Morning light', '晨光']]);
});

test('翻译按时间一一配对，精确优先，忽略重复原文和无译文占位符', () => {
  const { lines } = parseLrc('[00:01.0]A\n[00:01.1]B\n[00:02]C\n[00:03]D\n[00:04]E');
  mergeTranslation(lines, '[00:01.10]乙\n[00:02]//\n[00:03]D\n[00:04.08]戊');
  assert.deepEqual(lines.map(l => l.tr), [undefined, '乙', undefined, undefined, '戊']);
});

test('酷狗翻译按原始行号对应，过滤制作人行不会错位，坏元数据不影响原文', () => {
  const language = Buffer.from(JSON.stringify({ content: [{ type: 1, lyricContent: [[''], ['归航'], ['回家']] }] })).toString('base64');
  const body = '\n[0,1000]<0,1000,0>制作人：A\n[1200,3000]<0,3000,0>Return\n[5000,1000]Home';
  const { lines } = parseKrc('[language:' + language + ']' + body);
  assert.deepEqual(lines.map(l => [l.text, l.tr]), [['Return', '归航'], ['Home', '回家']]);
  assert.equal(parseKrc('[language:oops]' + body).lines.length, 2);
});

test('去除酷狗早期标题与合声、录混工程人员，保留正文同名短语', () => {
  const raw = '[ti:风 (片尾曲)]\n[ar:乐团 (Band)]\n[0,400]乐团 - 风\n[500,500]合声：甲\n'
    + '[1200,500]合声编写：乙\n[2100,500]录音工程：丙\n[2800,500]混音工程：丁\n[3600,900]风 - 还在吹';
  assert.deepEqual(parseKrc(raw).lines.map(l => l.text), ['风 - 还在吹']);
});

test('歌手冲突的同名曲不可自动命中，保留合唱者顺序变化和全角文本', () => {
  assert.equal(pickBest(track, [{ ...track, artist: '无关歌手' }]), null);
  const duet = { title: 'Ｓｔａｒ', artist: '甲 / 乙' };
  assert.equal(pickBest(duet, [{ title: 'Star', artist: '乙 & 甲' }])?.title, 'Star');
});

test('同名现场版、混音版和原唱版本优先匹配对应版本', () => {
  const live = { ...track, title: '风与帆 (Live)' };
  const remix = { ...track, title: '风与帆 (Remix)' };
  assert.equal(pickBest(live, [track, remix, live]).title, live.title);
  assert.equal(pickBest(track, [remix, live, track]).title, track.title);
});

test('保留带括号的别名和合唱歌手，区分伴奏与人声版', () => {
  assert.ok(pickBest(track, [{ ...track, artist: 'The Group (示例乐团)' }]));
  assert.ok(pickBest(track, [{ ...track, artist: '示例乐团 feat. 访客' }]));
  assert.equal(pickBest(track, [{ ...track, title: '风与帆 (伴奏)' }]), null);
});

test('首选和备用源都失败时返回完整失败记录，禁用词源不发请求', async () => {
  const seen = [];
  const fetch = async url => { seen.push(new URL(url).hostname); return { status: 500 }; };
  const task = resolveLyrics(track, { providers: ['qq'], prefer: 'qq', fetch });
  await assert.rejects(task, err => err.attempts.length === 2 && err.attempts[1].fallback);
  assert.deepEqual(seen, ['c.y.qq.com', 'lrclib.net']);
});

test('短曲可以只有数行，长曲的单行提示不能充当歌词', () => {
  const clip = parseLrc('[00:01]短\n[00:06]曲\n[00:11]收尾');
  assert.equal(timelineIssue(clip, { durationMs: 18000 }), null);
  assert.ok(timelineIssue(parseLrc('[02:01]暂无歌词'), { durationMs: 180000 }));
});

test('首选源是最后一个失败的源时仍会执行 LRCLIB 回退，一次且有结果', async () => {
  const seen = [];
  const fetch = async url => {
    seen.push(new URL(url).hostname);
    return url.includes('lrclib.net') ? fallback() : { status: 503 };
  };
  const result = await Promise.race([resolveLyrics(track, { fetch, providers: ['qq'], prefer: 'qq' }), delay(250)]);
  assert.equal(result?.provider, 'lrclib');
  assert.deepEqual(seen, ['c.y.qq.com', 'lrclib.net']);
  assert.equal(result.attempts[0].error, 'HTTP 503');
});

test('首选已失败时立即使用成功的其他源，不再等待未决的宽限计时器', async () => {
  const fetch = async url => {
    if (url.includes('qq.com')) throw new Error('offline');
    if (url.includes('/search/')) return search();
    return json({ lrc: { lyric: raw }, yrc: { lyric: 'bad data' }, tlyric: { lyric: '[00:00]//' } });
  };
  const task = resolveLyrics(track, { providers: ['qq', 'netease'], prefer: 'qq', fetch, affinityGraceMs: 500 });
  const result = await Promise.race([task, delay(200)]);
  assert.equal(result?.provider, 'netease');
  assert.equal(result.hasTranslation, false);
});

test('网易逐字与翻译时间轴偏差较大时，根据同一首歌的逐行原文匹配译文', async () => {
  const yrc = Array.from({ length: 8 }, (_, i) => {
    const t = i * 5000 + 450;
    return '[' + t + ',1600](' + t + ',1600,0)段落' + i;
  }).join('\n');
  const fetch = async url => url.includes('/search/') ? search()
    : json({ yrc: { lyric: yrc }, lrc: { lyric: raw }, tlyric: { lyric: '[00:05]Second verse' } });
  const result = await resolveLyrics(track, { providers: ['netease'], fetch });
  assert.equal(result.wordLevel, true);
  assert.equal(result.lines[1].t, 5450);
  assert.equal(result.lines[1].tr, 'Second verse');
  assert.equal(result.hasTranslation, true);
});

test('首选成功时不被提前到达的结果抢占，准确模式分数不超过 100%', async () => {
  const fetch = async url => {
    if (url.includes('smartbox_new')) return qqSearch();
    if (url.includes('fcg_play_single_song')) return qqDetails();
    if (url.includes('qq.com')) { await delay(20); return json({ lyric: raw }); }
    if (url.includes('/search/')) return search();
    return json({ lrc: { lyric: raw } });
  };
  for (const mode of ['fast', 'accurate']) {
    const result = await resolveLyrics(track, { providers: ['qq', 'netease'], prefer: 'qq', fetch, mode });
    assert.equal(result.provider, 'qq');
    assert.ok(result.matchScore <= 1);
  }
});

test('准确模式下两个满分匹配优先选择逐字歌词', async () => {
  const fetch = async url => {
    if (url.includes('smartbox_new')) return qqSearch();
    if (url.includes('fcg_play_single_song')) return qqDetails();
    if (url.includes('qq.com')) return json({ lyric: raw });
    if (url.includes('/search/')) {
      await delay(15);
      return json({ result: { songs: [{ id: 32, name: track.title, artists: [{ name: track.artist }], duration: 45000 }] } });
    }
    return json({ lrc: { lyric: raw.replace('段落0', '段<00:01>落0') } });
  };
  const result = await resolveLyrics(track, { providers: ['qq', 'netease'], fetch, mode: 'accurate' });
  assert.equal(result.provider, 'netease');
  assert.ok(result.wordLevel);
});

test('直取 ID 也须校验时间轴，失败时重搜；禁用词源不可直取', async () => {
  const known = { ...track, provider: 'netease', id: 1, coverUrl: 'cover' };
  const seen = [];
  const fetch = async url => {
    seen.push(url);
    if (url.includes('/search/')) return search();
    if (url.includes('lrclib.net')) return fallback();
    if (url.includes('qq.com')) return { status: 404 };
    return json({ lrc: { lyric: url.includes('id=1&') ? '[00:01]占位' : raw } });
  };
  const result = await resolveLyrics(track, { providers: ['netease'], known, fetch });
  assert.equal(result.lines.length, 8);
  assert.equal(result.attempts[0].direct, true);
  assert.equal(result.attempts[0].ok, false);
  seen.length = 0;
  await resolveLyrics(track, { providers: ['qq'], known, fetch });
  assert.ok(seen.every(url => !url.includes('163.com')));
});

test('切歌中断停止后续搜索和兜底', async () => {
  const ctrl = new AbortController();
  const seen = [];
  const fetch = async (url, init) => {
    seen.push(url);
    ctrl.abort();
    init.signal.throwIfAborted();
    return { status: 503 };
  };
  await assert.rejects(resolveLyrics(track, { fetch, signal: ctrl.signal, providers: ['netease'] }), { name: 'AbortError' });
  assert.equal(seen.length, 1);
});

test('诊断模式会收齐慢源，正常竞速返回后统计保持稳定', async () => {
  const fetch = async url => {
    if (url.includes('qq.com')) { await delay(490); return { status: 429 }; }
    if (url.includes('/search/')) return search();
    return json({ lrc: { lyric: raw } });
  };
  const opts = { fetch, providers: ['netease', 'qq'] };
  const fast = await resolveLyrics(track, opts);
  const all = await resolveLyrics(track, { ...opts, mode: 'accurate', diagnose: true });
  assert.deepEqual(all.attempts.map(a => a.provider), ['netease', 'qq']);
  assert.equal(fast.attempts.length, 1);
});
