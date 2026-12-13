import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.__tianshuTPI = { version: '3.0', defineTianshuPlugin: spec => spec };
const plugin = (await import('../lyric-halo/index.mjs')).default;

for (const sidecars of [undefined, {}]) {
  test('缺少可调用的伴生进程接口时给出提示，并在停用后清空', async () => {
    const statuses = [], logs = [];
    const app = await plugin.activate({
      sidecars, log: { debug: line => logs.push(line) },
      ui: { setStatus: (id, text) => statuses.push(text) },
    });
    const snapshot = await app.ui.onMessage('tune', { action: 'snapshot' });
    assert.equal(snapshot.sidecar.state, 'unavailable');
    assert.match(statuses.at(-1) || '', /更新客户端/);
    assert.ok(logs.some(line => line.includes('unavailable')));
    const result = await app.tools.find(tool => tool.name === 'lyric_now_playing').execute();
    assert.match(result.content, /客户端/);
    await app.dispose();
    assert.equal(statuses.at(-1), null);
  });
}

test('启动失败时给出诊断入口，不暴露系统错误', { skip: process.platform !== 'win32' }, async () => {
  const statuses = [], logs = [];
  const app = await plugin.activate({
    sidecars: { spawn: async () => { throw new Error('local-path-example'); } },
    log: { debug: line => logs.push(line) },
    ui: { setStatus: (id, text) => statuses.push(text) },
  });
  const snapshot = await app.ui.onMessage('lab', { action: 'snapshot' });
  assert.equal(snapshot.sidecar.state, 'error');
  assert.match(statuses.at(-1) || '', /诊断/);
  assert.doesNotMatch(JSON.stringify([statuses, logs, snapshot]), /local-path-example/);
  await app.dispose();
});
