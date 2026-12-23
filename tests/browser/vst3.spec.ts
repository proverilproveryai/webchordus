import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const assets = resolve(process.env.WEBCHORDUS_VST3_TEST_ASSETS ??
  'dist-vst3/VST3/Release/webchordus.vst3/Contents/Resources/web');
const origin = 'http://webchordus.test';
const types: Record<string, string> = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png',
};

type MockSession = import('../../src/vst3-routing.ts').HardwareSession & {
  authorized: boolean; owner: boolean; editor: boolean; lan: boolean;
  pending: boolean; paired: boolean; takeAccepted?: boolean;
  url?: string; homeUrl?: string; lanStatus?: string;
  mode?: number; faust?: boolean;
  retrigger?: Record<string, unknown>; retriggerEdit?: number;
};

async function mockServer(page: Page, initial: Partial<MockSession> = {}, autoHello = true, autoLan = true) {
  const commands: Array<Record<string, unknown>> = [];
  let socket: WebSocketRoute | undefined;
  const session = {
    authorized: true, owner: true, editor: true, channels: [2, 3, 1],
    lan: false, url: '', pending: false, paired: false, ...initial,
  };
  const emit = (message: object) => socket?.send(JSON.stringify(message));
  const state = (changes: Partial<MockSession> = {}) => {
    Object.assign(session, changes);
    emit({ type: 'hello', ...session });
  };
  await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const file = path === '/' ? 'index.html' : path.slice(1);
    try {
      await route.fulfill({ contentType: types[file.slice(file.lastIndexOf('.'))], body: await readFile(resolve(assets, file)) });
    } catch { await route.abort(); }
  });
  await page.routeWebSocket('ws://webchordus.test/ws', route => {
    socket = route;
    route.onMessage(data => {
      const command = JSON.parse(String(data));
      commands.push(command);
      if (command.type === 'auth' && autoHello) state();
      if (command.type === 'ping') route.send(JSON.stringify({ type: 'pong', sentAt: command.at, at: command.at }));
      if (command.type === 'lan' && autoLan) {
        Object.assign(session, {
          url: 'http://192.168.1.5:8765/', homeUrl: 'http://webchordus.local:8765/', lanStatus: 'ready',
        });
        state({ lan: command.enabled, owner: false });
      }
      if (command.type === 'retrigger') {
        state(); // A periodic status with the previous profile can already be in transit.
        const { type: _type, edit, ...retrigger } = command;
        state({ retrigger, retriggerEdit: edit });
      }
      if (command.type === 'route' && session.routes) {
        session.routes[command.part] = {
          uid: command.uid, daw: Boolean(command.flags & 1), hardware: Boolean(command.flags & 2),
        };
        state();
      }
      if (command.type === 'channel') {
        session.channels[command.part] = command.channel;
        state();
      }
    });
  });
  return { commands, state, emit, close: () => socket?.close() };
}

