// Untimed text stays fully readable. Timed words share one continuous sweep.
export function fillPercent(line, time) {
  if (!line?.words?.length) return 100;
  let total = 0;
  let filled = 0;
  for (const word of line.words) {
    const length = [...word.text].length;
    total += length;
    if (time >= word.t + word.d) filled += length;
    else if (time > word.t) filled += length * (time - word.t) / word.d;
  }
  return total ? 100 * filled / total : 100;
}
