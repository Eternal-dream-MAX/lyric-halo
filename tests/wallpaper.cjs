// Run from the repository root with playwright-core, pngjs and Microsoft Edge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { PNG } = require('pngjs');

const parent = 'http://tauri.localhost/';
const child = 'http://plugin.localhost:63456/';
const root = path.resolve(__dirname, '../lyric-halo');
const videoPath = process.argv[2];
const fixture = {
  lyric: { status: 'ready', revision: 1, lines: [{ t: 0, end: 10000, text: '星幕歌词' }] },
  media: { title: 'Example', playing: false, posMs: 5000, endMs: 150000 },
  settings: { motion: 'off', covers: false, hideWhenPaused: false },
};

async function test(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1536, height: 824 }, colorScheme: scheme });
  page.setDefaultTimeout(3500);
  const isolation = { 'Cross-Origin-Embedder-Policy': 'require-corp' };
  let failure = '';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (videoPath && url.href === parent + 'wall.mp4') return route.fulfill({ path: videoPath, contentType: 'video/mp4' });
    if (url.href === parent) return route.fulfill({ contentType: 'text/html',
      headers: { ...isolation, 'Cross-Origin-Opener-Policy': 'same-origin' }, body: `<!doctype html>
      <style>html{color-scheme:${scheme}}body{margin:0}
      .wall{position:fixed;inset:0;z-index:-1;background:linear-gradient(90deg,#21151a 50%,#7c747a 50%)}
      iframe{position:fixed;inset:0;border:0;width:100%;height:100%;background:transparent;color-scheme:normal}
      </style><div class="wall"></div>` });
    if (url.href === parent + 'guard.mjs') return route.fulfill({ path: path.resolve(__dirname, '../host/ambient-frame.mjs') });
    if (url.origin !== new URL(child).origin) return route.abort();
    if (failure && url.pathname.endsWith(failure)) return route.abort('connectionrefused');
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
    const headers = failure === 'deny' ? { 'X-Frame-Options': 'DENY' }
      : failure === 'csp' ? { 'Content-Security-Policy': "frame-ancestors 'none'" } : {};
    // Synthetic cross-origin document served only inside this intercepted browser context.
    if (failure !== 'corp' && file.endsWith('.html')) headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    return route.fulfill({ path: file, headers: failure === 'coep' ? headers : { ...isolation, ...headers } });
  });
  await page.goto(parent);
  const pixels = async () => PNG.sync.read(await page.screenshot()).data;
  const baseline = await pixels();
  const wallpaper = async label => {
    const img = await pixels();
    for (const [x, y] of [[40, 700], [1480, 800]]) {
      const i = (y * 1536 + x) * 4;
      assert.deepEqual([...img.subarray(i, i + 3)], [...baseline.subarray(i, i + 3)], label);
    }
  };
  await page.evaluate(({ child, scheme, fixture }) => {
    const frame = window.frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts allow-same-origin';
    window.send = msg => frame.contentWindow.postMessage({ tpi: 'host', ...msg }, child);
    window.hello = () => send({
      type: 'hello', view: 'ambient', theme: { colorScheme: scheme },
      context: { followsHostColorScheme: !!window.adaptive },
    });
    window.onmessage = ({ source, origin, data }) => {
      if (source !== frame.contentWindow || origin !== new URL(child).origin || data.tpi !== 'view') return;
      if (data.type === 'ready' && !window.waiting) hello();
      if (data.type === 'post') send({ type: 'reply', id: data.id, ok: !window.rejectSnapshot, value: fixture });
    };
    document.body.append(frame);
  }, { child, scheme, fixture });
  const load = async (fail = '', query = '') => {
    failure = fail;
    await page.evaluate(url => new Promise(resolve => {
      window.guard?.hide();
      frame.onload = () => resolve();
      frame.src = url;
    }), child + 'views/app.html' + query);
  };
  const lyrics = page.frameLocator('iframe').locator('#ambientCur').getByText('星幕歌词');
  const visible = async label => {
    await lyrics.first().waitFor();
    await wallpaper(label);
    assert.ok(!(await pixels()).equals(baseline), label + ' should show lyrics');
  };
  await load();
  await visible(scheme);
  assert.equal(await page.frameLocator('iframe').locator('#tuneView').count(), 0, 'no settings in ambient view');
  const other = scheme === 'dark' ? 'light' : 'dark';
  await page.evaluate(colorScheme => send({ type: 'theme', theme: { colorScheme } }), other);
  await page.frameLocator('iframe').locator('html[data-theme=' + other + ']').waitFor();
  assert.equal(await page.frameLocator('iframe').locator('body').evaluate(n => getComputedStyle(n).colorScheme), other);
  await visible('theme change');
  await page.evaluate(colorScheme => {
    window.adaptive = true;
    frame.style.colorScheme = colorScheme;
  }, scheme);
  await load();
  await visible('adaptive canvas');
  await page.evaluate(colorScheme => {
    frame.style.colorScheme = colorScheme;
    send({ type: 'theme', theme: { colorScheme } });
  }, other);
  await page.frameLocator('iframe').locator('html[data-theme=' + other + ']').waitFor();
  await visible('adaptive theme change');
  await page.evaluate(() => { window.adaptive = false; frame.style.colorScheme = ''; });
  await load('', '?demo=1');
  await visible('embedded demo parameter');
  assert.equal(await page.frameLocator('iframe').locator('.demo-bg').count(), 0);
  await page.evaluate(() => { window.waiting = true; });
  await load();
  assert.equal(await page.frameLocator('iframe').locator('.app > section').count(), 0, 'no view before hello');
  assert.ok((await pixels()).equals(baseline), 'waiting for hello');
  await page.evaluate(() => { window.waiting = false; hello(); });
  await visible('late hello');
  for (const fail of ['app.mjs', 'app.css', 'tpi-view.mjs']) {
    await load(fail);
    await page.waitForTimeout(100);
    assert.equal(await page.frameLocator('iframe').locator('.app > section').count(), 0, fail);
    assert.ok((await pixels()).equals(baseline), fail);
  }
  await page.evaluate(async () => {
    const { guardAmbientFrame } = await import('/guard.mjs');
    const meta = document.createElement('meta');
    meta.name = 'color-scheme';
    meta.content = 'light dark';
    document.head.append(meta);
    window.guard = guardAmbientFrame(frame, new URL(frame.src).origin);
  });
  await page.evaluate(() => { window.waiting = true; });
  await load();
  assert.ok((await pixels()).equals(baseline), 'guard waits for plugin');
  await page.evaluate(() => { guard.hide(); window.waiting = false; hello(); });
  await lyrics.first().waitFor();
  await page.waitForTimeout(100);
  assert.ok((await pixels()).equals(baseline), 'late acknowledgment must not reveal stale document');
  await page.evaluate(() => { window.rejectSnapshot = true; });
  await load();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => getComputedStyle(frame).opacity), '0');
  await page.evaluate(() => { window.rejectSnapshot = false; });
  for (const fail of ['app.html', 'deny', 'csp', 'coep', 'corp']) {
    await load(fail);
    await page.waitForTimeout(150);
    assert.ok(await page.frames()[1].evaluate(() => !!document.querySelector('#sub-frame-error')), fail);
    assert.ok((await pixels()).equals(baseline), 'navigation failure ' + fail);
    await load();
    await page.waitForFunction(() => getComputedStyle(frame).opacity === '1');
    await visible('recovered after ' + fail);
  }
  if (videoPath) {
    await page.evaluate(async () => {
      const video = window.video = document.createElement('video');
      video.muted = video.loop = true;
      video.src = '/wall.mp4';
      video.style = 'width:100%;height:100%;object-fit:cover';
      document.querySelector('.wall').append(video);
      await video.play();
    });
    for (const step of ['playing', 'corp', 'recovered']) {
      const before = await page.evaluate(() => video.currentTime);
      if (step !== 'playing') await load(step === 'corp' ? 'corp' : '');
      if (step !== 'corp') await page.waitForFunction(() => getComputedStyle(frame).opacity === '1');
      await page.waitForFunction(t => video.currentTime > t + 0.35 && video.readyState === 4, before);
      // Freeze the video for a same-frame comparison, then resume between cases.
      await page.evaluate(() => video.pause());
      await page.waitForTimeout(100);
      const shown = await pixels();
      await page.evaluate(() => { frame.style.visibility = 'hidden'; });
      const hidden = await pixels();
      let diff = 0;
      for (let i = 0; i < shown.length; i += 4) {
        if (shown.readUInt32LE(i) !== hidden.readUInt32LE(i)) diff++;
      }
      console.log(scheme, step, diff, 'changed pixels');
      assert.ok(step === 'corp' ? diff === 0 : diff > 0 && diff < 1536 * 824 / 10);
      await page.evaluate(() => { frame.style.visibility = ''; return video.play(); });
    }
    await page.evaluate(() => video.remove());
  }
  await page.clock.install();
  await page.evaluate(() => { window.waiting = true; });
  await load();
  await page.clock.fastForward(11000);
  await page.evaluate(() => hello());
  await lyrics.first().waitFor();
  await page.waitForTimeout(100);
  assert.ok((await pixels()).equals(baseline), 'timed out document must stay hidden');
  await page.evaluate(() => guard.dispose());
  await page.goto(child + 'views/app.html');
  assert.equal(await page.locator('.demo-bg').count(), 0);
  await page.goto(child + 'views/app.html?demo=1');
  await page.locator('.demo-bg').waitFor();
  await page.close();
  console.log('wallpaper OK', scheme);
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    console.log('Edge', browser.version());
    for (const scheme of ['dark', 'light']) await test(browser, scheme);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