async function checkVst3Layout(page: Page, lowerShare: number) {
  const chords = page.getByRole('heading', { name: 'Аккорды', exact: true });
  const visual = page.getByRole('heading', { name: 'Визуализация', exact: true });
  await expect(chords).toBeVisible();
  await expect(visual).toBeVisible();
  await expect(page.locator('#panel-visual')).toBeVisible();
  await expect(page.locator('.sections')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Выйти из игры' })).toHaveCount(0);
  const controls = [
    page.getByRole('button', { name: 'Настройки', exact: true }),
    page.locator('#scale-mode'),
    page.locator('#scale-tonic'),
    page.getByRole('button', { name: 'Пэды', exact: true }),
    page.getByRole('button', { name: 'Нотный стан', exact: true }),
  ];
  await expect(controls[3]).toHaveAttribute('aria-pressed', 'false');
  await expect(controls[4]).toHaveAttribute('aria-pressed', 'true');
  const boxes = await Promise.all(controls.map(control => control.boundingBox()));
  const { width } = page.viewportSize()!;
  for (const [index, box] of boxes.entries()) {
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(box!.y).toBe(boxes[0]!.y);
    if (index > 0) expect(box!.x).toBeGreaterThan(boxes[index - 1]!.x);
  }
  const headings = await page.locator('.instrument').evaluate(instrument =>
    [...instrument.querySelectorAll('#chords-heading, #visual-heading')].map(heading => {
      const { y, height } = heading.getBoundingClientRect();
      return { y, height };
    }));
  expect(headings[1]).toEqual(headings[0]);
  const lower = (await page.locator('#lower-window').boundingBox())!;
  const canvas = (await page.locator('.instrument').boundingBox())!;
  expect(lower.height / canvas.height).toBeCloseTo(lowerShare, 2);
  await expect(page.locator('#upper-window .key').first()).toBeInViewport();
}

test('editor opens directly and sends both parts to its VST3 instance', async ({ page }) => {
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await checkVst3Layout(page, 0.33);
  const settings = page.getByRole('button', { name: 'Настройки', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Настройки' });
  await expect(dialog).toBeHidden();
  await settings.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Закрыть' })).toBeFocused();
  await expect(page.locator('#upper-channel')).toHaveValue('2');
  await expect(page.locator('#lower-channel')).toHaveValue('3');
  await expect(page.locator('#padboard-channel')).toHaveValue('1');
  await page.locator('#lower-channel').selectOption('16');
  await expect.poll(() => server.commands).toContainEqual({ type: 'channel', part: 1, channel: 16 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();
  await page.locator('.key').filter({ hasText: /^Dm$/ }).press('Space');
  await page.locator('#lower-window .string').first().click();
  await expect.poll(() => new Set(server.commands.filter(command => command.type === 'on').map(command => command.part)))
    .toEqual(new Set([0, 1]));
  await expect.poll(() => server.commands.filter(command => command.type === 'off').length).toBeGreaterThan(0);
  await expect(dialog.getByRole('button', { name: /Wi-Fi/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Включить доступ по Wi-Fi' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('http://webchordus.local:8765/', { exact: true })).toBeVisible();
  await expect(page.getByText('По IP: http://192.168.1.5:8765/', { exact: true })).toBeVisible();
  await expect(page.locator('#upper-window')).toBeHidden();
  await expect(page.locator('#lower-window')).toBeHidden();
  await expect(page.locator('#lower-channel')).toBeDisabled();
  await page.getByRole('button', { name: 'Играть с этого устройства' }).click();
  await expect.poll(() => server.commands).toContainEqual({ type: 'take' });
  server.state({ owner: true });
  await expect(page.locator('#upper-window')).toBeHidden();
  server.state({ owner: true, takeAccepted: true });
  await expect(page.locator('#upper-window')).toBeVisible();
  await expect(page.locator('#panel-visual')).toBeVisible();
  await page.getByRole('button', { name: 'Открыть подключение по Wi-Fi' }).click();
  await expect(page.getByText('http://webchordus.local:8765/', { exact: true })).toBeVisible();
  expect(server.commands.filter(command => command.type === 'lan')).toHaveLength(1);
  await page.getByRole('button', { name: 'Выключить доступ по Wi-Fi' }).click();
  await expect.poll(() => server.commands).toContainEqual({ type: 'lan', enabled: false });
});

test('VST3 preview at the minimum editor size', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await checkVst3Layout(page, .36);
  await page.screenshot({ path: testInfo.outputPath('editor-score.png') });
  await page.getByRole('button', { name: 'Пэды', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('editor-padboard.png') });
});

test('the 640×420 VST3 editor keeps the lower module accessible', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await checkVst3Layout(page, 0.36);
  await expect(page.locator('#lower-window .string').last()).toBeInViewport();
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="pulse"]').click();
  const auto = page.getByRole('checkbox', { name: 'Авто' });
  await auto.scrollIntoViewIfNeeded();
  await expect(auto).toBeInViewport();
  await auto.check();
  await expect(page.getByLabel('Интервал автогенерации в тактах')).toBeVisible();
});

test('Wi-Fi shows progress immediately and accepts a direct address after retry', async ({ page }) => {
  const server = await mockServer(page, {}, true, false);
  await page.goto(origin + '/#editor=local-test');
  const enable = page.getByRole('button', { name: 'Включить доступ по Wi-Fi' });
  await enable.click();
  const progress = page.getByText('Включаем доступ по Wi-Fi…');
  const screen = page.locator('#vst3-session');
  await expect(progress).toBeVisible();
  await expect(enable).toBeHidden();
  await expect(screen.locator('.vst3-lan-spinner')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('#upper-window')).toBeHidden();
  await expect.poll(() => server.commands).toContainEqual({ type: 'lan', enabled: true });

  server.state({ lan: true, owner: false, lanStatus: 'starting' });
  await expect(progress).toBeVisible();
  server.state({ lanStatus: 'offline' });
  await expect(progress).toBeHidden();
  await expect(screen.getByRole('status')).toHaveText('Подключите Mac к локальной сети.');
  await screen.getByRole('button', { name: 'Повторить подключение по Wi-Fi' }).click();
  await expect(progress).toBeVisible();
  await expect.poll(() => server.commands.filter(command => command.type === 'lan')).toHaveLength(2);
  server.state({ url: 'http://192.168.1.5:8766/', lanStatus: 'portBusy' });
  await expect(progress).toBeHidden();
  await expect(screen.getByText('http://192.168.1.5:8766/', { exact: true })).toBeVisible();
  await expect(screen.getByText('Откройте показанный адрес на внешнем устройстве')).toBeVisible();
});

test('Wi-Fi startup times out and makes retry available', async ({ page }) => {
  await page.clock.install();
  await mockServer(page, {}, true, false);
  await page.goto(origin + '/#editor=local-test');
  await page.getByRole('button', { name: 'Включить доступ по Wi-Fi' }).click();
  await expect(page.getByText('Включаем доступ по Wi-Fi…')).toBeVisible();
  await page.clock.runFor(5000);
  await expect(page.getByText('Сервер не сообщил адрес. Повторите попытку.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Повторить подключение по Wi-Fi' })).toBeEnabled();
});

test('Wi-Fi spinner is visible before a fast address is displayed', async ({ page }) => {
  await page.clock.install();
  await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  const wifi = page.getByRole('button', { name: 'Включить доступ по Wi-Fi' });
  await expect(wifi).toBeVisible();
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 100);
  await wifi.evaluate((button: HTMLButtonElement) => button.click());
  const spinner = page.locator('.vst3-lan-spinner');
  const address = page.getByText('http://webchordus.local:8765/', { exact: true });
  await expect(spinner).toBeVisible();
  await expect(address).toBeHidden();
  await page.clock.runFor(100);
  await expect(spinner).toBeVisible();
  await page.clock.runFor(150);
  await expect(address).toBeVisible();
  await expect(spinner).toBeHidden();
});

test('Padboard sends Drum notes and Chord voicings on a shared configurable route', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 420 });
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  const padsView = page.getByRole('button', { name: 'Пэды', exact: true });
  const scoreView = page.getByRole('button', { name: 'Нотный стан', exact: true });
  await padsView.click();
  await expect(padsView).toHaveAttribute('aria-pressed', 'true');
  await expect(scoreView).toHaveAttribute('aria-pressed', 'false');
  await expect(padsView).toHaveCSS('background-color', 'rgb(0, 47, 167)');
  await expect(page.locator('#upper-window')).toBeHidden();
  const grid = page.getByRole('group', { name: 'Пэды Padboard' });
  const pads = grid.getByRole('button');
  await expect(pads).toHaveCount(64);
  const matrices = grid.locator('.padboard-matrix');
  await expect(matrices).toHaveCount(4);
  for (const matrix of await matrices.all()) await expect(matrix.getByRole('button')).toHaveCount(16);
  const firstDrum = grid.getByRole('button', { name: 'C1', exact: true });
  const lastDrum = grid.getByRole('button', { name: 'D♯6', exact: true });
  await expect(firstDrum).toHaveText('');
  await expect(lastDrum).toHaveText('');
  await expect(pads.first()).toBeInViewport();
  await expect(pads.last()).toBeInViewport();
  const attacks = () => server.commands.filter(command => command.type === 'padOn');
  const releases = () => server.commands.filter(command => command.type === 'off');
  const tapPad = async (button: ReturnType<Page['getByRole']>, pitches: number[]) => {
    const count = attacks().length;
    await button.click();
    await expect.poll(() => attacks().length).toBe(count + 1);
    const attack = attacks()[count];
    expect(attack.pitches).toEqual(pitches);
    await expect.poll(releases).toContainEqual({ type: 'off', id: attack.id });
  };
  await tapPad(firstDrum, [36]);
  await tapPad(lastDrum, [99]);
  await firstDrum.focus();
  await page.keyboard.press('ArrowRight');
  const adjacentDrum = grid.getByRole('button', { name: 'C♯1', exact: true });
  await expect(adjacentDrum).toBeFocused();
  await page.keyboard.down('Space');
  await expect(adjacentDrum).toHaveAttribute('data-pressed', '');
  await page.keyboard.up('Space');
  await expect(adjacentDrum).not.toHaveAttribute('data-pressed');
  await expect.poll(() => attacks().at(-1)?.pitches).toEqual([37]);
  await expect.poll(releases).toContainEqual({ type: 'off', id: attacks().at(-1)?.id });

  const chord = page.getByRole('button', { name: 'Chord', exact: true });
  await chord.click();
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  await expect(grid.getByRole('button', { name: 'I · C', exact: true })).toHaveAttribute('data-tonic', '');
  await expect(pads.nth(61)).toHaveText('Cmaj7');
  await page.locator('#scale-tonic').click();
  await page.locator('#scale-tonic-options').getByRole('button', { name: 'D', exact: true }).click();
  await expect(grid.getByRole('button', { name: 'I · D', exact: true })).toHaveAttribute('data-tonic', '');
  await expect(pads.nth(61)).toHaveText('Dmaj7');
  await page.locator('#scale-mode').click();
  await page.locator('#scale-mode-options').getByRole('button', { name: 'Эолийский (минор)' }).click();
  await expect(pads.nth(61)).toHaveText('Dm7');
  await expect(grid.getByRole('button', { name: 'I · D', exact: true })).toHaveAttribute('data-tonic', '');
  await expect(grid.getByRole('button', { name: 'C', exact: true }).first()).not.toHaveAttribute('data-tonic');
  await tapPad(pads.nth(60), [62, 65, 69]);
  await tapPad(pads.nth(61), [62, 65, 69, 72]);
  await tapPad(pads.nth(62), [65, 69, 74]);
  await tapPad(pads.nth(63), [69, 74, 77]);

  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  const padChannel = page.getByLabel('Канал Padboard');
  await expect(padChannel).toHaveValue('1');
  await padChannel.selectOption('16');
  await expect.poll(() => server.commands).toContainEqual({ type: 'channel', part: 2, channel: 16 });
  await expect(page.locator('#upper-channel')).toHaveValue('2');
  await expect(page.locator('#lower-channel')).toHaveValue('3');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await tapPad(pads.nth(60), [62, 65, 69]);

  server.state({ faust: true, mode: 2 });
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(page.getByLabel('Вывод в DAW')).toHaveValue('2');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  const count = attacks().length;
  await pads.nth(60).click();
  await scoreView.click();
  expect(attacks()).toHaveLength(count);
  await expect(scoreView).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#lower-window .string').first()).toBeVisible();
  await padsView.click();
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  server.state({ owner: false });
  await expect(grid).toBeHidden();
  await expect(page.locator('#vst3-session')).toBeVisible();
});

