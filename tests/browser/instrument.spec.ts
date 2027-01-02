import { compareModules } from './parity.ts';
import { devices, expect, test, type Page } from '@playwright/test';
import { build, transform } from 'esbuild';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { collectMaxWeb } from '../../scripts/collect-max-web.mjs';
import { startReceiver } from '../../max/receiver.mjs';

const visual = (page: Page) => page.locator('.visual');
const editorChannel = (page: Page, channel: 'A' | 'B') =>
  page.locator('#editor-channel').getByRole('button', { name: 'Канал ' + channel });
const output = 'test-results/atlas-review';

async function open(page: Page, url = '/') {
  await page.goto(url);
  await page.locator('#enter-fullscreen').click();
  await expect(page.locator('.graphic[data-renderer]')).toBeAttached();
}

async function armHarpArp(page: Page) {
  const harp = page.locator('#lower-window');
  await harp.getByRole('button', { name: 'Арпеджиатор', exact: true }).click();
  await harp.getByRole('button', { name: 'Удерживать ноты арпеджиатора' }).click();
  await harp.locator('.string').first().click();
}

async function euclidean(page: Page) {
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="pulse"]').click();
  await expect(page.locator('#lower-window .module-choice')).toHaveText('Euclidean');
}

async function screenshot(page: Page, name: string) {
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: output + '/' + name + '.png', fullPage: name.startsWith('mobile-'), animations: 'disabled' });
}

async function noOverflow(page: Page) {
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(size[0]).toBeLessThanOrEqual(size[1] + 1);
}

async function zoneSizes(page: Page) {
  return page.evaluate(() => ['#lower-window', '#panel-chords'].flatMap(selector => {
    const element = document.querySelector<HTMLElement>(selector)!;
    return [element.offsetLeft, element.offsetTop, element.offsetWidth, element.offsetHeight];
  }));
}

test('photographs and plays the four main surfaces', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await splitLayout(page);
  await page.locator('.key').filter({ hasText: /^Dm$/ }).press('Space');
  await expect(page.locator('.graphic-chord')).toHaveText('Dm');
  await screenshot(page, browserName + '-atlas');

  await euclidean(page);
  await page.locator('.pulse .arp-toggle').click();
  await page.locator('#transport-toggle').click();
  await expect(page.locator('.pulse')).toHaveAttribute('data-step', /^\d+$/);
  const bass = page.locator('.pulse-layer').first().locator('output');
  await expect(bass).toHaveText('D3');
  await page.locator('#lower-window').getByRole('slider', { name: 'Октава' }).fill('1');
  await expect(bass).toHaveText('D4');
  await page.getByRole('button', { name: 'Мьют: Бас' }).click();
  await expect(page.getByRole('button', { name: 'Мьют: Бас' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.pulse .arp-toggle')).toHaveText('Stop');
  await screenshot(page, browserName + '-euclidean');
  await page.locator('#transport-toggle').click();
  await expect(page.locator('.pulse')).toHaveAttribute('data-step', '');
  await expect(visual(page)).toHaveAttribute('data-voices', '0');
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="harp"]').click();
  await page.locator('#tab-routing').click();
  await expect(page.locator('.signal-route')).toHaveCount(2);
  await screenshot(page, browserName + '-routing');
  await page.locator('#tab-effects').click();
  const type = page.getByRole('slider', { name: 'Тип фильтра' });
  await type.press('Home');
  await type.press('ArrowRight');
  await expect(type).toHaveAttribute('aria-valuetext', 'LPF');
  await type.press('ArrowRight');
  await expect(type).toHaveAttribute('aria-valuetext', 'LP4');
  await page.getByRole('slider', { name: 'Резонанс' }).fill('11');
  await expect(page.locator('.filter-lfo canvas')).toBeVisible();
  await page.getByRole('slider', { name: 'Форма волны LFO' }).press('ArrowRight');
  const depth = page.getByRole('slider', { name: 'Глубина' });
  await depth.fill('5');
  await expect(depth).toHaveAttribute('aria-valuetext', '±12 пт');
  const division = page.getByRole('slider', { name: 'Деление LFO' });
  await expect(division).toHaveAttribute('aria-valuetext', '1/2');
  await division.press('ArrowLeft');
  await expect(division).toHaveAttribute('aria-valuetext', '1/4');
  await screenshot(page, browserName + '-filter');
  await editorChannel(page, 'B').click();
  await expect(type).toHaveAttribute('aria-valuetext', 'LPF');
  await type.fill('3');
  await expect(type).toHaveAttribute('aria-valuetext', 'BP');
  await expect(depth).toHaveAttribute('aria-valuetext', '0');
  await expect(division).toHaveAttribute('aria-valuetext', '1/2');
  await editorChannel(page, 'A').click();
  await expect(type).toHaveAttribute('aria-valuetext', 'LP4');
  await expect(depth).toHaveAttribute('aria-valuetext', '±12 пт');
  await expect(division).toHaveAttribute('aria-valuetext', '1/4');
  await expect(page.getByRole('slider', { name: 'Резонанс' })).toHaveValue('11');
  expect(errors).toEqual([]);
  await noOverflow(page);
});

test('full screen uses the whole instrument and has a visible exit', async ({ page }) => {
  await page.goto('/');
  const supported = await page.evaluate(() => Boolean(document.fullscreenEnabled));
  await page.locator('#enter-fullscreen').click();
  await expect(page.locator('#back-to-launcher')).toBeInViewport();
  await expect(page.locator('.visual button', { hasText: /На весь экран|Вынести проекцию/ })).toHaveCount(0);
  if (supported) {
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName)).toBe('HTML');
    await page.locator('#instrument-fullscreen').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
    await expect(page.locator('.instrument')).toBeVisible();
    await expect(page.locator('#instrument-fullscreen')).toBeInViewport();
    await page.locator('#instrument-fullscreen').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName)).toBe('HTML');
    await page.locator('#instrument-fullscreen').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
    await page.locator('#instrument-fullscreen').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName)).toBe('HTML');
  }
  await page.locator('.hold').click();
  await page.getByRole('button', { name: 'Dm', exact: true }).press('Space');
  await expect(page.locator('.key.held')).toHaveCount(1);
  await page.locator('#back-to-launcher').click();
  await expect(page.locator('#entry')).toBeVisible();
  await expect(page.locator('.instrument')).toBeHidden();
  await expect(visual(page)).toHaveAttribute('data-voices', '0');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});

test('compact landscape instrument switches modules without scrolling the page or releasing an upper chord', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.addInitScript(() => Object.defineProperties(document, {
    fullscreenEnabled: { value: false },
    webkitFullscreenEnabled: { value: false },
  }));
  await open(page);
  await page.locator('.hold').click();
  await page.getByRole('button', { name: 'Dm', exact: true }).press('Space');
  await expect(visual(page)).toHaveAttribute('data-voices', '4');
  await expect(page.locator('.chord-notes')).toHaveText('D3 F3 A3 D4');
  await expect(page.locator('.key.held')).toHaveCount(1);
  const string = (await page.locator('.string').first().boundingBox())!;
  await page.mouse.move(string.x + string.width / 2, string.y + string.height / 2);
  await page.mouse.down();
  await expect(visual(page)).toHaveAttribute('data-voices', '5');
  const picker = page.locator('[aria-controls="lower-module-options"]');
  const sizes = await zoneSizes(page);
  await picker.press('Enter');
  const menu = page.locator('#lower-module-options');
  await expect(menu.locator('[aria-pressed="true"]')).toHaveText('Арфа');
  await menu.getByRole('button', { name: 'Арфа' }).press('ArrowDown');
  await menu.getByRole('button', { name: 'Euclidean' }).press('Enter');
  await expect(picker).toHaveText('Euclidean');
  expect(await zoneSizes(page)).toEqual(sizes);
  await expect(picker).toBeFocused();
  await expect(menu).toBeHidden();
  await expect(visual(page)).toHaveAttribute('data-voices', '4');
  await page.mouse.up();
  await picker.click();
  await picker.press('Escape');
  await expect(menu).toBeHidden();
  await picker.click();
  await menu.getByRole('button', { name: 'Арфа' }).click();
  await expect(page.locator('.string').last()).toBeInViewport();
  await expect(page.locator('.key').last()).toBeInViewport();
  await expect(page.locator('#back-to-launcher')).toBeInViewport();
  await page.locator('#upper-window .module-parameters').click();
  await expect(page.locator('#upper-parameters')).toBeVisible();
  await page.locator('#upper-window .module-parameters').click();
  await expect(page.locator('#upper-parameters')).toBeHidden();
  await noOverflow(page);
  expect(await page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight])).toEqual([0, 320]);
});

