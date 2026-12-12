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
  signal?.throwIfAborted();
  const res = await fetchImpl(url, { ...init, timeoutMs, signal: withTimeout(timeoutMs, signal) });
  signal?.throwIfAborted();
  const status = Number(res?.status) || 0;
  const ok = typeof res?.ok === 'boolean' ? res.ok : status >= 200 && status < 300;
  const body = typeof res?.text === 'function' ? await res.text() : String(res?.body ?? '');
  const elapsed = Math.round(performance.now() - started);
  if (!ok) throw new Error(`HTTP ${status || '?'}`);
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
    hasTranslation: parsed.lines.some(line => line.tr),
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
    const started = performance.now();
    const primary = await getJson(
      ctx.fetch,
      `https://music.163.com/api/search/get?s=${q}&type=1&limit=10&offset=0`,
      { headers },
      ctx.timeoutMs,
      ctx.signal,
    ).catch(() => null);
    let songs = primary?.json?.result?.songs ?? [];
    if (!songs.length) {
      const fallback = await getJson(
        ctx.fetch,
        `https://music.163.com/api/cloudsearch/pc?s=${q}&type=1&limit=10&offset=0`,
        { headers },
        ctx.timeoutMs,
        ctx.signal,
      );
      songs = fallback.json?.result?.songs ?? [];
    }
    return {
      elapsed: Math.round(performance.now() - started),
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
    if (!yrc && !lrc) throw new Error('lyric is empty');
    const timed = yrc && parseLrc(yrc, ctx);
    const plain = lrc && parseLrc(lrc, ctx);
    const parsed = timed && (!plain || !timelineIssue(timed, song)) ? timed : plain;
    if (parsed === timed && json?.ytlrc?.lyric) mergeTranslation(parsed.lines, json.ytlrc.lyric, ctx);
    const translation = json?.tlyric?.lyric;
    if (translation) {
      // NetEase translations often use the LRC clock, not the YRC word clock.
      if (parsed === timed && plain) {
        mergeTranslation(plain.lines, translation, ctx);
        for (const line of timed.lines) {
          if (line.tr) continue;
          const original = plain.lines.find(l => l.tr && l.text === line.text && Math.abs(l.t - line.t) < 2000);
          if (original) line.tr = original.tr;
        }
      }
      mergeTranslation(parsed.lines, translation, ctx);
    }
    return finish('netease', song, parsed, ctx, {
      searchMs,
      lyricMs: Math.round(performance.now() - started),
      totalMs: searchMs + Math.round(performance.now() - started),
    }, {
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
      `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=${q}&format=json`,
      { headers: { Referer: 'https://y.qq.com/', 'User-Agent': UA } },
      ctx.timeoutMs,
      ctx.signal,
    );
    const songs = json?.data?.song?.itemlist ?? [];
    return {
      elapsed,
      candidates: songs.map(song => ({
        id: song.mid,
        title: cleanName(song.name),
        artist: cleanName(song.singer),
      })).filter(song => song.id),
    };
  },

  async byId(song, ctx, searchMs = 0) {
    const started = performance.now();
    // Suggestions have no album or duration. A missing cover must not discard good lyrics.
    const metadata = song.coverUrl ? null : getJson(
      ctx.fetch,
      `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${encodeURIComponent(song.id)}&format=json`,
      { headers: { Referer: 'https://y.qq.com/', 'User-Agent': UA } },
      Math.min(ctx.timeoutMs, 750),
      ctx.signal,
    ).then(res => res.json?.data?.[0]).catch(() => null);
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
    if (json?.trans) mergeTranslation(parsed.lines, json.trans, ctx);
    const detail = await metadata;
    if (detail?.mid === song.id) {
      const album = detail.album;
      song = { ...song, durationMs: (detail.interval || 0) * 1000, album: cleanName(album?.name),
        coverUrl: album?.mid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${album.mid}.jpg` : '' };
    }
    return finish('qq', song, parsed, ctx, {
      searchMs,
      lyricMs: Math.round(performance.now() - started),
      totalMs: searchMs + Math.round(performance.now() - started),
    }, {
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
    const picked = pickBest(song, candidates, 0.5);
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
  const duration = Number(want.durationMs);
  if (lines.length < (duration > 0 && duration < 30000 ? 2 : 3)) return 'too few lines';
  if (span < (duration > 0 ? duration * 0.45 : 20000)) return 'timeline too short';
  if (duration > 0 && span > Math.max(duration * 1.35, duration + 6000)) return 'timeline longer than track';
  for (let i = 1; i < lines.length; i++) if (lines[i].t < lines[i - 1].t - 5) return 'timeline not monotonic';
  return null;
}

function score(result, want) {
  const base = scoreCandidate(want, result.song);
  return Math.min(1, base + (result.wordLevel ? 0.02 : 0));
}

/** Fast mode holds its first result only while the player's own source is pending. */
export async function resolveLyrics(want, options = {}) {
  const enabled = (options.providers?.length ? options.providers : PROVIDER_ORDER).filter(id => PROVIDERS[id]);
  if (!enabled.length) throw new Error('no providers enabled');
  options.signal?.throwIfAborted();
  const prefer = enabled.includes(options.prefer) ? options.prefer : null;
  const accurate = options.mode === 'accurate' || options.diagnose;
  const attempts = [];
  const controller = new AbortController();
  const ctx = {
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: options.timeoutMs ?? 2800,
    offsetMs: options.offsetMs || 0,
    signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal,
  };

  async function attempt(id, flags = {}) {
    const started = performance.now();
    const info = { provider: id, ...flags };
    try {
      const result = flags.direct
        ? await PROVIDERS[id].byId(options.known, ctx)
        : await PROVIDERS[id].resolve(want, ctx);
      const issue = timelineIssue(result, want);
      if (issue) throw new Error(issue);
      if (ctx.signal.aborted) return null;
      const matchScore = Number(score(result, want).toFixed(3));
      const ms = Math.round(performance.now() - started);
      attempts.push({ ...info, ok: true, ms, matchScore, timings: result.timings });
      return { ...result, matchScore };
    } catch (error) {
      if (!ctx.signal.aborted) {
        attempts.push({ ...info, ok: false, ms: Math.round(performance.now() - started), error: String(error?.message || error) });
      }
      return null;
    }
  }

  if (enabled.includes(options.known?.provider) && PROVIDERS[options.known.provider].byId) {
    const direct = await attempt(options.known.provider, { direct: true });
    options.signal?.throwIfAborted();
    if (direct) return { ...direct, attempts };
  }

  const best = await new Promise((resolve, reject) => {
    let pending = enabled.length;
    let waitingForPlayer = Boolean(prefer);
    let winner = null;
    let timer;
    const cancel = () => {
      clearTimeout(timer);
      reject(options.signal.reason);
    };
    options.signal?.addEventListener('abort', cancel, { once: true });
    const finish = () => {
      options.signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      if (winner) controller.abort();
      resolve(winner);
    };
    const rank = result => result.matchScore + (result.provider === prefer ? 0.06 : 0);
    for (const id of enabled) {
      attempt(id).then(result => {
        if (ctx.signal.aborted) return;
        pending--;
        if (id === prefer) waitingForPlayer = false;
        if (result && (!winner || (!accurate && id === prefer))) {
          winner = result;
        } else if (result && accurate) {
          const diff = rank(result) - rank(winner);
          if (diff > 0 || (diff === 0 && result.wordLevel && !winner.wordLevel)) winner = result;
        }
        if (!pending || (winner && !accurate && !waitingForPlayer)) {
          finish();
        } else if (winner && !timer && !options.diagnose) {
          timer = setTimeout(finish, accurate ? 450 : options.affinityGraceMs ?? 900);
        }
      });
    }
  });
  if (best) return { ...best, attempts };

  // Only start the backup after every primary source has failed.
  const backup = !enabled.includes('lrclib') && await attempt('lrclib', { fallback: true });
  options.signal?.throwIfAborted();
  if (backup) return { ...backup, attempts };
  throw Object.assign(new Error('all providers failed'), { attempts });
}