test('Padboard swipe crosses intervening pads and releases outside the grid', async ({ page }) => {
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await page.getByRole('button', { name: 'Пэды', exact: true }).click();
  const grid = page.getByRole('group', { name: 'Пэды Padboard' });
  const start = (await grid.getByRole('button', { name: 'C1', exact: true }).boundingBox())!;
  const end = (await grid.getByRole('button', { name: 'D♯1', exact: true }).boundingBox())!;
  const y = start.y + start.height / 2;
  await page.mouse.move(start.x + start.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, y);
  await expect(grid.getByRole('button', { name: 'D♯1', exact: true })).toHaveAttribute('data-pressed', '');
  const attacks = () => server.commands.filter(command => command.type === 'padOn');
  const releases = () => server.commands.filter(command => command.type === 'off');
  await expect.poll(() => attacks().map(command => command.pitches)).toEqual([[36], [37], [38], [39]]);
  await page.mouse.move(end.x + end.width + 3, y);
  await expect(grid.locator('[data-pressed]')).toHaveCount(0);
  await expect.poll(() => releases().length).toBe(4);
  await page.mouse.move(end.x + end.width / 2, y);
  await expect.poll(() => attacks().length).toBe(5);
  await page.mouse.up();
  await expect.poll(() => releases().map(command => command.id)).toEqual(attacks().map(command => command.id));
});

