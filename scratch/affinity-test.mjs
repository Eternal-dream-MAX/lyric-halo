// Source-affinity check: the playing platform's own lyric file should win the race
// when it answers inside the grace window, and must not add latency when it does not.
import { resolveLyrics } from '../lyric-halo/lib/providers.mjs';

const want = { title: '十年', artist: '陈奕迅' };

async function run(prefer) {
  const started = performance.now();
  const result = await resolveLyrics(want, { fetch, prefer, timeoutMs: 4000, mode: 'fast' });
  return { provider: result.provider, ms: Math.round(performance.now() - started), attempts: result.attempts };
}

const kugou = await run('kugou');
console.log(`prefer=kugou → ${kugou.provider} in ${kugou.ms}ms`, kugou.attempts.map(a => `${a.provider}:${a.ok ? a.ms : 'fail'}`).join(' '));

const qq = await run('qq');
console.log(`prefer=qq    → ${qq.provider} in ${qq.ms}ms`, qq.attempts.map(a => `${a.provider}:${a.ok ? a.ms : 'fail'}`).join(' '));

const none = await run(null);
console.log(`prefer=none  → ${none.provider} in ${none.ms}ms`);

const failures = [];
if (kugou.provider !== 'kugou') failures.push(`kugou affinity lost to ${kugou.provider}`);
if (qq.ms > 1600) failures.push(`qq affinity stalled the race for ${qq.ms}ms`);
if (failures.length) {
  console.error(`AFFINITY TEST FAILED\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('AFFINITY TEST OK');
