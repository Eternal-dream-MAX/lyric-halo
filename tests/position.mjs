import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dockPosition } from '../lyric-halo/lib/spring.mjs';
import { SettingsStore } from '../lyric-halo/lib/settings.mjs';

test('侧栏和输入区歌词都能打开独立设置页', () => {
  const ui = JSON.parse(readFileSync(new URL('../lyric-halo/tianshu.plugin.json', import.meta.url))).contributes.ui;
  assert.ok(ui.navigation.some(nav => nav.view === 'tune' && nav.label === '歌词设置'));
  assert.equal(ui.statusItems.find(item => item.id === 'now').view, 'tune');
  assert.ok(ui.navigation.some(nav => nav.view === 'lab'));
});

test('自定义位置可保存，缩放后仍在可用区域，预设可以覆盖它', () => {
  const db = new DatabaseSync(':memory:');
  const store = new SettingsStore(db);
  store.save({ dock: 'custom', dockX: 0.25, dockY: 0.5 });
  const saved = new SettingsStore(db).load();
  assert.equal(saved.dock, 'custom');
  for (const width of [850, 1536]) {
    const opts = { width, height: 812, cardW: 360, cardH: 50, ...saved };
    assert.deepEqual(dockPosition({ ...opts, mode: saved.dock }), { x: 20 + (width - 400) / 4, y: 347 });
    assert.deepEqual(dockPosition({ ...opts, mode: 'right' }), { x: width - 380, y: 622 });
  }
  const edge = store.save({ dockX: -2, dockY: 1.5 });
  assert.equal(edge.dockX, 0);
  assert.equal(edge.dockY, 1);
  db.close();
});