async function splitLayout(page: Page) {
  const [chords, editor, lower, title, tabs] = await page.evaluate(() =>
    ['#panel-chords', '.editor-pane', '#lower-window', '#chords-heading', '.sections'].map(selector => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  expect(Math.abs(title.y - tabs.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(title.height - tabs.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(title.x + title.width - tabs.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(title.y + title.height - chords.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(chords.width - editor.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(chords.y - editor.y)).toBeLessThanOrEqual(1);
  expect(chords.x + chords.width).toBeLessThanOrEqual(editor.x + 1);
  expect(lower.y).toBeGreaterThanOrEqual(chords.y + chords.height - 1);
  expect(Math.abs(lower.x - chords.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(lower.x + lower.width - editor.x - editor.width)).toBeLessThanOrEqual(1);
}

test('iPhone and iPad launch from the Home Screen in landscape', async ({ browser, browserName }) => {
  test.skip(browserName !== 'webkit');
  for (const [device, width, height] of [['iPhone 13', 844, 390], ['iPad (gen 7)', 1080, 810]] as const) {
    const { defaultBrowserType, ...options } = devices[device];
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: height, height: width });
      await page.goto('/');
      await expect(page.locator('#mobile-install')).toBeHidden();
      await page.locator('#enter-fullscreen').tap();
      await expect(page.locator('#mobile-rotate')).toBeVisible();
      for (const id of ['harmonic-grid', 'orbit-guides', 'orbit-satellite']) {
        await expect(page.locator('#' + id)).toHaveAttribute('width', '0');
      }
      await page.setViewportSize({ width, height });
      await expect(page.locator('.instrument')).toBeVisible();
      await page.setViewportSize({ width: height, height: width });
      await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
      await page.reload();
      await expect(page.locator('#enter-fullscreen')).toBeVisible();
      await expect(page.locator('.instrument')).toHaveCount(0);
      await page.setViewportSize({ width, height });
      await page.locator('#enter-fullscreen').tap();
      await splitLayout(page);
      await page.locator('.key').filter({ hasText: /^Dm$/ }).tap();
      await expect(page.locator('.graphic-chord')).toHaveText('Dm');
      await page.locator('.string').nth(3).tap();
      await noOverflow(page);
      await screenshot(page, 'mobile-atlas-' + width);
      const sizes = await zoneSizes(page);
      await euclidean(page);
      expect(await zoneSizes(page)).toEqual(sizes);
      await expect(page.locator('.pulse-rings')).toBeInViewport();
      await screenshot(page, 'mobile-euclidean-' + width);
      await page.locator('.hold').tap();
      await page.getByRole('button', { name: 'Dm', exact: true }).tap();
      await page.locator('#tab-routing').tap();
      await expect(visual(page)).toBeHidden();
      await expect(page.locator('#editor-channel')).toBeHidden();
      await expect(page.locator('.key').last()).toBeInViewport();
      await expect(visual(page)).toHaveAttribute('data-voices', '4');
      await page.locator('#tab-synths').tap();
      await expect(editorChannel(page, 'A')).toBeInViewport();
      const synth = page.locator('#panel-synths');
      expect(await synth.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await noOverflow(page);
      await screenshot(page, 'mobile-synths-' + width);
      await page.locator('#tab-effects').tap();
      await page.getByRole('slider', { name: 'Тип фильтра' }).fill('1');
      const response = (await page.locator('.filter-main canvas').boundingBox())!;
      const wave = (await page.locator('.filter-lfo canvas').boundingBox())!;
      const controls = (await page.locator('.lfo-knobs').boundingBox())!;
      expect(response.x + response.width).toBeLessThanOrEqual(wave.x);
      expect(wave.y + wave.height).toBeLessThanOrEqual(controls.y);
      await noOverflow(page);
      await screenshot(page, 'mobile-filter-' + width);
      await page.locator('#tab-fx-reverb').tap();
      await page.getByRole('button', { name: 'Reclock', exact: true }).tap();
      await expect(page.locator('#reverb-knobs').getByRole('slider')).toHaveCount(3);
      await noOverflow(page);
    } finally { await context.close(); }
  }
});

test('multitouch keeps chord and harp voices independent and a touch drag sets the filter type', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  const client = await context.newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  async function point(selector: string, id: number) {
    const box = (await page.locator(selector).first().boundingBox())!;
    return { id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  const chord = await point('.key', 1);
  const string = await point('.string', 2);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [chord] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [chord, string] });
  await expect(visual(page)).toHaveAttribute('data-voices', '5');
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [chord, await point('.string:nth-child(5)', 2)] });
  await expect(page.locator('.string:nth-child(5)')).toHaveClass(/active/);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(visual(page)).toHaveAttribute('data-voices', '0');
  await page.locator('#tab-effects').click();
  await page.getByRole('slider', { name: 'Тип фильтра' }).press('Home');
  const knob = await point('.filter-knobs .knob-control', 3);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [knob] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...knob, y: knob.y - 32 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('slider', { name: 'Тип фильтра' })).toHaveAttribute('aria-valuetext', 'LP4');
});

test('Web MIDI uses one output and Arp releases its notes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await connectMidi(page);
  await expect(page.locator('#midi-routing, #lower-port, #upper-port, #padboard-port, #transport-continue')).toHaveCount(0);
  await page.locator('.string').first().press('Space');
  await page.locator('.string').first().press('Space');
  const bytes = () => page.evaluate(() => (window as Window & { packets: number[][] }).packets);
  expect((await bytes()).map(packet => packet[0])).toEqual([0x92, 0x82, 0x92, 0x82]);
  await armHarpArp(page);
  expect(await bytes()).toHaveLength(4);
  await page.locator('#transport-toggle').click();
  await expect.poll(async () => (await bytes()).length).toBeGreaterThan(4);
  await page.getByRole('button', { name: 'Арпеджиатор', exact: true }).click();
  const arpBytes = (await bytes()).slice(4);
  expect(arpBytes.filter(packet => packet[0] === 0x92).map(packet => packet[1]))
    .toEqual(arpBytes.filter(packet => packet[0] === 0x82).map(packet => packet[1]));
});

test('Max web assets serve Atlas and reconnect approved phones', async ({ page }) => {
  const temp = await mkdtemp(join(tmpdir(), 'atlas-max-'));
  const assets = await collectMaxWeb(resolve('dist'));
  const options = { assets, emit() {}, host: '127.0.0.1', pairingFile: join(temp, 'pairing') };
  let receiver = await startReceiver({ ...options, port: 0 });
  const url = new URL(receiver.urls[0]);
  try {
    await page.goto(url.href);
    await page.locator('#enter-fullscreen').click();
    await page.locator('#live-pair').click();
    await expect.poll(() => receiver.approvePairing()).toBe(true);
    await expect(page.locator('#live-start')).toBeHidden();
    await expect(page.locator('.graphic[data-renderer]')).toBeVisible();
    await page.locator('#tab-routing').click();
    await expect(page.locator('#lower-live-route')).toHaveText('Harp / Receiver');
    await page.locator('#midi-routing [data-value="shared"]').click();
    await expect(page.locator('#lower-live-route')).toHaveText('Chords / Server');
    const font = Object.keys(assets).find(path => path.endsWith('.woff2'))!;
    const fontResponse = await page.request.get(new URL(font, url).href);
    expect(fontResponse.headers()['content-type']).toBe('font/woff2');
    expect((await fontResponse.body()).subarray(0, 4).toString()).toBe('wOF2');
    for (const model of ['dub-resonator', 'nocturne', 'auto-wah', 'tape-stop', 'granular-freeze', 'spring-reverb']) {
      const asset = await page.request.get(new URL('faust/' + model + '-module.wasm', url).href);
      expect(asset.headers()['content-type']).toBe('application/wasm');
      expect((await asset.body()).subarray(0, 4)).toEqual(Buffer.from([0, 97, 115, 109]));
    }
    await receiver.close();
    await expect(page.locator('#live-warning')).toBeVisible();
    receiver = await startReceiver({ ...options, port: Number(url.port) });
    await expect(page.locator('#live-warning')).toBeHidden();
    await expect(page.locator('#lower-live-route')).toHaveText('Chords / Server');
  } finally {
    await receiver.close().catch(() => {});
    await rm(temp, { force: true, recursive: true });
  }
});

test('Max on iPhone requires its Home Screen app and keeps pairing across rotation', async ({ browser, browserName }) => {
  test.skip(browserName !== 'webkit');
  const temp = await mkdtemp(join(tmpdir(), 'iphone-max-'));
  const receiver = await startReceiver({
    assets: await collectMaxWeb(resolve('dist')), emit() {}, host: '127.0.0.1', port: 0,
    pairingFile: join(temp, 'pairing'),
  });
  const url = new URL(receiver.urls[0]);
  const { defaultBrowserType, ...device } = devices['iPhone SE'];
  const context = await browser.newContext(device);
  try {
    const tab = await context.newPage();
    await tab.goto(url.href);
    await expect(tab.locator('#mobile-install')).toBeVisible();
    await expect(tab.locator('#mobile-install-address')).toHaveText(url.origin + '/');
    await expect(tab.locator('#enter-fullscreen')).toBeHidden();
    await tab.setViewportSize({ width: 568, height: 320 });
    await expect(tab.locator('#mobile-install')).toBeVisible();
    await expect(tab.locator('.instrument')).toHaveCount(0);
    await screenshot(tab, 'iphone-live-install');
    await tab.close();

    const app = await context.newPage();
    await app.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await app.setViewportSize({ width: 320, height: 568 });
    await app.goto(url.href);
    await expect(app.locator('#mobile-rotate')).toBeVisible();
    await expect(app.locator('.instrument')).toHaveCount(0);
    await app.setViewportSize({ width: 568, height: 320 });
    await expect(app.locator('#live-pair')).toBeVisible();
    await app.locator('#live-pair').tap();
    await expect.poll(() => receiver.approvePairing()).toBe(true);
    await expect(app.locator('#live-start')).toBeHidden();
    await expect(app.locator('.key').last()).toBeInViewport();
    await expect(app.locator('.string').last()).toBeInViewport();
    await expect(app.locator('#back-to-launcher')).toBeInViewport();
    await noOverflow(app);
    await splitLayout(app);
    const meter = (await app.locator('.visual-meter').boundingBox())!;
    const readout = (await app.locator('.visual-readout').boundingBox())!;
    expect(meter.y + meter.height).toBeLessThanOrEqual(readout.y + readout.height + 1);
    expect(meter.y + meter.height).toBeLessThanOrEqual(321);
    await screenshot(app, 'iphone-live-atlas');
    await app.locator('.hold').tap();
    await app.getByRole('button', { name: 'Dm', exact: true }).tap();
    await expect(visual(app)).toHaveAttribute('data-voices', '4');
    await app.setViewportSize({ width: 320, height: 568 });
    await expect(app.locator('#mobile-rotate')).toBeVisible();
    await expect(app.locator('.instrument')).toBeHidden();
    await app.setViewportSize({ width: 568, height: 320 });
    await expect(app.locator('#live-start')).toBeHidden();
    await expect(visual(app)).toHaveAttribute('data-voices', '0');
    await screenshot(app, 'iphone-live-landscape');
    await app.locator('#back-to-launcher').tap();
    await expect(app.locator('#enter-fullscreen')).toBeVisible();
  } finally {
    await context.close();
    await receiver.close();
    await rm(temp, { force: true, recursive: true });
  }
});

test('Vintage Poly loads and retains separate modulation controls on A and B', async ({ page, browserName }) => {
  await open(page);
  await page.locator('#tab-synths').click();
  const a = page.locator('#synth-A-editor');
  const b = page.locator('#synth-B-editor');
  await a.getByRole('combobox').selectOption('vintage-poly');
  await expect(a.getByRole('slider', { name: 'PWM' })).toHaveAttribute('aria-valuetext', '40%');
  await expect(a.getByRole('slider', { name: 'Chorus' })).toHaveAttribute('aria-valuetext', '45%');
  await a.getByRole('slider', { name: 'Sub' }).fill('60');
  await editorChannel(page, 'B').click();
  await expect(a).toBeHidden();
  await b.getByRole('combobox').selectOption('vintage-poly');
  await expect(b.getByRole('slider', { name: 'Sub' })).toHaveAttribute('aria-valuetext', '22%');
  await page.locator('#tab-effects').click();
  await expect(editorChannel(page, 'B')).toHaveAttribute('aria-pressed', 'true');
  await editorChannel(page, 'A').click();
  await page.locator('#tab-synths').click();
  await expect(b).toBeHidden();
  await a.getByRole('combobox').selectOption('classic');
  await a.getByRole('combobox').selectOption('vintage-poly');
  await expect(a.getByRole('slider', { name: 'Sub' })).toHaveAttribute('aria-valuetext', '60%');
  if (browserName === 'chromium') {
    await expect(page.locator('#audio')).toHaveText('Mute');
  }
});

async function soundMeter(page: Page, fallback: boolean) {
  await page.addInitScript(useFallback => {
    if (typeof AudioContext !== 'function') return;
    if (useFallback) Object.defineProperty(AudioContext.prototype, 'audioWorklet', { get: () => undefined });
    const meter = { peak: 0, recent: 0 };
    Object.assign(window, { soundMeter: meter });
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode | AudioParam, ...args: unknown[]) {
      if (destination instanceof AudioDestinationNode && this instanceof WaveShaperNode) {
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 1024;
        connect.call(this, analyser);
        const samples = new Float32Array(analyser.fftSize);
        function measure() {
          analyser.getFloatTimeDomainData(samples);
          meter.recent = Math.max(...samples.map(Math.abs));
          meter.peak = Math.max(meter.peak, meter.recent);
          requestAnimationFrame(measure);
        }
        measure();
      }
      return Reflect.apply(connect, this, [destination, ...args]);
    } as typeof connect;
  }, fallback);
  return {
    reset: () => page.evaluate(() => { (window as any).soundMeter.peak = 0; }),
    read: (key: 'peak' | 'recent') => page.evaluate(channel => (window as any).soundMeter[channel] as number, key),
  };
}

for (const fallback of [false, true]) {
  test('Nocturne keeps one envelope per channel through ' + (fallback ? 'ScriptProcessor' : 'AudioWorklet'),
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium');
      const meter = await soundMeter(page, fallback);
      await open(page);
      await page.locator('#tab-routing').click();
      await page.locator('#lower-synth').selectOption('A');
      await page.locator('#tab-synths').click();

      const a = page.locator('#synth-A-editor');
      const b = page.locator('#synth-B-editor');
      const model = a.getByRole('combobox', { name: 'Инструмент A' });
      const release = a.getByRole('slider', { name: 'R', exact: true });
      await model.selectOption('nocturne');
      await expect(a.getByRole('slider', { name: 'Spread' })).toHaveValue('48');
      await expect(a.locator('.envelope-profiles')).toHaveCount(0);
      await expect(release).toHaveValue('1500');
      await release.fill('1360');
      await model.selectOption('classic');
      await expect(release).toHaveValue('850');
      await model.selectOption('nocturne');
      await expect(release).toHaveValue('1360');
      await editorChannel(page, 'B').click();
      await b.getByRole('combobox', { name: 'Инструмент B' }).selectOption('nocturne');
      await expect(b.getByRole('slider', { name: 'R', exact: true })).toHaveValue('100');
      await editorChannel(page, 'A').click();
      await expect(release).toHaveValue('1360');

      await expect(page.locator('#audio')).toHaveText('Mute');
      const major = (await page.getByRole('button', { name: 'C', exact: true }).boundingBox())!;
      await page.mouse.move(major.x + major.width / 2, major.y + major.height / 2);
      await page.mouse.down();
      await page.getByRole('button', { name: 'C7', exact: true }).press('Space');
      await expect(page.locator('.graphic-chord')).toHaveText('Cmaj7');
      await expect.poll(() => meter.read('recent')).toBeGreaterThan(.015);
      await page.mouse.up();
      await expect.poll(() => meter.read('recent')).toBeGreaterThan(.005);
      await expect.poll(() => meter.read('recent')).toBeLessThan(.0001);

      await meter.reset();
      await page.locator('#lower-window .string').first().click();
      await expect.poll(() => meter.read('peak')).toBeGreaterThan(.003);
      await expect.poll(() => meter.read('recent')).toBeGreaterThan(.005);
      await expect.poll(() => meter.read('recent')).toBeLessThan(.0001);

      await meter.reset();
      await armHarpArp(page);
      await page.locator('#transport-toggle').click();
      await expect.poll(() => meter.read('peak')).toBeGreaterThan(.003);
      await page.locator('#transport-toggle').click();
      await expect.poll(() => meter.read('recent'), { timeout: 4500, intervals: [100, 200, 300] }).toBeLessThan(.0001);
    });

  test('Dub Resonator plays through ' + (fallback ? 'ScriptProcessor' : 'AudioWorklet'), async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium');
    const { reset: resetMeter, read: meter } = await soundMeter(page, fallback);
    await open(page);
    await page.locator('#tab-synths').click();
    const a = page.locator('#synth-A-editor');
    const b = page.locator('#synth-B-editor');
    const ringA = a.getByRole('slider', { name: 'Ring' });
    const ringB = b.getByRole('slider', { name: 'Ring' });
    await a.getByRole('combobox').selectOption('dub-resonator');
    await expect(a.getByRole('slider', { name: 'Strike' })).toHaveValue('35');
    await expect(a.getByRole('slider', { name: 'Damp' })).toHaveValue('45');
    await expect(ringA).toHaveValue('42');
    await ringA.fill('82');
    await expect(page.locator('#audio')).toHaveText('Mute');
    await editorChannel(page, 'B').click();
    await b.getByRole('combobox').selectOption('dub-resonator');
    await expect(ringB).toHaveValue('42');
    await ringB.fill('75');
    await ringB.locator('..').dblclick();
    await expect(ringB).toHaveValue('42');
    await editorChannel(page, 'A').click();
    await expect(ringA).toHaveValue('82');

    await resetMeter();
    const minor = (await page.getByRole('button', { name: 'Dm', exact: true }).boundingBox())!;
    await page.mouse.move(minor.x + minor.width / 2, minor.y + minor.height / 2);
    await page.mouse.down();
    await page.getByRole('button', { name: 'D7', exact: true }).press('Space');
    await page.mouse.up();
    await expect(page.locator('.graphic-chord')).toHaveText('Dm7');
    await expect.poll(() => meter('peak')).toBeGreaterThan(.003);
    await expect.poll(() => meter('recent')).toBeLessThan(.0001);
    await resetMeter();
    await armHarpArp(page);
    await page.locator('#transport-toggle').click();
    await expect.poll(() => meter('peak')).toBeGreaterThan(.003);
    await page.locator('#transport-toggle').click();
    await euclidean(page);
    await page.locator('#tab-effects').click();
    await editorChannel(page, 'B').click();
    await page.locator('#tab-fx-delay').click();
    await page.locator('#delay-division').selectOption('0.75');
    await page.locator('#delay-knobs').getByRole('slider', { name: 'Mix' }).fill('28');
    await expect.poll(() => meter('recent')).toBeLessThan(.0001);
    await resetMeter();
    await page.locator('#lower-window .pulse .arp-toggle').click();
    await page.locator('#transport-toggle').click();
    await expect.poll(() => meter('peak')).toBeGreaterThan(.003);
  });
}

test('Room, Reclock and Stereo Phaser retain separate settings per channel and insert', async ({ page, browserName }) => {
  await open(page);
  await page.locator('#tab-effects').click();
  await page.locator('#tab-fx-delay').click();
  await expect(page.getByRole('combobox', { name: 'Тип Delay' })).toHaveValue('ping-pong');
  await expect(page.locator('#delay-type option[value="reverse"]')).toBeDisabled();
  const throwButton = page.getByRole('button', { name: 'Throw' });
  await throwButton.focus();
  await page.keyboard.down('Space');
  await expect(throwButton).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(throwButton).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#tab-fx-reverb').click();
  const room = page.getByRole('button', { name: 'Room', exact: true });
  const reclock = page.getByRole('button', { name: 'Reclock', exact: true });
  const reverb = page.locator('#reverb-knobs');
  const clock = reverb.getByRole('slider', { name: 'Clock' });
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await reverb.getByRole('slider', { name: 'Уровень' }).fill('64');
  await reclock.click();
  await clock.press('Home');
  await expect(clock).toHaveAttribute('aria-valuetext', '500 Гц');
  await editorChannel(page, 'B').click();
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await reclock.click();
  await expect(clock).toHaveValue('80');
  await editorChannel(page, 'A').click();
  await expect(clock).toHaveValue('0');
  await room.click();
  await expect(reverb.getByRole('slider', { name: 'Уровень' })).toHaveValue('64');
  await reclock.click();
  await screenshot(page, browserName + '-reclock');
  const spring = page.getByRole('button', { name: 'Spring', exact: true });
  await spring.click();
  await expect(page.locator('#fx-current')).toHaveText('Reverb · Spring');
  await page.getByRole('slider', { name: 'Dwell', exact: true }).fill('70');
  await editorChannel(page, 'B').click();
  await spring.click();
  await expect(page.getByRole('slider', { name: 'Dwell', exact: true })).toHaveValue('48');
  await editorChannel(page, 'A').click();
  await expect(page.getByRole('slider', { name: 'Dwell', exact: true })).toHaveValue('70');

  for (const [tab, depth] of [['FX1', '28'], ['FX2', '36'], ['FX3', '72']]) {
    await page.locator('#tab-fx-' + tab).click();
    await page.locator('#fx-' + tab + '-type').selectOption('phaser');
    await expect(page.locator('#tab-fx-' + tab)).toHaveAttribute('data-loaded', '');
    await expect(page.locator('#fx-current')).toHaveText(tab + ' · Stereo Phaser');
    const panel = page.locator('#fx-' + tab);
    await expect(panel.getByRole('slider', { name: 'Rate' })).toHaveValue('0.22');
    await panel.getByRole('slider', { name: 'Depth' }).fill(depth);
  }
  await editorChannel(page, 'B').click();
  await expect(page.locator('#fx-FX3-type')).toHaveValue('bypass');
  await editorChannel(page, 'A').click();
  await expect(page.locator('#fx-FX3').getByRole('slider', { name: 'Depth' })).toHaveValue('72');
  await page.locator('#tab-fx-FX1').click();
  await expect(page.locator('#fx-FX1').getByRole('slider', { name: 'Depth' })).toHaveValue('28');
});

