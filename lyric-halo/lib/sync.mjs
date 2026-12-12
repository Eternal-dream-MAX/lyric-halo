/**
 * Playback clock shared by the view and unit tests.
 * `pos` is the lyric/playback position in ms, `at` is the clock sample time.
 */
export function estimate(clock, now) {
  if (!clock) return 0;
  return clock.playing ? clock.pos + Math.max(0, now - clock.at) : clock.pos;
}

/**
 * Merge a host/SMTC sample into the local clock.
 * Small drift is corrected proportionally; seeks and pauses snap.
 */
export function sync(clock, sample, now, options = {}) {
  const playing = Boolean(sample.playing);
  const transit = playing ? Math.max(0, Number(sample.transitMs) || 0) : 0;
  const incoming = Math.max(0, (Number(sample.posMs) || 0) + transit);
  const snapThreshold = options.snapThreshold ?? 400;
  const gain = options.gain ?? 0.35;
  const predicted = estimate(clock, now);
  const drift = incoming - predicted;
  const canSmooth = Boolean(clock?.playing) && playing && Math.abs(drift) < snapThreshold;
  return {
    pos: canSmooth ? Math.max(0, predicted + drift * gain) : incoming,
    at: now,
    playing,
  };
}
