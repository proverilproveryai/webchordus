import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { chromium } from '@playwright/test';
import { WebSocket } from 'ws';

const [host, bundle, option] = process.argv.slice(2);
const editor = option === '--editor';
const child = spawn(host, [editor ? '--editor' : '--bridge', bundle], {
  stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
});
const exit = once(child, 'exit');
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const clients = [];
const deadline = setTimeout(() => {
  child.kill();
  throw Error('Native bridge timeout');
}, 45000);

async function connect(origin) {
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin, family: 4 });
  clients.push(socket);
  await once(socket, 'open');
  return {
    send(data) { socket.send(JSON.stringify(data)); },
    wait(match) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No matching bridge reply: ' + match)), 6000);
        function receive(raw) {
          const message = JSON.parse(raw);
          if (!match(message)) return;
          clearTimeout(timer);
          socket.off('message', receive);
          resolve(message);
        }
        socket.on('message', receive);
      });
    },
  };
}

async function block(socket, expected) {
  socket.send({ type: 'ping', at: 123 });
  await socket.wait(m => m.type === 'pong' && m.sentAt === 123);
  child.stdin.write('block\n');
  assert.equal((await lines.next()).value, expected);
}

try {
  const { value } = await lines.next();
  if (!value) throw Error('Host exited before serving the editor');
  const url = new URL(value);
  const local = await connect(url.origin);
  local.send({ type: 'auth', key: url.hash.slice('#editor='.length) });
  const session = await local.wait(m => m.type === 'hello' && m.authorized);
  assert.deepEqual(session.channels, [2, 3, 1]);
  if (editor) {
    // The hidden WebView2 must already have loaded and acquired ownership.
    assert.equal(session.owner, false, 'WebView2 did not authenticate with the processor');
    console.log('WebView2 attached, resized and authenticated');
  } else {
    assert.equal(session.owner, true);
    const response = await fetch(url.origin + '/');
    assert.ok(response.ok && (await response.text()).includes('webchordus-vst3'));
    await block(local, '0');
    local.send({ type: 'padOn', pitches: [36, 40], id: 1, velocity: 90 });
    local.send({ type: 'on', part: 0, note: 60, id: 2, velocity: 80 });
    local.send({ type: 'on', part: 1, note: 70, id: 3, velocity: 70 });
    await block(local, '4 1/36 1/40 2/60 3/70');
    for (const id of [1, 2, 3]) local.send({ type: 'off', id });
    await block(local, '0');
    console.log('Native HTTP, WebSocket, three MIDI channels and Note Off verified');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1130, height: 715 } });
      const hello = page.waitForEvent('websocket').then(ws => ws.waitForEvent('framereceived', {
        predicate: frame => {
          const message = JSON.parse(String(frame.payload));
          return message.type === 'hello' && message.authorized && message.editor;
        }, timeout: 8000,
      }));
      await Promise.all([hello, page.goto(url.href)]);
      await page.getByRole('button', { name: 'Играть с этого устройства' }).click({ timeout: 5000 });
      await page.getByRole('button', { name: 'Настройки', exact: true }).waitFor({ timeout: 5000 });
      local.send({ type: 'take' });
      await local.wait(m => m.type === 'hello' && m.owner);
      console.log('Packaged Chromium UI authenticated with native processor');
    } finally {
      await browser.close();
    }
    if (option === '--lan') {
      local.send({ type: 'lan', enabled: true });
      const { url: address } = await local.wait(m => m.type === 'hello' && m.lan && m.url);
      const tablet = await connect(new URL(address).origin);
      tablet.send({ type: 'pair' });
      await local.wait(m => m.type === 'hello' && m.pending);
      local.send({ type: 'approve' });
      const token = await tablet.wait(m => m.type === 'credentials');
      await tablet.wait(m => m.type === 'hello' && m.owner);
      await block(tablet, '0');
      tablet.send({ type: 'padOn', pitches: [42], id: 4, velocity: 90, drum: true });
      await block(tablet, '1 1/42');
      local.send({ type: 'take' });
      await local.wait(m => m.type === 'hello' && m.owner);
      await block(local, '0');
      const reconnect = await connect(new URL(address).origin);
      reconnect.send({ type: 'auth', key: token.key });
      await reconnect.wait(m => m.type === 'hello' && m.authorized && !m.editor);
      local.send({ type: 'unpair' });
      await reconnect.wait(m => m.type === 'unpaired');
      local.send({ type: 'lan', enabled: false });
      await local.wait(m => m.type === 'hello' && !m.lan);
      console.log('LAN pairing, takeover, release, reconnect and unpair verified');
    }
  }
} finally {
  for (const client of clients) client.terminate();
  child.stdin.end();
  const [code] = await exit;
  clearTimeout(deadline);
  assert.equal(code, 0, 'Native host failed');
}