for (const fallback of [false, true]) {
  test('new performance effects load through ' + (fallback ? 'ScriptProcessor' : 'AudioWorklet'), async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium');
    await page.addInitScript(useFallback => {
      const loaded = { worklets: [] as string[], scripts: 0 };
      Object.assign(window, { newFx: loaded });
      if (useFallback) {
        Object.defineProperty(AudioContext.prototype, 'audioWorklet', { get: () => undefined });
        const create = AudioContext.prototype.createScriptProcessor;
        AudioContext.prototype.createScriptProcessor = function (...args) {
          loaded.scripts++;
          return create.apply(this, args);
        };
      } else {
        window.AudioWorkletNode = class extends AudioWorkletNode {
          constructor(...args: ConstructorParameters<typeof AudioWorkletNode>) {
            super(...args);
            loaded.worklets.push(args[1]);
          }
        };
      }
    }, fallback);
    const meter = await soundMeter(page, false);
    await open(page);
    await expect(page.locator('#audio')).toHaveText('Mute');
    const loaded = () => page.evaluate(() => (window as any).newFx as { worklets: string[]; scripts: number });
    let scripts = (await loaded()).scripts;
    async function verify(effect: string) {
      if (fallback) await expect.poll(async () => (await loaded()).scripts).toBe(++scripts);
      else await expect.poll(async () => (await loaded()).worklets).toContain('webchordus-' + effect);
    }
    await page.locator('#tab-effects').click();
    await page.locator('#tab-fx-FX1').click();
    await page.locator('#fx-FX1-type').selectOption('auto-wah');
    await verify('auto-wah');
    await page.getByRole('slider', { name: 'Sensitivity' }).fill('70');
    await page.locator('#tab-fx-FX2').click();
    await page.locator('#fx-FX2-type').selectOption('tape-stop');
    await verify('tape-stop');
    const stop = page.locator('#fx-FX2 .fx-hold');
    await expect(stop).toHaveText('Stop');
    await stop.focus();
    await page.keyboard.down('Space');
    await expect(stop).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#tab-fx-FX3').click();
    await expect(stop).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.up('Space');
    await page.locator('#fx-FX3-type').selectOption('granular-freeze');
    await verify('granular-freeze');
    const freeze = page.locator('#fx-FX3 .fx-hold');
    await expect(freeze).toHaveText('Freeze');
    await expect(page.getByRole('slider', { name: 'Grain' })).toHaveValue('60');
    await page.getByRole('button', { name: 'Dm', exact: true }).press('Space');
    await expect.poll(() => meter.read('peak')).toBeGreaterThan(.005);
    await freeze.focus();
    await page.keyboard.down('Space');
    await expect(freeze).toHaveAttribute('aria-pressed', 'true');
    await editorChannel(page, 'B').click();
    await page.keyboard.up('Space');
    await editorChannel(page, 'A').click();
    await expect(freeze).toHaveAttribute('aria-pressed', 'false');
    await freeze.focus();
    await page.keyboard.down('Enter');
    await page.locator('#tab-routing').click();
    await expect(freeze).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.up('Enter');
    await page.locator('#tab-effects').click();
    await page.locator('#tab-fx-FX1').click();
    await expect(page.getByRole('slider', { name: 'Sensitivity' })).toHaveValue('70');
    await page.locator('#tab-fx-reverb').click();
    await page.getByRole('button', { name: 'Spring', exact: true }).click();
    await verify('spring-reverb');
    await expect(page.locator('#reverb-status')).toBeHidden();
  });

  test('Reclock starts in ' + (fallback ? 'ScriptProcessor' : 'AudioWorklet'), async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium');
    await page.addInitScript(useFallback => {
      const observed = { scripts: 0, reclockWorklets: 0 };
      Object.assign(window, { observed });
      if (useFallback) {
        Object.defineProperty(AudioContext.prototype, 'audioWorklet', { get: () => undefined });
        const create = AudioContext.prototype.createScriptProcessor;
        AudioContext.prototype.createScriptProcessor = function (...args) {
          const node = create.apply(this, args);
          observed.scripts++;
          return node;
        };
      } else {
        window.AudioWorkletNode = class extends window.AudioWorkletNode {
          constructor(...args: ConstructorParameters<typeof AudioWorkletNode>) {
            super(...args);
            if (args[1] === 'webchordus-reclock') observed.reclockWorklets++;
          }
        };
      }
    }, fallback);
    const observed = () => page.evaluate(() => (window as any).observed as { scripts: number; reclockWorklets: number });
    await open(page);
    await page.locator('#tab-effects').click();
    await page.locator('#tab-fx-reverb').click();
    await expect(page.locator('#audio')).toHaveText('Mute');
    const before = await observed();
    await page.getByRole('button', { name: 'Reclock', exact: true }).click();
    await expect.poll(observed).toEqual(fallback
      ? { ...before, scripts: before.scripts + 1 }
      : { ...before, reclockWorklets: before.reclockWorklets + 1 });
    await expect(page.locator('#reverb-status')).toBeHidden();
  });
}

test('Delay and the reverbs keep the direct path intact and Phaser modulates in stereo', async ({ page, browserName }) => {
  await page.goto('/');
  test.skip(!await page.evaluate(() => typeof OfflineAudioContext === 'function'));
  const bundle = await build({
    stdin: {
      contents: "export { createStereoPhaser } from './phaser.ts'; export { createReverb, createReverbSettings } from './reverb.ts'; export { createDelay } from './effects.ts'; export { createMasterLimiter } from './effect-mix.ts';",
      resolveDir: resolve('src'),
    },
    bundle: true, format: 'iife', globalName: 'PadEffects', write: false,
    plugins: [{
      name: 'read-offline-audio-sources',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, ({ path }) => path === './reclock-node.ts'
          ? { path, namespace: 'reclock-test' }
          : { path, namespace: 'audio-source' });
        builder.onLoad({ filter: /.*/, namespace: 'audio-source' }, async ({ path }) => ({
          contents: await readFile(resolve('src', path), 'utf8'),
          loader: 'ts',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'reclock-test' }, () => ({
          contents: 'export function createReclockNode(context) { const node = context.createDelay(); node.delayTime.value = .2; return { node, configure() {} }; }',
        }));
      },
    }],
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async checkThrow => {
    const { createStereoPhaser, createReverb, createReverbSettings, createDelay } = (window as any).PadEffects;
    async function renderPath(type: 'delay' | 'room' | 'reclock' | 'spring', throwOnly = false) {
      const offline = new OfflineAudioContext(2, 48_000 / 2, 48_000);
      const pulse = offline.createConstantSource();
      pulse.offset.value = 0;
      pulse.offset.setValueAtTime(0.25, .05);
      pulse.offset.setValueAtTime(0, .15);
      const factory = async () => {
        const wet = offline.createDelay();
        wet.delayTime.value = .2;
        return Object.assign(wet, { start() {}, setParamValue() {} });
      };
      if (type === 'delay') {
        const delay = await createDelay(offline, pulse, factory);
        delay.setLevel(100);
        delay.output.connect(offline.destination);
        if (throwOnly) {
          void offline.suspend(.12).then(() => {
            delay.setLevel(0);
            return offline.resume();
          });
        }
      } else {
        let ready!: () => void;
        const initialized = new Promise<void>(resolve => { ready = resolve; });
        const reverb = await createReverb(offline, pulse, factory, () => {
          if (reverb.status === 'ready') ready();
        }, factory);
        const settings = createReverbSettings();
        settings.mode = type;
        settings.room.level = settings.reclock.mix = settings.spring.level = 100;
        reverb.update(settings);
        if (type !== 'room') await initialized;
        reverb.output.connect(offline.destination);
      }
      pulse.start();
      return (await offline.startRendering()).getChannelData(0);
    }
    const delay = await renderPath('delay');
    const thrown = checkThrow ? await renderPath('delay', true) : undefined;
    const room = await renderPath('room');
    const reclock = await renderPath('reclock');
    const spring = await renderPath('spring');

    const context = new OfflineAudioContext(2, 48_000 * 3, 48_000);
    const tone = context.createOscillator();
    tone.frequency.value = 480;
    const phaser = createStereoPhaser(context);
    phaser.update(0.5, 0.65);
    const dryMix = context.createGain();
    dryMix.gain.value = 0.6;
    const wetMix = context.createGain();
    wetMix.gain.value = 0.4;
    tone.connect(dryMix).connect(context.destination);
    tone.connect(phaser.input);
    phaser.output.connect(wetMix).connect(context.destination);
    tone.start();
    const buffer = await context.startRendering();
    const [left, right] = [buffer.getChannelData(0), buffer.getChannelData(1)];
    const rmsDelta = (a: Float32Array, b: Float32Array, startA: number, startB: number) => {
      let sum = 0;
      for (let i = 0; i < 2400; i++) sum += (a[startA + i] - b[startB + i]) ** 2;
      return Math.sqrt(sum / 2400);
    };
    const masterContext = new OfflineAudioContext(2, 24_000, 48_000);
    const master = (window as any).PadEffects.createMasterLimiter(masterContext, masterContext.destination);
    for (const frequency of [220, 330]) {
      const osc = masterContext.createOscillator();
      osc.frequency.value = frequency;
      osc.connect(master);
      osc.start();
    }
    const mixed = (await masterContext.startRendering()).getChannelData(0);
    return {
      dryExact: [delay, room, reclock, spring].every(samples => samples.slice(3000, 7150).every(value => value === 0.25)),
      delayTail: delay[14_880],
      throwTail: thrown?.[14_880],
      delayAfterThrow: thrown?.[19_200],
      roomTail: room[15_360],
      springTail: spring[15_360],
      reclockTail: Math.max(...reclock.slice(15_000, 18_500).map(Math.abs)),
      masterPeak: Math.max(...mixed.map(Math.abs)),
      stereo: rmsDelta(left, right, 24_000, 24_000),
      movement: rmsDelta(left, left, 24_000, 72_000),
    };
  }, browserName === 'chromium');
  expect(result.dryExact).toBe(true);
  expect(result.delayTail).toBeGreaterThan(.02);
  if (browserName === 'chromium') {
    expect(result.throwTail).toBeGreaterThan(.02);
    expect(Math.abs(result.delayAfterThrow!)).toBeLessThan(.001);
  }
  expect(result.roomTail).toBeGreaterThan(.01);
  expect(result.springTail).toBeGreaterThan(.01);
  expect(result.reclockTail).toBeGreaterThan(.005);
  expect(result.masterPeak).toBeGreaterThan(.65);
  expect(result.masterPeak).toBeLessThan(.8913);
  expect(result.stereo).toBeGreaterThan(0.08);
  expect(result.movement).toBeGreaterThan(0.08);
});

test('Atlas uses Canvas 2D with readable stationary states in reduced motion', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (id: string, ...args: unknown[]) {
      if (id.startsWith('webgl')) return null;
      return Reflect.apply(original, this, [id, ...args]);
    } as typeof original;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const graph = page.locator('.graphic');
  await expect(graph).toHaveAttribute('data-renderer', 'canvas2d');
  await screenshot(page, browserName + '-orbit-idle');
  await page.getByRole('button', { name: 'Dm', exact: true }).press('Space');
  await expect(page.locator('.graphic-chord')).toHaveText('Dm');
  await armHarpArp(page);
  await page.locator('#transport-toggle').click();
  await expect(page.locator('.graphic-step')).toHaveText(/^\d+$/);
  await screenshot(page, browserName + '-orbit-arp');
});

