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

async function open(page: Page) {
  await page.goto('/');
  await page.locator('#enter-fullscreen').click();
  await expect(page.locator('.graphic[data-renderer]')).toBeAttached();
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
  await expect(type).toHaveAttribute('aria-valuetext', 'LP');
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
  await expect(type).toHaveAttribute('aria-valuetext', 'Bypass');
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
    await page.evaluate(() => document.exitFullscreen());
    await expect(page.locator('.instrument')).toBeVisible();
    await expect(page.locator('#instrument-fullscreen')).toBeInViewport();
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
  await page.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false }));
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
  const picker = page.locator('.module-choice');
  const sizes = await zoneSizes(page);
  await picker.press('Enter');
  const menu = page.locator('#lower-module-options');
  await expect(menu.locator('[aria-pressed="true"]')).toHaveText('Арфа');
  await menu.getByRole('button', { name: 'Арфа' }).press('ArrowDown');
  await menu.getByRole('button', { name: 'Арпеджиатор' }).press('Enter');
  await expect(picker).toHaveText('Арпеджиатор');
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
      await expect(page.locator('#mobile-install')).toBeVisible();
      await expect(page.locator('#enter-fullscreen')).toBeHidden();
      await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
      await page.reload();
      await expect(page.locator('#mobile-rotate')).toBeVisible();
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
      await page.locator('#tab-fx-ambience').tap();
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
  const knob = await point('.filter-knobs .knob-control', 3);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [knob] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...knob, y: knob.y - 32 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('slider', { name: 'Тип фильтра' })).toHaveAttribute('aria-valuetext', 'LP4');
});

