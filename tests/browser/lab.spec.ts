import { devices, expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

const scenes = ['atlas', 'score', 'raster'] as const;
const sizes = [[1440, 900], [1024, 768], [768, 1024], [390, 844]] as const;
const stage = (page: Page) => page.locator('.visual');
const folder = 'test-results/lab-visuals';

async function loadSurface(page: Page, scene: string) {
  await page.goto('/' + scene + '.html');
  await expect(page.locator('.graphic')).toHaveAttribute('data-renderer', /^(webgl|canvas2d)$/);
  await expect(stage(page)).toHaveAttribute('data-transport', 'stopped');
}

async function shot(page: Page, name: string) {
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: folder + '/' + name + '.png', animations: 'disabled', fullPage: true });
}

async function noOverflow(page: Page) {
  const size = await page.evaluate(() => ({
    layout: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    keys: [...document.querySelectorAll('.key')].map(key => {
      const rect = key.getBoundingClientRect();
      return { left: rect.left, right: rect.right, height: rect.height, width: rect.width };
    }),
  }));
  expect(size.layout).toBeLessThanOrEqual(size.viewport + 1);
  expect(size.keys).toHaveLength(21);
  for (const key of size.keys) {
    expect(key.left).toBeGreaterThanOrEqual(0);
    expect(key.right).toBeLessThanOrEqual(size.viewport + 1);
    expect(key.height).toBeGreaterThanOrEqual(44);
  }
}

