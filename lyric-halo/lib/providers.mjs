import { cleanName, pickBest, scoreCandidate } from './match.mjs';
import { mergeTranslation, parseLrc } from './lrc.mjs';
import { decodeKrc, parseKrc } from './krc.mjs';

function neteaseCover(url) {
  if (!url) return '';
  return url.includes('?') ? url : `${url}?param=300y300`;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function withTimeout(ms, signal) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function getJson(fetchImpl, url, init = {}, timeoutMs = 2600, signal) {
  const started = performance.now();
  const res = await fetchImpl(url, { ...init, signal: withTimeout(timeoutMs, signal) });
  const status = Number(res?.status) || 0;
  const ok = typeof res?.ok === 'boolean' ? res.ok : status >= 200 && status < 300;
  const body = typeof res?.text === 'function' ? await res.text() : String(res?.body ?? '');
  const elapsed = Math.round(performance.now() - started);
  if (!ok) throw new Error(`HTTP ${status || '?'} ${url}`);
  const trimmed = body.trim();
  if (!trimmed) throw new Error('empty response');
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const open = trimmed.indexOf('(');
    const close = trimmed.lastIndexOf(')');
    if (open >= 0 && close > open) return { json: JSON.parse(trimmed.slice(open + 1, close)), elapsed };
    throw new Error('non-json response');
  }
  return { json: JSON.parse(trimmed), elapsed };
}

function finish(provider, song, parsed, ctx, timings, extra = {}) {
  if (!parsed.lines.length) throw new Error('lyric has no timeline');
  return {
    provider,
    song,
    lines: parsed.lines,
    meta: parsed.meta || {},
    wordLevel: Boolean(parsed.wordLevel || parsed.lines.some(line => line.words?.length)),
    hasTranslation: Boolean(extra.hasTranslation),
    timings,
    source: extra.source || { provider, id: song.id, title: song.title, artist: song.artist, durationMs: song.durationMs },
  };
}

/* ── NetEase ─────────────────────────────────────────────── */

const netease = {
  id: 'netease',
  label: '网易云音乐',
  color: '#e6404a',

  async search(want, ctx) {
    const q = encodeURIComponent([want.title, want.artist].filter(Boolean).join(' '));
    const headers = { Referer: 'https://music.163.com/', 'User-Agent': UA };
    let json;
    let elapsed;
    try {
      ({ json, elapsed } = await getJson(
        ctx.fetch,
        `https://music.163.com/api/search/get?s=${q}&type=1&limit=10&offset=0`,
        { headers },
        ctx.timeoutMs,
        ctx.signal,
      ));
    } catch {
      ({ json, elapsed } = await getJson(
        ctx.fetch,
        `https://music.163.com/api/cloudsearch/pc?s=${q}&type=1&limit=10&offset=0`,
        { headers },
        ctx.timeoutMs,
        ctx.signal,
      ));
    }
    let songs = json?.result?.songs ?? [];
    if (!songs.length) {
      const fallback = await getJson(
        ctx.fetch,
        `https://music.163.com/api/cloudsearch/pc?s=${q}&type=1&limit=10&offset=0`,
        { headers },
        ctx.timeoutMs,
        ctx.signal,
      );
      songs = fallback.json?.result?.songs ?? [];
      elapsed += fallback.elapsed;
    }
    return {
      elapsed,
      candidates: songs.map(song => ({
        id: String(song.id),
        title: cleanName(song.name),
        artist: cleanName((song.artists || song.ar || []).map(a => a.name).join('/')),
        durationMs: song.duration ?? song.dt ?? 0,
        album: cleanName(song.album?.name || song.al?.name || ''),
        coverUrl: neteaseCover(song.album?.picUrl || song.al?.picUrl || ''),
      })),
    };
  },

  async byId(song, ctx, searchMs = 0) {
    const started = performance.now();
    const headers = { Referer: 'https://music.163.com', 'User-Agent': UA };
    const detailPromise = song.coverUrl ? Promise.resolve(null) : getJson(
      ctx.fetch,
      `https://music.163.com/api/song/detail?ids=[${encodeURIComponent(song.id)}]`,
      { headers },
      ctx.timeoutMs,
      ctx.signal,
    ).catch(() => null);
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://music.163.com/api/song/lyric?id=${song.id}&lv=-1&kv=-1&tv=-1&rv=-1&yv=-1`,
      { headers },
      ctx.timeoutMs,
      ctx.signal,
    );
    let coverUrl = song.coverUrl || '';
    if (!coverUrl) {
      const detail = await detailPromise;
      coverUrl = neteaseCover(detail?.json?.songs?.[0]?.album?.picUrl || '');
    }
    const yrc = json?.yrc?.lyric;
    const lrc = json?.lrc?.lyric;
    const raw = yrc || lrc;
    if (!raw) throw new Error('lyric is empty');
    const parsed = parseLrc(raw, { offsetMs: ctx.offsetMs });
    if (json?.tlyric?.lyric) mergeTranslation(parsed.lines, json.tlyric.lyric);
    return finish('netease', song, parsed, ctx, {
      searchMs,
      lyricMs: Math.round(performance.now() - started),
      totalMs: searchMs + Math.round(performance.now() - started),
    }, {
      hasTranslation: Boolean(json?.tlyric?.lyric),
      source: { provider: 'netease', id: song.id, title: song.title, artist: song.artist, durationMs: song.durationMs, coverUrl },
    });
  },

  async resolve(want, ctx) {
    const { candidates, elapsed } = await this.search(want, ctx);
    const best = pickBest(want, candidates);
    if (!best) throw new Error('no match');
    return this.byId(best, ctx, elapsed);
  },
};

