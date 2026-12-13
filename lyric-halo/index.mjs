import { defineTianshuPlugin } from './tpi.mjs';
import { resolveLyrics, PROVIDER_ORDER, providerLabel, PROVIDERS } from './lib/providers.mjs';
import { LyricCache } from './lib/cache.mjs';
import { SettingsStore } from './lib/settings.mjs';
import { MediaWatcher, appInfo, pickSession, stripTrackSuffix } from './lib/media.mjs';
import { lineIndexAt } from './lib/lrc.mjs';
import { PlaybackRecovery } from './lib/sync.mjs';
import { startup } from './lib/startup.mjs';

const VIEW_IDS = ['ambient', 'tune', 'lab'];

function jsonSafe(value) {
  // Provider refresh credentials stay in the host. LRCLIB's raw LRC duplicates lines.
  return JSON.parse(JSON.stringify(value, (key, entry) =>
    key === 'accesskey' || key === 'syncedLyrics' ? undefined : entry));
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
    let lastSessions = [];
    let lastSampleAt = 0;
    let fallbackTimer = null;
    let recovery;
    let lyric = { status: 'idle' };
    let override = null;
    let lastKey = '';
    let lyricToken = 0;
    let lyricRequest = null;
    let diagnosis = null;
    let trackOffset = 0;
    let autoClock = false;
    let sidecarStatus = { state: 'idle', message: '' };
    let lastStatusText = null;

    const netFetch = host.net?.fetch ? host.net.fetch.bind(host.net) : (globalThis.fetch?.bind(globalThis) ?? null);
    const coverCache = new Map();

    /** Total lyric offset: the global slider plus this track's calibration. */
    const effectiveOffset = () => (Number(settings.offsetMs) || 0) + (Number(trackOffset) || 0);

    /** Raw playback position, before any lyric offset. */
    const livePosition = (now = Date.now()) => {
      if (!media) return 0;
      const pos = media.posMs + (media.playing ? Math.max(0, now - media.at) : 0);
      return media.endMs > 0 ? Math.min(media.endMs, pos) : pos;
    };

    const currentClock = (now = Date.now()) => {
      if ((media.clockSource === 'cloud' || media.clockSource === 'bar') && livePosition(now) >= media.endMs) return 'waiting';
      return media.clockFallback ? recovery.labelSource(now) : media.clockSource;
    };
    const currentMedia = (now = Date.now()) => media ? {
      ...media, posMs: livePosition(now), at: now,
      clockSource: currentClock(now),
    } : null;
    const currentQuery = () => override || (media && {
      title: media.title, artist: media.artist, album: media.album, durationMs: autoClock ? 0 : media.endMs,
    });
    const calibrationKey = () => ({ ...currentQuery(), autoClock });

    async function loadCover(url) {
      if (!url || !netFetch) return null;
      if (coverCache.has(url)) return coverCache.get(url);
      try {
        const res = await netFetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36' },
          timeoutMs: 1500,
          signal: AbortSignal.any([lyricRequest.signal, AbortSignal.timeout(1500)]),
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
      media: currentMedia(),
      sidecar: sidecarStatus,
      settings: { ...settings },
    });

    const lyricPayload = () => jsonSafe({
      status: lyric.status,
      manual: Boolean(override),
      revision: lyricToken,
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
      cover: settings.covers ? lyric.cover || null : null,
    });

    function computeStatusText() {
      if (!media) {
        if (sidecarStatus.state === 'running' && !settings.enabled) return '歌词已隐藏 · 点「歌词」开启';
        return startup(sidecarStatus.state).chip || null;
      }
      if (!media.playing && settings.hideWhenPaused) return null;
      if (currentClock() !== 'waiting' && lyric.status === 'ready' && lyric.lines?.length) {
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
      fallbackTimer = setInterval(pushTick, 200);
      fallbackTimer.unref?.();
    }

    const pushLyric = () => {
      broadcast({ type: 'lyric', lyric: lyricPayload() });
      updateStatusLine();
    };

    function pushCache() {
      const stats = cache.stats();
      broadcast({ type: 'cache', cache: stats });
      return stats;
    }

    async function showCover() {
      if (!settings.covers || lyric.cover || !lyric.source?.coverUrl) return;
      const token = lyricToken;
      const cover = await loadCover(lyric.source.coverUrl);
      if (!cover || token !== lyricToken || !settings.covers) return;
      lyric = { ...lyric, cover };
      pushLyric();
    }

    async function loadLyric({ force = false, known = null } = {}) {
      const want = currentQuery();
      if (!want?.title) return;
      const token = ++lyricToken;
      lyricRequest?.abort();
      lyricRequest = new AbortController();
      const cached = force ? null : cache.get(want);
      const policy = [settings.matchMode, media?.source, ...settings.providers].join('|');
      trackOffset = cache.offsetOf(calibrationKey());
      if (cached && cached.policy === policy) {
        lyric = { ...cached, status: 'ready', cached: true };
        pushLyric();
        void showCover();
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
          signal: lyricRequest.signal,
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
          policy,
          fetchedAt: Date.now(),
        };
        lyric = payload;
        cache.set(want, payload);
        pushLyric();
        pushCache();
        void showCover();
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

    function clearTrack() {
      stopFallbackTicker();
      lyricToken += 1;
      lyricRequest?.abort();
      lastKey = '';
      media = null;
      override = null;
      trackOffset = 0;
      autoClock = false;
      lyric = { status: 'idle' };
      pushTick();
      pushLyric();
    }

    function handleSessions(sessions, now = Date.now()) {
      lastSessions = sessions;
      lastSampleAt = now;
      const session = pickSession(sessions, { allowAnyMedia: settings.allowAnyMedia, currentApp: media?.app });
      if (!session) {
        if (lastKey) clearTrack();
        return;
      }
      const info = appInfo(session.app);
      const next = {
        title: stripTrackSuffix(session.title),
        artist: String(session.artist || '').trim(),
        album: String(session.album || '').trim(),
        playing: Boolean(session.playing),
        posMs: Math.max(0, Number(session.posMs) || 0),
        endMs: Math.max(0, Number(session.endMs) || 0),
        source: info.provider,
        sourceLabel: info.label,
        windowSession: Boolean(session.windowSession),
        app: String(session.app || ''),
        at: now,
        stale: false,
      };
      const key = [next.app, next.artist, next.title].join('|').toLowerCase();
      const changed = key !== lastKey;
      if (changed) recovery = new PlaybackRecovery(media?.app === next.app, now, recovery?.lastStamp);
      recovery.apply(next, session, changed ? null : media, changed ? 0 : livePosition(now));
      // On a temporary dropout keep using the native track's calibration.
      const clockRestored = !changed && autoClock && !next.clockFallback;
      if (changed || clockRestored) autoClock = next.clockFallback;
      media = next;
      if (next.playing && (next.clockFallback || session.updatedMs <= 0)) startFallbackTicker();
      else stopFallbackTicker();
      if (changed) {
        override = null;
        lastKey = key;
        lyric = { status: 'idle' };
      }
      if (clockRestored) trackOffset = cache.offsetOf(calibrationKey());
      pushTick();
      if (changed) void loadLyric();
      else if (clockRestored) pushLyric();
    }

    async function search(title, artist) {
      override = { title, artist };
      if (!lastKey) {
        media = { title, artist, playing: false, posMs: 0, endMs: 0, source: null, sourceLabel: '手动检索', at: Date.now() };
        pushTick();
      }
      const request = override;
      await loadLyric({ force: true });
      return request === override;
    }

    const watcher = new MediaWatcher(host, {
      onMedia: handleSessions,
      onStatus: status => {
        sidecarStatus = status;
        log('media', status.state);
        pushTick();
      },
      log,
    });
    void watcher.start();

    const snapshot = () => ({
      ...tickPayload(),
      lyric: lyricPayload(),
      settingsPersisted: settingsStore.persisted,
      providers: PROVIDER_ORDER.map(id => ({ id, label: PROVIDERS[id].label, color: PROVIDERS[id].color, enabled: settings.providers.includes(id) })),
      cache: cache.stats(),
      platform: process.platform,
    });

    async function runDiagnose({ title, artist } = {}) {
      const want = title
        ? { title: String(title).slice(0, 120), artist: String(artist || '').slice(0, 120) }
        : currentQuery();
      if (!want) return { ok: false, error: '没有正在播放的歌曲，也没有提供查询词' };
      if (!netFetch) return { ok: false, error: '网络代理不可用' };
      const started = Date.now();
      diagnosis?.abort();
      diagnosis = new AbortController();
      try {
        const result = await resolveLyrics(want, {
          fetch: netFetch,
          providers: settings.providers,
          prefer: media?.source || null,
          offsetMs: 0,
          timeoutMs: 4000,
          mode: 'accurate',
          diagnose: true,
          signal: AbortSignal.any([diagnosis.signal, AbortSignal.timeout(25000)]),
        });
        return {
          ok: true,
          query: want,
          provider: result.provider,
          song: jsonSafe(result.song),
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
      const before = settings;
      settings = settingsStore.save(patch);
      broadcast({ type: 'settings', settings: { ...settings }, persisted: settingsStore.persisted });
      const previousKey = lastKey;
      if (before.allowAnyMedia !== settings.allowAnyMedia) handleSessions(lastSessions, lastSampleAt);
      if (media && previousKey === lastKey) {
        if (before.matchMode !== settings.matchMode || before.providers.join() !== settings.providers.join()) {
          void loadLyric({ force: true });
        } else if (before.covers !== settings.covers) {
          if (lyric.cover) pushLyric();
          else void showCover();
        }
      }
      updateStatusLine();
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
          if (!media) {
            const info = startup(sidecarStatus.state);
            return { content: `${info.title}。${info.hint}`, structuredContent: { media: null, sidecar: sidecarStatus.state } };
          }
          const waiting = currentClock() === 'waiting';
          const index = !waiting && lyric.status === 'ready' ? lineIndexAt(lyric.lines, livePosition() + effectiveOffset()) : -1;
          const current = index >= 0 ? lyric.lines[index] : null;
          const next = index >= 0 ? lyric.lines[index + 1] : null;
          const summary = [
            `${media.title}${media.artist ? ' - ' + media.artist : ''}`,
            `来源：${media.sourceLabel || '系统媒体'} · ${media.playing ? '播放中' : '已暂停'}`,
            current ? `当前：${current.text}` : waiting ? '等待播放器进度' : lyric.status === 'loading' ? '歌词加载中…' : '暂无歌词行',
            next ? `下一句：${next.text}` : '',
          ].filter(Boolean).join('\n');
          return {
            content: summary,
            structuredContent: { media: currentMedia(), lyric: current, next, status: lyric.status, provider: lyric.provider || null },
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
          if (!await search(title, artist)) return { content: '曲目已切换，已取消本次检索。', isError: true };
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
        description: '调整歌词偏移、词源、字号和会话歌词显示方式',
        inputSchema: {
          type: 'object',
          properties: {
            offsetMs: { type: 'number', description: '全局时间偏移，正数提前歌词，负数延后歌词，范围 -60000..60000' },
            enabled: { type: 'boolean', description: '显示会话歌词' },
            hideWhenPaused: { type: 'boolean', description: '暂停播放时隐藏会话歌词' },
            showProgress: { type: 'boolean', description: '显示播放进度' },
            fontSize: { type: 'number', description: '字号 12..64' },
            providers: { type: 'array', items: { type: 'string', enum: ['netease', 'qq', 'kugou'] }, description: '启用的歌词源' },
            translation: { type: 'boolean', description: '显示翻译' },
            karaoke: { type: 'boolean', description: '逐字/逐行高亮' },
            ambientOpacity: { type: 'number', description: '会话背景歌词透明度 0.05..0.6' },
            matchMode: { type: 'string', enum: ['fast', 'accurate'], description: 'fast=快速取词，accurate=优先选择匹配度高的版本' },
            dock: { type: 'string', enum: ['auto', 'center', 'left', 'right'], description: '歌词卡自动避让模式' },
            style: { type: 'string', enum: ['capsule', 'card'], description: '胶囊或卡片形态' },
            motion: { type: 'string', enum: ['full', 'subtle', 'off'], description: '动效强度' },
            covers: { type: 'boolean', description: '显示封面' },
          },
          additionalProperties: false,
        },
        execute: async call => {
          const next = await tune(call.args || {});
          const timing = next.offsetMs ? `${next.offsetMs > 0 ? '提前' : '延后'} ${Math.abs(next.offsetMs)} ms` : '无全局偏移';
          const display = !next.enabled ? '隐藏' : next.hideWhenPaused ? '暂停时隐藏' : '显示';
          const note = settingsStore.persisted ? '' : '本地存储不可写，本次调整仅在当前会话有效。';
          return { content: `会话歌词${display}，进度条${next.showProgress ? '开启' : '关闭'}，${timing}，字号 ${next.fontSize}，背景浓度 ${Math.round(next.ambientOpacity * 100)}%。${note}`, structuredContent: next };
        },
      },
    ];

    async function onMessage(view, message) {
      const data = message && typeof message === 'object' ? message : { action: String(message || '') };
      switch (data.action) {
        case 'snapshot':
          return snapshot();
        case 'playback':
          return { media: currentMedia(), revision: lyricToken };
        case 'settings:set':
          return { settings: await tune(data.settings || {}), persisted: settingsStore.persisted };
        case 'lyric:refresh':
          if (media) {
            const known = settings.providers.includes(lyric.source?.provider) ? lyric.source : null;
            await loadLyric({ force: true, known });
          }
          return lyricPayload();
        case 'lyric:search': {
          const title = String(data.title || '').trim();
          if (!title) return { ok: false, error: '歌名不能为空' };
          if (!await search(title, String(data.artist || '').trim())) return { ok: false, error: '曲目已切换，已取消本次检索。' };
          return lyricPayload();
        }
        case 'lyric:calibrate': {
          if (!media?.title) return { ok: false, error: '当前没有正在播放的歌曲' };
          if (data.revision != null && data.revision !== lyricToken) return { ok: false, error: '歌词已更新，请重新选择当前句' };
          let target = 0;
          if (!data.reset) {
            const line = Number.isInteger(data.lineIndex) ? lyric.lines?.[data.lineIndex] : null;
            if (!line) return { ok: false, error: '目标句不存在' };
            if (currentClock() === 'waiting' || media.clockSource === 'manual') {
              media.clockSource = recovery.source = 'manual';
              media.posMs = Math.max(0, line.t - effectiveOffset());
              media.at = Date.now();
              pushTick();
              return { ...lyricPayload(), ok: true, temporary: true };
            }
            target = Math.ceil(line.t - livePosition() - settings.offsetMs);
            if (Math.abs(target) > 180000) return { ok: false, error: '校准超出 ±180 秒，请检查歌曲版本或播放位置' };
          }
          const track = calibrationKey();
          const saved = cache.setOffset(track, target);
          if (saved === null) return { ok: false, error: '无法保存单曲校准，请检查本地存储是否可写' };
          trackOffset = saved;
          pushLyric();
          pushCache();
          log('calibrated', `${track.title} ${trackOffset}ms`);
          return { ...lyricPayload(), ok: true };
        }
        case 'override:clear':
          override = null;
          if (lastKey) void loadLyric();
          else clearTrack();
          return { ok: true };
        case 'diagnose':
          return await runDiagnose(data);
        case 'cache:clear':
          if (!cache.clear()) return { ok: false, error: '无法清空歌词缓存，请检查本地存储是否可写' };
          return { ok: true, cache: pushCache() };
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
        diagnosis?.abort();
        clearTrack();
        await watcher.stop();
        await cache.flush();
      },
    };
  },
});