for (const scene of scenes) {
  test(scene + ' draws and plays at all review widths', async ({ page, browserName }) => {
    const errors: string[] = [];
    page.on('pageerror', failure => errors.push(failure.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await loadSurface(page, scene);
      await page.evaluate(() => document.fonts.ready);
      await noOverflow(page);
      const graphic = page.locator('.graphic');
      const idle = await graphic.screenshot();
      await shot(page, [browserName, scene, width, 'idle'].join('-'));

      await page.locator('#transport-toggle').click();
      await page.locator('.key').filter({ hasText: /^C$/ }).press('Space');
      await page.waitForTimeout(140);
      await page.locator('.key').filter({ hasText: /^F7$/ }).press('Space');
      await page.waitForTimeout(140);
      const chord = page.locator('.key').filter({ hasText: /^Dm$/ });
      await chord.focus();
      await page.keyboard.down('Space');
      await expect(page.locator('.graphic-chord')).toHaveText('Dm');
      await expect(stage(page)).toHaveAttribute('data-voices', '4');
      await expect(stage(page)).toHaveAttribute('data-transport', 'playing');
      const active = await graphic.screenshot();
      expect(active.equals(idle)).toBe(false);
      await shot(page, [browserName, scene, width, 'play'].join('-'));
      await page.keyboard.up('Space');
      await expect(stage(page)).toHaveAttribute('data-voices', '0');
      await page.locator('#transport-toggle').click();
      await expect(stage(page)).toHaveAttribute('data-transport', 'stopped');
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await loadSurface(page, scene);
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
}

test('loads manifest and compiles Faust WASM at a nested mount point', async ({ page }) => {
  const prefix = '/preview/webchordus/';
  await page.route('**' + prefix + '**', async route => {
    const url = new URL(route.request().url());
    url.pathname = '/' + url.pathname.slice(prefix.length);
    await route.fulfill({ response: await route.fetch({ url: url.href }) });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(prefix);
  await expect(page.getByRole('link', { name: 'Атлас Интервалы аккорда' })).toBeVisible();
  const manifestUrl = await page.locator('link[rel="manifest"]').evaluate((link: HTMLLinkElement) => link.href);
  expect(new URL(manifestUrl).pathname).toBe(prefix + 'lab.webmanifest');
  const response = await page.evaluate(async url => (await fetch(url)).json(), manifestUrl);
  expect(response.display).toBe('standalone');
  expect(new URL(response.start_url, manifestUrl).pathname).toBe(prefix + 'index.html');
  expect(new URL(response.scope, manifestUrl).pathname).toBe(prefix);
  await page.getByRole('link', { name: 'Атлас Интервалы аккорда' }).click();
  expect(await page.evaluate(async () => {
    const response = await fetch('./faust/dsp-module.wasm');
    await WebAssembly.compile(await response.arrayBuffer());
    return new URL(response.url).pathname;
  })).toBe(prefix + 'faust/dsp-module.wasm');
  expect(errors).toEqual([]);
});

test('starts the existing Faust audio engine from a user gesture', async ({ page }) => {
  await loadSurface(page, 'atlas');
  test.skip(!await page.evaluate(() => typeof AudioContext === 'function'), 'This WebKit build has no Web Audio API');
  await page.locator('#audio').click();
  await expect(page.locator('#audio')).toHaveText('Звук включён');
});

test('updates BPM, velocity and actual arpeggiator steps', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await loadSurface(page, 'atlas');
  const chord = page.locator('.key').filter({ hasText: /^Dm$/ });
  const graphic = page.locator('.graphic');
  const velocity = page.locator('#upper-window').getByRole('slider', { name: 'Velocity' });
  const attack = async (value: string) => {
    await velocity.fill(value);
    await chord.focus();
    await page.keyboard.down('Space');
    await expect(stage(page)).toHaveAttribute('data-voices', '4');
    const pixels = await graphic.screenshot();
    await page.keyboard.up('Space');
    await expect(stage(page)).toHaveAttribute('data-voices', '0');
    return pixels;
  };
  const quiet = await attack('20');
  const loud = await attack('120');
  expect(loud.equals(quiet)).toBe(false);

  await page.locator('#transport-tempo').press('Enter');
  await page.locator('#transport-bpm').fill('96');
  await page.locator('#transport-bpm').press('Enter');
  await expect(page.locator('.graphic-tempo')).toHaveText('96');

  await page.getByRole('button', { name: 'Арпеджиатор', exact: true }).click();
  await page.getByRole('button', { name: 'Удерживать ноты арпеджиатора' }).click();
  await page.locator('#lower-window .string').first().click();
  await expect(page.locator('.graphic-step')).toHaveText('—');
  await page.locator('#transport-toggle').click();
  await expect(page.locator('.graphic-step')).toHaveText(/^[1-9][0-9]*$/);
  await expect(stage(page)).toHaveAttribute('data-transport', 'playing');
  await page.locator('#transport-toggle').click();
  await expect(page.locator('.graphic-step')).toHaveText('—');
  await expect(stage(page)).toHaveAttribute('data-voices', '0');
  await expect(stage(page)).toHaveAttribute('data-transport', 'stopped');
  await expect(page.locator('.graphic-step')).toHaveText('—');
});

test('pulse module contributes note events and fits the lower playing area', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await loadSurface(page, 'raster');
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="pulse"]').click();
  await expect(page.locator('.pulse-rings')).toBeVisible();
  await page.locator('.arp-toggle').click();
  const module = await page.locator('#lower-window').boundingBox();
  const controls = await page.locator('.pulse-controls').boundingBox();
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(module!.y + module!.height);
  await page.locator('#transport-toggle').click();
  await expect(stage(page)).not.toHaveAttribute('data-voices', '0');
  await page.locator('#transport-toggle').click();
  await expect(stage(page)).toHaveAttribute('data-voices', '0');
});

test('uses canvas fallback when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (type: string, ...args: unknown[]) {
        return type.startsWith('webgl') ? null : Reflect.apply(getContext, this, [type, ...args]);
      },
    });
  });
  await loadSurface(page, 'atlas');
  await expect(page.locator('.graphic')).toHaveAttribute('data-renderer', 'canvas2d');
  await page.locator('.key').filter({ hasText: /^Dm$/ }).press('Space');
  await expect(page.locator('.graphic-chord')).toHaveText('Dm');
});

