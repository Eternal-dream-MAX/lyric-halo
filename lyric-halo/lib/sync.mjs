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

export const clockLabels = {
  smtc: 'SMTC 时间轴', display: '播放器读秒', kugou: '酷狗续播估算', cloud: '按开播时间估算', bar: '网易云进度条',
  track: '从切歌计时', coast: '沿用上次进度', waiting: '等待播放器进度', manual: '临时定位',
};

// One instance per selected song. Only absolute observations can locate a
// mid-song join. A play/pause event is not an observation of the playhead.
export class PlaybackRecovery {
  constructor(trackChanged, now, previousStamp = 0) {
    this.source = trackChanged ? 'track' : 'waiting';
    this.after = trackChanged ? now : 0;
    this.previousStamp = trackChanged ? previousStamp : 0;
  }

  apply(next, session, previous, predicted) {
    const now = next.at;
    // QQ can switch metadata while still reporting the prior song's timeline.
    if (session.updatedMs > 0 && session.updatedMs <= this.previousStamp) {
      next.posMs = next.endMs = 0;
    }
    if (session.updatedMs > 0) this.lastStamp = session.updatedMs;
    next.clockFallback = next.posMs === 0 && (!next.endMs || session.updatedMs <= 0);
    if (!next.clockFallback) {
      next.clockSource = 'smtc';
      this.source = 'coast';
      this.stoppedPos = undefined;
      this.after = now;
      this.screen = null;
      return;
    }
    next.posMs = predicted;
    next.endMs ||= previous?.endMs || 0;
    // CloudMusic can leave an active audio stream for ~20s after pausing.
    const quiet = next.source === 'netease' && session.windowSession && session.windowSilent &&
      next.playing && this.source === 'bar';
    if (!quiet || (session.barPosMs != null && session.barPosMs !== this.stoppedPos)) {
      this.stoppedPos = undefined;
    }
    if (this.stoppedPos !== undefined) {
      next.playing = false;
      next.posMs = this.stoppedPos;
    }
    if (previous && previous.playing !== next.playing) {
      this.after = now;
      this.screen = null;
    }
    if (next.playing && next.source === 'kugou') {
      // A cropped duration may reuse only this song's confirmed player clock.
      const matches = this.source === 'display' && session.playerEndMinutes === Math.floor(next.endMs / 60000);
      const end = session.playerEndMs ?? (matches ? next.endMs : 0);
      this.observeDisplay(next, 'display', session.playerAtMs, session.playerPosMs, end);
      this.observeResume(next, session);
    }
    if (next.playing && next.source === 'netease' && session.windowSession) {
      const { playStartMs: start, trackLengthMs: duration } = session;
      const elapsed = now - start;
      // The play event is a start time, never a new sample on resume.
      const initial = this.source === 'waiting' && start > this.after;
      const boundary = this.source === 'track' && Math.abs(predicted - elapsed) <= 1500;
      if ((initial || boundary) && Number.isSafeInteger(start) && Number.isSafeInteger(duration) &&
          elapsed >= 0 && elapsed < duration && duration <= 86400000) {
        next.posMs = elapsed;
        next.endMs = duration;
        this.source = 'cloud';
      }
      if (Number.isSafeInteger(start) && start > 0 && session.barAtMs >= start) {
        this.observeDisplay(next, 'bar', session.barAtMs, session.barPosMs, duration, quiet);
      }
    }
    next.clockSource = this.source;
  }

  observeDisplay(next, source, at, pos, end, quiet = false) {
    const bar = source === 'bar';
    const age = next.at - at;
    const prev = this.screen;
    if (![at, pos, end].every(Number.isSafeInteger) || at < this.after || age < 0 || age > 2000 ||
        pos < 0 || pos > end || end <= 0 || end > 86400000 || at <= prev?.at ||
        (next.endMs && Math.abs(next.endMs - end) > (bar ? 0 : 1500))) return;
    this.screen = { at, pos, end, quiet };
    // Require both a silent stream and a stationary, recently verified clock.
    if (quiet && prev?.quiet && pos === prev.pos && end === prev.end &&
        at - prev.at >= 500 && at - prev.at <= 2000 && at - this.displayAt <= 4000 &&
        Math.abs(pos - next.posMs) < 2600) {
      this.stoppedPos = next.posMs = pos;
      next.playing = false;
      this.displayAt = at;
      return;
    }
    // Require two advancing samples. Only OCR needs a whole-second midpoint.
    if (!prev || end !== prev.end || pos <= prev.pos || at - prev.at > (bar ? 4000 : 12000) ||
        Math.abs((pos - prev.pos) - (at - prev.at)) > (bar ? 500 : 1050)) return;
    const observed = pos + age + (bar ? 0 : 500);
    if (this.source !== source || Math.abs(observed - next.posMs) > 750) next.posMs = observed;
    next.endMs ||= end;
    this.source = source;
    this.after = at;
    this.displayAt = at;
  }

  observeResume(next, { resumeAtMs: at, resumePosMs: pos }) {
    const age = next.at - at;
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(pos) || at <= this.after ||
        age < 0 || age > 40000 || pos < 0 || pos > 86400000 || pos === this.resumePos ||
        (next.endMs && pos + age > next.endMs + 1000)) return;
    this.resumePos = pos;
    this.after = at;
    const observed = pos + age;
    const error = Math.abs(observed - next.posMs);
    // A saved playback position can trail the visible clock by several seconds.
    // Use it for a clear discontinuity, never to undo a smaller screen correction.
    const tolerance = observed < next.posMs ? 6000 : 4000;
    if (this.source === 'display' && (next.at - this.displayAt < 4000 || error < tolerance)) return;
    if (this.source === 'waiting' || error > 500) next.posMs = observed;
    this.source = 'kugou';
  }

  labelSource(now) {
    if (this.source === 'bar' && now - this.displayAt > 4000) return 'coast';
    if (this.source === 'display' && now - this.displayAt > 12000) return 'coast';
    if (this.source === 'kugou' && now - this.after > 40000) return 'coast';
    return this.source;
  }
}
