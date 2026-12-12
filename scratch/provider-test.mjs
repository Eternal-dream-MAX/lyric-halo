import { resolveLyrics, PROVIDERS } from '../lyric-halo/lib/providers.mjs';
import { parseLrc, lineIndexAt } from '../lyric-halo/lib/lrc.mjs';

const QUERIES = [
  { title: '稻香', artist: '周杰伦' },
  { title: '晴天', artist: '周杰伦' },
  { title: '十年', artist: '陈奕迅' },
];

function ms(value) {
  return `${String(value).padStart(4)} ms`;
}

async function runProvider(id, want) {
  const started = performance.now();
  const result = await resolveLyrics(want, { providers: [id], timeoutMs: 5000 });
  const total = Math.round(performance.now() - started);
  const first = result.lines[0];
  const last = result.lines[result.lines.length - 1];
  return {
    provider: result.provider,
    label: result.provider === id ? PROVIDERS[id].label : `${PROVIDERS[id].label} → ${PROVIDERS[result.provider].label}`,
    total,
    timings: result.timings,
    song: `${result.song.title} — ${result.song.artist}`,
    lines: result.lines.length,
    words: result.lines.reduce((n, line) => n + (line.words?.length || 0), 0),
    wordLevel: Boolean(result.wordLevel),
    span: `${first.t}..${last.end} ms`,
    translation: result.hasTranslation,
    preview: first.text.slice(0, 24),
  };
}

async function main() {
  const only = process.argv[2];
  for (const want of QUERIES) {
    console.log(`\n=== ${want.title} / ${want.artist} ===`);
    const results = [];
    for (const id of ['netease', 'qq', 'kugou']) {
      if (only && only !== id) continue;
      try {
        const result = await runProvider(id, want);
        results.push(result);
        console.log(
          `${result.label.padEnd(6)} ${ms(result.total)}  行数=${String(result.lines).padStart(3)}  ` +
          `逐字=${String(result.words).padStart(3)}  翻译=${result.translation ? '有' : '无'}  ${result.song}  [${result.span}]`,
        );
      } catch (error) {
        console.log(`${PROVIDERS[id].label.padEnd(6)} 失败：${error.message}`);
      }
    }

    try {
      const started = performance.now();
      const raced = await resolveLyrics(want, { timeoutMs: 5000 });
      console.log(`竞速     ${ms(Math.round(performance.now() - started))}  命中 ${raced.provider}  ` +
        `attempts=${(raced.attempts || []).map(a => `${a.provider}:${a.ms}${a.ok ? '' : '(fail)'}`).join(', ')}`);
    } catch (error) {
      console.log(`竞速     失败：${error.message}`);
    }

    try {
      const started = performance.now();
      const accurate = await resolveLyrics(want, { timeoutMs: 5000, mode: 'accurate' });
      console.log(`准确优先  ${ms(Math.round(performance.now() - started))}  命中 ${accurate.provider}  score=${accurate.matchScore}  ` +
        `attempts=${(accurate.attempts || []).map(a => `${a.provider}:${a.ms}${a.ok ? '' : '(fail)'}`).join(', ')}`);
    } catch (error) {
      console.log(`准确优先  失败：${error.message}`);
    }

    const sample = await resolveLyrics(want, { providers: ['netease'], timeoutMs: 5000 }).catch(() => null);
    if (sample) {
      const time = Math.min(sample.lines[2].t + 120, sample.lines[2].end - 1);
      const index = lineIndexAt(sample.lines, time);
      const parsed = parseLrc(`[00:01.00]hello\n[00:03.50]world\n[offset:0]`);
      console.log(`同步校验  时间 ${time}ms → 第 ${index + 1} 行；解析器 ${parsed.lines.length} 行 ${parsed.lines[1].t === 3500 ? 'OK' : 'FAIL'}`);
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
