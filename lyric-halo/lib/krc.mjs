import { inflateSync } from 'node:zlib';
import { cleanTimeline, parseTimedLine } from './lrc.mjs';

const KEY = Buffer.from([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69]);
const META = /^\[(id|ar|ti|by|hash|total|offset|language|sign|qq|al):(.*)\]$/i;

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

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaMatch = META.exec(line);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      meta[key] = metaMatch[2].trim();
      continue;
    }
    const timed = parseTimedLine(line, true);
    if (timed) lines.push(timed);
  }

  // Type 1 translations are indexed by the original KRC rows, including credits.
  if (meta.language) {
    try {
      const data = JSON.parse(Buffer.from(meta.language, 'base64').toString('utf8'));
      const rows = data.content?.find(item => item.type === 1)?.lyricContent;
      if (Array.isArray(rows) && rows.length === lines.length) {
        for (const [i, row] of rows.entries()) {
          const tr = Array.isArray(row) && typeof row[0] === 'string' ? row[0].trim() : '';
          if (tr && tr !== '//' && tr !== lines[i].text) lines[i].tr = tr;
        }
      }
    } catch { /* Optional language metadata can be malformed. */ }
    delete meta.language;
  }
  const cleaned = cleanTimeline(lines, meta, userOffset);
  return { lines: cleaned, meta, wordLevel: cleaned.some(line => line.words?.length) };
}
