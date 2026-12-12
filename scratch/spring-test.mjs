import { springStep, dockPosition } from '../lyric-halo/lib/spring.mjs';

let value = 0, velocity = 0;
let max = 0;
for (let i = 0; i < 240; i++) {
  const step = springStep(value, velocity, 100, 1 / 120, { stiffness: 190, damping: 14 });
  value = step.value; velocity = step.velocity;
  max = Math.max(max, value);
}
console.log('spring overshoot:', (max - 100).toFixed(2), 'px', 'settled:', value.toFixed(2));

for (const [w, h] of [[390, 620], [1129, 934], [1600, 900]]) {
  const pos = dockPosition({ width: w, height: h, cardW: 620, cardH: 220, mode: 'auto' });
  console.log(`${w}x${h} -> x=${pos.x.toFixed(0)} y=${pos.y.toFixed(0)} rightSpace=${(w - pos.x - 620).toFixed(0)}`);
}

const narrow = dockPosition({ width: 390, height: 620, cardW: 366, cardH: 200, mode: 'auto' });
if (narrow.x < 12 || narrow.y < 72 || narrow.y + 200 > 620 - 100) {
  console.error('LAYOUT FAILED', narrow); process.exit(1);
}
if (max <= 100) { console.error('NO OVERSHOOT'); process.exit(1); }
console.log('SPRING TEST OK');