test('Drum live controls update the VST3 profile while a pad stays held', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 420 });
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await page.getByRole('button', { name: 'Пэды', exact: true }).click();
  const retrigger = page.getByRole('button', { name: 'Ретриг', exact: true });
  const rhythm = page.getByRole('slider', { name: 'Ритм ретрига' });
  await expect(retrigger).toHaveAttribute('aria-pressed', 'false');
  await expect(rhythm).toHaveValue('2');
  await retrigger.click();
  const pad = page.getByRole('button', { name: 'C1', exact: true });
  await pad.focus();
  await page.keyboard.down('Space');
  await expect(pad).toHaveAttribute('data-pressed', '');
  const box = (await rhythm.boundingBox())!;
  await expect(rhythm).toHaveAttribute('aria-orientation', 'vertical');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4);
  await page.mouse.down();
  await expect(rhythm).toHaveValue('0');
  await page.mouse.move(box.x + box.width / 2, box.y + 9 + (box.height - 18) / 9, { steps: 4 });
  await page.mouse.up();
  await expect(rhythm).toHaveValue('8');
  await expect(rhythm).toHaveAttribute('aria-valuetext', 'Разгон');
  await expect(pad).toHaveAttribute('data-pressed', '');
  expect(server.commands.filter(command => command.type === 'off')).toHaveLength(0);
  await page.keyboard.up('Space');
  await expect.poll(() => server.commands.filter(command => command.type === 'off').length).toBe(1);

  await page.getByRole('button', { name: 'Волна', exact: true }).click();
  await page.getByRole('slider', { name: 'Глубина' }).press('End');
  await page.getByRole('button', { name: 'Новая динамика' }).click();
  const profiles = () => server.commands.filter(command => command.type === 'retrigger');
  await expect.poll(() => profiles().at(-1)).toMatchObject({ enabled: true, rhythm: 8, velocity: 2, depth: 100 });
  expect(profiles().at(-1)?.seed).not.toBe(1);
  await page.getByRole('button', { name: 'Chord', exact: true }).click();
  await expect(retrigger).toBeHidden();
  await page.getByRole('button', { name: 'Drum', exact: true }).click();
  await expect(retrigger).toHaveAttribute('aria-pressed', 'true');
  await expect(rhythm).toHaveValue('8');
  await expect(pad).toBeInViewport();
  await expect(page.getByRole('button', { name: 'D♯6', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: '4×4', exact: true }).click();
  await expect(pad).toBeInViewport();
  await expect(rhythm).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(rhythm).toHaveValue('8');
  await expect(page.getByRole('group', { name: 'Банки Drum' }).getByRole('button').last()).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Волна', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('slider', { name: 'Глубина' })).toHaveValue('100');
  await rhythm.press('ArrowRight');
  await expect(rhythm).toHaveValue('9');
  await page.getByRole('button', { name: 'Все пэды', exact: true }).click();
  await expect(rhythm).toHaveValue('9');
  await rhythm.press('ArrowDown');
  await expect(rhythm).toHaveValue('8');
});