test('audio graph filters the intended bands and modulates only the configured channel', async ({ page }) => {
  await page.goto('/');
  test.skip(!await page.evaluate(() => typeof OfflineAudioContext === 'function'));
  const script = await transform(await readFile('src/filter.ts', 'utf8'), {
    loader: 'ts', format: 'iife', globalName: 'FilterModule',
  });
  await page.addScriptTag({ content: script.code });
  const result = await page.evaluate(async () => {
    const { createFilter, filterResponse, FILTER_DEFAULTS } = (window as any).FilterModule;
    const context = new OfflineAudioContext(2, 48_000 * 2, 48_000);
    const stereo = context.createChannelMerger(2);
    stereo.connect(context.destination);
    for (let channel = 0; channel < 2; channel++) {
      const mix = context.createGain();
      const stage = createFilter(context, mix);
      stage.update({ ...FILTER_DEFAULTS, type: channel ? 'highpass' : 'lowpass', frequency: 800,
        depth: channel ? 0 : 1200 }, 120);
      stage.output.connect(stereo, 0, channel);
      for (const frequency of [120, 1700]) {
        const input = context.createOscillator();
        input.frequency.value = frequency;
        input.connect(mix);
        input.start();
      }
    }
    const audio = await context.startRendering();
    function magnitude(buffer: AudioBuffer, channel: number, hz: number, at: number) {
      const data = buffer.getChannelData(channel);
      let cos = 0;
      let sin = 0;
      for (let i = 0; i < 2400; i++) {
        const sample = data[Math.round(at * 48000) + i];
        cos += sample * Math.cos(2 * Math.PI * hz * i / 48000);
        sin += sample * Math.sin(2 * Math.PI * hz * i / 48000);
      }
      return Math.hypot(cos, sin) / 1200;
    }
    const spectrum = new OfflineAudioContext(2, 48_000 / 2, 48_000);
    const output = spectrum.createChannelMerger(2);
    output.connect(spectrum.destination);
    const probes = [100, 1000, 4000];
    const modes = ['bandpass', 'lowpass4'];
    const curves = modes.map((type, channel) => {
      const source = spectrum.createGain();
      const stage = createFilter(spectrum, source);
      const settings = { ...FILTER_DEFAULTS, type, frequency: 1000 };
      stage.update(settings, 120);
      stage.output.connect(output, 0, channel);
      for (const frequency of probes) {
        const tone = spectrum.createOscillator();
        tone.frequency.value = frequency;
        tone.connect(source);
        tone.start();
      }
      return filterResponse(settings, probes, 48_000);
    });
    const measured = await spectrum.startRendering();
    const errors = curves.flatMap((curve, channel) => probes.map((hz, index) =>
      Math.abs(20 * Math.log10(magnitude(measured, channel, hz, 0.4)) - curve[index])));

    const clock = new OfflineAudioContext(2, 48_000 * 2, 48_000);
    const clockOut = clock.createChannelMerger(2);
    clockOut.connect(clock.destination);
    for (let channel = 0; channel < 2; channel++) {
      const tone = clock.createOscillator();
      tone.frequency.value = 1000;
      const stage = createFilter(clock, tone);
      const settings = { ...FILTER_DEFAULTS, type: 'lowpass4', frequency: 1000, wave: 'square', depth: 1200 };
      stage.update(settings, 120);
      if (channel === 1) stage.setRate(settings, 60);
      stage.output.connect(clockOut, 0, channel);
      tone.start();
    }
    const tempo = await clock.startRendering();
    return {
      dryLow: magnitude(audio, 1, 120, 0.2), dryHigh: magnitude(audio, 1, 1700, 0.2),
      dryLater: magnitude(audio, 1, 1700, 0.7),
      modLow: magnitude(audio, 0, 120, 0.2), modHigh: magnitude(audio, 0, 1700, 0.2),
      modLater: magnitude(audio, 0, 1700, 0.7),
      maxCurveError: Math.max(...errors),
      fast: [0.2, 0.7, 1.2].map(at => magnitude(tempo, 0, 1000, at)),
      slow: [0.2, 0.7, 1.2].map(at => magnitude(tempo, 1, 1000, at)),
    };
  });
  expect(result.dryLow).toBeLessThan(0.05);
  expect(result.dryHigh).toBeGreaterThan(0.85);
  expect(result.modLow).toBeGreaterThan(0.88);
  expect(Math.min(result.modHigh, result.modLater)).toBeLessThan(0.2);
  expect(Math.abs(result.dryHigh - result.dryLater)).toBeLessThan(0.01);
  expect(Math.abs(result.modHigh - result.modLater)).toBeGreaterThan(0.15);
  expect(result.maxCurveError).toBeLessThan(0.15);
  expect(result.fast[0] - result.fast[1]).toBeGreaterThan(0.8);
  expect(result.fast[0]).toBeCloseTo(result.fast[2], 2);
  expect(result.slow[0]).toBeCloseTo(result.slow[1], 2);
  expect(result.slow[0] - result.slow[2]).toBeGreaterThan(0.8);
});

for (const [device, width, height] of [['iPad', 1080, 810], ['iPhone', 844, 390]] as const) {
  test('module parity on ' + device, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(name => {
      Object.defineProperty(navigator, 'userAgent', { value: name });
      Object.defineProperty(navigator, 'standalone', { value: true });
    }, device);
    await open(page);
    await compareModules(page, 'web-' + browserName, device);
  });
}

async function connectMidi(page: Page, url = '/') {
  await page.addInitScript(() => {
    const packets: number[][] = [];
    Object.assign(window, { packets });
    const output = {
      id: 'midi-test', name: 'MIDI test', state: 'connected',
      send: (bytes: number[]) => packets.push([...bytes]),
    };
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value: async () => Object.assign(new EventTarget(), {
        inputs: new Map(), outputs: new Map([[output.id, output]]),
      }),
    });
  });
  await open(page, url);
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await expect(page.locator('#midi-output')).toHaveValue('midi-test');
}

test('Tablet header keeps tempo ink centered and fits one row', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.addInitScript(() => Object.defineProperties(document, {
    fullscreenEnabled: { value: false }, webkitFullscreenEnabled: { value: false },
  }));
  await open(page);
  await page.locator('#instrument-pads-view').click();
  await page.locator('[data-pad-mode="chord"]').click();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [[1024,768], [1080,575], [1133,744], [1194,834]]) {
    await page.setViewportSize({ width, height });
    const buttons = await page.locator('.masthead button:visible').evaluateAll(nodes =>
      nodes.map(n => n.getBoundingClientRect()));
    expect(Math.max(...buttons.map(r => r.right))).toBeLessThanOrEqual(width);
    expect(Math.max(...buttons.map(r => r.top)) - Math.min(...buttons.map(r => r.top))).toBeLessThan(4);
  }
  for (const bpm of [60,99,100,120,180]) {
    await page.locator('#transport-tempo').click();
    await page.locator('#transport-bpm').fill(String(bpm));
    await page.locator('#transport-bpm').press('Enter');
    await expect(page.locator('#transport-tempo')).toHaveAttribute('data-bpm', String(bpm));
    const error = await page.locator('canvas.tempo-digits').evaluate((canvas: HTMLCanvasElement) => {
      const { width, height } = canvas;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
      const xs = [], ys = [];
      for (let i = 0; i < width * height; i++) {
        if (pixels[4*i+3] < 100) continue;
        xs.push(i % width);
        ys.push(Math.floor(i / width));
      }
      const ring = document.querySelector('#transport-tempo')!.getBoundingClientRect();
      const digits = canvas.getBoundingClientRect();
      const center = (a: number[]) => (Math.min(...a) + Math.max(...a) + 1) / 2;
      return Math.max(Math.abs(digits.left + center(xs)*digits.width/width - ring.left - ring.width/2),
        Math.abs(digits.top + center(ys)*digits.height/height - ring.top - ring.height/2));
    });
    expect(error).toBeLessThanOrEqual(.5);
  }
});

test('Padboard keeps the rhythm encoder and mode position with MIDI and reduced height', async ({ page }) => {
  await page.setViewportSize({ width: 1133, height: 744 });
  await page.addInitScript(() => Object.defineProperties(document, {
    fullscreenEnabled: { value: false }, webkitFullscreenEnabled: { value: false },
  }));
  await open(page);
  await page.locator('#instrument-pads-view').click();
  const encoder = page.locator('#padboard-rhythm');
  for (const [family, count] of [[0, 7], [2, 2], [1, 11]]) {
    await page.locator('.padboard-families button').nth(family).click();
    await expect(encoder).toHaveAttribute('max', String(count - 1));
    await encoder.press('End');
    await expect(encoder).toHaveValue(String(count - 1));
    await expect(page.locator('#padboard-rhythm-value')).toHaveText((await encoder.getAttribute('aria-valuetext'))!);
  }
  for (const midi of [false, true]) {
    if (midi) await page.locator('#tab-midi').click();
    for (const [width, height] of [[1133, 744], [1133, 680], [1133, 640], [1133, 600], [1080, 575]]) {
      await page.setViewportSize({ width, height });
      // Wait until the viewport resize handler has published this layout.
      await expect.poll(() => page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--play-height'))).toBe(height + 'px');
      const mode = page.locator('.padboard-mode');
      const original = await mode.boundingBox();
      for (const selector of ['[data-pad-layout="all"]', '[data-pad-layout="bank"]', '[data-pad-mode="chord"]']) {
        await page.locator(selector).click();
        await expect.poll(() => mode.boundingBox()).toEqual(original);
        const problems = await page.locator('#padboard').evaluate(board => {
          const minHeight = innerHeight < 600 ? 40 : 44;
          const tools = board.querySelector('.padboard-tools')!;
          const result = tools.scrollHeight > tools.clientHeight + 1 || tools.scrollWidth > tools.clientWidth + 1
            ? ['scroll'] : [];
          const readout = board.querySelector('#padboard-rhythm-value')!;
          const ring = board.querySelector('.padboard-encoder svg')!.getBoundingClientRect();
          const field = board.querySelector('.padboard-encoder')!.getBoundingClientRect();
          const text = readout.getBoundingClientRect();
          if (text.right > field.right || (text.left < ring.right && text.width > ring.width * .63)) {
            result.push('rhythm');
          }
          for (const el of board.querySelectorAll('button, .knob-control, #padboard-depth')) {
            const box = el.getBoundingClientRect();
            if (!box.width) continue;
            if (box.width < 44 || box.height < minHeight || box.bottom > innerHeight || el.scrollWidth > el.clientWidth + 1) {
              result.push(el.outerHTML.slice(0, 100));
            }
          }
          return result;
        });
        expect(problems, selector + ' at ' + height + ', MIDI ' + midi).toEqual([]);
      }
      await page.locator('[data-pad-mode="drum"]').click();
    }
  }
});

test('Padboard keeps all 64 pitches and uses the first 16 in 4×4', async ({ page }) => {
  await connectMidi(page);
  await page.locator('#padboard-channel').selectOption('10');
  await page.locator('#instrument-pads-view').click();
  await expect(page.locator('.padboard-banks')).toHaveCount(0);
  const scan = () => page.locator('.padboard-pad:visible').evaluateAll(nodes => {
    const packets = (window as Window & { packets: number[][] }).packets;
    const start = packets.length;
    const cells = nodes.map(node => ({ node, rect: node.getBoundingClientRect() }));
    cells.sort((a, b) => b.rect.top - a.rect.top || a.rect.left - b.rect.left);
    for (const { node } of cells) {
      for (const type of ['keydown', 'keyup']) {
        node.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true }));
      }
    }
    return packets.slice(start).map(([status, note]) => [status, note]);
  });
  const pairs = (notes: number[]) => notes.flatMap(n => [[153, n], [137, n]]);
  const full = await scan();
  expect(full).toHaveLength(128);
  await page.locator('[data-pad-layout="bank"]').click();
  for (let bank = 0; bank < 4; bank++) {
    const local = pairs(Array.from({ length: 16 }, (_, i) => 36 + bank * 16 + i));
    if (bank === 0) expect(await scan()).toEqual(local);
    for (let row = 0; row < 4; row++) {
      const offset = Math.floor(bank / 2) * 64 + bank % 2 * 8 + row * 16;
      expect(local.slice(row * 8, row * 8 + 8)).toEqual(full.slice(offset, offset + 8));
    }
  }
  const up = page.locator('#padboard-octave-up');
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await up.evaluate(el => (el as HTMLButtonElement).click());
  await page.mouse.up();
  expect(await page.evaluate(() => (window as Window & { packets: number[][] }).packets
    .slice(-2).map(p => p.slice(0, 2)))).toEqual(pairs([36]));
  expect(await scan()).toEqual(pairs(Array.from({ length: 16 }, (_, i) => 48 + i)));
  for (let i = 0; i < 6; i++) await up.click();
  await expect(up).toBeDisabled();
  expect(await scan()).toEqual(pairs([120, 121, 122, 123, 124, 125, 126, 127]));
});

test('Padboard chord octave is latched per attack and leaves single notes unchanged', async ({ page }) => {
  await connectMidi(page);
  await page.locator('#instrument-pads-view').click();
  await page.locator('[data-pad-mode="chord"]').click();
  const knob = page.locator('#padboard-chord-octave input');
  await expect(knob).toHaveValue('0');
  const pad = (id: number) => page.locator('[data-pad="' + id + '"]');
  await pad(56).hover();
  await page.mouse.down();
  await knob.evaluate((el: HTMLInputElement) => {
    el.value = '2';
    el.dispatchEvent(new Event('input'));
  });
  await expect(knob).toHaveAttribute('aria-valuetext', '+2');
  await page.mouse.up();
  await pad(58).click();
  await pad(60).click();
  await knob.press('Home');
  await pad(59).click();
  await pad(61).click();
  const packets = await page.evaluate(() => (window as any).packets as number[][]);
  const expected = [60,64,67, 88,91,96, 60, 43,48,52, 64];
  for (const code of [144,128]) {
    expect(packets.filter(p => p[0] === code).map(p => p[1])).toEqual(expected);
  }
});

test('Padboard retains rhythm choices and confirms variation only with depth', async ({ page }) => {
  await connectMidi(page);
  await page.locator('#instrument-pads-view').click();
  const family = page.locator('.padboard-families button');
  const value = page.locator('#padboard-rhythm-value');
  await family.nth(1).click();
  await expect(value).toHaveText('3–3–2');
  await page.locator('#padboard-rhythm').press('End');
  await expect(value).toHaveText('3–3–2–3–2–3');
  await family.last().click();
  await expect(value).toHaveText('Разгон');
  await family.first().click();
  await expect(value).toHaveText('1/16');
  await page.locator('[data-pad-layout="bank"]').click();
  await family.nth(1).click();
  await expect(value).toHaveText('3–3–2–3–2–3');
  const variation = page.locator('#padboard-reseed');
  await expect(variation).toBeDisabled();
  await page.locator('[data-pad-velocity="1"]').click();
  const previews = () => page.locator('.padboard-velocity path').evaluateAll(paths =>
    paths.map(path => path.getAttribute('d')));
  const before = await previews();
  expect(new Set(before).size).toBe(3);
  const retrigger = page.locator('#padboard-retrigger-toggle');
  await expect(retrigger).toContainText('OFF');
  await variation.click();
  const after = await previews();
  expect(after[0]).toEqual(before[0]);
  expect(after[1]).not.toEqual(before[1]);
  await retrigger.click();
  await expect(retrigger).toContainText('ON');
  await expect(value).toHaveText('3–3–2–3–2–3');
  await expect(variation).toHaveText('Готово ✓');
  await expect(variation).toHaveText('Вариация');
  await page.locator('#padboard-depth').press('Home');
  expect(new Set(await previews()).size).toBe(1);
  await expect(variation).toBeDisabled();
});

test('Padboard seven steps follow External Clock Start and release on Stop', async ({ page }) => {
  const { packets } = await externalRig(page);
  await page.locator('#instrument-pads-view').click();
  await page.locator('.padboard-families button').nth(1).click();
  await page.locator('#padboard-rhythm').press('Home');
  await page.locator('#padboard-rhythm').press('ArrowUp');
  await expect(page.locator('#padboard-rhythm-value')).toHaveText('2–2–3');
  await page.locator('#padboard-retrigger-toggle').click();
  await page.locator('[data-pad-mode="chord"]').click();
  await page.evaluate(() => (window as any).stream());
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await expect.poll(async () => (await packets()).filter(p => p[0] === 144).length).toBeGreaterThan(6);
  await page.evaluate(() => { (window as any).end(); (window as any).incoming(252); });
  await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(0);
  await page.mouse.up();
  const log = await packets();
  expect(log.filter(p => p[0] === 144)).toHaveLength(log.filter(p => p[0] === 128).length);
});

