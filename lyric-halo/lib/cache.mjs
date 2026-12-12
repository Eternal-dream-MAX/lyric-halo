const MAX_ENTRIES = 240;

function keyOf(media) {
  const text = `${media.artist || ''}|${media.title || ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
  const bucket = Math.round((Number(media.durationMs) || 0) / 5000);
  // Old zero-clock calibrations often contain the entire elapsed song.
  return `${text.replace(/[|]+$/, '')}|${bucket}${media.autoClock ? '|auto' : ''}`;
}

export class LyricCache {
  constructor(db) {
    this.db = db;
    this.memory = new Map();
    this.offsets = new Map();
    if (this.db) {
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS lyric_cache (
            key TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            used_at INTEGER NOT NULL,
            hits INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS lyric_cache_used ON lyric_cache(used_at DESC);
          CREATE TABLE IF NOT EXISTS track_offset (
            key TEXT PRIMARY KEY,
            offset INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
        `);
      } catch {
        this.db = null;
      }
    }
  }

  /** Per-track calibration, in ms. Survives restarts; 0 means "not calibrated". */
  offsetOf(media) {
    const key = keyOf(media);
    if (!key || key === '|') return 0;
    if (!this.db) return this.offsets.get(key) || 0;
    try {
      const row = this.db.prepare('SELECT offset FROM track_offset WHERE key = ?').get(key);
      return Number(row?.offset) || 0;
    } catch {
      return 0;
    }
  }

  setOffset(media, offset) {
    const key = keyOf(media);
    if (!key || key === '|') return 0;
    const value = Math.round(Number(offset) || 0);
    if (!this.db) {
      if (value) this.offsets.set(key, value);
      else this.offsets.delete(key);
      return value;
    }
    try {
      if (!value) {
        this.db.prepare('DELETE FROM track_offset WHERE key = ?').run(key);
      } else {
        this.db.prepare(
          'INSERT INTO track_offset (key, offset, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET offset = excluded.offset, updated_at = excluded.updated_at',
        ).run(key, value, Date.now());
        this.db.prepare(
          'DELETE FROM track_offset WHERE key NOT IN (SELECT key FROM track_offset ORDER BY updated_at DESC LIMIT 240)',
        ).run();
      }
    } catch {
      return null;
    }
    return value;
  }

  get(media) {
    const key = keyOf(media);
    if (!key || key === '|') return null;
    if (!this.db) {
      const entry = this.memory.get(key);
      if (!entry) return null;
      this.memory.delete(key);
      this.memory.set(key, entry);
      return entry;
    }
    try {
      const row = this.db.prepare('SELECT payload, hits FROM lyric_cache WHERE key = ?').get(key);
      if (!row) return null;
      this.db.prepare('UPDATE lyric_cache SET used_at = ?, hits = hits + 1 WHERE key = ?').run(Date.now(), key);
      return JSON.parse(row.payload);
    } catch {
      return null;
    }
  }

  set(media, payload) {
    const key = keyOf(media);
    if (!key || key === '|') return;
    if (!this.db) {
      this.memory.delete(key);
      this.memory.set(key, payload);
      while (this.memory.size > MAX_ENTRIES) this.memory.delete(this.memory.keys().next().value);
      return;
    }
    try {
      this.db.prepare(
        'INSERT INTO lyric_cache (key, payload, used_at, hits) VALUES (?, ?, ?, 0) ' +
        'ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, used_at = excluded.used_at',
      ).run(key, JSON.stringify(payload), Date.now());
      this.db.prepare(
        'DELETE FROM lyric_cache WHERE key NOT IN (SELECT key FROM lyric_cache ORDER BY used_at DESC LIMIT ?)',
      ).run(MAX_ENTRIES);
    } catch {
      // cache is best-effort
    }
  }

  stats() {
    if (!this.db) return { entries: this.memory.size, lines: 0, offsets: this.offsets.size };
    try {
      const row = this.db.prepare('SELECT COUNT(*) AS total FROM lyric_cache').get();
      const offsets = this.db.prepare('SELECT COUNT(*) AS total FROM track_offset').get();
      return { entries: row?.total || 0, lines: 0, offsets: offsets?.total || 0 };
    } catch {
      return { entries: 0, lines: 0, offsets: 0 };
    }
  }

  clear() {
    if (!this.db) {
      this.memory.clear();
      return true;
    }
    try {
      this.db.exec('DELETE FROM lyric_cache;');
      return true;
    } catch {
      return false;
    }
  }

  clearOffsets() {
    this.offsets.clear();
    if (!this.db) return;
    try {
      this.db.exec('DELETE FROM track_offset;');
    } catch {
      // ignore
    }
  }

  flush() {}
}

export { keyOf };