test.describe('Padboard touch', () => {
  test.use({ hasTouch: true, viewport: { width: 700, height: 390 } });

  test('VST3 preview and landscape workflow', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' });
      Object.defineProperty(navigator, 'standalone', { value: true });
    });
    const server = await mockServer(page, { editor: false, authorized: false, owner: false, lan: true });
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(origin + '/');
    const rotate = page.getByRole('heading', { name: 'Поверните устройство горизонтально' });
    await expect(rotate).toBeVisible();
    await expect(page.getByRole('button', { name: 'Подключиться', exact: true })).toBeHidden();
    await page.setViewportSize({ width: 700, height: 390 });
    const pairing = page.locator('#vst3-session');
    await expect(pairing.getByRole('button', { name: 'Подключиться', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('external-pairing.png') });
    server.state({ authorized: true, owner: true });
    const atlas = page.getByRole('button', { name: /Atlas/ });
    await expect(atlas).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Визуализация', exact: true })).toBeHidden();
    const tonic = page.locator('#scale-tonic');
    await tonic.tap();
    await page.locator('#scale-tonic-options').getByRole('button', { name: 'D', exact: true }).tap();
    await expect(atlas).toContainText('D');
    const mode = page.locator('#scale-mode');
    await expect(mode).toHaveText('Ионийский (мажор)');
    await expect(mode).toBeInViewport();
    const key = page.locator('#upper-window .key').first();
    const keyBox = await key.boundingBox();
    await page.screenshot({ path: testInfo.outputPath('external-score.png') });
    await atlas.tap();
    const dialog = page.getByRole('dialog', { name: 'Визуализация' });
    await expect(dialog.getByRole('button', { name: 'Приостановить движение' })).toBeVisible();
    await expect(dialog.locator('.graphic')).toHaveAttribute('data-painted', '');
    await expect(dialog.locator('.graphic')).toHaveAttribute('data-renderer', 'canvas2d');
    await expect(dialog.getByLabel('Темп', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('external-atlas.png') });
    await dialog.getByRole('button', { name: 'Закрыть' }).tap();
    await expect(atlas).toBeFocused();
    expect(await key.boundingBox()).toEqual(keyBox);

    const pads = page.getByRole('button', { name: 'Пэды', exact: true });
    const navigation = await pads.boundingBox();
    await pads.tap();
    await expect(tonic).toBeHidden();
    expect(await pads.boundingBox()).toEqual(navigation);
    await page.getByRole('button', { name: '4×4', exact: true }).tap();
    const grid = page.getByRole('group', { name: 'Пэды Padboard' });
    const geometry = await grid.boundingBox();
    expect(geometry!.height).toBeGreaterThan(190);
    const rhythm = page.getByRole('slider', { name: 'Ритм ретрига' });
    await expect(rhythm).toHaveAttribute('aria-orientation', 'horizontal');
    expect((await rhythm.boundingBox())!.x).toBeGreaterThan(geometry!.x + geometry!.width);
    await expect(page.getByRole('slider', { name: 'Глубина' })).toBeVisible();
    const retrigger = page.getByRole('button', { name: 'Ретриг', exact: true });
    await retrigger.tap();
    await expect(retrigger).toHaveCSS('background-color', 'rgb(0, 47, 167)');
    expect(await grid.boundingBox()).toEqual(geometry);
    await page.getByRole('group', { name: 'Банки Drum' }).getByRole('button').nth(1).tap();
    expect(await grid.boundingBox()).toEqual(geometry);
    await page.getByRole('button', { name: 'Октава выше' }).tap();
    expect(await grid.boundingBox()).toEqual(geometry);
    await page.screenshot({ path: testInfo.outputPath('external-drum.png') });

    const pad = grid.getByRole('button').first();
    await pad.focus();
    await page.keyboard.down('Space');
    await expect(pad).toHaveAttribute('data-pressed', '');
    await expect.poll(() => server.commands.filter(command => command.type === 'padOn').at(-1)).toBeDefined();
    const id = server.commands.filter(command => command.type === 'padOn').at(-1)?.id;
    const beforeRotate = server.commands.length;
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(rotate).toBeVisible();
    await expect(rotate).toBeFocused();
    await expect(grid).toBeHidden();
    await expect.poll(() => server.commands.slice(beforeRotate)).toContainEqual({ type: 'off', id });
    await page.keyboard.up('Space');
    await expect(pads).toBeHidden();
    await expect.poll(() => server.commands.slice(beforeRotate).some(command => command.type === 'silence')).toBe(true);
    await page.setViewportSize({ width: 700, height: 390 });
    await expect(grid.getByRole('button')).toHaveCount(16);
    await expect(page.getByRole('group', { name: 'Банки Drum' }).getByRole('button').nth(1))
      .toHaveAttribute('aria-pressed', 'true');
    server.state({ owner: false });
    await expect(pairing).toBeVisible();
  });

  test('VST3 chords suppress selection and keep multiple touch notes active', async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(navigator, 'platform', { value: 'Linux' });
    });
    const server = await mockServer(page, { editor: false, lan: true });
    await page.goto(origin + '/');
    const matrix = page.getByRole('group', { name: 'Кнопки аккордов' });
    const first = matrix.getByRole('button', { name: 'C', exact: true });
    const second = matrix.getByRole('button', { name: 'Cm', exact: true });
    const label = first.locator('span');
    await expect(label).toHaveCSS('user-select', 'none');
    for (const type of ['selectstart', 'contextmenu']) {
      expect(await label.evaluate((node, name) =>
        node.dispatchEvent(new Event(name, { bubbles: true, cancelable: true })), type)).toBe(false);
    }
    const point = async (target: typeof label, id: number) => {
      const bounds = (await target.boundingBox())!;
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, id };
    };
    const firstTouch = await point(label, 1);
    const secondTouch = await point(second, 2);
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [firstTouch] });
    await expect(first).toHaveClass(/active/);
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [firstTouch, secondTouch] });
    await expect(second).toHaveClass(/active/);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(matrix.locator('.active')).toHaveCount(0);
    await expect.poll(() => server.commands.some(command => command.type === 'off')).toBe(true);
  });

  test('Drum 4×4 has large pads, preserves fast taps and swipes, and releases on bank change', async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(navigator, 'platform', { value: 'Linux' });
    });
    const server = await mockServer(page, { editor: false, lan: true });
    await page.goto(origin + '/');
    await page.getByRole('button', { name: 'Пэды', exact: true }).tap();
    const grid = page.getByRole('group', { name: 'Пэды Padboard' });
    const low = grid.getByRole('button', { name: 'C1', exact: true });
    const before = (await low.boundingBox())!;
    await page.getByRole('button', { name: '4×4', exact: true }).tap();
    await expect(grid.getByRole('button')).toHaveCount(16);
    await expect(low).toBeInViewport();
    const bounds = (await low.boundingBox())!;
    expect(bounds.width).toBeGreaterThan(before.width);
    await expect(page.getByRole('button', { name: 'Ретриг', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Октава выше' })).toBeVisible();
    const start = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, id: 1 };
    const touch = await context.newCDPSession(page);
    for (let tap = 0; tap < 3; tap++) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const hits = () => server.commands.filter(command => command.type === 'padOn');
    const releases = () => server.commands.filter(command => command.type === 'off');
    await expect.poll(() => hits().map(command => command.pitches)).toEqual([[36], [36], [36]]);
    await expect.poll(() => releases().length).toBe(3);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ ...start, x: start.x + bounds.width + 5 }],
    });
    await expect.poll(() => hits().at(-1)?.pitches).toEqual([37]);
    const banks = page.getByRole('group', { name: 'Банки Drum' });
    await banks.getByRole('button').nth(1).press('Enter');
    await expect.poll(() => releases().at(-1)?.id).toBe(hits().at(-1)?.id);
    await expect(grid.getByRole('button', { name: 'E2', exact: true })).toBeInViewport();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.getByRole('button', { name: 'Все пэды', exact: true }).tap();
    await expect(grid.getByRole('button')).toHaveCount(64);
  });

  test('a second finger can scrub the live rhythm without releasing a drum pad', async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(navigator, 'platform', { value: 'Linux' });
    });
    const server = await mockServer(page, { editor: false, lan: true });
    await page.goto(origin + '/');
    await page.getByRole('button', { name: 'Пэды', exact: true }).tap();
    const pad = page.getByRole('button', { name: 'C1', exact: true });
    const rhythm = page.getByRole('slider', { name: 'Ритм ретрига' });
    await expect(pad).toBeInViewport();
    await expect(page.getByRole('button', { name: 'D♯6', exact: true })).toBeInViewport();
    const padBox = (await pad.boundingBox())!;
    const strip = (await rhythm.boundingBox())!;
    const held = { x: padBox.x + padBox.width / 2, y: padBox.y + padBox.height / 2, id: 1 };
    const slider = { x: strip.x + strip.width / 2, y: strip.y + strip.height - 9 - (strip.height - 18) * 2 / 9, id: 2 };
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [held] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [held, slider] });
    const sliderEnd = { ...slider, y: strip.y + 5 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [held, sliderEnd] });
    await expect(rhythm).toHaveValue('9');
    await expect(pad).toHaveAttribute('data-pressed', '');
    await expect.poll(() => server.commands.some(command => command.type === 'retrigger' && command.rhythm === 9)).toBe(true);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [sliderEnd] });
    await expect(pad).toHaveAttribute('data-pressed', '');
    expect(server.commands.filter(command => command.type === 'off')).toHaveLength(0);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(pad).not.toHaveAttribute('data-pressed');
    await expect.poll(() => server.commands.filter(command => command.type === 'off').length).toBe(1);
  });

  test('two fingers can share a pad and release independently on touch cancel', async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(navigator, 'platform', { value: 'Linux' });
    });
    const server = await mockServer(page, { editor: false, lan: true });
    await page.goto(origin + '/');
    await page.getByRole('button', { name: 'Пэды', exact: true }).tap();
    const rhythm = page.getByRole('slider', { name: 'Ритм ретрига' });
    await expect(rhythm).toBeInViewport();
    await page.getByRole('button', { name: 'Chord', exact: true }).tap();
    const pad = page.getByRole('button', { name: 'I · C', exact: true });
    const text = pad.locator('.padboard-degree');
    await expect(pad).toHaveCSS('user-select', 'none');
    const box = (await text.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    const other = { ...point, x: point.x + 1, id: 2 };
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(pad).toHaveAttribute('data-pressed', '');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point, other] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [other] });
    await expect(pad).toHaveAttribute('data-pressed', '');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(pad).not.toHaveAttribute('data-pressed');
    await expect.poll(() => server.commands.filter(command => command.type === 'padOn').length).toBe(1);
    await expect.poll(() => server.commands.filter(command => command.type === 'off').length).toBe(1);
  });
});