test('Padboard shared encoder steps while another finger holds a transposed chord', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await connectMidi(page);
  await page.locator('#instrument-pads-view').click();
  await page.locator('[data-pad-layout="bank"]').click();
  await page.locator('#padboard-retrigger-toggle').click();
  await page.locator('[data-pad-velocity="1"]').click();
  await page.locator('[data-pad-mode="chord"]').click();
  await page.locator('#padboard-chord-octave input').press('ArrowUp');
  await page.locator('#transport-toggle').click();
  const client = await page.context().newCDPSession(page);
  const point = async (selector: string, id: number) => {
    const b = (await page.locator(selector).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, id };
  };
  const chord = await point('[data-pad="56"]', 1);
  const dial = await point('.padboard-encoder .knob-control', 2);
  const packets = () => page.evaluate(() => (window as any).packets as number[][]);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [chord, dial] });
  await expect.poll(async () => (await packets()).filter(p => p[0] === 144).length).toBeGreaterThanOrEqual(6);
  for (const [dy, value] of [[8,'1/16'], [23,'1/32'], [25,'1/32'], [100,'1/64']] as const) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [chord, { ...dial, y: dial.y - dy }] });
    await expect(page.locator('#padboard-rhythm-value')).toHaveText(value);
  }
  await page.locator('#padboard-chord-octave input').press('Home');
  await expect(page.locator('[data-pad="56"]')).toHaveAttribute('data-pressed', '');
  await page.locator('[data-pad-mode="drum"]').evaluate(el => (el as HTMLButtonElement).click());
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('#padboard-retrigger-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-pad-velocity="1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#padboard-rhythm-value')).toHaveText('1/64');
  const notes = (await packets()).filter(p => p[0] === 144 || p[0] === 128);
  expect([...new Set(notes.map(p => p[1]))]).toEqual([72,76,79]);
  for (const n of [72,76,79]) {
    expect(notes.filter(p => p[0] === 144 && p[1] === n).length)
      .toBe(notes.filter(p => p[0] === 128 && p[1] === n).length);
  }
});

test('Padboard releases multiple touches, chord voices and retrigger on Stop', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await connectMidi(page);
  await page.locator('#padboard-channel').selectOption('10');
  await page.locator('#instrument-pads-view').click();
  const bytes = () => page.evaluate(() => (window as Window & { packets: number[][] }).packets);
  const point = async (position: number, id: number) => {
    const box = (await page.locator('[data-pad="' + position + '"]').boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, id };
  };
  const client = await page.context().newCDPSession(page);
  const first = await point(56, 1);
  const second = await point(63, 2);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] });
  await expect.poll(bytes).toHaveLength(2);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(bytes).toHaveLength(4);
  expect((await bytes()).map(p => p[0])).toEqual([153, 153, 137, 137]);
  expect((await bytes())[0]).toEqual([153, 36, 90]);
  await page.locator('[data-pad-mode="chord"]').click();
  await page.locator('[data-pad="56"]').click();
  expect((await bytes()).slice(4).map(p => p[0])).toEqual([153, 153, 153, 137, 137, 137]);
  // Hold a triad and its shared root, then move the octave dial with a third finger.
  const triad = await point(56, 1);
  const root = await point(60, 2);
  const dial = (await page.locator('#padboard-chord-octave .knob-control').boundingBox())!;
  const finger = { x: dial.x + dial.width / 2, y: dial.y + dial.height / 2, id: 3 };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [triad, root, finger] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove',
    touchPoints: [triad, root, { ...finger, y: finger.y + 32 }] });
  await expect(page.locator('#padboard-chord-octave input')).toHaveValue('-2');
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => (await bytes()).slice(10).map(p => p.slice(0, 2))).toEqual([
    [153,60], [153,64], [153,67], [137,64], [137,67], [137,60],
  ]);
  await page.locator('[data-pad-mode="drum"]').click();
  await page.locator('#padboard-retrigger-toggle').click();
  await page.locator('#transport-toggle').click();
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await expect.poll(async () => (await bytes()).length).toBeGreaterThan(19);
  await page.locator('#transport-toggle').evaluate(button => (button as HTMLButtonElement).click());
  await page.mouse.up();
  const sent = await bytes();
  expect(sent.filter(p => p[0] === 153)).toHaveLength(sent.length / 2);
  await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(0);
});

test('MIDI Master routes, hot plug, Panic and clock under musical load', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.addInitScript(() => {
    const log: { id: string; data: number[]; time: number }[] = [];
    const outputs = new Map(['A', 'B', 'C'].map(id => [id, {
      id, name: 'Device ' + id, state: 'connected',
      send: (data: number[], time = performance.now()) => log.push({ id, data, time }),
      clear: () => { for (let i = log.length - 1; i >= 0; --i) {
        if (log[i].id === id && log[i].time > performance.now()) log.splice(i, 1);
      } },
    }]));
    const access = Object.assign(new EventTarget(), { outputs, inputs: new Map() });
    Object.assign(window, { log, plug: (id: string, state: string) => {
      outputs.get(id)!.state = state;
      access.dispatchEvent(new Event('statechange'));
    } });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
  });
  const messages = () => page.evaluate(() => (window as any).log as { id: string; data: number[]; time: number }[]);
  const connect = async () => {
    await page.locator('#tab-midi').click();
    await page.locator('#midi-enable').click();
  };
  await open(page);
  await connect();
  for (const [i, name] of ['padboard', 'upper', 'lower'].entries()) {
    await expect(page.locator('#' + name + '-channel')).toHaveValue(String(i + 1));

  }
  await page.selectOption('#midi-output', 'A');
  const clock = page.locator('#web-sync input');
  await clock.nth(0).check();
  await clock.nth(1).check();
  await page.reload();
  await page.locator('#enter-fullscreen').click();
  await connect();
  await expect(clock.nth(0)).toBeChecked();
  await expect(page.locator('#midi-output')).toHaveValue('A');
  await page.locator('#lower-out').uncheck();
  await page.locator('.string').first().press('Space');
  expect(await messages()).toHaveLength(0);
  await page.locator('#lower-out').check();
  await page.locator('.hold').click();
  await page.locator('.key').first().click();
  await page.locator('#upper-channel').selectOption('16');
  expect((await messages()).some(m => m.id === 'A' && m.data[0] === 129)).toBeTruthy();
  await expect(page.locator('#audio')).toHaveText('Mute');
  await page.locator('#tab-effects').click();
  await page.locator('#tab-fx-FX1').click();
  await page.locator('#fx-FX1-type').selectOption('auto-wah');
  await armHarpArp(page);
  await page.locator('#transport-toggle').click();
  await expect.poll(async () => (await messages()).filter(m => m.data[0] === 146 && m.id === 'A').length).toBeGreaterThan(3);
  await euclidean(page);
  await page.locator('.pulse .arp-toggle').click();
  await expect(page.locator('.pulse')).toHaveAttribute('data-step', /^\d+$/);
  await page.locator('#instrument-pads-view').click();
  await page.locator('#padboard-retrigger-toggle').click();
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await expect.poll(async () => (await messages()).filter(m => m.data[0] === 144 && m.id === 'A').length).toBeGreaterThan(3);
  await page.mouse.up();
  await page.locator('#transport-toggle').click();
  const ticks = (await messages()).filter(m => m.data[0] === 248);
  expect(ticks.every(m => m.id === 'A')).toBeTruthy();
  expect(ticks.length).toBeGreaterThan(24);
  const gaps = ticks.slice(1).map((t, i) => t.time - ticks[i].time);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
  console.log('Clock timestamps under load', ticks.length, 'max gap ms', Math.max(...gaps));
  await page.locator('#instrument-score-view').click();
  await page.locator('#tab-midi').click();
  await page.locator('#transport-toggle').click();
  await page.evaluate(() => (window as any).plug('A', 'disconnected'));
  await expect(page.locator('#transport-toggle')).toHaveText('Start');
  await page.evaluate(() => (window as any).plug('A', 'connected'));
  await expect(page.locator('#midi-output')).toHaveValue('A');
  expect((await messages()).filter(m => m.id === 'A' && m.data[0] > 248).map(m => m.data[0])).toEqual([250,252,250,252]);
  await page.locator('#transport-toggle').click();
  await page.locator('#midi-panic').click();
  await expect(page.locator('#transport-toggle')).toHaveText('Start');
  expect((await messages()).some(m => m.id === 'A' && m.data[0] === 191 && m.data[1] === 123)).toBeTruthy();
  await page.locator('#transport-toggle').click();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#transport-toggle')).toHaveText('Start');
  const end = (await messages()).length;
  await page.waitForTimeout(80);
  expect(await messages()).toHaveLength(end);
});

test('MIDI routing remains editable offline on iPad and iPhone', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined });
  });
  for (const [width, height] of [[1024, 768], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await open(page);
    await page.locator('#tab-midi').click();
    await expect(page.locator('#midi-status')).toContainText('Web MIDI недоступен');
    for (const [i, part] of ['padboard','upper','lower'].entries()) {
      const channel = page.locator('#' + part + '-channel');
      await expect(channel.locator('option')).toHaveCount(16);
      await expect(channel).toHaveValue(String(width === 1024 ? i + 1 : 16 - i));
      await channel.selectOption(String(16 - i));
      await expect(page.locator('#midi-output')).toBeDisabled();
    }
    await page.locator('#midi-diagnostics summary').click();
    await expect(page.locator('#midi-diagnostics')).toContainText('Secure Context · да');
    expect(await page.locator('#web-outputs').evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    await screenshot(page, 'midi-offline-' + width + '-' + test.info().project.name);
  }
});

test('Web MIDI permission retry, empty port list and diagnostic traffic', async ({ page }) => {
  await page.addInitScript(() => {
    let denied = true;
    const access = Object.assign(new EventTarget(), { outputs: new Map(), inputs: new Map() });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => {
      if (denied) {
        denied = false;
        throw new DOMException('Denied', 'NotAllowedError');
      }
      return access;
    } });
    Object.assign(window, { attachOutput() {
      access.outputs.set('test', { id: 'test', name: 'Test OUT', state: 'connected', send() {}, clear() {} });
      access.dispatchEvent(new Event('statechange'));
    } });
  });
  await open(page);
  await page.locator('#tab-midi').click();
  await page.locator('#lower-channel').selectOption('9');
  await page.locator('#midi-enable').click();
  await expect(page.locator('#midi-status')).toContainText('запрещён');
  await page.locator('#midi-enable').click();
  await expect(page.locator('#midi-status')).toContainText('не обнаружены');
  await page.evaluate(() => (window as any).attachOutput());
  await expect(page.locator('#midi-status')).toContainText('Подключено MIDI-выходов: 1');
  await page.locator('#midi-diagnostics summary').click();
  const diagnostic = page.locator('#midi-diagnostics');
  await expect(diagnostic).toContainText('Test OUT');
  await page.locator('.string').first().press('Space');
  await expect(diagnostic).toContainText('Сообщения без Clock · 2');
  await expect(diagnostic).toContainText('Test OUT · 88');
  await page.locator('#web-sync input').first().check();
  await page.locator('#transport-toggle').click();
  await expect(diagnostic).toContainText(/Clock F8 · [1-9]/);
  await page.locator('#transport-toggle').click();
});

test('iPad MIDI browser launches in tab, fits browser bars and handles a partial API', async ({ browser }) => {
  const { defaultBrowserType, ...options } = devices['iPad (gen 7)'];
  const context = await browser.newContext({ ...options, viewport: { width: 1080, height: 675 } });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const events: number[][] = [];
      Object.defineProperties(document, {
        fullscreenEnabled: { value: false }, webkitFullscreenEnabled: { value: false },
      });
      const port = { id: 'ipad', name: 'Tablet', send(data: number[]) {
        if (arguments.length > 1) throw Error('Immediate only');
        events.push(data);
      } };
      const access = { outputs: [port] };
      Object.assign(window, { events, access, port });
      Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
    });
    await page.goto('/');
    await expect(page.locator('#mobile-install')).toBeHidden();
    await page.locator('#enter-fullscreen').tap();
    expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    for (const height of [575, 690]) {
      await page.setViewportSize({ width: 1080, height });
      await expect.poll(() => page.locator('.instrument').evaluate(el =>
        Math.round(el.getBoundingClientRect().bottom - visualViewport!.height))).toBe(0);
      await expect(page.locator('#lower-window')).toBeInViewport({ ratio: 0.99 });
    }
    await page.locator('#tab-midi').tap();
    await page.locator('#midi-enable').tap();
    await page.locator('#midi-diagnostics summary').tap();
    await expect(page.locator('#midi-probe, #test-channel, [data-test=direct]')).toHaveCount(0);
    await page.locator('.string').first().press('Space');
    expect(await page.evaluate(() => (window as any).events.map((x: number[]) => x[0]))).toEqual([146,130]);
    await page.evaluate(() => {
      const w = window as any;
      w.access.outputs = [];
      w.access.onstatechange();
    });
    await expect(page.locator('#midi-status')).toContainText('не обнаружены');
    await page.evaluate(() => { const w = window as any; w.access.outputs = [w.port]; });
    await page.locator('#midi-enable').tap();
    await expect(page.locator('#midi-status')).toContainText('Подключено MIDI-выходов: 1');
  } finally { await context.close(); }
});

test('numeric MIDI IDs route three parts, note formats, clear, filter and errors', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    const outputs = [0, 7].map(id => ({
      id, name: 'Port ' + id, state: 'connected', clear() {},
      send(bytes: number[] | Uint8Array, timestamp?: number) {
        if (this.id !== id || (window as any).rejectMidi) throw Error('test rejection');
        calls.push([id, ...bytes, bytes.constructor.name, arguments.length, typeof timestamp]);
      },
    }));
    Object.assign(window, { calls });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => ({ outputs }) });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText(text: string) { (window as any).copied = text; } } });
  });
  await open(page);
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await page.selectOption('#midi-output', '7');
  await page.locator('#web-sync input').nth(0).check();
  await page.locator('#web-sync input').nth(1).check();
  await page.locator('#transport-toggle').click();
  await page.locator('.string').first().press('Space');
  await page.locator('.key').first().press('Space');
  await page.locator('#transport-toggle').click();
  await page.locator('#instrument-pads-view').click();
  await page.locator('[data-pad="56"]').click();
  await page.locator('#instrument-score-view').click();
  await expect(page.locator('#web-outputs')).toBeVisible();
  const calls = await page.evaluate(() => (window as any).calls as any[][]);
  for (const ch of [0,1,2]) {
    const on = calls.find(x => x[0] === 7 && x[1] === 144 + ch);
    expect(on?.[3]).toBeGreaterThan(0);
    expect(calls.some(x => x[1] === 128 + ch && x[2] === on![2] && x[3] === 0)).toBeTruthy();
  }
  await page.locator('#padboard-out').uncheck();
  await page.locator('#midi-diagnostics summary').click();
  await page.selectOption('#lower-channel', '16');
  const harp = page.locator('.string').first();
  for (const format of ['array','array-ts','u8','u8-ts']) {
    await page.selectOption('#note-format', format);
    await harp.press('Space');
    const meta = [format.startsWith('u8') ? 'Uint8Array' : 'Array',
      format.endsWith('ts') ? 2 : 1, format.endsWith('ts') ? 'number' : 'undefined'];
    await expect.poll(() => page.evaluate(() => (window as any).calls.slice(-2))).toEqual([
      [7,159,65,90,...meta],[7,143,65,0,...meta],
    ]);
  }
  await page.evaluate(() => { (window as any).rejectMidi = true; });
  await harp.press('Space');

  await page.getByText('Копировать лог', { exact: true }).click();
  const text = await page.evaluate(() => (window as any).copied);
  expect(text).toContain('OUT | Note On | Ch 16 | Port 7 | Harp');
  expect(text).toContain('ERROR Error: test rejection');
  expect(text).toContain('OUT | Clear');
  expect(text).toContain('OUT | Start | System');
  expect(text).not.toContain('OUT | Clock');
});