/* ── QQ Music ────────────────────────────────────────────── */

const qq = {
  id: 'qq',
  label: 'QQ 音乐',
  color: '#31c27c',

  async search(want, ctx) {
    const q = encodeURIComponent([want.title, want.artist].filter(Boolean).join(' '));
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${q}&format=json&n=10&p=1&cr=1&g_tk=5381`,
      { headers: { Referer: 'https://y.qq.com/', 'User-Agent': UA } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const songs = json?.data?.song?.list ?? [];
    return {
      elapsed,
      candidates: songs.map(song => ({
        id: song.songmid ?? String(song.songid ?? ''),
        songId: song.songid,
        title: cleanName(song.songname),
        artist: cleanName((song.singer || []).map(a => a.name).join('/')),
        durationMs: (song.interval || 0) * 1000,
        album: cleanName(song.albumname || ''),
        albumMid: song.albummid,
        coverUrl: song.albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${song.albummid}.jpg` : '',
      })).filter(song => song.id),
    };
  },

  async byId(song, ctx, searchMs = 0) {
    const started = performance.now();
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(song.id)}&format=json&nobase64=1&g_tk=5381`,
      { headers: { Referer: 'https://y.qq.com/portal/player.html', 'User-Agent': UA } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const raw = typeof json?.lyric === 'string' ? json.lyric : '';
    if (!raw) throw new Error('lyric is empty');
    const parsed = parseLrc(raw, { offsetMs: ctx.offsetMs });
    if (json?.trans) mergeTranslation(parsed.lines, json.trans);
    return finish('qq', song, parsed, ctx, {
      searchMs,
      lyricMs: Math.round(performance.now() - started),
      totalMs: searchMs + Math.round(performance.now() - started),
    }, {
      hasTranslation: Boolean(json?.trans),
      source: { provider: 'qq', id: song.id, title: song.title, artist: song.artist, durationMs: song.durationMs, coverUrl: song.coverUrl || '' },
    });
  },

  async resolve(want, ctx) {
    const { candidates, elapsed } = await this.search(want, ctx);
    const best = pickBest(want, candidates);
    if (!best) throw new Error('no match');
    return this.byId(best, ctx, elapsed);
  },
};

/* ── Kugou ───────────────────────────────────────────────── */

async function kugouLrc(source, ctx) {
  const started = performance.now();
  const base = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(source.id)}&accesskey=${encodeURIComponent(source.accesskey)}&charset=utf8`;
  try {
    const { json } = await getJson(ctx.fetch, `${base}&fmt=krc`, { headers: { 'User-Agent': UA } }, ctx.timeoutMs, ctx.signal);
    if (json?.content) {
      const text = decodeKrc(json.content);
      const parsed = parseKrc(text, { offsetMs: ctx.offsetMs });
      if (parsed.lines.length) return { parsed, elapsed: Math.round(performance.now() - started) };
    }
  } catch {
    // fall through to standard LRC
  }
  const { json } = await getJson(ctx.fetch, `${base}&fmt=lrc`, { headers: { 'User-Agent': UA } }, ctx.timeoutMs, ctx.signal);
  const raw = json?.content ? Buffer.from(json.content, 'base64').toString('utf8') : '';
  if (!raw) throw new Error('lyric is empty');
  return { parsed: parseLrc(raw, { offsetMs: ctx.offsetMs }), elapsed: Math.round(performance.now() - started) };
}

