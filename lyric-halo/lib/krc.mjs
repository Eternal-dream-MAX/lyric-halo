import { inflateSync } from 'node:zlib';

const KEY = Buffer.from([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69]);
const LINE = /^\[(\d+),(\d+)\](.*)$/;
const WORD = /<(\d+),(\d+),\d+>([^<]*)/g;
const META = /^\[(id|ar|ti|by|hash|total|offset|language|sign|qq|al):(.*)\]$/i;
const CREDIT = /^(?:(?:作词|作曲|编曲|制作人|监制|混音|母带|吉他|贝斯|鼓|和声|录音|配唱|词|曲|OP|SP|出品|发行|策划|统筹|演唱|原唱|翻唱|弦乐|录音师|混音师|人声|配器|编程|钢琴|键盘|制作|企划|宣传|封面|设计|导演)(?:编写|制作人|编辑|工程师|助理|统筹|监制|设计|人|师)?|(?:Mixing|Mastering|Recording|String|Vocal|Editing|Producer|Composer|Lyricist|Arranger|Guitar|Bass|Drums|Vocals|Backing|Piano|Keyboard|Strings|Engineer|Studio|Mix|Master|Produced|Written|Composed|Lyrics|Music)(?:\s+[A-Za-z]+){0,3})\s*[:：]/i;

export function decodeKrc(base64) {
  if (typeof base64 !== 'string' || !base64) throw new Error('empty krc payload');
  const raw = Buffer.from(base64, 'base64');
  if (raw.length <= 4) throw new Error('krc payload too short');
  const body = Buffer.from(raw.subarray(4));
  for (let i = 0; i < body.length; i++) body[i] ^= KEY[i % KEY.length];
  const text = inflateSync(body).toString('utf8');
  return text.replace(/^\uFEFF/, '').replace(/^\r?\n/, '');
}

export function parseKrc(text, options = {}) {
  const userOffset = Number(options.offsetMs) || 0;
  const meta = {};
  const lines = [];
  let fileOffset = 0;

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaMatch = META.exec(line);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      meta[key] = metaMatch[2].trim();
      if (key === 'offset') {
        const parsed = Number(meta[key]);
        if (Number.isFinite(parsed)) fileOffset = parsed;
      }
      continue;
    }

    const head = LINE.exec(line);
    if (!head) continue;
    const lineStart = Number(head[1]);
    const lineDuration = Number(head[2]);
    const rest = head[3];
    const words = [];
    let body = '';
    let match;
    WORD.lastIndex = 0;
    while ((match = WORD.exec(rest))) {
      const offset = Number(match[1]);
      const duration = Number(match[2]);
      const chunk = match[3];
      if (!chunk) continue;
      body += chunk;
      words.push({ t: lineStart + offset, d: duration, text: chunk });
    }
    if (!body.trim() || CREDIT.test(body.trim())) continue;
    const shift = fileOffset + userOffset;
    lines.push({
      t: Math.max(0, lineStart - shift),
      end: Math.max(lineStart + Math.max(lineDuration, 400) - shift, lineStart - shift + 300),
      text: body.trim(),
      words: words.map(word => ({
        ...word,
        t: Math.max(0, word.t - shift),
        d: Math.max(0, word.d),
      })),
    });
  }

  const ti = String(meta.ti || '').trim();
  const ar = String(meta.ar || '').trim();
  const cleaned = lines.filter(line => !(
    line.t < 6000 && ti && line.text.includes(ti)
    && (line.text.includes(ar) || /[-–—]/.test(line.text))
  ));
  cleaned.sort((a, b) => a.t - b.t);
  return { lines: cleaned, meta, wordLevel: cleaned.some(line => line.words?.length) };
}
