import type { SyncOutput } from './midi-master.ts';

type Port = MIDIOutput & SyncOutput;
function messageType(code?: number) {
  if (code === undefined) return 'Clear';
  const system: Record<number, string> = { 242: 'Song Position', 248: 'Clock', 250: 'Start', 251: 'Continue', 252: 'Stop' };
  return system[code] ?? ['Note Off', 'Note On', 'Poly Pressure', 'Control Change', 'Program Change', 'Channel Pressure', 'Pitch Bend'][(code >> 4) - 8] ?? '0x' + code.toString(16);
}
export function setupMidiMonitor(parent: HTMLDetailsElement) {
  const panel = document.createElement('section');
  panel.id = 'midi-monitor';
  panel.innerHTML = `
    <label><input type="checkbox"> Показывать Clock F8</label>
    <textarea readonly aria-label="Журнал MIDI" rows="4" spellcheck="false"></textarea>
    <button type="button">Копировать лог</button>
    <div role="status"></div>`;
  parent.append(panel);
  const output = panel.querySelector('textarea')!;
  const clock = panel.querySelector('input')!;
  const copy = panel.querySelector('button')!;
  const status = panel.querySelector<HTMLElement>('[role=status]')!;
  const lines: string[] = [];
  let timer = 0;
  function render() {
    window.clearTimeout(timer);
    timer = 0;
    if (parent.hidden || document.activeElement === output) return;
    output.value = lines.join('\n');
    output.scrollTop = output.scrollHeight;
  }
  function log(message: string, time = performance.now()) {
    if (lines.length >= 300) lines.shift();
    lines.push(time.toFixed(2) + ' ms | ' + message);
    if (!parent.hidden && parent.open && !timer) timer = window.setTimeout(render, 120);
  }
  parent.ontoggle = render;
  new MutationObserver(render).observe(parent, { attributes: true, attributeFilter: ['hidden'] });
  output.onblur = render;
  copy.onclick = async () => {
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Лог скопирован';
    } catch {
      output.value = text;
      output.focus();
      output.select();
      output.setSelectionRange(0, text.length);
      status.textContent = 'Скопируйте выделенный текст вручную';
    }
  };

  let format = 'array';
  const raw = new WeakMap<Port, Port>();
  const known = new WeakMap<Port, Port>();
  function transmit(port: Port, bytes: number[] | null, source: string, at?: number) {
    const data = bytes && format.startsWith('u8') ? new Uint8Array(bytes) : bytes;
    const device = raw.get(port) ?? port;
    const time = performance.now();
    const code = data?.[0];
    // Only the scheduler may timestamp Clock. An immediate-only port must never queue F8.
    if (data && code !== 0xf8 && at === undefined && format.endsWith('-ts')) at = time;
    const record = (result: string) => {
      const channel = code !== undefined && code < 0xf0 ? 'Ch ' + ((code & 15) + 1) : 'System';
      log(['OUT', messageType(code), channel, device.name || port.id, source, result].filter(Boolean).join(' | '), time);
    };
    try {
      if (device.state === 'disconnected') throw Error('disconnected');
      if (!data) device.clear!();
      else if (at === undefined) device.send(data);
      else device.send(data, at);
    } catch (error) {
      record('ERROR ' + String(error));
      throw error;
    }
    if (code !== 0xf8 || clock.checked) record('');
  }

  // DOM selects always contain strings. Keep the native receiver and its identity
  // intact even when a bridge supplies numeric IDs or requires bound methods.
  function normalize(device: Port): Port {
    const previous = known.get(device);
    if (previous) return previous;
    const port = {
      id: String(device.id),
      get name() { return device.name; },
      get state() { return device.state; },
      get connection() { return device.connection; },
      open: typeof device.open === 'function' ? () => device.open() : undefined,
      close: typeof device.close === 'function' ? () => device.close() : undefined,
      send: typeof device.send === 'function' ? (data: number[], at?: number) =>
        transmit(port, data, data[0] === 0xf8 ? 'Clock' : 'Transport', at) : undefined,
      clear: typeof device.clear === 'function' ? () => transmit(port, null, 'Clock') : undefined,
    } as Port;
    raw.set(port, device);
    known.set(device, port);
    return port;
  }
  function describe(port: Port) {
    return (port.name || 'MIDI') + ' [' + typeof raw.get(port)?.id + ' ' + port.id + '] ' +
      (port.state ?? '?') + '/' + (port.connection ?? '?');
  }
  function receive(port: MIDIInput, byte: number, at: number) {
    if (byte === 0xf8 && !clock.checked) return;
    log(['IN', messageType(byte), byte < 0xf0 ? 'Ch ' + ((byte & 15) + 1) : 'System', port.name || port.id].join(' | '), at);
  }
  return { log, receive, normalize, transmit, describe, setFormat(value: string) { format = value; } };
}
