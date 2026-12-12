import { estimate, sync } from '../lyric-halo/lib/sync.mjs';

function runTicks({ start = 0, ticks = 40, gap = 100, jitter = 4, drift = 0, playing = true }) {
  let clock = { pos: start, at: 0, playing };
  let truth = start;
  let maxError = 0;
  for (let i = 0; i < ticks; i++) {
    const measured = truth + (i % 2 === 0 ? jitter : -jitter);
    clock = sync(clock, { posMs: measured, playing }, i * gap, { snapThreshold: 400, gain: 0.35 });
    truth += gap + drift;
    const predicted = estimate(clock, (i + 1) * gap);
    maxError = Math.max(maxError, Math.abs(predicted - truth));
  }
  return { maxError, clock, truth };
}

const steady = runTicks({ jitter: 4 });
const drifting = runTicks({ jitter: 4, drift: 1 });
const jump = (() => {
  let clock = { pos: 10000, at: 0, playing: true };
  clock = sync(clock, { posMs: 42000, playing: true }, 100, { snapThreshold: 400 });
  return Math.abs(estimate(clock, 100) - 42000);
})();
const paused = (() => {
  let clock = { pos: 1000, at: 0, playing: true };
  clock = sync(clock, { posMs: 1500, playing: false }, 500, { snapThreshold: 400 });
  return { pos: clock.pos, playing: clock.playing };
})();

console.log('jitter ±4ms  max error:', steady.maxError.toFixed(1), 'ms');
console.log('drift 1ms/tick max error:', drifting.maxError.toFixed(1), 'ms');
console.log('seek 32s snap error:', jump.toFixed(1), 'ms');
console.log('pause state:', JSON.stringify(paused));

if (steady.maxError > 30 || drifting.maxError > 30 || jump > 1 || paused.playing || paused.pos !== 1500) {
  console.error('SYNC TEST FAILED');
  process.exit(1);
}
console.log('SYNC TEST OK');
