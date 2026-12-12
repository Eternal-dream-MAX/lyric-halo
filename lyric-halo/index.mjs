import { defineTianshuPlugin } from './tpi.mjs';
import { resolveLyrics, PROVIDER_ORDER, providerLabel, PROVIDERS } from './lib/providers.mjs';
import { LyricCache } from './lib/cache.mjs';
import { SettingsStore } from './lib/settings.mjs';
import { MediaWatcher, appInfo, pickSession, stripTrackSuffix } from './lib/media.mjs';
import { lineIndexAt } from './lib/lrc.mjs';

const VIEW_IDS = ['ambient', 'tune', 'lab'];

function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

export default defineTianshuPlugin({
  id: 'lyric-halo',
  async activate(host) {
    const log = (message, detail) => {
      try {
        if (detail) host.log?.debug(`${message} · ${String(detail).slice(0, 300)}`);
        else host.log?.debug(message);
      } catch { /* logging must never break playback */ }
    };

    let db = null;
    try {
      db = host.storage?.openDatabase ? await host.storage.openDatabase('lyric-halo.db') : null;
    } catch {
      db = null;
    }

    const settingsStore = new SettingsStore(db);
    let settings = settingsStore.load();
    const cache = new LyricCache(db);

    let media = null;
    let fallbackClock = { key: '', anchor: 0, pos: 0, playing: false };
    let fallbackTimer = null;
    let lyric = { status: 'idle' };
    let override = null;
    let lastKey = '';
    let lyricToken = 0;
    let trackOffset = 0;
    let sidecarStatus = { state: 'idle', message: '' };
    let lastStatusText = null;

    const netFetch = host.net?.fetch ? host.net.fetch.bind(host.net) : (globalThis.fetch?.bind(globalThis) ?? null);
    const coverCache = new Map();

    /** Total lyric offset: the global slider plus this track's calibration. */
    const effectiveOffset = () => (Number(settings.offsetMs) || 0) + (Number(trackOffset) || 0);

    /** Raw playback position, before any lyric offset. */
    const livePosition = () => (media ? media.posMs + (media.playing ? Math.max(0, Date.now() - media.at) : 0) : 0);

    async function loadCover(url) {
      if (!url || !netFetch) return null;
      if (coverCache.has(url)) return coverCache.get(url);
      try {
        const res = await netFetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36' },
          signal: AbortSignal.timeout(1500),
        });
        const status = Number(res?.status) || 0;
        if (status >= 400) return null;
        const headerType = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : res.headers?.['content-type'];
        const raw = res?.bytes;
        const bytes = raw instanceof Uint8Array
          ? raw
          : ArrayBuffer.isView(raw)
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : typeof res?.arrayBuffer === 'function'
              ? new Uint8Array(await res.arrayBuffer())
              : null;
        if (!bytes || !bytes.length || bytes.length > 800_000) return null;
        const type = String(headerType || 'image/jpeg').split(';')[0];
        if (!type.startsWith('image/')) return null;
        const data = `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
        coverCache.set(url, data);
        if (coverCache.size > 24) coverCache.delete(coverCache.keys().next().value);
        return data;
      } catch {
        return null;
      }
    }

    const post = (view, message) => {
      try {
        void host.ui?.post(view, message)?.catch?.(() => {});
      } catch { /* view may be closed */ }
    };

    const broadcast = message => {
      for (const view of VIEW_IDS) post(view, message);
    };

    const tickPayload = () => ({
      media: media ? { ...media, at: Date.now() } : null,
      sidecar: sidecarStatus,
      settings: { ...settings },
    });

    const lyricPayload = () => jsonSafe({
      status: lyric.status,
      provider: lyric.provider || null,
      providerLabel: lyric.provider ? providerLabel(lyric.provider) : null,
      song: lyric.song || null,
      lines: lyric.lines || [],
      meta: lyric.meta || {},
      timings: lyric.timings || null,
      attempts: lyric.attempts || null,
      cached: Boolean(lyric.cached),
      error: lyric.error || null,
      hasTranslation: Boolean(lyric.hasTranslation),
      wordLevel: Boolean(lyric.wordLevel),
      source: lyric.source || null,
      matchScore: lyric.matchScore || null,
      offsetMs: settings.offsetMs,
      trackOffset,
      effectiveOffsetMs: effectiveOffset(),
      clockFallback: Boolean(media?.clockFallback),
      calibrated: Number(trackOffset) !== 0,
      matchMode: settings.matchMode,
      cover: lyric.cover || null,
    });

    function computeStatusText() {
      if (!media) return null;
      if (lyric.status === 'ready' && lyric.lines?.length) {
        const index = lineIndexAt(lyric.lines, livePosition() + effectiveOffset());
        const line = index >= 0 ? lyric.lines[index] : null;
        if (line?.text) return `♪ ${String(line.text).slice(0, 60)}`;
      }
      return `♪ ${String(media.title || '').slice(0, 48)}`;
    }

    function updateStatusLine() {
      const text = computeStatusText();
      if (text === lastStatusText) return;
      lastStatusText = text;
      try {
        void host.ui?.setStatus?.('now', text)?.catch?.(() => {});
      } catch {
        // status chip is optional
      }
    }

    const pushTick = () => {
      broadcast({ type: 'tick', ...tickPayload() });
      updateStatusLine();
    };

    function stopFallbackTicker() {
      if (!fallbackTimer) return;
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }

    function startFallbackTicker() {
      if (fallbackTimer) return;
      fallbackTimer = setInterval(() => {
        if (!media?.clockFallback || !media.playing) {
          stopFallbackTicker();
          return;
        }
        media = {
          ...media,
          posMs: Math.max(0, Date.now() - fallbackClock.anchor),
          at: Date.now(),
        };
        pushTick();
      }, 200);
      fallbackTimer.unref?.();
    }
    const pushLyric = () => {
      broadcast({ type: 'lyric', lyric: lyricPayload() });
      updateStatusLine();
    };

    async function loadLyric(want, { force = false, known = null } = {}) {
      if (!want?.title) return;
      const token = ++lyricToken;
      const cached = force ? null : cache.get(want);
      trackOffset = cache.offsetOf(want);
      if (cached) {
        lyric = { ...cached, status: 'ready', cached: true };
        pushLyric();
        if (settings.covers && cached.source?.coverUrl) {
          void loadCover(cached.source.coverUrl).then(cover => {
            if (!cover || token !== lyricToken) return;
            lyric = { ...lyric, cover };
            pushLyric();
          });
        }
        return;
      }
      lyric = { status: 'loading', song: { title: want.title, artist: want.artist || '' } };
      pushLyric();
      if (!netFetch) {
        lyric = { status: 'error', error: '宿主未开放网络代理', song: want };
        pushLyric();
        return;
      }
      try {
        const result = await resolveLyrics(want, {
          fetch: netFetch,
          providers: settings.providers,
          prefer: media?.source || null,
          offsetMs: 0,
          timeoutMs: settings.matchMode === 'accurate' ? 3500 : 2800,
          mode: settings.matchMode,
          known: known || undefined,
        });
        if (token !== lyricToken) return;
        const payload = {
          status: 'ready',
          provider: result.provider,
          song: result.song,
          lines: result.lines,
          meta: result.meta,
          timings: result.timings,
          attempts: result.attempts,
          hasTranslation: result.hasTranslation,
          wordLevel: Boolean(result.wordLevel),
          source: result.source || null,
          matchScore: result.matchScore || null,
          fetchedAt: Date.now(),
        };
        lyric = payload;
        cache.set(want, { ...payload, lines: JSON.parse(JSON.stringify(payload.lines)) });
        pushLyric();
        if (settings.covers && result.source?.coverUrl) {
          void loadCover(result.source.coverUrl).then(cover => {
            if (!cover || token !== lyricToken) return;
            lyric = { ...lyric, cover };
            pushLyric();
          });
        }
        log('lyrics ready', `${result.provider} ${result.song.title} ${result.timings?.totalMs}ms`);
      } catch (error) {
        if (token !== lyricToken) return;
        lyric = {
          status: 'notfound',
          song: { title: want.title, artist: want.artist || '' },
          error: String(error?.message || error),
          attempts: error?.attempts || null,
        };
        pushLyric();
        log('lyrics failed', `${want.title} ${error?.message || error}`);
      }
    }

    function handleSessions(sessions) {
      const session = pickSession(sessions, { allowAnyMedia: settings.allowAnyMedia });
      if (!session) {
        stopFallbackTicker();
        if (media && media.stale !== true) {
          media = { ...media, playing: false, stale: true, at: Date.now() };
          pushTick();
        }
        return;
      }
      const info = appInfo(session.app);
      const now = Date.now();
      const key = `${String(session.artist || '').trim()}|${stripTrackSuffix(session.title)}`.toLowerCase();
      const next = {
        title: stripTrackSuffix(session.title),
        artist: String(session.artist || '').trim(),
        album: String(session.album || '').trim(),
        playing: Boolean(session.playing),
        posMs: Math.max(0, Number(session.posMs) || 0),
        endMs: Math.max(0, Number(session.endMs) || 0),
        source: info.provider,
        sourceLabel: info.label,
        app: String(session.app || ''),
        at: now,
        stale: false,
      };
      // Some players expose no SMTC timeline (position/duration both 0).
      // Keep a local anchor so the lyric still advances; pause freezes it.
      if (next.endMs === 0 && next.posMs === 0) {
        next.clockFallback = true;
        if (fallbackClock.key !== key) {
          fallbackClock = { key, anchor: now, pos: 0, playing: next.playing };
        }
        if (next.playing) {
          if (!fallbackClock.playing) {
            fallbackClock.anchor = now - fallbackClock.pos;
            fallbackClock.playing = true;
          }
          next.posMs = Math.max(0, now - fallbackClock.anchor);
          fallbackClock.pos = next.posMs;
        } else {
          if (fallbackClock.playing) {
            fallbackClock.pos = Math.max(0, now - fallbackClock.anchor);
            fallbackClock.playing = false;
          }
          next.posMs = fallbackClock.pos;
        }
      } else {
        fallbackClock = {
          key,
          anchor: next.playing ? now - next.posMs : 0,
          pos: next.posMs,
          playing: next.playing,
        };
      }
      media = next;
      if (next.clockFallback && next.playing) startFallbackTicker();
      else stopFallbackTicker();
      pushTick();
      if (override?.manual) return;
      if (key && key !== lastKey) {
        lastKey = key;
        void loadLyric({ title: next.title, artist: next.artist, album: next.album, durationMs: next.endMs });
      }
    }

    const watcher = new MediaWatcher(host, {
      onMedia: handleSessions,
      onStatus: status => {
        sidecarStatus = status;
        pushTick();
      },
      log,
    });
    void watcher.start();

    const snapshot = () => ({
      ...tickPayload(),
      lyric: lyricPayload(),
      providers: PROVIDER_ORDER.map(id => ({ id, label: PROVIDERS[id].label, color: PROVIDERS[id].color, enabled: settings.providers.includes(id) })),
      cache: cache.stats(),
      platform: process.platform,
    });

    async function runDiagnose({ title, artist } = {}) {
      const want = title
        ? { title: String(title).slice(0, 120), artist: String(artist || '').slice(0, 120) }
        : media
          ? { title: media.title, artist: media.artist }
          : null;
      if (!want) return { ok: false, error: '没有正在播放的歌曲，也没有提供查询词' };
      if (!netFetch) return { ok: false, error: '网络代理不可用' };
      const started = Date.now();
      try {
        const result = await resolveLyrics(want, {
          fetch: netFetch,
          providers: settings.providers,
          prefer: media?.source || null,
          offsetMs: 0,
          timeoutMs: 4000,
        });
        return {
          ok: true,
          query: want,
          provider: result.provider,
          song: result.song,
          lines: result.lines.length,
          attempts: result.attempts,
          timings: result.timings,
          elapsedMs: Date.now() - started,
        };
      } catch (error) {
        return { ok: false, query: want, error: String(error?.message || error), attempts: error?.attempts || [] };
      }
    }

    async function tune(patch = {}) {
      settings = settingsStore.save(patch);
      if (Array.isArray(settings.providers)) {
        settings = settingsStore.save({ providers: PROVIDER_ORDER.filter(id => settings.providers.includes(id)) });
      }
      broadcast({ type: 'settings', settings: { ...settings } });
      if (lyric.status === 'ready') pushLyric();
      return settings;
    }

    const tools = [
      {
        name: 'lyric_now_playing',
        description: '读取系统当前播放的歌曲与当前歌词行（支持 QQ 音乐、酷狗、网易云）',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        readOnly: true,
        concurrencySafe: true,
        execute: async () => {
          if (!media) return { content: '当前没有检测到正在播放的音乐。' };
          const index = lyric.status === 'ready' ? lineIndexAt(lyric.lines, livePosition() + effectiveOffset()) : -1;
          const current = index >= 0 ? lyric.lines[index] : null;
          const next = index >= 0 ? lyric.lines[index + 1] : null;
          const summary = [
            `${media.title}${media.artist ? ' - ' + media.artist : ''}`,
            `来源：${media.sourceLabel || '系统媒体'} · ${media.playing ? '播放中' : '已暂停'}`,
            current ? `当前：${current.text}` : lyric.status === 'loading' ? '歌词加载中…' : '暂无歌词行',
            next ? `下一句：${next.text}` : '',
          ].filter(Boolean).join('\n');
          return {
            content: summary,
            structuredContent: { media, lyric: current, next, status: lyric.status, provider: lyric.provider || null },
          };
        },
      },
      {
        name: 'lyric_search',
        description: '按歌名与歌手检索并加载同步歌词，可覆盖自动检测结果',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '歌名' },
            artist: { type: 'string', description: '歌手，可选' },
          },
          required: ['title'],
          additionalProperties: false,
        },
        execute: async call => {
          const title = String(call.args?.title || '').trim();
          if (!title) return { content: '缺少歌名。', isError: true };
          const artist = String(call.args?.artist || '').trim();
          override = { title, artist, manual: true };
          media = { title, artist, playing: false, posMs: 0, endMs: 0, source: null, sourceLabel: '手动检索', at: Date.now() };
          pushTick();
          await loadLyric({ title, artist }, { force: true });
          const ok = lyric.status === 'ready';
          return {
            content: ok
              ? `已从${providerLabel(lyric.provider)}加载《${title}》共 ${lyric.lines.length} 行歌词。`
              : `未能加载《${title}》：${lyric.error || '无匹配'}`,
            structuredContent: { status: lyric.status, provider: lyric.provider || null, lines: lyric.lines?.length || 0 },
            isError: !ok,
          };
        },
      },
      {
        name: 'lyric_tune',
        description: '调整歌词延迟、字体和显示行数等个性化设置',
        inputSchema: {
          type: 'object',
          properties: {
            offsetMs: { type: 'number', description: '全局时间偏移，正数表示歌词延后，范围 -60000..60000' },
            fontSize: { type: 'number', description: '字号 12..64' },
            providers: { type: 'array', items: { type: 'string', enum: ['netease', 'qq', 'kugou'] }, description: '启用的歌词源' },
            translation: { type: 'boolean', description: '显示翻译' },
            karaoke: { type: 'boolean', description: '逐字/逐行高亮' },
            ambientOpacity: { type: 'number', description: '会话背景歌词透明度 0.05..0.6' },
            matchMode: { type: 'string', enum: ['fast', 'accurate'], description: 'fast=三源竞速；accurate=全部返回后取最佳匹配' },
            dock: { type: 'string', enum: ['auto', 'center', 'left', 'right'], description: '歌词卡自动避让模式' },
            style: { type: 'string', enum: ['capsule', 'card'], description: '胶囊或卡片形态' },
            motion: { type: 'string', enum: ['full', 'subtle', 'off'], description: '动效强度' },
            covers: { type: 'boolean', description: '显示封面' },
          },
          additionalProperties: false,
        },
        execute: async call => {
          const next = await tune(call.args || {});
          if (override?.manual && media) void loadLyric({ title: media.title, artist: media.artist }, { force: true });
          return { content: `已更新：偏移 ${next.offsetMs}ms，字号 ${next.fontSize}，背景浓度 ${Math.round(next.ambientOpacity * 100)}%。`, structuredContent: next };
        },
      },
    ];

    async function onMessage(view, message) {
      const data = message && typeof message === 'object' ? message : { action: String(message || '') };
      switch (data.action) {
        case 'snapshot':
          return snapshot();
        case 'settings:set':
          return { settings: await tune(data.settings || {}), ...(data.refresh ? {} : {}) };
        case 'lyric:refresh':
          if (media) {
            await loadLyric(
              { title: media.title, artist: media.artist, album: media.album, durationMs: media.endMs },
              {
                force: true,
                known: lyric.source && settings.providers.includes(lyric.source.provider) ? lyric.source : null,
              },
            );
          }
          return lyricPayload();
        case 'lyric:search': {
          const title = String(data.title || '').trim();
          if (!title) return { ok: false, error: '歌名不能为空' };
          override = { title, artist: String(data.artist || '').trim(), manual: true };
          await loadLyric({ title, artist: override.artist }, { force: true });
          return lyricPayload();
        }
        case 'lyric:calibrate': {
          if (!media?.title) return { ok: false, error: '当前没有正在播放的歌曲' };
          const track = { title: media.title, artist: media.artist, album: media.album, durationMs: media.endMs };
          if (data.reset) {
            trackOffset = cache.setOffset(track, 0);
            pushLyric();
            return { ...lyricPayload(), ok: true };
          }
          const index = Number(data.lineIndex);
          const line = Number.isFinite(index) ? lyric.lines?.[index] : null;
          if (!line) return { ok: false, error: '目标句不存在' };
          const target = Math.round((line.t - livePosition() - settings.offsetMs) / 10) * 10;
          trackOffset = cache.setOffset(track, Math.max(-180000, Math.min(180000, target)));
          pushLyric();
          log('calibrated', `${track.title} +${trackOffset}ms`);
          return { ...lyricPayload(), ok: true };
        }
        case 'override:clear':
          override = null;
          lastKey = '';
          if (media && !media.playing) media = null;
          pushTick();
          return { ok: true };
        case 'diagnose':
          return await runDiagnose(data);
        case 'cache:clear':
          await cache.clear();
          return { ok: true, cache: cache.stats() };
        case 'cache:stats':
          return cache.stats();
        case 'sidecar:status':
          return sidecarStatus;
        case 'media:demo':
          handleSessions([{
            app: data.app || 'demo',
            title: data.title || '晴天',
            artist: data.artist || '周杰伦',
            album: '',
            playing: data.playing !== false,
            posMs: Number(data.posMs) || 0,
            endMs: data.endMs === undefined ? 269000 : Number(data.endMs) || 0,
          }]);
          return { ok: true };
        default:
          return { ok: false, error: `未知操作：${data.action}` };
      }
    }

    log('activated', `views=${VIEW_IDS.join(',')}`);
    return {
      tools,
      ui: { onMessage },
      dispose: async () => {
        stopFallbackTicker();
        await watcher.stop();
        await cache.flush();
      },
    };
  },
});
