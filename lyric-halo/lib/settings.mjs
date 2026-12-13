export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  layout: 'stack',
  fontSize: 24,
  fontFamily: 'system',
  fontWeight: 600,
  textAlign: 'center',
  accent: '#7dd3fc',
  glow: true,
  glass: true,
  translation: true,
  karaoke: true,
  offsetMs: 0,
  providers: ['netease', 'qq', 'kugou'],
  hideWhenPaused: true,
  showProgress: true,
  showProvider: true,
  allowAnyMedia: false,
  ambientOpacity: 0.34,
  tone: 'light',
  matchMode: 'fast',
  motion: 'subtle',
  dock: 'auto',
  dockX: 1,
  dockY: 1,
  style: 'capsule',
  covers: true,
});

const ENUMS = {
  layout: ['stack', 'single', 'focus'],
  fontFamily: ['system', 'rounded', 'serif', 'mono'],
  textAlign: ['left', 'center'],
  tone: ['light', 'auto'],
  matchMode: ['fast', 'accurate'],
  motion: ['full', 'subtle', 'off'],
  dock: ['auto', 'center', 'left', 'right', 'custom'],
  style: ['capsule', 'card'],
};

const NUMBER_RANGES = {
  dockX: [0, 1],
  dockY: [0, 1],
  fontSize: [12, 64],
  fontWeight: [300, 900],
  offsetMs: [-60000, 60000],
  ambientOpacity: [0.05, 0.6],
};

const PROVIDERS = ['netease', 'qq', 'kugou'];

export function sanitizeSettings(input = {}) {
  const merged = { ...DEFAULT_SETTINGS };
  for (const [key, value] of Object.entries(input || {})) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
    if (ENUMS[key]) {
      if (ENUMS[key].includes(value)) merged[key] = value;
      continue;
    }
    if (NUMBER_RANGES[key]) {
      const number = Number(value);
      if (Number.isFinite(number)) {
        merged[key] = Math.min(NUMBER_RANGES[key][1], Math.max(NUMBER_RANGES[key][0], number));
      }
      continue;
    }
    if (key === 'providers') {
      const list = Array.isArray(value) ? value.filter(id => PROVIDERS.includes(id)) : [];
      merged.providers = list.length ? [...new Set(list)] : [...DEFAULT_SETTINGS.providers];
      continue;
    }
    if (key === 'accent') {
      if (/^#[0-9a-f]{3,8}$/i.test(String(value))) merged.accent = String(value);
      continue;
    }
    if (typeof value === typeof DEFAULT_SETTINGS[key]) merged[key] = value;
  }
  return merged;
}

export class SettingsStore {
  constructor(db) {
    this.db = db;
    this.value = { ...DEFAULT_SETTINGS };
    if (this.db) {
      try {
        this.db.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);');
      } catch {
        this.db = null;
      }
    }
    this.persisted = Boolean(this.db);
  }

  load() {
    if (!this.db) return this.value;
    try {
      const row = this.db.prepare('SELECT json FROM settings WHERE id = 1').get();
      if (row?.json) this.value = sanitizeSettings(JSON.parse(row.json));
    } catch {
      this.value = { ...DEFAULT_SETTINGS };
    }
    return this.value;
  }

  save(patch) {
    this.value = sanitizeSettings({ ...this.value, ...(patch || {}) });
    if (this.db) {
      try {
        this.db.prepare(
          'INSERT INTO settings (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json',
        ).run(JSON.stringify(this.value));
        this.persisted = true;
      } catch {
        this.persisted = false;
      }
    }
    return this.value;
  }
}