test('Drum octaves relabel matrices, release held notes and stop at MIDI limits', async ({ page }) => {
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await page.getByRole('button', { name: 'Пэды', exact: true }).click();
  const grid = page.getByRole('group', { name: 'Пэды Padboard' });
  const down = page.getByRole('button', { name: 'Октава ниже' });
  const up = page.getByRole('button', { name: 'Октава выше' });
  const range = grid.getByRole('heading', { name: 'C1–D♯2' });
  await expect(range).toBeVisible();
  const color = await range.evaluate(heading => getComputedStyle(heading).color);
  const c1 = grid.getByRole('button', { name: 'C1', exact: true });
  await c1.hover();
  await page.mouse.down();
  const attacks = () => server.commands.filter(command => command.type === 'padOn');
  await expect.poll(() => attacks()[0]?.pitches).toEqual([36]);
  await up.press('Enter');
  await expect.poll(() => server.commands).toContainEqual({ type: 'off', id: attacks()[0].id });
  await page.mouse.up();
  const newRange = grid.getByRole('heading', { name: 'C2–D♯3' });
  await expect(newRange).toBeVisible();
  await expect(newRange).not.toHaveCSS('color', color);
  await grid.getByRole('button', { name: 'C2', exact: true }).click();
  await expect.poll(() => attacks().at(-1)?.pitches).toEqual([48]);

  for (let octave = 2; octave > -2; --octave) await down.click();
  await expect(down).toBeDisabled();
  await grid.getByRole('button', { name: 'C-2', exact: true }).click();
  await expect.poll(() => attacks().at(-1)?.pitches).toEqual([0]);
  for (let octave = -2; octave < 8; ++octave) await up.click();
  await expect(up).toBeDisabled();
  await grid.getByRole('button', { name: 'G8', exact: true }).click();
  await expect.poll(() => attacks().at(-1)?.pitches).toEqual([127]);
  await expect(grid.locator('button:disabled')).toHaveCount(56);
});