test('Web MIDI routes change from shared to independent', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.addInitScript(() => {
    const packets: number[][] = [];
    Object.assign(window, { packets });
    const editorChannel = (page: Page, channel: 'A' | 'B') =>
  page.locator('#editor-channel').getByRole('button', { name: 'Канал ' + channel });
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
  await open(page);
  await page.locator('#tab-routing').click();
  await page.locator('#midi-enable').click();
  await expect(page.locator('#lower-port')).toHaveValue('midi-test');
  await page.locator('#midi-routing [data-value="shared"]').click();
  await expect(page.locator('#midi-lower-route')).toBeHidden();
  await page.locator('.string').first().press('Space');
  await page.locator('#midi-routing [data-value="split"]').click();
  await expect(page.locator('#midi-lower-route')).toBeVisible();
  await page.locator('.string').first().press('Space');
  const bytes = await page.evaluate(() => (window as Window & { packets: number[][] }).packets);
  expect(bytes.map(packet => packet[0])).toEqual([0x90, 0x80, 0x91, 0x81]);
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
    for (const model of ['dub-resonator', 'nocturne']) {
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
    await page.locator('#audio').click();
    await expect(page.locator('#audio')).toHaveText('Звук включён');
  }
});

async function soundMeter(page: Page, fallback: boolean) {
  await page.addInitScript(useFallback => {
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
  test('Nocturne uses both profiles on one channel through ' + (fallback ? 'ScriptProcessor' : 'AudioWorklet'),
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
      const chords = a.getByRole('button', { name: 'Аккорды', exact: true });
      const pluck = a.getByRole('button', { name: 'Щипок', exact: true });
      await model.selectOption('nocturne');
      await expect(a.getByRole('slider', { name: 'Spread' })).toHaveValue('48');
      await expect(chords).toHaveAttribute('aria-pressed', 'true');
      await expect(release).toHaveValue('1500');
      await release.fill('1360');
      await pluck.click();
      await expect(release).toHaveValue('100');
      await release.fill('170');
      await release.locator('..').dblclick();
      await expect(release).toHaveValue('100');
      await model.selectOption('classic');
      await expect(release).toHaveValue('110');
      await model.selectOption('nocturne');
      await expect(release).toHaveValue('100');
      await editorChannel(page, 'B').click();
      await expect(b.getByRole('button', { name: 'Щипок', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await b.getByRole('combobox', { name: 'Инструмент B' }).selectOption('nocturne');
      await expect(b.getByRole('slider', { name: 'R', exact: true })).toHaveValue('100');
      await editorChannel(page, 'A').click();
      await chords.click();
      await expect(release).toHaveValue('1360');

      await page.locator('#audio').click();
      await expect(page.locator('#audio')).toHaveText('Звук включён');
      const major = (await page.getByRole('button', { name: 'C', exact: true }).boundingBox())!;
      await page.mouse.move(major.x + major.width / 2, major.y + major.height / 2);
      await page.mouse.down();
      await page.getByRole('button', { name: 'C7', exact: true }).press('Space');
      await expect(page.locator('.graphic-chord')).toHaveText('Cmaj7');
      await expect.poll(() => meter.read('recent')).toBeGreaterThan(.015);
      await page.mouse.up();
      await pluck.click();
      await expect.poll(() => meter.read('recent')).toBeGreaterThan(.005);
      await expect.poll(() => meter.read('recent')).toBeLessThan(.0001);

      await chords.click();
      await meter.reset();
      await page.locator('#lower-window .string').first().click();
      await expect.poll(() => meter.read('peak')).toBeGreaterThan(.003);
      await expect.poll(() => meter.read('recent'), { timeout: 650 }).toBeLessThan(.0001);

      await page.locator('#lower-window .module-choice').click();
      await page.locator('#lower-module-options [data-kind="arp"]').click();
      await meter.reset();
      await page.locator('#lower-window .arp-toggle').click();
      await page.locator('#transport-toggle').click();
      await expect.poll(() => meter.read('peak')).toBeGreaterThan(.003);
      await page.locator('#transport-toggle').click();
      await expect.poll(() => meter.read('recent'), { timeout: 1200 }).toBeLessThan(.0001);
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
    await page.locator('#audio').click();
    await expect(page.locator('#audio')).toHaveText('Звук включён');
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
    await page.locator('#lower-window .module-choice').click();
    await page.locator('#lower-module-options [data-kind="arp"]').click();
    await expect.poll(() => meter('recent')).toBeLessThan(.0001);
    await resetMeter();
    await page.locator('#lower-window .arp-toggle').click();
    await page.locator('#transport-toggle').click();
    await expect.poll(() => meter('peak')).toBeGreaterThan(.003);
    await page.locator('#transport-toggle').click();
    await euclidean(page);
    await page.locator('#tab-effects').click();
    await editorChannel(page, 'B').click();
    await page.locator('#tab-fx-ambience').click();
    await page.locator('#delay-division').selectOption('0.75');
    await page.locator('#delay-knobs').getByRole('slider', { name: 'Mix' }).fill('28');
    await expect.poll(() => meter('recent')).toBeLessThan(.0001);
    await resetMeter();
    await page.locator('#lower-window .arp-toggle').click();
    await page.locator('#transport-toggle').click();
    await expect.poll(() => meter('peak')).toBeGreaterThan(.003);
  });
}

test('Room, Reclock and Stereo Phaser retain separate settings per channel and insert', async ({ page, browserName }) => {
  await open(page);
  await page.locator('#tab-effects').click();
  await page.locator('#tab-fx-ambience').click();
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
  await expect(clock).toHaveValue('55');
  await editorChannel(page, 'A').click();
  await expect(clock).toHaveValue('0');
  await room.click();
  await expect(reverb.getByRole('slider', { name: 'Уровень' })).toHaveValue('64');
  await reclock.click();
  await screenshot(page, browserName + '-reclock');

  for (const [tab, depth] of [['FX1', '28'], ['FX2', '36'], ['FX3', '72']]) {
    await page.locator('#tab-fx-' + tab).click();
    await page.locator('#fx-' + tab + '-type').selectOption('phaser');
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
    await page.locator('#tab-fx-ambience').click();
    await page.locator('#audio').click();
    await expect(page.locator('#audio')).toHaveText('Звук включён');
    const before = await observed();
    await page.getByRole('button', { name: 'Reclock', exact: true }).click();
    await expect.poll(observed).toEqual(fallback
      ? { ...before, scripts: before.scripts + 1 }
      : { ...before, reclockWorklets: before.reclockWorklets + 1 });
    await expect(page.locator('#reverb-status')).toBeHidden();
  });
}

test('offline Reclock preserves the dry signal at zero mix and Phaser modulates in stereo', async ({ page }) => {
  await page.goto('/');
  test.skip(!await page.evaluate(() => typeof OfflineAudioContext === 'function'));
  const bundle = await build({
    stdin: {
      contents: "export { createStereoPhaser } from './phaser.ts'; export { createReverb, createReverbSettings } from './reverb.ts';",
      resolveDir: resolve('src'),
    },
    bundle: true, format: 'iife', globalName: 'PadEffects', write: false,
    plugins: [{
      name: 'read-offline-audio-sources',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, ({ path }) => path === './reclock-node.ts'
          ? { path, external: true }
          : { path, namespace: 'audio-source' });
        builder.onLoad({ filter: /.*/, namespace: 'audio-source' }, async ({ path }) => ({
          contents: await readFile(resolve('src', path), 'utf8'),
          loader: 'ts',
        }));
      },
    }],
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const { createStereoPhaser, createReverb, createReverbSettings } = (window as any).PadEffects;
    const dryContext = new OfflineAudioContext(1, 4096, 48_000);
    const pulse = dryContext.createConstantSource();
    pulse.offset.value = 0.25;
    const reverb = await createReverb(dryContext, pulse, async () =>
      Object.assign(dryContext.createGain(), { start() {}, setParamValue() {} }), () => {});
    const settings = createReverbSettings();
    settings.mode = 'reclock';
    settings.reclock.mix = 0;
    reverb.update(settings);
    reverb.output.connect(dryContext.destination);
    pulse.start();
    const dry = (await dryContext.startRendering()).getChannelData(0);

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
    return {
      dryExact: dry.every(value => value === 0.25),
      stereo: rmsDelta(left, right, 24_000, 24_000),
      movement: rmsDelta(left, left, 24_000, 72_000),
    };
  });
  expect(result.dryExact).toBe(true);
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
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="arp"]').click();
  await page.locator('#lower-window .arp-toggle').click();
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
    const editorChannel = (page: Page, channel: 'A' | 'B') =>
  page.locator('#editor-channel').getByRole('button', { name: 'Канал ' + channel });
const output = spectrum.createChannelMerger(2);
    output.connect(spectrum.destination);
    const probes = [100, 1000, 4000];
    const modes = ['bandpass', 'lowpass4'];
    const curves = modes.map((type, channel) => {
      const source = spectrum.createGain();
      const stage = createFilter(spectrum, source);
      const settings = { ...FILTER_DEFAULTS, type };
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
      const settings = { ...FILTER_DEFAULTS, type: 'lowpass4', wave: 'square', depth: 1200 };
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
