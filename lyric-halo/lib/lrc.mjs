const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const META_TAG = /^\[(ti|ar|al|by|offset|length|kana|tool|re|ve):(.*)\]$/i;
const CREDIT_LINE = /^(?:(?:作词|作曲|编曲|制作人|监制|混音|母带|吉他|贝斯|鼓|和声|录音|配唱|词|曲|OP|SP|出品|发行|策划|统筹|演唱|原唱|翻唱|弦乐|录音师|混音师|人声|配器|编程|钢琴|键盘|制作|企划|宣传|封面|设计|导演)(?:编写|制作人|编辑|工程师|助理|统筹|监制|设计|人|师)?|(?:Mixing|Mastering|Recording|String|Vocal|Editing|Producer|Composer|Lyricist|Arranger|Guitar|Bass|Drums|Vocals|Backing|Piano|Keyboard|Strings|Engineer|Studio|Mix|Master|Produced|Written|Composed|Lyrics|Music)(?:\s+[A-Za-z]+){0,3})\s*[:：]/i;
const JUNK_LINE = /(?:听歌就在|星曜计划|未经著作权人许可|不得翻唱|翻录或使用|版权方要求|该歌曲为正版|酷狗首发)/i;
const YRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD = /\((\d+),(\d+),\d+\)([^()]*)/g;

function fraction(raw) {
  if (raw === undefined) return 0;
  if (raw.length === 1) return Number(raw) * 100;
  if (raw.length === 2) return Number(raw) * 10;
  return Number(raw);
}

function toMs(m, s, f) {
  return Number(m) * 60000 + Number(s) * 1000 + fraction(f);
}

function cleanText(text) {
  return text.replace(/\r/g, '').replace(/\s+$/g, '').trim();
}

function parseStandardLine(line) {
  TIME_TAG.lastIndex = 0;
  const stamps = [];
  let match;
  while ((match = TIME_TAG.exec(line))) stamps.push(toMs(match[1], match[2], match[3]));
  if (!stamps.length) return null;
  const body = line.replace(TIME_TAG, '');
  const words = [];
  let cursor = 0;
  let word;
  let plain = '';
  WORD_TAG.lastIndex = 0;
  let lastIndex = 0;
  while ((word = WORD_TAG.exec(body))) {
    const chunk = body.slice(lastIndex, word.index);
    plain += chunk;
    if (chunk) words.push({ t: toMs(word[1], word[2], word[3]), text: chunk, d: 0 });
    lastIndex = word.index + word[0].length;
    cursor = lastIndex;
  }
  const tail = body.slice(lastIndex);
  plain += tail;
  if (words.length) {
    if (tail) words.push({ t: null, text: tail, d: 0 });
    for (let i = 0; i < words.length; i++) {
      const next = words[i + 1];
      words[i].d = next && next.t !== null ? Math.max(0, next.t - words[i].t) : 0;
    }
  }
  return { stamps, text: cleanText(plain), words: words.length ? words : null };
}

function parseYrcLine(line) {
  const head = YRC_LINE.exec(line);
  if (!head) return null;
  const start = Number(head[1]);
  const duration = Number(head[2]);
  const rest = head[3];
  const words = [];
  let text = '';
  let m;
  YRC_WORD.lastIndex = 0;
  while ((m = YRC_WORD.exec(rest))) {
    const t = Number(m[1]);
    const d = Number(m[2]);
    const chunk = m[3];
    if (!chunk) continue;
    words.push({ t, d, text: chunk });
    text += chunk;
  }
  if (!text) return null;
  return { start, duration, text: cleanText(text), words };
}

export function parseLrc(raw, options = {}) {
  const userOffset = Number(options.offsetMs) || 0;
  const meta = {};
  const lines = [];
  const translations = new Map();
  let fileOffset = 0;

  if (typeof raw !== 'string' || !raw.trim()) return { lines, meta };

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaMatch = META_TAG.exec(line);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      const value = metaMatch[2].trim();
      meta[key] = value;
      if (key === 'offset') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) fileOffset = parsed;
      }
      continue;
    }

    if (YRC_LINE.test(line)) {
      const parsed = parseYrcLine(line);
      if (parsed) {
        if (CREDIT_LINE.test(parsed.text)) continue;
        lines.push({
          t: Math.max(0, parsed.start - fileOffset - userOffset),
          end: Math.max(0, parsed.start + parsed.duration - fileOffset - userOffset),
          text: parsed.text,
          words: parsed.words.map(w => ({ ...w, t: Math.max(0, w.t - fileOffset - userOffset) })),
        });
      }
      continue;
    }

    const parsed = parseStandardLine(line);
    if (!parsed) {
      const transStamps = [...line.matchAll(TIME_TAG)].map(m => toMs(m[1], m[2], m[3]));
      if (transStamps.length) translations.set(transStamps[0], cleanText(line.replace(TIME_TAG, '')));
      continue;
    }
    if (CREDIT_LINE.test(parsed.text)) continue;
    for (const stamp of parsed.stamps) {
      lines.push({
        t: Math.max(0, stamp - fileOffset - userOffset),
        text: parsed.text,
        words: parsed.words
          ? parsed.words.map(w => ({ ...w, t: w.t === null ? null : Math.max(0, w.t - fileOffset - userOffset) }))
          : null,
      });
    }
  }

  if (translations.size) {
    for (const line of lines) {
      if (translations.has(line.t)) line.tr = translations.get(line.t);
    }
  }

  lines.sort((a, b) => a.t - b.t);
  const deduped = [];
  const infoTitle = String(meta.ti || '').trim();
  const infoArtist = String(meta.ar || '').trim();
  for (const line of lines) {
    if (!line.text) continue;
    if (JUNK_LINE.test(line.text)) continue;
    if (infoTitle && line.t < 6000 && line.text.includes(infoTitle)
      && (line.text.includes(infoArtist) || /[-–—]/.test(line.text))) continue;
    const prev = deduped[deduped.length - 1];
    if (prev && new Set([prev.text, line.text]).size === 1 && Math.abs(prev.t - line.t) < 80) continue;
    deduped.push(line);
  }
  for (let i = 0; i < deduped.length; i++) {
    const next = deduped[i + 1];
    if (deduped[i].end === undefined) deduped[i].end = next ? next.t : deduped[i].t + 6000;
    if (next) deduped[i].end = Math.min(deduped[i].end, next.t);
    deduped[i].end = Math.max(deduped[i].end, deduped[i].t + 300);
  }
  return { lines: deduped, meta };
}

export function mergeTranslation(lines, translationRaw) {
  if (!translationRaw) return lines;
  const { lines: trans } = parseLrc(translationRaw);
  if (!trans.length) return lines;
  const exact = new Map(trans.map(line => [line.t, line.text]));
  for (const line of lines) {
    if (line.tr) continue;
    if (exact.has(line.t)) {
      line.tr = exact.get(line.t);
      continue;
    }
    let nearest = null;
    for (const t of trans) {
      const delta = Math.abs(t.t - line.t);
      if (delta <= 120 && (!nearest || delta < Math.abs(nearest.t - line.t))) nearest = t;
    }
    if (nearest) line.tr = nearest.text;
  }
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