for (const viewport of [{ width: 1024, height: 768 }, { width: 1194, height: 834 }]) {
  test(`Euclidean Auto keeps the iPad layout at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
      Object.defineProperty(navigator, 'standalone', { value: true });
    });
    await mockServer(page, { editor: false });
    await page.goto(origin + '/');
    await checkVst3Layout(page, 0.33);
    await page.locator('#lower-window .module-choice').click();
    await page.locator('#lower-module-options [data-kind="pulse"]').click();
    const auto = page.getByRole('checkbox', { name: 'Авто' });
    const interval = page.getByLabel('Интервал автогенерации в тактах');
    const positions = () => page.locator('#lower-window').evaluate(window => {
      const { x: left, y: top } = window.getBoundingClientRect();
      return [...window.querySelectorAll('.pulse-rings, .pulse-global, .pulse-playback, .pulse-layer')].map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x - left, y - top, width, height].map(value => Math.round(value * 100) / 100);
      });
    });
    await expect(interval).toBeHidden();
    const before = await positions();
    expect(before).toHaveLength(6);
    await auto.check();
    await expect(interval).toHaveValue('4');
    expect(await positions()).toEqual(before);
    await interval.selectOption('8');
    await auto.uncheck();
    await expect(interval).toBeHidden();
    expect(await positions()).toEqual(before);
    await auto.check();
    await expect(interval).toHaveValue('8');
    expect(await positions()).toEqual(before);
  });
}

test('the editor leaves a held Arp program armed at a valid transport stop', async ({ page }) => {
  const { commands, emit } = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await page.getByRole('button', { name: 'Арпеджиатор', exact: true }).click();
  const division = page.getByRole('slider', { name: 'Деление Arp' });
  await expect(division).toHaveAttribute('aria-valuetext', '1/16');
  await division.press('ArrowLeft');
  await expect(division).toHaveAttribute('aria-valuetext', '1/8');
  await page.locator('.harp-arp-knobs .knob').filter({ has: division }).locator('.knob-control').dblclick();
  await expect(division).toHaveAttribute('aria-valuetext', '1/16');
  await page.getByRole('button', { name: 'Удерживать ноты арпеджиатора' }).click();
  await page.locator('#lower-window .string').first().click();
  await expect.poll(() => commands.some(command =>
    command.type === 'arp' && command.hold === true && command.division === 2 &&
    Array.isArray(command.pitches) && command.pitches.length === 1)).toBe(true);
  expect(commands.filter(command => command.type === 'schedule' || command.type === 'on')).toEqual([]);
  const ping = commands.find(command => command.type === 'ping');
  const clock = {
    type: 'transport', valid: true, bpm: 120, beat: 0, at: ping?.at ?? 0,
    loopStart: 0, loopEnd: 0, loopOffset: 0, numerator: 4, denominator: 4, barStart: 0,
    barRevision: 1, boundaryBeat: 0, boundaryTime: 0,
  };
  const before = commands.length;
  emit({ ...clock, playing: true, revision: 1 });
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'playing');
  emit({ ...clock, playing: false, revision: 2 });
  await expect(page.locator('.instrument')).toHaveAttribute('data-transport', 'stopped');
  expect(commands.slice(before).filter(command => command.type === 'silence')).toEqual([]);
  await expect(page.getByRole('button', { name: 'Удерживать ноты арпеджиатора' })).toHaveAttribute('aria-pressed', 'true');
});

test('scale menus update the shared harmony and restore keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  const tonic = page.locator('#scale-tonic');
  const mode = page.locator('#scale-mode');
  await expect(tonic).toBeVisible();
  await expect(tonic).toHaveText('C');
  await tonic.press('ArrowDown');
  await expect(page.getByRole('button', { name: 'C', exact: true, pressed: true })
    .and(page.locator('#scale-tonic-options button'))).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(tonic).toHaveText('D');
  await expect(tonic).toBeFocused();
  await expect(page.locator('#upper-window .harmony')).toHaveText('D');
  await mode.click();
  await page.locator('#scale-mode-options').getByRole('button', { name: 'Дорийский' }).click();
  await expect(mode).toHaveText('Дорийский');
  await expect(page.locator('#upper-window .key').filter({ hasText: /^F$/ })).toBeVisible();
  await mode.press('Enter');
  await page.keyboard.press('Escape');
  await expect(mode).toHaveAttribute('aria-expanded', 'false');
  await expect(mode).toBeFocused();
  await tonic.click();
  await page.locator('.masthead h1').click();
  await expect(tonic).toHaveAttribute('aria-expanded', 'false');
});

test.describe('iPad scale menus', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('scale menu fits the viewport and closes on loss of control', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
      Object.defineProperty(navigator, 'standalone', { value: true });
    });
    const server = await mockServer(page, { editor: false, lan: true });
    await page.goto(origin + '/');
    await expect(page.getByRole('heading', { name: 'Визуализация', exact: true })).toBeVisible();
    const tonic = page.locator('#scale-tonic');
    await tonic.tap();
    const options = page.locator('#scale-tonic-options');
    await expect(options).toBeVisible();
    const bounds = (await options.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1024);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(768);
    await options.getByRole('button', { name: 'G', exact: true }).tap();
    await expect(tonic).toHaveText('G');
    await page.getByRole('button', { name: 'Пэды', exact: true }).tap();
    const pads = page.getByRole('group', { name: 'Пэды Padboard' }).getByRole('button');
    await expect(pads.first()).toBeInViewport();
    await expect(pads.last()).toBeInViewport();
    await pads.last().tap();
    await expect(pads.last()).not.toHaveAttribute('data-pressed');
    await expect(tonic).toBeHidden();
    await page.getByRole('button', { name: 'Chord', exact: true }).tap();
    await tonic.tap();
    server.state({ owner: false });
    await expect(page.locator('#vst3-session')).toBeVisible();
    await expect(options).toBeHidden();
  });
});

test('iPad stays on the connection screen until approved and returns there when control ends', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
  const server = await mockServer(page, { editor: false, authorized: false, owner: false, lan: true }, false);
  await page.goto(origin + '/');
  const upper = page.locator('#upper-window');
  const lower = page.locator('#lower-window');
  const pairing = page.locator('#vst3-session');
  const visibleKeys = page.getByRole('group', { name: 'Струны арфы' });
  await expect(pairing).toBeVisible();
  await expect(upper).toBeHidden();
  await expect(lower).toBeHidden();
  await expect(lower).toHaveAttribute('inert', '');
  await expect(visibleKeys).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Маршрутизация' })).toHaveCount(0);
  await expect.poll(() => server.commands).toContainEqual({ type: 'auth', key: '' });

  server.state({ paired: true }); // Opening the same instance through a new LAN origin.
  await page.getByRole('button', { name: 'Подключиться', exact: true }).click();
  await expect.poll(() => server.commands).toContainEqual({ type: 'pair' });
  server.state({ pending: true });
  await expect(pairing.getByText('Подтвердите внешнее устройство в редакторе плагина')).toBeVisible();
  server.emit({ type: 'credentials', key: 'saved-tablet-key' });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('webchordus-vst3-key')))
    .toBe('saved-tablet-key');
  await expect(upper).toBeHidden();
  expect(server.commands.some(command => command.type === 'on' || command.type === 'schedule')).toBe(false);

  server.state({ authorized: true, owner: false, pending: false, paired: true });
  await expect(upper).toBeHidden();
  await expect(pairing.getByRole('button', { name: 'Играть с этого устройства' })).toBeVisible();
  server.state({ owner: true });
  await expect(upper).toBeVisible();
  await expect(lower).toBeVisible();
  await expect(lower).not.toHaveAttribute('inert', '');

  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Настройки' })).toBeVisible();
  server.close();
  await expect(page.getByRole('dialog', { name: 'Настройки' })).toBeHidden();
  await expect(pairing).toBeVisible();
  await expect(upper).toBeHidden();
  await expect.poll(() => server.commands).toContainEqual({ type: 'auth', key: 'saved-tablet-key' });
  server.state({ authorized: true, owner: true });
  await expect(lower).toBeVisible();
  server.emit({ type: 'unpaired' });
  await expect(lower).toBeHidden();
  await expect(pairing.getByRole('button', { name: 'Подключиться', exact: true })).toBeVisible();
});

test('editor stays on the pairing screen after approving iPad', async ({ page }) => {
  const server = await mockServer(page);
  await page.goto(origin + '/#editor=local-test');
  await expect(page.locator('#upper-window')).toBeVisible();
  await page.getByRole('button', { name: 'Включить доступ по Wi-Fi' }).click();
  await expect(page.locator('#vst3-session')).toBeVisible();
  await expect(page.locator('#upper-window')).toBeHidden();
  await expect.poll(() => server.commands).toContainEqual({ type: 'silence' });
  server.state({ pending: true });
  const approve = page.getByRole('button', { name: 'Подтвердить внешнее устройство' });
  await expect(approve).toHaveCSS('background-color', 'rgb(0, 47, 167)');
  await approve.click();
  await expect.poll(() => server.commands).toContainEqual({ type: 'approve' });
  server.state({ pending: false, owner: false, paired: true });
  await expect(page.getByRole('button', { name: 'Подтвердить внешнее устройство' })).toBeHidden();
  await expect(page.locator('#lower-window')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Играть с этого устройства' })).toBeVisible();
});

for (const editor of [true, false]) {
  test('hardware settings and hot plug ' + (editor ? 'editor' : 'LAN'), async ({ page }, info) => {
    await page.setViewportSize({ width: 640, height: 390 });
    const port = { uid: -42, name: 'Elektron / Digitakt', status: 'online' };
    const server = await mockServer(page, {
      editor, ports: [port, { ...port, uid: 3 }],
      routes: [0, 1, 2].map(() => ({ uid: 0, hardware: false, daw: true })),
    });
    if (!editor) await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { value: 'iPad' });
      Object.defineProperty(navigator, 'standalone', { value: true });
    });
    await page.goto(origin + (editor ? '/#editor=local-test' : '/'));
    await page.locator('#vst3-settings-open').click();
    const dialog = page.locator('#vst3-settings');
    const output = page.getByLabel('Выход Mac · Padboard');
    await output.selectOption('-42');
    await page.locator('#padboard-route').getByLabel('Hardware').check();
    await expect.poll(() => server.commands).toContainEqual({ type: 'route', part: 2, uid: -42, flags: 3 });
    await expect(dialog.getByLabel('Send Clock')).toHaveCount(2);
    await dialog.getByLabel('Send Clock').first().click();
    expect(server.commands.some(c => c.type === 'sync')).toBe(false);
    await dialog.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await expect.poll(() => server.commands).toContainEqual({ type: 'sync', uid: -42, flags: 1 });
    server.state({ ports: [{ ...port, uid: 3 }], sync: [{ uid: -42, clock: true, transport: false }] });
    await expect(dialog.locator('.hardware-midi').getByText('Порт · -42 · Отключён')).toBeVisible();
    await expect(output).toHaveValue('-42');
    server.state({ ports: [{ ...port, status: 'ready', name: 'Renamed' }] });
    await expect(dialog.locator('.hardware-midi').getByText('Renamed · -42 · Открыт')).toBeVisible();
    await expect(dialog.getByLabel('Send Clock')).toBeChecked();
    await expect(dialog.getByLabel('Send Clock')).toHaveCount(1);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: info.outputPath('routing.png') });
    const previous = server.commands.length;
    await dialog.getByText('Panic').click();
    await expect.poll(() => server.commands.slice(previous)).toContainEqual({ type: 'silence' });
    server.state({ owner: false });
    await expect(dialog).toBeHidden();
  });
}