test('WebKit fullscreen fallback toggles and recovers after rejection', async ({ page }) => {
  await page.addInitScript(() => {
    let element: Element | null = null;
    let deny = true;
    Object.defineProperties(document, {
      fullscreenEnabled: { value: false },
      webkitFullscreenEnabled: { value: true },
      webkitFullscreenElement: { get: () => element },
      webkitExitFullscreen: { value() {
        element = null;
        document.dispatchEvent(new Event('webkitfullscreenchange'));
      } },
    });
    Object.defineProperty(Element.prototype, 'webkitRequestFullscreen', { value() {
      if (deny) { deny = false; return Promise.reject(Error('denied')); }
      element = document.documentElement;
      document.dispatchEvent(new Event('webkitfullscreenchange'));
    } });
  });
  await open(page);
  const button = page.locator('#instrument-fullscreen');
  const notice = page.locator('#fullscreen-notice');
  // START made the first (rejected) request. The header button retries it.
  await expect(notice).toBeVisible();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(notice).toBeHidden();
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('MIDI migration retains channels, Session 1, sync and releases the previous port', async ({ page }) => {
  await page.addInitScript(() => {
    const log: number[][] = [];
    Object.assign(window, { log });
    const outputs = ['Session 1', 'Digitakt'].map((name, id) => ({
      id, name, state: 'connected', send(data: number[]) { log.push([id, ...data]); },
    }));
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => ({ outputs }) });
    localStorage.setItem('webchordus.outputs.v1', JSON.stringify({
      shared: false, routes: {
        upper: { id: '1', channel: 16, enabled: true },
        lower: { id: '0', channel: 7, enabled: false },
        pads: { id: '0', channel: 4, enabled: true },
      }, sync: [['1', { clock: true, transport: true }]],
    }));
  });
  await open(page);
  await page.locator('#tab-routing').click();
  await expect(page.locator('#panel-routing #midi-enable, #panel-routing .signal-midi')).toHaveCount(0);
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  const output = page.locator('#midi-output');
  await expect(output).toHaveValue('1');
  await expect(output).toContainText('Session 1');
  await expect(page.locator('#lower-out')).not.toBeChecked();
  for (const [part, ch] of [['upper','16'], ['lower','7'], ['padboard','4']])
    await expect(page.locator('#' + part + '-channel')).toHaveValue(ch);
  await expect(page.locator('#web-sync input').first()).toBeChecked();
  await page.locator('.hold').click();
  await page.locator('.key').first().click();
  await output.selectOption('0');
  const log = await page.evaluate(() => (window as any).log as number[][]);
  expect(log.some(([port,code]) => port === 1 && code === 159)).toBeTruthy();
  expect(log.filter(([port,code]) => port === 1 && code === 143).length)
    .toEqual(log.filter(([,code]) => code === 159).length);
  await page.reload();
  await page.locator('#enter-fullscreen').click();
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await expect(output).toHaveValue('0');
  await expect(page.locator('#web-sync input').first()).not.toBeChecked();
  await expect(page.locator('#upper-channel')).toHaveValue('16');
  await page.evaluate(() => localStorage.removeItem('webchordus.outputs.v2'));
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const legacy = JSON.parse(localStorage.getItem('webchordus.outputs.v1')!);
      legacy.shared = true;
      legacy.routes.upper.id = '0';
      legacy.routes.pads.id = '1';
      localStorage.setItem('webchordus.outputs.v1', JSON.stringify(legacy));
    });
  });
  await page.reload();
  await page.locator('#enter-fullscreen').click();
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await expect(output).toHaveValue('0');
});

test('MIDI monitor and playable modules share mobile landscape', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
    Object.defineProperty(document, 'fullscreenEnabled', { value: false });
    Object.defineProperty(document, 'webkitFullscreenEnabled', { value: false });
  });
  for (const [width, height] of [[1080, 675], [844, 390], [667, 375]]) {
    await page.setViewportSize({ width, height });
    await connectMidi(page);
    await expect(page.locator('#instrument-fullscreen')).toBeDisabled();
    await expect(page.locator('#tab-midi')).toBeInViewport({ ratio: .99 });
    const exportClock = page.locator('#midi-diagnostics #clock-export');
    await expect(exportClock).toBeHidden();
    await page.locator('#midi-diagnostics summary').click();
    await exportClock.scrollIntoViewIfNeeded();
    await expect(exportClock).toBeInViewport();
    await page.locator('#midi-monitor textarea').scrollIntoViewIfNeeded();
    await expect(page.locator('#midi-monitor textarea')).toBeInViewport();
    await page.locator('.string').first().press('Space');
    await page.locator('.key').first().press('Space');
    await expect(page.locator('#midi-monitor textarea')).toHaveValue(/Chords/);
    await expect(page.locator('#lower-window')).toBeInViewport({ ratio: .99 });
    await page.locator('#instrument-pads-view').click();
    await page.locator('[data-pad="56"]').click();
    await expect(page.locator('#midi-monitor textarea')).toHaveValue(/Padboard drum/);
    await expect(page.locator('#web-outputs')).toBeInViewport();
    expect(await page.locator('#web-outputs').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.locator('#instrument-score-view').click();
    await expect(page.locator('#lower-window')).toBeInViewport();
    await page.locator('#tab-routing').click();
    await expect(page.locator('#web-outputs')).toBeHidden();
  }
});

test('launcher accepts START during the first frame and releases every poster layer', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: false });
    document.addEventListener('DOMContentLoaded', () => {
      const start = document.querySelector<HTMLButtonElement>('#enter-fullscreen')!;
      const box = start.getBoundingClientRect();
      const target = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
      (window as any).ready = start.contains(target) && document.querySelectorAll('.orbit-strip').length === 4;
      start.click();
    });
  });
  await page.goto('/');
  expect(await page.evaluate(() => (window as any).ready)).toBe(true);
  await expect(page.locator('.key').first()).toBeVisible();
  await expect(page.locator('.orbit-strip')).toHaveCount(0);
  expect(await page.locator('#entry').evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
});

test('launcher keeps its grid, tracks and hatching moving after the entrance', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/');
  const strips = page.locator('.orbit-strip');
  await expect(strips).toHaveCount(4);
  const frames = () => strips.evaluateAll(nodes => nodes.map(node => (node as HTMLCanvasElement).toDataURL()));
  await page.waitForTimeout(900);
  const before = await frames();
  await expect.poll(async () => (await frames()).every((frame, i) => frame !== before[i])).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('#entry')).not.toHaveClass(/orbit-entry/);
  const frozen = await frames();
  await page.waitForTimeout(180);
  expect(await frames()).toEqual(frozen);
});

test('launcher poster animates only before START and works without MIDI or fullscreen', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined });
    Object.defineProperties(document, {
      fullscreenEnabled: { value: false }, webkitFullscreenEnabled: { value: false },
    });
    const draw = CanvasRenderingContext2D.prototype.clearRect;
    (window as any).draws = 0;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.id === 'harmonic-grid') (window as any).draws++;
      draw.apply(this, args);
    };
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const count = () => page.evaluate(() => (window as any).draws as number);
  const start = page.getByRole('button', { name: 'START', exact: true });
  for (const [width, height] of [[1280,800],[810,1080],[667,375],[390,844]]) {
    await page.setViewportSize({ width, height });
    await expect(start).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1080, height: 810 });
  await expect(page.locator('#poster-links a')).toHaveCount(2);
  await page.waitForTimeout(150);
  expect(await page.locator('#entry').evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  const still = await count();
  expect(still).toBeGreaterThan(0);
  await page.waitForTimeout(950);
  expect(await count()).toBe(still);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#harmonic-grid').click();
  await expect.poll(count).toBeGreaterThan(still + 30);
  await start.click();
  await expect(page.locator('.key').first()).toBeVisible();
  for (const id of ['harmonic-grid', 'orbit-guides', 'orbit-satellite']) {
    await expect(page.locator('#' + id)).toHaveAttribute('width', '0');
  }
  const stopped = await count();
  await page.waitForTimeout(1050);
  expect(await count()).toBe(stopped);
  await page.locator('#back-to-launcher').click();
  await expect.poll(count).toBeGreaterThan(stopped);
});

test('jog captures the pointer, follows both directions and coasts without starting the instrument', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.addInitScript(() => {
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      if (this.canvas.id === 'harmonic-grid' && args[2] === 386) (window as any).angle = args[3];
      arc.apply(this, args);
    };
    document.addEventListener('pointerdown', e => (window as any).id = e.pointerId);
  });
  await page.goto('/');
  const art = page.locator('#harmonic-grid');
  const angle = () => page.evaluate(() => (window as any).angle as number);
  const captured = () => art.evaluate((c: HTMLCanvasElement) => c.hasPointerCapture((window as any).id));
  await page.mouse.move(670, 518);
  await page.mouse.down();
  await expect.poll(captured).toBe(true);
  const before = await angle();
  await page.mouse.move(922, 266, { steps: 6 });
  await expect.poll(angle).toBeGreaterThan(before + 1.4);
  await page.mouse.move(670, 518, { steps: 6 });
  await expect.poll(angle).toBeLessThan(before + .1);
  await page.mouse.move(690, 634);
  await page.mouse.up();
  await expect.poll(captured).toBe(false);
  await expect.poll(angle).toBeLessThan(before - .6);
  await expect(page.locator('.instrument')).toHaveCount(0);
  expect(await page.evaluate(() => [scrollY, window.getSelection()?.toString()])).toEqual([0, '']);
});

test('launcher keeps static artwork and START without WebGL', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'WebGLRenderingContext', { value: undefined }));
  await page.goto('/');
  const art = page.locator('#harmonic-grid');
  await expect(art).toBeVisible();
  const before = await art.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await art.click();
  await page.waitForTimeout(300);
  expect(await art.evaluate((c: HTMLCanvasElement, saved) => c.toDataURL() === saved, before)).toBe(true);
  await page.locator('#enter-fullscreen').click();
  await expect(page.locator('.key').first()).toBeVisible();
});

test('launcher denial respects user gesture and keeps windowed entry available', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: true });
    Object.defineProperty(document, 'exitFullscreen', { value: async () => {} });
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: async () => {
      (window as any).gesture = navigator.userActivation.isActive;
      throw new Error('denied');
    } });
  });
  await page.goto('/');
  await page.locator('#enter-fullscreen').click();
  expect(await page.evaluate(() => (window as any).gesture)).toBe(true);
  await expect(page.locator('.key').first()).toBeVisible();
});

test('Network MIDI opens only Session 1, recovers and routes notes and realtime in both formats', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: any[] = [];
    const usb = { id: 'usb', name: 'Digitakt', open() { calls.push('USB open'); }, send() { calls.push('USB send'); } };
    const session = {
      id: 0 as number | string, name: 'Session 1', state: 'connected', connection: 'closed',
      deny: true, opens: 0, clear() {},
      async open() {
        this.opens++;
        if (this.deny) throw Error('busy');
        this.connection = 'open';
        access.dispatchEvent(new Event('statechange'));
        return this;
      },
      send(data: number[] | Uint8Array, at?: number) {
        if (this.connection !== 'open') throw Error('closed');
        calls.push({ bytes: Array.from(data), format: data.constructor.name, timestamp: typeof at === 'number' });
      },
    };
    const access = Object.assign(new EventTarget(), { outputs: [usb, session] });
    Object.assign(window, { calls, session, access });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
  });
  await open(page);
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await page.selectOption('#midi-output', '0');
  await expect(page.locator('#midi-status')).toContainText('Не удалось открыть');
  await page.evaluate(() => { (window as any).session.deny = false; });
  await page.locator('#midi-enable').click();
  await expect(page.locator('#midi-status')).toContainText('Порт открыт');
  await page.locator('#web-sync input').first().check();
  await page.locator('#web-sync input').last().check();
  await page.locator('#midi-diagnostics summary').click();
  for (const format of ['array','array-ts','u8','u8-ts']) {
    await page.selectOption('#note-format', format);
    const start = await page.evaluate(() => (window as any).calls.length);
    await page.locator('.string').first().press('Space');
    await page.locator('#transport-toggle').click();
    await page.locator('#transport-toggle').click();
    const packets = await page.evaluate(i => (window as any).calls.slice(i), start);
    for (const code of [146,130,250,248,252]) {
      const packet = packets.find((p: any) => p.bytes[0] === code);
      expect(packet.format).toBe(format.startsWith('u8') ? 'Uint8Array' : 'Array');
      expect(packet.timestamp).toBe(code === 248 || format.endsWith('ts'));
    }
  }
  await page.evaluate(() => {
    const { session, access } = window as any;
    session.connection = 'closed';
    access.dispatchEvent(new Event('statechange'));
  });
  await expect.poll(() => page.evaluate(() => (window as any).session.opens)).toBe(3);
  await page.evaluate(() => {
    const { session, access } = window as any;
    session.state = 'disconnected';
    session.connection = 'closed';
    access.dispatchEvent(new Event('statechange'));
    access.outputs[1] = { ...session, state: 'connected', id: '0' };
    access.dispatchEvent(new Event('statechange'));
  });
  await expect(page.locator('#midi-output')).toHaveValue('0');
  await expect(page.locator('#web-sync input').first()).toBeChecked();
  await page.locator('.string').first().press('Space');
  const log = await page.evaluate(() => (window as any).calls);
  expect(log.some((v: unknown) => typeof v === 'string')).toBe(false);
  expect(log.slice(-2).map((p: any) => p.bytes[0])).toEqual([146,130]);
  await expect(page.locator('#midi-monitor textarea')).toHaveValue(/open resolved Session 1 .*string 0.*connected.open/);
});

test('MIDI late bridge and delayed network open do not steal USB or its clock', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'requestMIDIAccess', { configurable: true, value: undefined });
  });
  await open(page);
  await page.evaluate(() => {
    const calls: string[] = [];
    const usb = { id: 'usb', name: 'Digitakt', send(data: number[]) { calls.push('USB ' + data[0]); } };
    const network = {
      id: '0', name: 'Session 1', connection: 'closed',
      open() { return new Promise<void>(resolve => {
        (window as any).resolveOpen = () => { this.connection = 'open'; resolve(); };
      }); },
      close() { calls.push('close'); this.connection = 'closed'; },
      send() { calls.push('unexpected'); },
    };
    Object.assign(window, { calls });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => ({ outputs: [network, usb] }) });
  });
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await page.selectOption('#midi-output', '0');
  await page.selectOption('#midi-output', 'usb');
  await page.evaluate(() => (window as any).resolveOpen());
  await page.locator('#web-sync input').first().check();
  await page.locator('#web-sync input').last().check();
  await page.locator('.string').first().press('Space');
  await page.locator('#transport-toggle').click();
  await page.locator('#transport-toggle').click();
  const calls = await page.evaluate(() => (window as any).calls as string[]);
  expect(calls).not.toContain('unexpected');
  expect(calls).toContain('close');
  for (const code of [146,130,250,248,252]) expect(calls).toContain('USB ' + code);
});

