// Offline TPI iframe regression test. Requires playwright-core and Chromium.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 449, height: 451 } });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.setDefaultTimeout(3000);
    await page.route('http://127.0.0.1/**', route => {
      const file = new URL(route.request().url()).pathname;
      return file === '/' ? route.fulfill({ contentType: 'text/html', body: '<style>body{margin:0}iframe{border:0;width:100%;height:100%}</style>' })
        : route.fulfill({ path: path.join(__dirname, '../lyric-halo', file) });
    });
    await page.goto('http://127.0.0.1/');
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      const lyric = { status: 'ready', providerLabel: '酷狗音乐', revision: 2, lines: [
        { t: 0, end: 4000, text: '星幕降落', tr: 'Night has fallen' },
        { t: 4000, end: 7000, text: '风吹过长街' },
      ] };
      const media = { title: '慢慢', sourceLabel: '酷狗音乐', artist: '星幕计划', playing: false, posMs: 2300, endMs: 9000 };
      window.fixture = { lyric, media, settings: { motion: 'off', translation: true, covers: true, hideWhenPaused: false }, cache: { entries: 3 } };
      window.send = payload => frame.contentWindow.postMessage({ tpi: 'host', ...payload }, '*');
      window.calls = [];
      window.onmessage = ({ data }) => {
        if (data.type === 'ready') return send({ type: 'hello', view: window.mode || 'tune' });
        if (data.type !== 'post') return;
        const { action, settings } = data.message;
        calls.push(data.message);
        if (settings) Object.assign(fixture.settings, settings);
        const value = action === 'snapshot' || action === 'playback' ? fixture : action === 'settings:set' ? { settings: fixture.settings }
          : action === 'cache:stats' ? fixture.cache
          : action === 'cache:clear' ? { ok: false, error: '清空失败' } : { ...lyric, ok: true };
        send({ type: 'reply', id: data.id, ok: !window.rejectSnapshot || action !== 'snapshot', value });
      };
      frame.src = '/views/app.html';
      document.body.append(frame);
    });
    const f = page.frameLocator('iframe');
    await f.getByText('慢慢', { exact: true }).filter({ visible: true }).first().waitFor();
    const tab = name => f.locator('.tabs button[data-tab=' + name + ']');
    const opt = name => f.locator('input[data-setting=' + name + ']');
    const handle = f.locator('#dockHandle');
    const point = await handle.boundingBox();
    await page.mouse.move(point.x + 15, point.y + 12);
    await page.mouse.down();
    await page.mouse.move(point.x - 128, point.y - 36, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(() => fixture.settings.dock === 'custom');
    const pos = await page.evaluate(() => fixture.settings);
    assert.ok(pos.dockX < 0.7 && pos.dockX > 0 && pos.dockY < 0.5 && pos.dockY > 0);
    await handle.press('ArrowLeft');
    await page.waitForFunction(x => fixture.settings.dockX < x, pos.dockX);
    await f.locator('button[data-dock="auto"]').click();
    await page.waitForFunction(() => fixture.settings.dock === 'auto');
    await opt('translation').evaluate(el => {
      el.click();
      document.querySelector('input[data-setting=covers]').click();
    });
    await page.waitForTimeout(260);
    const saved = await page.evaluate(() => fixture.settings);
    assert.equal(saved.translation, false, 'two quick changes must both persist');
    assert.equal(saved.covers, false);
    await tab('sync').click();
    assert.equal(await tab('sync').getAttribute('aria-selected'), 'true');
    const status = (clockSource, posMs) => page.evaluate(([clockSource, posMs]) => send({ type: 'push',
      message: { type: 'tick', media: { ...fixture.media, clockSource, clockFallback: true, posMs } },
    }), [clockSource, posMs]);
    await status('waiting', 5200);
    await f.locator('#tuneCur').getByText('等待播放器进度').waitFor();
    assert.equal(await f.locator('#tuneNext').textContent(), '');
    await status('display', 5200);
    await f.locator('#tuneCur').getByText('风吹过长街').waitFor();
    assert.match(await f.locator('#calibHint').textContent(), /播放器读秒/);
    const early = f.getByText(/早\s*300/).first();
    await early.click();
    await early.click();
    assert.equal(await opt('offsetMs').inputValue(), '600', 'positive offset advances lyrics');
    await f.getByText(/晚\s*300/).first().click();
    assert.equal(await opt('offsetMs').inputValue(), '300');
    await tab('sync').press('ArrowRight');
    assert.equal(await tab('source').getAttribute('aria-selected'), 'true');
    await f.locator('#searchTitle').fill('夜色');
    await f.locator('#searchTitle').press('Enter');
    await page.waitForFunction(() => calls.some(m => m.action === 'lyric:search' && m.title === '夜色'));
    await tab('about').click();
    await f.locator('#clearCacheBtn').click();
    await f.locator('#clearCacheBtn').click();
    await page.waitForFunction(() => calls.some(m => m.action === 'cache:clear'));
    assert.match(await f.locator('#cacheText').textContent(), /3/);
    await page.evaluate(() => send({ type: 'push', message: { type: 'cache', cache: { entries: 8 } } }));
    await f.getByText('8 首', { exact: true }).waitFor();
    for (const [width, height] of [[320, 380], [449, 451], [810, 680]]) {
      await page.setViewportSize({ width, height });
      const sizes = [];
      for (const name of ['display', 'sync', 'about', 'source']) {
        await tab(name).click();
        sizes.push(await f.locator('#player').evaluate(n => [n.offsetWidth, n.offsetHeight]));
        assert.ok(await f.locator('.panels').evaluate(n => n.scrollWidth <= n.clientWidth + 1), name + ' overflows');
      }
      assert.equal(new Set(sizes.map(size => size.join('x'))).size, 1);
      assert.deepEqual(sizes[0], [Math.min(420, width - 16), Math.min(520, height - 16)]);
    }
    await page.evaluate(() => {
      window.mode = 'ambient';
      fixture.settings.motion = 'subtle';
      document.querySelector('iframe').src = '/views/app.html?ambient';
    });
    await f.locator('#ambientCur').getByText('星幕降落').first().waitFor();
    const card = f.locator('#ambientCard');
    await status('waiting', 5200);
    await card.waitFor({ state: 'hidden' });
    await status('kugou', 2300);
    await card.waitFor({ state: 'visible' });
    const before = await card.boundingBox();
    await page.evaluate(() => send({ type: 'push', message: { type: 'tick', media: { ...fixture.media, posMs: 5200 } } }));
    await f.locator('#ambientCur').getByText('风吹过长街').first().waitFor();
    assert.deepEqual(await card.boundingBox(), before);
    assert.equal(await f.locator('#ambientCur').evaluate(n => n.style.getPropertyValue('--p')), '100%');
    await page.evaluate(() => {
      fixture.lyric.lines[1].text = '走过一条很长很长的街道，在路灯亮起的时候，遇见微风';
      send({ type: 'push', message: { type: 'lyric', lyric: fixture.lyric } });
    });
    await f.locator('#ambientCur.wrap').waitFor();
    assert.deepEqual(await card.boundingBox(), before, 'long lyrics should not shift the card');
    await page.evaluate(() => send({ type: 'push', message: { type: 'lyric', lyric: { status: 'loading', revision: 3 } } }));
    await card.waitFor({ state: 'hidden' });
    await page.evaluate(() => send({ type: 'push', message: { type: 'lyric', lyric: { ...fixture.lyric, revision: 4 } } }));
    await card.waitFor({ state: 'visible' });
    await page.evaluate(() => send({ type: 'push', message: { type: 'settings', settings: { hideWhenPaused: true } } }));
    await card.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      fixture.settings.hideWhenPaused = true;
      fixture.lyric.revision = 4;
      send({ type: 'push', message: { type: 'tick', media: { ...fixture.media, playing: true } } });
    });
    await card.waitFor({ state: 'visible' });
    // The player paused, but its single transition event was lost.
    await card.waitFor({ state: 'hidden', timeout: 4300 });
    await page.evaluate(() => send({ type: 'push', message: { type: 'settings', settings: { hideWhenPaused: false } } }));
    await card.waitFor({ state: 'visible' });
    assert.equal(await f.locator('body').evaluate(el => el.classList.contains('paused')), true);
    await page.setViewportSize({ width: 327, height: 240 });
    await page.evaluate(() => {
      window.mode = 'tune';
      fixture.media = null;
      fixture.lyric = { status: 'idle', lines: [], revision: 5 };
      fixture.sidecar = { state: 'running' };
      document.querySelector('iframe').src = '/views/app.html?startup';
    });
    await f.locator('#tuneCur').getByText('播放歌曲后自动显示歌词').waitFor();
    const connection = state => page.evaluate(state => send({ type: 'push',
      message: { type: 'tick', media: null, sidecar: { state } } }), state);
    await connection('unavailable');
    await f.locator('#tuneCur').getByText('请更新客户端并重新启用').waitFor();
    await tab('about').click();
    await f.locator('#startupHint').getByText(/缺少伴生进程接口/).waitFor();
    await connection('error');
    await f.locator('#startupHint').getByText(/检查插件/).waitFor();
    await connection('running');
    await f.locator('#tuneTitle').getByText('等待播放').waitFor();
    await f.locator('#visibilityBtn').click();
    await f.locator('#tuneCur').getByText(/眼睛开启/).waitFor();
    await page.setViewportSize({ width: 900, height: 740 });
    await page.evaluate(() => {
      window.mode = 'lab';
      fixture.sidecar = { state: 'unavailable' };
      document.querySelector('iframe').src = '/views/lab.html';
    });
    await f.locator('#sub').getByText(/更新客户端/).waitFor();
    await connection('running');
    await f.locator('#sub').getByText(/自动显示/).waitFor();
    await f.locator('#log').getByText(/SMTC 已连接/).waitFor();
    await page.evaluate(() => {
      window.rejectSnapshot = true;
      document.querySelector('iframe').src = '/views/lab.html?offline';
    });
    await f.locator('#title').getByText('未收到插件响应').waitFor();
    await connection('running');
    await f.locator('#title').getByText('等待播放').waitFor();
    assert.equal(await f.locator('#feedback').textContent(), '');
    await page.evaluate(() => {
      window.mode = 'tune';
      document.querySelector('iframe').src = '/views/app.html?offline';
    });
    await f.locator('#tuneCur').getByText('请检查插件是否已启用').waitFor();
    assert.deepEqual(errors, []);
    console.log('VIEW TEST OK');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