test('iPad layouts retain touch controls in both orientations', async ({ browser, browserName }) => {
  test.skip(browserName !== 'webkit');
  const { defaultBrowserType, ...options } = devices['iPad (gen 7)'];
  const context = await browser.newContext(options);
  try {
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const page = await context.newPage();
    for (const [width, height] of [[810, 1080], [1080, 810]]) {
      await page.setViewportSize({ width, height });
      for (const scene of scenes) {
        await loadSurface(page, scene);
        await noOverflow(page);
        await page.locator('.key').filter({ hasText: /^Dm$/ }).tap();
        await expect(page.locator('.graphic-chord')).toHaveText('Dm');
        await page.locator('.string').nth(3).tap();
        await expect(stage(page)).toHaveAttribute('data-voices', '0');
        await shot(page, 'ipad-' + scene + '-' + (width > height ? 'landscape' : 'portrait'));
      }
    }
  } finally { await context.close(); }
});

test('restores a lost WebGL context without losing the performance state', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await loadSurface(page, 'atlas');
  await expect(page.locator('.graphic')).toHaveAttribute('data-renderer', 'webgl');
  await page.locator('.key').filter({ hasText: /^Dm$/ }).press('Space');
  await page.locator('.graphic canvas').first().evaluate(canvas => {
    const extension = (canvas as HTMLCanvasElement).getContext('webgl')!.getExtension('WEBGL_lose_context')!;
    canvas.addEventListener('webglcontextlost', () => setTimeout(() => extension.restoreContext(), 500), { once: true });
    extension.loseContext();
  });
  await expect(page.locator('.graphic')).toHaveAttribute('data-renderer', 'canvas2d');
  await expect(page.locator('.graphic')).toHaveAttribute('data-renderer', 'webgl');
  await expect(page.locator('.graphic-chord')).toHaveText('Dm');
});

test('keeps chord and glissando pointers independent and releases on touch cancel', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.setViewportSize({ width: 1120, height: 850 });
  await loadSurface(page, 'atlas');
  const client = await context.newCDPSession(page);
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const point = async (selector: string, id: number) => {
    const rect = await page.locator(selector).first().boundingBox();
    if (!rect) throw new Error('Missing touch surface');
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id };
  };
  const chord = await point('.key', 1);
  const from = await point('.string', 2);
  const to = await point('.string:nth-child(5)', 2);

  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [chord] });
  await expect(stage(page)).toHaveAttribute('data-voices', '4');
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [chord, from] });
  await expect(stage(page)).toHaveAttribute('data-voices', '5');
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [chord, to] });
  await expect(page.locator('.string:nth-child(5)')).toHaveClass(/active/);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(stage(page)).toHaveAttribute('data-voices', '0');
  await expect(page.locator('.key.active, .string.active')).toHaveCount(0);
});

test('Web MIDI sends matching note on/off for independent routes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.addInitScript(() => {
    const packets: number[][] = [];
    Object.assign(window, { midiPackets: packets });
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
  await loadSurface(page, 'score');
  await page.locator('#tab-routing').click();
  await page.locator('#midi-enable').click();
  await expect(page.locator('#upper-port')).toHaveValue('midi-test');
  await expect(page.locator('#lower-port')).toHaveValue('midi-test');
  await page.locator('#tab-chords').click();
  await page.locator('.key').filter({ hasText: /^Dm$/ }).press('Space');
  await page.locator('.string').first().press('Space');

  const packets = await page.evaluate(() => (window as Window & { midiPackets: number[][] }).midiPackets);
  for (const [channel, count] of [[0, 4], [1, 1]]) {
    const on = packets.filter(([status, , velocity]) => status === 0x90 + channel && velocity > 0);
    const off = packets.filter(([status, , velocity]) => status === 0x80 + channel || (status === 0x90 + channel && !velocity));
    expect(on).toHaveLength(count);
    expect(off.map(packet => packet[1]).sort()).toEqual(on.map(packet => packet[1]).sort());
  }
});
