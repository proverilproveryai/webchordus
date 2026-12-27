import type { SyncOutput } from './midi-master.ts';

type Port = MIDIOutput & SyncOutput;
export function setupMidiMonitor(parent: HTMLElement) {
  const panel = document.createElement('details');
  panel.id = 'midi-monitor';
  panel.open = true;
  panel.innerHTML = `
    <summary>MIDI Monitor</summary>
    <div>OK — вызов принят браузером. Приём проверяйте на другом устройстве.</div>
    <label><input type="checkbox"> Показывать Clock F8</label>
    <textarea readonly aria-label="Журнал MIDI" rows="7" spellcheck="false"></textarea>
    <button type="button">Копировать лог</button>
    <button type="button">Очистить лог</button>
    <div role="status"></div>`;
  parent.append(panel);
  const output = panel.querySelector('textarea')!;
  const clock = panel.querySelector('input')!;
  const [copy, reset] = panel.querySelectorAll('button');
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
    if (!parent.hidden && panel.open && !timer) timer = window.setTimeout(render, 120);
  }
  panel.ontoggle = render;
  new MutationObserver(render).observe(parent, { attributes: true, attributeFilter: ['hidden'] });
  output.onblur = render;
  reset.onclick = () => { lines.length = 0; output.value = ''; status.textContent = ''; };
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
      const bytes = data ? Array.from(data, b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase() : 'clear()';
      const channel = code !== undefined && code < 0xf0 ? 'Ch ' + ((code & 15) + 1) : 'System';
      const format = !data ? '' : Array.isArray(data) ? 'Array' : 'Uint8Array';
      log([source, (device.name || 'MIDI') + ' [' + typeof device.id + ' ' + port.id + ']',
        (device.state ?? '?') + '/' + (device.connection ?? '?'), channel, bytes, format, 'ts=' + (at?.toFixed(2) ?? '—'), result].join(' | '), time);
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
    if (code !== 0xf8 || clock.checked) record('OK');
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
  function receive(port: MIDIInput, byte: number, at: number, payload: number[] = []) {
    if (byte === 0xf8 && !clock.checked) return;
    log('IN | ' + (port.name || port.id) + ' [' + port.id + '] | System | ' +
      [byte, ...payload].map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase() + ' | received', at);
  }
  return { log, receive, normalize, transmit, describe, setFormat(value: string) { format = value; } };
}