async function externalRig(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const input = { id: 0, name: 'Network Session 1', state: 'connected', onmidimessage: null as any };
    const packets: number[][] = [];
    const usb = { id: 'usb', name: 'Digitakt', state: 'connected',
      send(bytes: number[]) { packets.push(Array.from(bytes)); }, clear() {} };
    const access = Object.assign(new EventTarget(), {
      inputs: [input], outputs: [usb, { ...usb, id: 'rtp', name: 'Session 1' }],
    });
    const incoming = (...data: number[]) => input.onmidimessage?.({ data: new Uint8Array(data), timeStamp: performance.now() });
    Object.assign(window, { packets, incoming, access, input,
      stream() {
        incoming(250);
        // Preserve the sender's 120 BPM timestamps even when WebKit batches callbacks.
        let next = performance.now();
        const id = setInterval(() => {
          const now = performance.now();
          while (next <= now) {
            input.onmidimessage?.({ data: new Uint8Array([248]), timeStamp: next });
            next += 2500 / 120;
          }
        }, 12);
        (window as any).end = () => clearInterval(id);
      },
    });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
  });
  await open(page);
  await page.locator('#tab-midi').click();
  await page.locator('#midi-enable').click();
  await page.selectOption('#midi-output', 'usb');
  await page.selectOption('#clock-port', '0');
  await page.locator('#web-sync input').first().check();
  await page.locator('#web-sync input').last().check();
  await page.selectOption('#clock-mode', 'external');
  await expect(page.locator('#clock-thru')).not.toBeChecked();
  await expect(page.locator('#transport-tempo')).toBeEnabled();
  await expect(page.locator('#web-sync')).toBeHidden();
  await page.locator('#midi-diagnostics summary').click();
  return { errors, packets: () => page.evaluate(() => (window as any).packets as number[][]) };
}

test('External Clock takes transport exclusively, forwards once and blocks the return path', async ({ page }) => {
  const { errors, packets } = await externalRig(page);
  await page.evaluate(() => (window as any).incoming(144, 60, 90, 250, 248, 252));
  await expect(page.locator('#midi-monitor textarea')).toHaveValue(/IN \| Start/);
  expect(await packets()).toEqual([]);
  await page.locator('#clock-thru').check();
  await page.locator('#midi-monitor input').check();
  await page.evaluate(() => {
    const { incoming } = window as any;
    incoming(242, 16, 0);
    incoming(251);
    for (let i = 0; i < 24; ++i) incoming(248);
    incoming(252);
    incoming(144,64,100);
  });
  expect(await packets()).toEqual([[242,16,0],[251],...Array.from({ length: 24 }, () => [248]),[252]]);
  await expect(page.locator('#midi-monitor textarea')).toHaveValue(/IN \| Clock/);
  await page.selectOption('#midi-output', 'rtp');
  await expect(page.locator('#clock-thru')).toBeDisabled();
  await expect(page.locator('#clock-thru')).not.toBeChecked();
  await page.evaluate(() => (window as any).incoming(250,248,252));
  expect(await packets()).toHaveLength(27);
  await page.selectOption('#midi-output', 'usb');
  await page.selectOption('#clock-mode', 'internal');
  await expect(page.locator('#web-sync input').first()).toBeChecked();
  await expect(page.locator('#transport-toggle')).toBeEnabled();
  await page.evaluate(() => (window as any).incoming(250,248,252));
  expect(await packets()).toHaveLength(27);
  expect(errors).toEqual([]);
});

test('External Clock drives Arp, Euclidean and Retrigger and stops on loss', async ({ page }) => {
  const { errors, packets } = await externalRig(page);
  await page.locator('#clock-thru').check();
  await armHarpArp(page);
  await page.evaluate(() => (window as any).stream());
  await expect.poll(async () => (await packets()).filter(p => p[0] === 146).length).toBeGreaterThan(2);
  await expect(page.locator('#clock-in')).toHaveAttribute('data-on', '');
  await expect(page.locator('#clock-out')).toHaveAttribute('data-on', '');
  await expect(page.locator('#transport-tempo')).toHaveText('120.0 BPM');
  await euclidean(page);
  await page.locator('.pulse .arp-toggle').click();
  await expect(page.locator('#midi-monitor textarea')).toHaveValue(/OUT .*Euclidean/);
  await page.locator('#instrument-pads-view').click();
  await page.locator('#padboard-retrigger-toggle').click();
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await expect.poll(async () => (await packets()).filter(p => p[0] === 144).length).toBeGreaterThan(1);
  await page.evaluate(() => (window as any).end());
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'lost');
  await page.mouse.up();
  const log = await packets();
  expect(log.filter(p => p[0] === 252)).toHaveLength(1);
  for (const code of [144,146]) {
    expect(log.filter(p => p[0] === code)).toHaveLength(log.filter(p => p[0] === code - 16).length);
  }
  await page.evaluate(() => (window as any).incoming(248));
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'stopped');
  await expect(page.locator('#clock-thru')).not.toBeChecked();
  expect(errors).toEqual([]);
});

test('External Clock disconnect releases notes, reconnect waits for transport', async ({ page }) => {
  const { errors, packets } = await externalRig(page);
  await page.locator('#clock-thru').check();
  await page.evaluate(() => (window as any).stream());
  await page.locator('.hold').click();
  await page.locator('.key').first().click();
  await page.evaluate(() => {
    const w = window as any;
    w.end();
    w.input.state = 'disconnected';
    w.access.dispatchEvent(new Event('statechange'));
  });
  await expect(page.locator('#clock-state')).toContainText('отключён');
  const log = await packets();
  expect(log.filter(p => p[0] === 145).length).toBeGreaterThan(0);
  expect(log.filter(p => p[0] === 129)).toHaveLength(log.filter(p => p[0] === 145).length);
  expect(log.filter(p => p[0] === 252)).toHaveLength(1);
  await page.evaluate(() => {
    const w = window as any;
    w.input.state = 'connected';
    w.access.dispatchEvent(new Event('statechange'));
    w.incoming(248);
  });
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'stopped');
  await page.evaluate(() => (window as any).incoming(251, 248));
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'playing');
  await page.evaluate(() => (window as any).incoming(252));
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'stopped');
  expect(errors).toEqual([]);
});

test('External Clock beat follows Arp, freezes on Stop and exports the incoming stream', async ({ page }) => {
  const { packets, errors } = await externalRig(page);
  const dial = page.locator('#transport-tempo');
  if (page.context().browser()?.browserType().name() === 'chromium') {
    await expect(page.locator('#audio')).toHaveText('Mute');
    await page.locator('#tab-effects').click();
    await page.locator('#tab-fx-FX1').click();
    await page.locator('#fx-FX1-type').selectOption('auto-wah');
    await page.locator('#tab-midi').click();
  }
  await armHarpArp(page);
  await page.locator('#midi-monitor input').check();
  await page.evaluate(() => (window as any).stream());
  await expect(dial).toHaveAttribute('data-playing', '');
  await expect(dial).toHaveAttribute('data-beat', '2');
  await expect(dial).toHaveAttribute('data-bpm', '120.0');
  expect((await packets()).filter(p => p[0] === 146).length).toBeGreaterThan(1);
  await page.evaluate(() => (window as any).incoming(252));
  await expect(dial).not.toHaveAttribute('data-playing', '');
  const stopped = await dial.getAttribute('data-beat');
  const length = (await packets()).length;
  await page.waitForTimeout(620);
  await expect(dial).toHaveAttribute('data-beat', stopped!);
  expect((await packets()).length).toBe(length);
  await page.evaluate(() => (window as any).incoming(242, 12, 0, 251));
  await expect(dial).toHaveAttribute('data-beat', '4');
  await page.evaluate(() => (window as any).incoming(250));
  await expect(dial).toHaveAttribute('data-beat', '1');
  await page.evaluate(() => { (window as any).end(); (window as any).incoming(252); });
  await expect(page.locator('#midi-clock-settings')).toBeHidden();
  const download = page.waitForEvent('download');
  await page.locator('#midi-diagnostics #clock-export').click();
  const csv = await (await download).createReadStream();
  let text = '';
  for await (const chunk of csv) text += chunk;
  expect(text).toContain('phase_error_ms');
  expect(text).toMatch(/,F8,.*120,playing,/);
  expect(text).toMatch(/,F8,.*120,stopped,/);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async () => { throw new Error('denied'); } },
  }));
  const copy = page.getByRole('button', { name: 'Копировать CSV' });
  await copy.click();
  const manual = page.getByLabel('Clock CSV для ручного копирования');
  await expect(manual).toBeVisible();
  await expect(manual).toHaveValue(text);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async value => { (window as any).copiedCSV = value; };
  });
  await copy.click();
  await expect(manual).toBeHidden();
  expect(await page.evaluate(() => (window as any).copiedCSV)).toBe(text);
  await page.selectOption('#clock-mode', 'internal');
  await page.locator('#transport-toggle').click();
  await expect(dial).toHaveAttribute('data-playing', '');
  await expect(dial).toHaveAttribute('data-beat', '2');
  await page.locator('#transport-toggle').click();
  await expect(dial).not.toHaveAttribute('data-playing', '');
  expect(errors).toEqual([]);
});

test('External tap estimates tempo without transport and yields to idle Clock', async ({ page }) => {
  const { packets } = await externalRig(page);
  const dial = page.locator('#transport-tempo');
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  for (const interval of [0, 500, 500, 700, 500]) {
    await page.clock.runFor(interval);
    await dial.evaluate(el => (el as HTMLElement).click());
  }
  await expect(dial).toHaveText('120.0 BPM');
  expect(await packets()).toEqual([]);
  await expect(dial).not.toHaveAttribute('data-playing', '');
  await page.clock.runFor(2100);
  await dial.press('Enter');
  await expect(dial).toHaveAttribute('data-bpm', '1/3');
  await page.evaluate(() => (window as any).incoming(248));
  await expect(dial).toBeDisabled();
  await page.clock.runFor(650);
  await expect(dial).toBeEnabled();
  await dial.press('Enter');
  await expect(dial).toHaveAttribute('data-bpm', '1/3');
});

test('playing surfaces protect long presses while diagnostic text remains selectable', async ({ page }) => {
  await open(page);
  const defaults = (selector: string) => page.locator(selector).first().evaluate(element =>
    ['selectstart', 'contextmenu'].map(type =>
      element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))));
  for (const selector of ['.chords', '.matrix', '.key span', '.harmony', '.hold', '.sharp',
    '.harp', '.padboard-grid', '.padboard-retrigger', '.bend-wheel', '#transport-tempo']) {
    expect(await defaults(selector), selector).toEqual([false, false]);
  }
  for (const selector of ['.chords', '.padboard-grid', '.harp']) {
    const target = page.locator(selector).first();
    await expect(target).toHaveCSS('touch-action', 'none');
    expect(await target.evaluate(e => getComputedStyle(e).userSelect || getComputedStyle(e).webkitUserSelect)).toBe('none');
  }
  await page.locator('#tab-midi').click();
  await page.locator('#midi-diagnostics summary').click();
  for (const selector of ['#midi-diagnostics summary', '#midi-diagnostics textarea', '#transport-bpm']) {
    expect(await defaults(selector)).toEqual([true, true]);
  }
  expect(await page.locator('#midi-diagnostics summary').evaluate(e => {
    const selection = getSelection()!;
    selection.selectAllChildren(e);
    return selection.toString().length;
  })).toBeGreaterThan(0);
});

test('local chord and harp release on window blur without a MIDI output', async ({ page }) => {
  await open(page);
  for (const selector of ['.key', '.string']) {
    const target = page.locator(selector).first();
    await target.hover();
    await page.mouse.down();
    await expect(page.locator(selector + '.active')).not.toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(page.locator(selector + '.active')).toHaveCount(0);
    await page.mouse.up();
  }
});

test('interrupted chord gestures balance MIDI notes and allow immediate replay', async ({ page }) => {
  await connectMidi(page);
  const key = page.locator('.key').first();
  await page.evaluate(() => document.addEventListener('pointerdown', e => {
    document.body.dataset.pointer = String(e.pointerId);
  }, true));
  for (const end of ['pointercancel', 'lostpointercapture', 'outside', 'pagehide']) {
    await key.hover();
    await page.mouse.down();
    await expect(key).toHaveClass(/active/);
    // Flush pending pointer capture before explicitly releasing it in WebKit.
    await page.mouse.move(2, 2);
    await key.evaluate((e, end) => {
      const pointerId = Number(document.body.dataset.pointer);
      if (end === 'lostpointercapture') e.releasePointerCapture(pointerId);
      if (end === 'pointercancel') e.dispatchEvent(new PointerEvent(end, { pointerId, bubbles: true }));
      if (end === 'pagehide') window.dispatchEvent(new Event(end));
    }, end);
    await page.mouse.move(1, 1);
    if (end !== 'outside') await expect(key, end).not.toHaveClass(/active/);
    await page.mouse.up();
    await expect(key).not.toHaveClass(/active/);
    const packets = await page.evaluate(() => (window as Window & { packets: number[][] }).packets.splice(0));
    const notes = (kind: number) => packets.filter(m => (m[0] & 240) === kind)
      .map(m => [m[0] & 15, m[1]].join('-')).sort();
    expect(notes(144).length).toBeGreaterThan(0);
    expect(notes(128)).toEqual(notes(144));
  }
});

test('Attack feedback follows Retrigger 1/64 and stops after release', async ({ page }) => {
  await connectMidi(page);
  await page.locator('#instrument-pads-view').click();
  await page.locator('#padboard-retrigger-toggle').click();
  const rhythm = page.locator('#padboard-rhythm');
  await rhythm.press('ArrowUp');
  await rhythm.press('ArrowUp');
  await expect(page.locator('#padboard-rhythm-value')).toHaveText('1/64');
  await page.locator('#transport-toggle').click();
  const pad = page.locator('[data-pad="56"]');
  const layer = pad.locator('.attack-feedback');
  await layer.evaluate(el => {
    let last = 0;
    new MutationObserver(() => {
      const value = Number((el as HTMLElement).style.opacity);
      if (value > last) el.setAttribute('data-peaks', String(Number(el.getAttribute('data-peaks')) + 1));
      last = value;
    }).observe(el, { attributes: true, attributeFilter: ['style'] });
  });
  await pad.hover();
  await page.mouse.down();
  await expect.poll(async () => Number(await layer.getAttribute('data-peaks'))).toBeGreaterThan(2);
  await expect(layer).toHaveCount(1);
  await page.mouse.up();
  await expect(layer).toHaveCSS('opacity', '0');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const peaks = await layer.getAttribute('data-peaks');
  await pad.hover();
  await page.mouse.down();
  await expect(pad).toHaveAttribute('data-pressed', '');
  const count = () => page.evaluate(() => (window as any).packets.filter((p: number[]) => p[0] === 144).length);
  const before = await count();
  await expect.poll(count).toBeGreaterThan(before + 3);
  await expect(layer).toHaveAttribute('data-peaks', peaks!);
  await page.mouse.up();
});

