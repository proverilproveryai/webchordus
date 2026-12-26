import { MidiMaster, type SyncFlags } from './midi-master.ts';
import type { MidiOutput, MidiRoute, Part } from './midi.ts';
import type { InternalTransport } from './transport.ts';
import type { TransportEvent } from './internal-clock-ui.ts';
import { setupMidiRouting } from './midi-routing.ts';

const parts = ['pads', 'upper', 'lower'] as const;
const titles = ['Padboard', 'Chords', 'Harp / Arp / Euclidean'];
const storageKey = 'webchordus.outputs.v1';
type Choice = { id?: string; enabled: boolean; channel: number };
type Saved = { routes: Record<Part, Choice>; sync: [string, SyncFlags][]; shared: boolean };
const get = (id: string) => document.getElementById(id)!;

function load(): Partial<Saved> {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {}; }
  catch { return {}; }
}

export function setupWebOutputs(midi: MidiOutput, source: InternalTransport, silence: () => void,
                                releasePads: () => void, transportChanged: (now: number) => void) {
  const saved = load();
  const flags = new Map<string, SyncFlags>();
  if (Array.isArray(saved.sync)) for (const pair of saved.sync) {
    if (Array.isArray(pair) && typeof pair[0] === 'string') {
      flags.set(pair[0], { clock: pair[1]?.clock === true, transport: pair[1]?.transport === true });
    }
  }
  let shared = saved.shared === true;
  let connected = new Map<string, MIDIOutput>();
  const pending = new Map<string, Set<number>>();
  let routes: Partial<Record<Part, MidiRoute>> = {};
  const status = get('midi-status');
  const title = get('padboard-heading');
  title.textContent = 'Padboard · нет MIDI';
  const panel = document.createElement('section');
  panel.id = 'web-outputs';

  panel.innerHTML = '<header><h3>MIDI Out</h3><button id="transport-continue" disabled>Continue</button>' +
    '<button id="midi-panic">Panic</button></header><div id="web-parts"></div><h3>MIDI Sync Out</h3><div id="web-sync"></div>';
  get('panel-routing').querySelector('.routing-header')!.after(panel);
  const diagnostics = document.createElement('details');
  diagnostics.id = 'midi-diagnostics';
  diagnostics.innerHTML = '<summary>Диагностика MIDI</summary><div></div><div></div><div></div>';
  panel.prepend(status);
  get('web-parts').after(diagnostics);
  get('web-parts').innerHTML = '<div class="web-part" aria-hidden="true"><span>Партия</span>' +
    '<span>Out</span><span>Выход</span><span>Канал</span></div>';
  const [capability, list, traffic] = diagnostics.querySelectorAll('div');
  const available = typeof navigator.requestMIDIAccess === 'function';
  capability.textContent = 'Web MIDI · ' + (available ? 'есть' : 'нет') + ' / Secure Context · ' +
    (window.isSecureContext ? 'да' : 'нет');
  let messages = 0, clocks = 0, last = '—';
  let pendingRender = false;
  function renderTraffic() {
    pendingRender = false;
    traffic.textContent = 'Сообщения без Clock · ' + messages + ' / Clock F8 · ' + clocks + ' / ' +
      source.read(performance.now()).bpm + ' BPM · ' + last;
  }
  function sent(id: string, code: number, bytes?: number[]) {
    if (code === 0xf8) ++clocks;
    else {
      ++messages;
      last = (connected.get(id)?.name || id) + ' · ' +
        (bytes ?? [code]).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
    }
    if (diagnostics.open && !pendingRender) {
      pendingRender = true;
      window.setTimeout(renderTraffic, 150);
    }
  }
  diagnostics.addEventListener('toggle', renderTraffic);
  function send(port: MIDIOutput, bytes: number[]) {
    port.send(bytes);
    sent(port.id, bytes[0], bytes);
  }
  const sync = get('web-sync');
  const syncHeading = sync.previousElementSibling as HTMLElement;
  let authorized = false;
  const resume = get('transport-continue') as HTMLButtonElement;
  // The transport UI is mounted before this panel.
  resume.addEventListener('click', () => {
    const now = performance.now();
    if (source.read(now).state === 'playing') return;
    source.resume(now);
    get('transport-toggle').textContent = 'Stop';
    change('continue', now);
    transportChanged(now);
  });

  const controls = parts.map((part, index) => {
    const name = part === 'pads' ? 'padboard' : part;
    const field = part === 'pads' ? document.createElement('fieldset') : get('midi-' + part + '-route');
    field.id = 'midi-' + part + '-route';
    field.className = 'web-part';
    field.hidden = false;
    field.setAttribute('aria-label', titles[index]);
    field.innerHTML = '<strong>' + titles[index] + '</strong><label><input type="checkbox" id="' + name +
      '-out" aria-label="MIDI Out ' + titles[index] + '"></label><select aria-label="Выход ' + titles[index] +
      '" id="' + name + '-port"></select><select aria-label="Канал ' + titles[index] + '" id="' + name + '-channel"></select>';
    get('web-parts').append(field);
    const enabled = get(name + '-out') as HTMLInputElement;
    const port = get(name + '-port') as HTMLSelectElement;
    const channel = get(name + '-channel') as HTMLSelectElement;
    for (let i = 1; i <= 16; ++i) channel.add(new Option(String(i), String(i)));
    const choice = saved.routes?.[part];
    channel.value = String(choice && Number.isInteger(choice.channel) && choice.channel >= 1 && choice.channel <= 16
      ? choice.channel : index + 1);
    enabled.checked = choice?.enabled !== false;
    const row = { part, port, channel, enabled, id: typeof choice?.id === 'string' ? choice.id : undefined };
    field.addEventListener('change', event => {
      if (event.target === port) row.id = port.value;
      apply();
    });
    return row;
  });

  function failed(id: string) {
    status.textContent = 'Потеряно MIDI-соединение. Проверьте выход и подключите устройство заново.';
    if (routes.pads?.id === id) title.textContent = 'Padboard · нет MIDI';
    if (source.read(performance.now()).state === 'playing') queueMicrotask(stopExternal);
    remember(id);
  }

  const master = new MidiMaster(source, failed, sent);
  let timer: number | undefined;
  function pump(now = performance.now()) {
    window.clearTimeout(timer);
    if (!master.active || source.read(now).state !== 'playing') return;
    const delay = master.pump(now);
    timer = window.setTimeout(() => pump(), delay);
  }

  function change(event: TransportEvent, now: number) {
    master.change(event, now);
    if (diagnostics.open) renderTraffic();
    resume.disabled = source.read(now).state !== 'stopped' || !source.read(now).beat;
    pump(now);
  }

  function remember(id: string) {
    const channels = pending.get(id) ?? new Set<number>();
    for (const r of Object.values(routes)) if (r.id === id) channels.add(r.channel);
    pending.set(id, channels);
  }

  function reset(port: MIDIOutput, channels: Set<number>) {
    try {
      for (const channel of channels) {
        const c = channel - 1;
        send(port, [0xb0 + c, 64, 0]);
        send(port, [0xb0 + c, 123, 0]);
        send(port, [0xb0 + c, 120, 0]);
        send(port, [0xe0 + c, 0, 64]);
      }
      pending.delete(port.id);
    } catch { failed(port.id); }
  }

  function stopExternal() {
    if (source.read(performance.now()).state === 'playing') get('transport-toggle').click();
  }
  get('midi-panic').addEventListener('click', () => {
    stopExternal();
    silence();
    for (const [id, port] of connected) {
      remember(id);
      reset(port, pending.get(id)!);
    }
  });

  function apply() {
    const next: typeof routes = {};
    const choices = {} as Record<Part, Choice>;
    for (const row of controls) {
      const { part, enabled, port, channel } = row;
      const linked = shared && part !== 'upper';
      port.disabled = linked || !connected.size;
      const id = linked ? controls[1].id : row.id;
      port.value = id ?? '';
      const device = connected.get(id ?? '');
      choices[part] = { id: row.id, enabled: enabled.checked, channel: Number(channel.value) };
      if (enabled.checked && device) next[part] = {
        id: device.id, channel: Number(channel.value), send: bytes => {
          if (device.state === 'connected') send(device, bytes);
        },
      };
    }
    if (routes.pads?.id !== next.pads?.id || routes.pads?.channel !== next.pads?.channel) releasePads();
    routes = next;
    title.textContent = routes.pads ? 'Padboard · MIDI ' + routes.pads.channel : 'Padboard · нет MIDI';
    midi.setRoutes(routes);
    const now = performance.now();
    master.configure([...connected.values()], flags, now);
    pump(now);
    try { localStorage.setItem(storageKey, JSON.stringify({ routes: choices, sync: [...flags], shared })); }
    catch { status.textContent = 'Настройки MIDI доступны до перезагрузки страницы.'; }
  }

  setupMidiRouting(value => { shared = value; apply(); });
  for (const b of get('midi-routing').querySelectorAll<HTMLButtonElement>('button')) {
    b.setAttribute('aria-pressed', String(shared === (b.dataset.value === 'shared')));
  }

  function refresh(outputs: MIDIOutput[], accessGranted = true) {
    const next = new Map(outputs.map(p => [p.id, p]));
    if (authorized && next.size === connected.size && outputs.every(p => connected.get(p.id) === p)) return;
    authorized = accessGranted;
    status.textContent = !authorized ? 'Подключите MIDI для выбора выходов.' : outputs.length
      ? 'Подключено MIDI-выходов: ' + outputs.length : 'Устройства MIDI не обнаружены.';
    list.textContent = 'Выходы · ' + (outputs.map(outputName).join(', ') || (authorized ? 'нет' : 'нет доступа'));
    syncHeading.hidden = sync.hidden = !outputs.length;
    for (const [id, previous] of connected) {
      if (next.get(id) === previous) continue;
      remember(id);
      if (flags.get(id)?.clock || flags.get(id)?.transport) stopExternal();
      const remaining = { ...routes };
      for (const part of parts) if (routes[part]?.id === id) delete remaining[part];
      if (routes.pads?.id === id) releasePads();
      midi.setRoutes(remaining);
      routes = remaining;
    }
    connected = next;
    function outputName(p: MIDIOutput) {
      return p.name && outputs.filter(o => o.name === p.name).length === 1 ? p.name : [p.name, p.id].filter(Boolean).join(' · ');
    }
    for (const row of controls) {
      if (row.id === undefined && outputs.length) row.id = outputs.length === 1 ? outputs[0].id : '';
      row.port.replaceChildren(new Option(outputs.length ? 'Не выбран' : 'Нет портов', ''));
      for (const p of outputs) row.port.add(new Option(outputName(p), p.id));
      for (const c of controls) if (c.id && !connected.has(c.id) && !Array.from(row.port.options).some(o => o.value === c.id))
        row.port.add(new Option('Отключён · ' + c.id, c.id));
    }
    sync.replaceChildren();
    for (const p of outputs) {
      const stale = pending.get(p.id);
      if (stale) {
        if (flags.get(p.id)?.transport) {
          try { send(p, [0xfc]); } catch { failed(p.id); }
        }
        reset(p, stale);
      }
      const group = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = outputName(p);
      group.append(legend);
      const config = flags.get(p.id) ?? { clock: false, transport: false };
      flags.set(p.id, config);
      for (const key of ['clock', 'transport'] as const) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = config[key];
        input.addEventListener('change', () => { config[key] = input.checked; apply(); });
        label.append(input, key === 'clock' ? ' Send Clock' : ' Send Transport');
        group.append(label);
      }
      sync.append(group);
    }
    apply();
  }
  refresh([], false);
  return { refresh, change, failed, stopExternal, hasOutputs: () => connected.size > 0 };
}