const kugou = {
  id: 'kugou',
  label: '酷狗音乐',
  color: '#2ba4f7',

  async search(want, ctx) {
    const q = encodeURIComponent([want.title, want.artist].filter(Boolean).join(' '));
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://songsearch.kugou.com/song_search_v2?keyword=${q}&page=1&pagesize=10&platform=WebFilter&tag=em&filter=2&iscorrection=1&privilege_filter=0`,
      { headers: { 'User-Agent': UA } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const lists = json?.data?.lists ?? json?.data?.info ?? [];
    return {
      elapsed,
      candidates: lists.map(song => ({
        id: song.FileHash,
        title: cleanName(song.SongName),
        artist: cleanName(song.SingerName),
        durationMs: (song.Duration || 0) * 1000,
        album: cleanName(song.AlbumName || ''),
        coverUrl: typeof song.Image === 'string'
          ? song.Image.replace('{size}', '240').replace(/^http:/, 'https:')
          : '',
      })).filter(song => song.id),
    };
  },

  async matchLyric(song, ctx) {
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=${Math.round((song.durationMs || 0) / 1000)}&hash=${encodeURIComponent(song.id)}`,
      { headers: { 'User-Agent': UA } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const candidates = (json?.candidates || []).map(item => ({
      id: item.id,
      accesskey: item.accesskey,
      title: cleanName(item.song),
      artist: cleanName(item.singer),
      durationMs: item.duration || 0,
    }));
    const picked = pickBest(song, candidates, 0.5) || candidates[0];
    if (!picked) throw new Error('no lyric candidate');
    return { picked, elapsed };
  },

  async byId(source, ctx, searchMs = 0) {
    const { parsed, elapsed } = await kugouLrc(source, ctx);
    return finish('kugou', source, parsed, ctx, {
      searchMs,
      lyricMs: elapsed,
      totalMs: searchMs + elapsed,
    }, {
      hasTranslation: false,
      source: {
        provider: 'kugou',
        id: source.id,
        accesskey: source.accesskey,
        title: source.title,
        artist: source.artist,
        durationMs: source.durationMs,
        coverUrl: source.coverUrl || '',
      },
    });
  },

  async resolve(want, ctx) {
    const { candidates, elapsed } = await this.search(want, ctx);
    const best = pickBest(want, candidates);
    if (!best) throw new Error('no match');
    const matched = await this.matchLyric(best, ctx);
    const source = {
      ...best,
      id: matched.picked.id,
      accesskey: matched.picked.accesskey,
      title: matched.picked.title || best.title,
      artist: matched.picked.artist || best.artist,
    };
    return this.byId(source, ctx, elapsed + matched.elapsed);
  },
};


const lrclib = {
  id: 'lrclib',
  label: 'LRCLIB',
  color: '#6b7280',

  async resolve(want, ctx) {
    const q = encodeURIComponent([want.title, want.artist].filter(Boolean).join(' '));
    const { json, elapsed } = await getJson(
      ctx.fetch,
      `https://lrclib.net/api/search?q=${q}`,
      { headers: { 'User-Agent': 'lyric-halo/1.4.0 (https://xiaosiai.cn)' } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const list = Array.isArray(json) ? json : [];
    const candidates = list
      .filter(item => item?.syncedLyrics)
      .map(item => ({
        id: String(item.id || ''),
        title: cleanName(item.trackName),
        artist: cleanName(item.artistName),
        album: cleanName(item.albumName),
        durationMs: Math.round((Number(item.duration) || 0) * 1000),
        syncedLyrics: item.syncedLyrics,
      }));
    const best = pickBest(want, candidates);
    if (!best) throw new Error('no match');
    const parsed = parseLrc(best.syncedLyrics, { offsetMs: ctx.offsetMs });
    if (!parsed.lines.length) throw new Error('lyric has no timeline');
    return finish('lrclib', best, parsed, ctx, {
      searchMs: elapsed,
      lyricMs: 0,
      totalMs: elapsed,
    }, {
      hasTranslation: false,
      source: { provider: 'lrclib', id: best.id, title: best.title, artist: best.artist, durationMs: best.durationMs, album: best.album, coverUrl: '' },
    });
  },
};

export const PROVIDERS = { netease, qq, kugou, lrclib };
export const PROVIDER_ORDER = ['netease', 'qq', 'kugou'];

export function providerLabel(id) {
  return PROVIDERS[id]?.label ?? id;
}

export function timelineIssue(result, want) {
  const lines = result.lines || [];
  if (!lines.length) return 'empty timeline';
  const span = lines[lines.length - 1].end || 0;
  if (lines.length < 6 && (!want.durationMs || want.durationMs < 60000)) return 'too few lines';
  if (span < 20000) return 'timeline too short';
  if (want.durationMs > 60000 && span < want.durationMs * 0.45) return 'timeline far shorter than track';
  if (want.durationMs > 60000 && span > want.durationMs * 1.35) return 'timeline longer than track';
  for (let i = 1; i < lines.length; i++) if (lines[i].t < lines[i - 1].t - 5) return 'timeline not monotonic';
  return null;
}

function score(result, want) {
  const base = scoreCandidate(want, result.song);
  return Math.min(1, base + (result.wordLevel ? 0.02 : 0));
}

/**
 * Resolve lyrics. `mode: 'accurate'` runs all providers and keeps the best match;
 * the default races them and returns the first timeline that passes the quality gate.
 */
export async function resolveLyrics(want, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const enabled = (options.providers?.length ? options.providers : PROVIDER_ORDER).filter(id => PROVIDERS[id]);
  const timeoutMs = options.timeoutMs ?? 2800;
  const accurate = options.mode === 'accurate';
  const attempts = [];
  const baseCtx = { fetch: fetchImpl, timeoutMs, offsetMs: options.offsetMs || 0 };
  // Source affinity: when a platform's own player is the media source, its lyric file is
  // the one the user is reading inside that app, so its line boundaries are ground truth.
  const prefer = options.prefer && enabled.includes(options.prefer) ? options.prefer : null;
  const affinityGraceMs = Number(options.affinityGraceMs ?? 900);

  if (options.known?.provider && PROVIDERS[options.known.provider]) {
    const provider = PROVIDERS[options.known.provider];
    try {
      const started = performance.now();
      const result = await provider.byId(options.known, { ...baseCtx, signal: options.signal }, 0);
      attempts.push({ provider: provider.id, ok: true, ms: Math.round(performance.now() - started), direct: true });
      return { ...result, attempts };
    } catch (error) {
      attempts.push({ provider: provider.id, ok: false, ms: 0, direct: true, error: String(error?.message || error) });
    }
  }

  if (accurate) {
    return new Promise((resolve, reject) => {
      const results = [];
      let pending = enabled.length;
      let timer = null;
      let done = false;

      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (!results.length) {
          const fbStarted = performance.now();
          PROVIDERS.lrclib.resolve(want, { ...baseCtx, signal: options.signal })
            .then(result => {
              const issue = timelineIssue(result, want);
              if (issue) throw new Error(issue);
              attempts.push({ provider: 'lrclib', ok: true, ms: Math.round(performance.now() - fbStarted), fallback: true });
              resolve({ ...result, attempts });
            })
            .catch(error => {
              attempts.push({ provider: 'lrclib', ok: false, ms: Math.round(performance.now() - fbStarted), fallback: true, error: String(error?.message || error) });
              reject(Object.assign(new Error('all providers failed'), { attempts }));
            });
          return;
        }
        results.sort((a, b) =>
          b.matchScore - a.matchScore ||
          Number(b.result.wordLevel) - Number(a.result.wordLevel) ||
          a.ms - b.ms);
        resolve({ ...results[0].result, attempts });
      };

      if (!enabled.length) {
        reject(new Error('no providers enabled'));
        return;
      }

      enabled.forEach((id, index) => {
        const provider = PROVIDERS[id];
        const started = performance.now();
        provider.resolve(want, { ...baseCtx, signal: options.signal })
          .then(result => {
            const issue = timelineIssue(result, want);
            if (issue) throw new Error(issue);
            const ms = Math.round(performance.now() - started);
            const matchScore = Math.max(0, score(result, want) + (prefer && id === prefer ? 0.06 : 0));
            attempts.push({ provider: id, ok: true, ms, matchScore: Number(matchScore.toFixed(3)) });
            results.push({ result: { ...result, matchScore }, matchScore, ms });
            if (!timer) timer = setTimeout(finish, 450);
          })
          .catch(error => {
            attempts.push({ provider: id, ok: false, ms: Math.round(performance.now() - started), error: String(error?.message || error) });
          })
          .finally(() => {
            pending -= 1;
            if (pending === 0) finish();
          });
      });
    });
  }

  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let settled = false;
    let failed = 0;
    let held = null;
    let graceTimer = null;

    const fallbackToLrclib = () => {
      if (settled) return;
      const fallback = PROVIDERS.lrclib;
      if (!fallback) {
        settled = true;
        reject(Object.assign(new Error('all providers failed'), { attempts }));
        return;
      }
      const fbStarted = performance.now();
      fallback.resolve(want, { ...baseCtx, signal: controller.signal })
        .then(result => {
          const issue = timelineIssue(result, want);
          if (issue) throw new Error(issue);
          attempts.push({ provider: 'lrclib', ok: true, ms: Math.round(performance.now() - fbStarted), fallback: true });
          if (settled) return;
          settled = true;
          resolve({ ...result, attempts });
        })
        .catch(error => {
          attempts.push({ provider: 'lrclib', ok: false, ms: Math.round(performance.now() - fbStarted), fallback: true, error: String(error?.message || error) });
          if (settled) return;
          settled = true;
          reject(Object.assign(new Error('all providers failed'), { attempts }));
        });
    };

    const accept = result => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      graceTimer = null;
      controller.abort();
      resolve({ ...result, attempts });
    };

    const releaseHeld = () => {
      if (!held) return;
      const result = held;
      held = null;
      accept(result);
    };

    for (const id of enabled) {
      const provider = PROVIDERS[id];
      const started = performance.now();
      provider.resolve(want, { ...baseCtx, signal: controller.signal })
        .then(result => {
          const issue = timelineIssue(result, want);
          if (issue) throw new Error(issue);
          const ms = Math.round(performance.now() - started);
          attempts.push({ provider: id, ok: true, ms, timings: result.timings });
          if (settled) return;
          if (!prefer || id === prefer) {
            accept(result);
            return;
          }
          // Hold the race winner briefly so the playing platform's own lyrics can win.
          if (!held) held = result;
          if (!graceTimer) graceTimer = setTimeout(releaseHeld, affinityGraceMs);
        })
        .catch(error => {
          attempts.push({ provider: id, ok: false, ms: Math.round(performance.now() - started), error: String(error?.message || error) });
          failed += 1;
          if (id === prefer) {
            releaseHeld();
            return;
          }
          if (failed === enabled.length && !settled) fallbackToLrclib();
        });
    }
    if (!enabled.length) reject(new Error('no providers enabled'));
  });
}