test('Attack feedback tracks slides, shared touches and cancellation', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await connectMidi(page);
  await page.locator('#instrument-pads-view').click();
  const client = await page.context().newCDPSession(page);
  const point = async (position: number, id: number) => {
    const box = (await page.locator('[data-pad="' + position + '"]').boundingBox())!;
    return { x: box.x + box.width / 2 + id, y: box.y + box.height / 2, id };
  };
  const stationary = await point(56, 1);
  const moving = await point(56, 2);
  const target = await point(59, 2);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [stationary, moving] });
  await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(1);
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [stationary, target] });
  await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(2);
  await expect(page.locator('[data-pad] .attack-feedback[style]')).toHaveCount(4);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(0);
  const packets: number[][] = await page.evaluate(() => (window as any).packets);
  expect(packets.filter(p => p[0] === 144)).toHaveLength(4);
  expect(packets.filter(p => p[0] === 128)).toHaveLength(4);
});

test('Attack feedback follows chords, harp and latched Arp', async ({ page }) => {
  await open(page);
  const key = page.locator('.key').nth(2);
  await key.click();
  await expect(key.locator('.attack-feedback')).toHaveAttribute('style', /opacity/);
  const string = page.locator('.string').nth(2);
  await string.click();
  await expect(string.locator('.attack-feedback')).toHaveAttribute('style', /opacity/);
  await armHarpArp(page);
  const first = page.locator('.string .attack-feedback').first();
  await expect(first).not.toHaveAttribute('style', /opacity/);
  await page.locator('#transport-toggle').click();
  await expect(first).toHaveAttribute('style', /opacity/);
});

test('10C Chord bench isolates MIDI, local interruptions and profile changes', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const probe = await soundMeter(page, false);
  await page.setViewportSize({width:1024,height:768});
  await page.addInitScript(() => {
    const w = window as any;
    const port = {id:'usb',name:'USB',state:'connected',send(b:number[]){w.notes.push([...b]);}};
    const access = Object.assign(new EventTarget(),{inputs:[],outputs:[port]});
    Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>access});
    w.notes=[];
    w.plug=(enabled:boolean)=>{
      access.outputs=enabled?[port]:[];
      access.dispatchEvent(new Event('statechange'));
    };
    if (typeof AudioContext !== 'function') return;
    const compressor=AudioContext.prototype.createDynamicsCompressor;
    AudioContext.prototype.createDynamicsCompressor=function(){
      w.probe=this;
      return compressor.call(this);
    };
  });
  await page.goto('/?chord-lab');
  await page.click('#enter-fullscreen');
  await expect(page.locator('#lab-local')).toBeInViewport();
  await page.click('#tab-midi');
  await page.click('#midi-enable');
  await expect(page.locator('#midi-output')).toHaveValue('usb');
  await page.click('#tab-midi');
  const pad=page.locator('[data-pad="56"]');
  const sent=()=>page.evaluate(()=>(window as any).notes.filter((b:number[])=>b[0]===144||b[0]===128));
  await pad.click();
  expect(await sent()).toHaveLength(6);
  expect(await page.evaluate(()=>!!(window as any).probe)).toBe(await page.evaluate(()=>typeof AudioContext === 'function'));
  await page.click('#lab-midi');
  await pad.click();
  expect(await sent()).toHaveLength(6);
  if (!await page.evaluate(()=>typeof AudioContext === 'function')) {
    await expect(page.locator('#lab-local')).toBeDisabled();
    await page.click('#lab-midi');
    await pad.click();
    expect(await sent()).toHaveLength(12);
    expect(errors).toEqual([]);
    return;
  }
  await page.click('#lab-local');
  const ready=()=>expect(page.locator('#chord-lab output')).toHaveText('Ready',{timeout:15000});
  await ready();
  await pad.click();
  expect(await sent()).toHaveLength(6);
  await page.click('#lab-midi');
  await pad.hover();
  await page.mouse.down();
  expect(await sent()).toHaveLength(9);
  await page.evaluate(()=>(window as any).probe.suspend());
  await expect(page.locator('#lab-local')).not.toBeChecked();
  await expect(pad).toHaveAttribute('data-pressed','');
  expect(await sent()).toHaveLength(9);
  await page.mouse.up();
  expect(await sent()).toHaveLength(12);
  await page.click('#lab-local');
  await ready();
  await pad.hover();
  await page.mouse.down();
  await page.evaluate(()=>(window as any).plug(false));
  await expect(pad).toHaveAttribute('data-pressed','');
  await expect(page.locator('#lab-local')).toBeChecked();
  const attacks=async()=> (await sent()).filter((b:number[])=>b[0]===144).length;
  const before=await attacks();
  await expect.poll(() => probe.read('recent')).toBeGreaterThan(.005);
  await page.evaluate(()=>(window as any).plug(true));
  await page.selectOption('#chord-lab select','vintage-poly');
  await ready();
  expect(await attacks()).toBe(before);
  await expect.poll(() => probe.read('recent')).toBeLessThan(.001);
  await page.mouse.up();
  await page.locator('#lab-release').fill('1200');
  await page.click('#instrument-score-view');
  await expect(page.locator('#chord-lab')).toBeHidden();
  await page.click('#instrument-pads-view');
  await ready();
  await expect(page.locator('#lab-release')).toHaveValue('1200');
  await page.locator('[data-pad="60"]').click();
  expect(await attacks()).toBe(before+1);
  expect(errors).toEqual([]);
});

for (const fallback of [false,true]) {
  test('10C audio reaches the dry output and ends on release · ' + (fallback ? 'ScriptProcessor' : 'Worklet'),
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium');
      const meter = await soundMeter(page, fallback);
      await page.goto('/?chord-lab');
      await page.click('#enter-fullscreen');
      await page.click('#lab-local');
      const pad = page.locator('[data-pad="56"]');
      const model = page.locator('#chord-lab select');
      for (const name of ['classic', 'vintage-poly']) {
        await model.selectOption(name);
        await expect(page.locator('#chord-lab output')).toHaveText('Ready');
        await page.locator('#lab-release').fill('40');
        await meter.reset();
        await pad.hover();
        await page.mouse.down();
        await expect.poll(() => meter.read('peak')).toBeGreaterThan(.005);
        await page.mouse.up();
        await expect.poll(() => meter.read('recent')).toBeLessThan(.001);
      }
      await page.locator('#lab-volume').fill('0');
      await page.waitForTimeout(300);
      await meter.reset();
      await pad.click();
      await page.waitForTimeout(400);
      expect(await meter.read('peak')).toBeLessThan(.001);
    });
}

test('10C failed Vintage Poly load keeps the sounding Classic patch', async ({page,browserName}) => {
  test.skip(browserName !== 'chromium');
  const meter = await soundMeter(page, false);
  await page.route('**/vintage-poly-module.wasm', route => route.abort());
  await page.goto('/?chord-lab');
  await page.click('#enter-fullscreen');
  await page.click('#lab-local');
  await expect(page.locator('#chord-lab output')).toHaveText('Ready');
  await page.locator('[data-pad="60"]').hover();
  await page.mouse.down();
  await expect.poll(() => meter.read('recent')).toBeGreaterThan(.005);
  await page.selectOption('#chord-lab select','vintage-poly');
  await expect(page.locator('#chord-lab select')).toHaveValue('classic');
  await expect(page.locator('#lab-local')).toBeChecked();
  await expect.poll(() => meter.read('recent')).toBeGreaterThan(.005);
  await page.mouse.up();
});

for (const mode of ['normal', 'lab-off', 'lab-on']) {
  test('Padboard secondary touches edit rhythm and velocity during two held repeats · ' + mode, async ({page,browserName}) => {
    test.skip(browserName !== 'chromium');
    const meter = await soundMeter(page, false);
    await connectMidi(page, mode === 'normal' ? '/' : '/?chord-lab');
    if (mode === 'normal') {
      await page.click('#instrument-pads-view');
      await page.click('[data-pad-mode="chord"]');
    } else if (mode === 'lab-on') {
      await page.click('#lab-local');
      await expect(page.locator('#chord-lab output')).toHaveText('Ready');
    }
    await page.click('#padboard-retrigger-toggle');
    await page.click('#transport-toggle');
    const client = await page.context().newCDPSession(page);
    const points: { x:number; y:number; id:number }[] = [];
    const touch = async (selector: string) => {
      const box = (await page.locator(selector).boundingBox())!;
      const point = {x:box.x+box.width/2,y:box.y+box.height/2,id:points.length+1};
      points.push(point);
      await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
      return point;
    };
    await touch('[data-pad="56"]');
    await touch('[data-pad="48"]');
    const count = () => page.evaluate(() => (window as any).packets.filter((p:number[])=>p[0]===144).length);
    await expect.poll(count).toBeGreaterThan(6);
    await touch('.padboard-families button:nth-child(2)');
    await expect(page.locator('.padboard-families button:nth-child(2)')).toHaveAttribute('aria-pressed','true');
    const dial = await touch('.padboard-encoder');
    const old = await page.inputValue('#padboard-rhythm');
    dial.y -= 32;
    await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points});
    await expect(page.locator('#padboard-rhythm')).not.toHaveValue(old);
    await touch('[data-pad-velocity="2"]');
    await expect(page.locator('[data-pad-velocity="2"]')).toHaveAttribute('aria-pressed','true');
    const depth = await touch('#padboard-depth');
    depth.x += 34;
    await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points});
    await expect(page.locator('#padboard-depth')).not.toHaveValue('50');
    await touch('#padboard-reseed');
    await expect(page.locator('#padboard-reseed')).toContainText('Готово');
    await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(2);
    const before = await count();
    await meter.reset();
    await expect.poll(count).toBeGreaterThan(before+6);
    if (mode === 'lab-on') await expect.poll(() => meter.read('peak')).toBeGreaterThan(.005);
    else expect(await meter.read('peak')).toBe(0);
    await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(page.locator('#padboard-retrigger-toggle')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('[data-pad][data-pressed]')).toHaveCount(0);
  });
}

for (const fallback of [false,true]) {
  test('10C releases all local processors and restores A/B '+(fallback?'fallback':'worklet'),async ({page,browserName})=>{
    test.skip(browserName!=='chromium');
    const meter = await soundMeter(page,fallback);
    await page.addInitScript(()=>{
      const connect=AudioNode.prototype.connect;
      const disconnect=AudioNode.prototype.disconnect;
      const nodes=new Set<AudioNode>();
      (window as any).processors=nodes;
      AudioNode.prototype.connect=function(this:AudioNode,...args:unknown[]){
        if(this instanceof ScriptProcessorNode || this instanceof AudioWorkletNode) nodes.add(this);
        return Reflect.apply(connect,this,args);
      } as typeof connect;
      AudioNode.prototype.disconnect=function(this:AudioNode,...args:unknown[]){
        nodes.delete(this);
        return Reflect.apply(disconnect,this,args);
      } as typeof disconnect;
    });
    const count=()=>page.evaluate(()=>(window as any).processors.size);
    await page.goto('/?chord-lab');
    await page.click('#enter-fullscreen');
    expect(await count()).toBe(0);
    await page.click('#lab-local');
    await expect.poll(count).toBe(1);
    await page.selectOption('#chord-lab select','vintage-poly');
    await expect(page.locator('#chord-lab output')).toHaveText('Ready');
    await expect.poll(count).toBe(1);
    await page.click('#lab-local');
    await expect.poll(count).toBe(0);
    await page.click('#instrument-score-view');
    await expect.poll(count).toBe(6);
    await expect(page.locator('#audio')).toHaveText('Mute');
    await page.click('#instrument-pads-view');
    await page.click('#lab-local');
    await expect.poll(count).toBe(7);
    await page.click('#instrument-score-view');
    await expect.poll(count).toBe(6);
    await meter.reset();
    await page.locator('.key').first().click();
    await expect.poll(()=>meter.read('peak')).toBeGreaterThan(.005);
  });
}

test('START activates sound and Mute leaves Chord repeats and Clock running', async ({page,browserName}) => {
  test.skip(browserName !== 'chromium');
  const meter = await soundMeter(page,false);
  await connectMidi(page,'/?chord-lab');
  const audio = page.locator('#audio');
  await expect(audio).toHaveText('Mute');
  await expect(page.locator('#lab-local')).not.toBeChecked();
  await page.locator('#web-sync input').first().check();
  await page.click('#tab-midi');
  await page.click('#lab-local');
  await expect(page.locator('#chord-lab output')).toHaveText('Ready');
  await page.click('#padboard-retrigger-toggle');
  await page.click('#transport-toggle');
  await page.locator('[data-pad="56"]').hover();
  await page.mouse.down();
  await expect.poll(()=>meter.read('peak')).toBeGreaterThan(.005);
  const toggle = () => audio.evaluate((el:HTMLButtonElement)=>el.click());
  await toggle();
  await expect(audio).toHaveText('Unmute');
  await expect(page.locator('#lab-local')).toBeChecked();
  await page.waitForTimeout(150);
  await meter.reset();
  await page.evaluate(()=>{(window as any).packets.length=0;});
  await page.waitForTimeout(500);
  expect(await meter.read('peak')).toBeLessThan(.001);
  const packets:number[][]=await page.evaluate(()=>(window as any).packets);
  expect(packets.filter(p=>p[0]===144).length).toBeGreaterThan(3);
  expect(packets.filter(p=>p[0]===248).length).toBeGreaterThan(5);
  await toggle();
  await expect.poll(()=>meter.read('recent')).toBeGreaterThan(.005);
  await page.mouse.up();
});

test('START plays Chords immediately and unavailable audio has a distinct state', async ({page})=>{
  const meter=await soundMeter(page,false);
  await open(page);
  const button=page.locator('#audio');
  if (!await page.evaluate(()=>typeof AudioContext==='function')) {
    await expect(button).toHaveAttribute('data-sound','error');
    await expect(button).toBeDisabled();
    return;
  }
  await expect(button).toHaveText('Mute');
  await page.locator('.key').first().click();
  await expect.poll(()=>meter.read('peak')).toBeGreaterThan(.005);
  await button.click();
  await expect(button).toHaveText('Unmute');
  await page.click('#instrument-pads-view');
  await expect(button).toHaveText('Unmute');
});
