const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const META_TAG = /^\[(ti|ar|al|by|offset|length|kana|tool|re|ve):(.*)\]$/i;
const CREDIT_LINE = /^(?:(?:作词|作曲|编曲|制作人|监制|混音|母带|吉他|贝斯|鼓|和声|合声|录音|配唱|词|曲|OP|SP|出品|发行|策划|统筹|演唱|原唱|翻唱|弦乐|录音师|混音师|人声|配器|编程|钢琴|键盘|制作|企划|宣传|封面|设计|导演)(?:编写|制作人|编辑|工程师|工程|助理|统筹|监制|设计|人|师)?|(?:Mixing|Mastering|Recording|String|Vocal|Editing|Producer|Composer|Lyricist|Arranger|Guitar|Bass|Drums|Vocals|Backing|Piano|Keyboard|Strings|Engineer|Studio|Mix|Master|Produced|Written|Composed|Lyrics|Music)(?:\s+[A-Za-z]+){0,3})\s*[:：]/i;
const JUNK_LINE = /(?:听歌就在|星曜计划|未经著作权人许可|不得翻唱|翻录或使用|版权方要求|该歌曲为正版|酷狗首发)/i;
const TIMED_LINE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD = /\((\d+),(\d+),\d+\)/g;
const KRC_WORD = /<(\d+),(\d+),\d+>/g;

function fraction(raw) {
  if (raw === undefined) return 0;
  if (raw.length === 1) return Number(raw) * 100;
  if (raw.length === 2) return Number(raw) * 10;
  return Number(raw);
}

function toMs(m, s, f) {
  return Number(m) * 60000 + Number(s) * 1000 + fraction(f);
}

function parseStandardLine(line) {
  const stamps = [...line.matchAll(TIME_TAG)].map(m => toMs(m[1], m[2], m[3]));
  if (!stamps.length) return null;
  const body = line.replace(TIME_TAG, '').trim();
  const text = body.replace(WORD_TAG, '').trim();
  if (text === body) return { stamps, text };

  // An enhanced LRC marker ends the preceding syllable and starts the next.
  const words = [];
  let cursor = 0;
  let t = stamps[0];
  for (const tag of body.matchAll(WORD_TAG)) {
    const next = toMs(tag[1], tag[2], tag[3]);
    if (next < t) return { stamps, text };
    const chunk = body.slice(cursor, tag.index);
    if (chunk) words.push({ t, text: chunk, d: next - t });
    t = next;
    cursor = tag.index + tag[0].length;
  }
  if (cursor < body.length) words.push({ t, text: body.slice(cursor) });
  return { stamps, text, words, end: cursor === body.length ? t : undefined };
}

// YRC stores absolute word times, while KRC stores offsets from the line start.
export function parseTimedLine(line, krc = false) {
  const head = TIMED_LINE.exec(line);
  if (!head) return null;
  const t = Number(head[1]);
  const body = head[3].trim();
  const pattern = krc ? KRC_WORD : YRC_WORD;
  const tags = [...body.matchAll(pattern)];
  const words = tags.map((tag, i) => ({
    t: Number(tag[1]) + (krc ? t : 0),
    d: Number(tag[2]),
    text: body.slice(tag.index + tag[0].length, tags[i + 1]?.index),
  })).filter(word => word.text);
  if (words.length && tags[0].index) words[0].text = body.slice(0, tags[0].index) + words[0].text;
  return { t, end: t + Number(head[2]), text: body.replace(pattern, '').trim(), words: words.length ? words : null };
}

export function parseLrc(raw, options = {}) {
  const userOffset = Number(options.offsetMs) || 0;
  const meta = {};
  const lines = [];

  if (typeof raw !== 'string' || !raw.trim()) return { lines, meta };

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaMatch = META_TAG.exec(line);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      const value = metaMatch[2].trim();
      meta[key] = value;
      continue;
    }

    const timed = parseTimedLine(line);
    if (timed) {
      lines.push(timed);
      continue;
    }

    const parsed = parseStandardLine(line);
    if (!parsed) continue;
    for (const stamp of parsed.stamps) {
      const delta = stamp - parsed.stamps[0];
      lines.push({
        t: stamp,
        end: parsed.end === undefined ? undefined : parsed.end + delta,
        text: parsed.text,
        words: parsed.words?.map(w => ({ ...w, t: w.t + delta })) ?? null,
      });
    }
  }
  return { lines: cleanTimeline(lines, meta, userOffset), meta };
}

export function cleanTimeline(lines, meta, userOffset) {
  const shift = userOffset + (Number.isFinite(Number(meta.offset)) ? Number(meta.offset) : 0);
  lines.sort((a, b) => a.t - b.t);
  const deduped = [];
  const infoTitle = String(meta.ti || '').split(/[(（]/)[0].trim();
  const infoArtist = String(meta.ar || '').split(/[(（]/)[0].trim();
  for (const line of lines) {
    if (!line.text || CREDIT_LINE.test(line.text) || JUNK_LINE.test(line.text)) continue;
    if (infoTitle && infoArtist && line.t < 6000 && /[-–—]/.test(line.text)
      && line.text.includes(infoTitle) && line.text.includes(infoArtist)) continue;
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === line.text && line.t - prev.t < 80) continue;
    if (prev?.t === line.t && !prev.tr && !line.words && /\p{Script=Han}/u.test(prev.text) !== /\p{Script=Han}/u.test(line.text)) {
      prev.tr = line.text;
      continue;
    }
    deduped.push(line);
  }
  for (let i = 0; i < deduped.length; i++) {
    const line = deduped[i];
    const next = deduped[i + 1];
    const end = Math.min(line.end ?? next?.t ?? line.t + 6000, next?.t ?? Infinity);
    line.t = Math.max(0, line.t - shift);
    line.end = Math.max(line.t + 1, end - shift);
    if (line.words) {
      for (const word of line.words) {
        word.t = Math.max(0, word.t - shift);
        word.d ??= line.end - word.t;
      }
      if (line.words.some((w, j) => w.t >= line.end || (j && w.t < line.words[j - 1].t))) line.words = null;
    }
  }
  return deduped;
}

export function mergeTranslation(lines, translationRaw, options) {
  if (!translationRaw) return lines;
  const { lines: trans } = parseLrc(translationRaw, options);
  if (!trans.length) return lines;
  // A translation belongs to one nearest line only, even during fast passages.
  let index = 0;
  const matches = new Map();
  for (const { t, text } of trans) {
    while (index + 1 < lines.length && Math.abs(lines[index + 1].t - t) < Math.abs(lines[index].t - t)) index++;
    const line = lines[index];
    if (!line || line.tr || line.text === text || text === '//') continue;
    const distance = Math.abs(line.t - t);
    if (distance <= 120 && distance < (matches.get(line)?.distance ?? Infinity)) matches.set(line, { distance, text });
  }
  for (const [line, match] of matches) line.tr = match.text;
  return lines;
}

export function lineIndexAt(lines, timeMs) {
  if (!lines.length) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  if (timeMs < lines[0].t) return -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= timeMs) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

export function lineProgress(line, timeMs) {
  if (!line) return 0;
  const span = Math.max(1, line.end - line.t);
  return Math.max(0, Math.min(1, (timeMs - line.t) / span));
}
