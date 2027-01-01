import { setupWebSync } from './web-sync.ts';
import { setupMidiMonitor } from './midi-monitor.ts';
import { MidiMaster, type SyncFlags } from './midi-master.ts';
import type { MidiOutput, MidiRoute, Part } from './midi.ts';
import type { InternalTransport } from './transport.ts';
import type { TransportEvent } from './internal-clock-ui.ts';

const parts = ['pads', 'upper', 'lower'] as const;
const titles = ['Padboard', 'Chords', 'Harp / Arp / Euclidean'];
const storageKey = 'webchordus.outputs.v2';
type Choice = { id?: string; enabled: boolean; channel: number };
type Saved = { routes: Record<Part, Choice>; sync: [string, SyncFlags][]; output?: string; shared?: boolean };
const get = (id: string) => document.getElementById(id)!;

function load(): Partial<Saved> {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem('webchordus.outputs.v1') ?? '{}') ?? {}; }
  catch { return {}; }
}

export function setupWebOutputs(midi: MidiOutput, source: InternalTransport, silence: (keepArpsArmed?: boolean) => void,
                                releasePads: () => void, wake: (now?: number) => void, keepLocal = () => false) {
  const saved = load();
  const flags = new Map<string, SyncFlags>();
  if (Array.isArray(saved.sync)) for (const pair of saved.sync) {
    if (Array.isArray(pair) && (typeof pair[0] === 'string' || typeof pair[0] === 'number')) {
      flags.set(String(pair[0]), { clock: pair[1]?.clock === true, transport: pair[1]?.transport === true });
    }
  }
  // Shared v1 followed Chords even when the other saved assignments differed.
  const legacy = saved.routes;
  const previous = saved.shared ? legacy?.upper?.id : [legacy?.upper, legacy?.pads, legacy?.lower]
    .find(row => row?.id != null && row.id !== '')?.id;
  let output = saved.output ?? previous;
  if (output != null) output = String(output);
  let connected = new Map<string, MIDIOutput>();
  let active: MIDIOutput | undefined;
  let opening: MIDIOutput | undefined;
  const opened = new WeakSet<MIDIOutput>();
  const pending = new Map<string, Set<number>>();
  let routes: Partial<Record<Part, MidiRoute>> = {};
  const status = get('midi-status');
  const title = get('padboard-heading');
  title.textContent = 'Padboard · нет MIDI';
  const panel = document.createElement('section');
  panel.id = 'web-outputs';

  panel.hidden = true;
  panel.setAttribute('aria-label', 'MIDI');
  panel.innerHTML = `
    <header><h3>MIDI</h3><button id="midi-panic">Panic</button></header>
    <label>MIDI Output <select id="midi-output"></select></label>
    <div id="web-parts"></div><div id="web-sync"></div>`;
  const application = get('panel-routing').closest<HTMLElement>('.instrument')!;
  application.append(panel);
  const din = document.createElement('button');
  din.id = 'tab-midi';
  din.className = 'instrument-icon-button';
  din.title = 'MIDI';
  din.setAttribute('aria-label', 'MIDI');
  din.setAttribute('aria-controls', panel.id);
  din.setAttribute('aria-pressed', 'false');
  din.innerHTML = `<svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true" fill="currentColor">
    <circle cx="14" cy="14" r="12" stroke="currentColor" stroke-width="2" fill="none"/>
    <path d="M12 2h4v5h-4z"/><circle cx="6" cy="14" r="1.7"/><circle cx="8.4" cy="19.6" r="1.7"/>
    <circle cx="14" cy="22" r="1.7"/><circle cx="19.6" cy="19.6" r="1.7"/><circle cx="22" cy="14" r="1.7"/>
  </svg>`;
  get('internal-transport').after(din);
  get('back-to-launcher').setAttribute('aria-label', 'Выйти из игры');
  get('midi-mode').remove();
  get('midi-panic').before(get('midi-enable'));
  const port = get('midi-output') as HTMLSelectElement;
  port.onchange = () => { output = port.value; drawSync(); selectOutput(); };
  const diagnostics = document.createElement('details');
  diagnostics.id = 'midi-diagnostics';
  diagnostics.innerHTML = '<summary>Диагностика MIDI</summary><div></div><div></div><div></div>';
  panel.querySelector('header')!.after(status);
  panel.append(diagnostics, get('midi-clock-settings'));
  get('web-parts').innerHTML = '<div class="web-part" aria-hidden="true"><span>Партия</span>' +
    '<span>Out</span><span>Канал</span></div>';
  const [capability, list, traffic] = diagnostics.querySelectorAll('div');
  function capabilities() {
    capability.textContent = 'Web MIDI · ' + (typeof navigator.requestMIDIAccess === 'function' ? 'есть' : 'нет') +
      ' / Secure Context · ' + (window.isSecureContext ? 'да' : 'нет');
  }
  capabilities();
  diagnostics.addEventListener('toggle', capabilities);
  let messages = 0, clocks = 0, last = '—';
  let pendingRender = false;
  function renderTraffic() {
    pendingRender = false;
    const current = follower.transport.read(performance.now());
    traffic.textContent = 'Сообщения без Clock · ' + messages + ' / Clock F8 · ' + clocks + ' / ' +
      ('bpm' in current ? current.bpm : '—') + ' BPM · ' + last;
  }
  function sent(id: string, code: number, bytes?: number[]) {
    if (code === 0xf8) { ++clocks; follower.sentClock(); }
    else {
      ++messages;
      last = (connected.get(id)?.name || id) + ' · ' +
        (bytes ?? [code]).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
    }
    if (!panel.hidden && diagnostics.open && !pendingRender) {
      pendingRender = true;
      window.setTimeout(renderTraffic, 150);
    }
  }
  diagnostics.addEventListener('toggle', renderTraffic);
  const monitor = setupMidiMonitor(diagnostics);
  function send(port: MIDIOutput, bytes: number[], origin = 'Reset') {
    monitor.transmit(port, bytes, origin);
    sent(port.id, bytes[0], bytes);
  }
  const sync = get('web-sync');
  let authorized = false;

  const controls = parts.map((part, index) => {
    const name = part === 'pads' ? 'padboard' : part;
    const field = part === 'pads' ? document.createElement('fieldset') : get('midi-' + part + '-route');
    field.id = 'midi-' + part + '-route';
    field.className = 'web-part';
    field.hidden = false;
    field.setAttribute('aria-label', titles[index]);
    field.innerHTML = '<strong>' + titles[index] + '</strong><label><input type="checkbox" id="' + name +
      '-out" aria-label="MIDI Out ' + titles[index] + '"></label><select aria-label="Канал ' +
      titles[index] + '" id="' + name + '-channel"></select>';
    get('web-parts').append(field);
    const enabled = get(name + '-out') as HTMLInputElement;
    const channel = get(name + '-channel') as HTMLSelectElement;
    for (let i = 1; i <= 16; ++i) channel.add(new Option(String(i), String(i)));
    const choice = saved.routes?.[part];
    channel.value = String(choice && Number.isInteger(choice.channel) && choice.channel >= 1 && choice.channel <= 16
      ? choice.channel : index + 1);
    enabled.checked = choice?.enabled !== false;
    field.addEventListener('change', apply);
    return { part, channel, enabled };
  });

  function failed(id: string) {
    status.textContent = 'Потеряно MIDI-соединение. Проверьте выход и подключите устройство заново.';
    if (routes.pads?.id === id) title.textContent = 'Padboard · нет MIDI';
    if (!keepLocal() && source.read(performance.now()).state === 'playing') queueMicrotask(stopExternal);
    remember(id);
  }

  const master = new MidiMaster(source, failed, sent);
  const encoding = document.createElement('select');
  encoding.id = 'note-format';
  for (const [label, value] of [['Array','array'], ['Array + timestamp','array-ts'],
    ['Uint8Array','u8'], ['Uint8Array + timestamp','u8-ts']]) encoding.add(new Option(label, value));
  const label = document.createElement('label');
  label.append('Формат MIDI', encoding);
  const screenInfo = document.createElement('div');
  screenInfo.id = 'fullscreen-info';
  const queue = document.createElement('input');
  queue.type = 'checkbox';
  const timing = document.createElement('label');
  timing.append(queue, ' Clock с timestamps');
  diagnostics.append(screenInfo, label, timing);
  function updateTiming() {
    const device = connected.get(output ?? '');
    queue.checked = !!device && master.scheduled(device);
    queue.disabled = !device || !master.canSchedule(device) || source.read(performance.now()).state === 'playing';
  }
  queue.onchange = () => {
    const device = connected.get(output ?? '');
    if (device && source.read(performance.now()).state !== 'playing') master.useQueue(device, queue.checked);
    updateTiming();
  };
  diagnostics.addEventListener('toggle', updateTiming);
  encoding.onchange = () => {
    silence();
    monitor.setFormat(encoding.value);
    apply();
  };
  let timer: number | undefined;
  function pump(now = performance.now()) {
    window.clearTimeout(timer);
    if (!master.active || source.read(now).state !== 'playing') return;
    const delay = master.pump(now);
    timer = window.setTimeout(() => pump(), delay);
  }

  function change(event: TransportEvent, now: number) {
    master.change(event, now);
    follower.beat();
    updateTiming();
    if (diagnostics.open) renderTraffic();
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
    if (follower.external) { follower.halt(); return; }
    if (source.read(performance.now()).state === 'playing') get('transport-toggle').click();
  }
  get('midi-panic').addEventListener('click', () => {
    stopExternal();
    silence();
    const device = active;
    if (device) {
      remember(device.id);
      reset(device, pending.get(device.id)!);
    }
  });

  function eventSource(part: Part) {
    if (part === 'pads') return 'Padboard ' + (get('padboard').dataset.mode ?? '');
    const host = get(part + '-window');
    if (host.dataset.module === 'pulse') return 'Euclidean';
    if (host.dataset.module === 'harp')
      return host.querySelector('.harp-arp-toggle[aria-pressed=true]') ? 'Arp' : 'Harp';
    return 'Chords';
  }

  // Only install note routes and sync after opening the selected port. Some
  // iOS bridges expose send() alone and only support implicit opening.
  async function closeOwned(device: MIDIOutput) {
    if (!opened.delete(device) || typeof device.close !== 'function') return;
    try { await device.close(); }
    catch (error) { monitor.log('close ERROR ' + monitor.describe(device) + ' ' + String(error)); }
  }

  function selectOutput() {
    const device = connected.get(output ?? '');
    if (device && device === opening) return;
    const previous = active;
    const mustOpen = device && typeof device.open === 'function' &&
      device.connection !== 'open' && !(device === active && !device.connection);
    if (previous !== device || mustOpen) follower.resetThru();
    opening = mustOpen ? device : undefined;
    active = mustOpen ? undefined : device;
    if (!keepLocal() && !follower.external && previous && previous !== active && (flags.get(previous.id)?.transport || flags.get(previous.id)?.clock)) stopExternal();
    apply();
    if (previous && previous !== device) void closeOwned(previous);
    if (!device) {
      if (authorized && output && connected.size) status.textContent = 'Выбранный порт отключён. Обновите MIDI после подключения.';
      else if (connected.size) status.textContent = 'Выберите MIDI Output.';
      return;
    }
    if (!mustOpen) {
      if (device.connection === 'open') status.textContent = 'Порт открыт · ' + (device.name || device.id);
      else if (typeof device.open !== 'function') status.textContent = 'Подключено MIDI-выходов: ' + connected.size;
      monitor.log('Selected ' + monitor.describe(device) +
        (typeof device.open === 'function' ? '' : ' · implicit open'));
      return;
    }
    status.textContent = 'Открываем MIDI · ' + (device.name || device.id);
    monitor.log('open() ' + monitor.describe(device));
    void openSelected(device);
  }

  async function openSelected(device: MIDIOutput) {
    try {
      await device.open();
      opened.add(device);
      if (device !== opening || connected.get(output ?? '') !== device) {
        if (device !== active) void closeOwned(device);
        return;
      }
      opening = undefined;
      monitor.log('open resolved ' + monitor.describe(device));
      if (device.state === 'disconnected' || device.connection === 'pending') {
        status.textContent = 'MIDI ожидает подключения. Обновите список устройств.';
        return;
      }
      active = device;
      status.textContent = device.connection === 'open' ? 'Порт открыт · ' + (device.name || device.id) :
        'Открытие порта не подтверждено · ' + (device.name || device.id);
      apply();
    } catch (error) {
      monitor.log('open ERROR ' + monitor.describe(device) + ' ' + String(error));
      if (device !== opening) return;
      opening = undefined;
      status.textContent = 'Не удалось открыть MIDI-выход. Нажмите «Обновить MIDI».';
    }
  }

  function apply() {
    const device = active;
    if (device && pending.has(device.id)) {
      if (!follower.external && flags.get(device.id)?.transport) {
        try { send(device, [0xfc]); } catch { failed(device.id); }
      }
      reset(device, pending.get(device.id)!);
    }
    const next: typeof routes = {};
    const choices = {} as Record<Part, Choice>;
    for (const row of controls) {
      const { part, enabled, channel } = row;
      const id = output;
      choices[part] = { enabled: enabled.checked, channel: Number(channel.value) };
      const valid = device && typeof device.send === 'function';
      monitor.log('Route ' + titles[parts.indexOf(part)] + ' | ' + (device?.name || id || '—') +
        ' [' + (id || '—') + '] | Ch ' + channel.value + ' | ' + (!enabled.checked ? 'Out off' : valid ? 'OK' : 'no output'));
      if (enabled.checked && valid) next[part] = {
        id: device.id, channel: Number(channel.value), send: bytes => {
          send(device, bytes, eventSource(part));
        },
      };
    }
    if (routes.pads?.id !== next.pads?.id || routes.pads?.channel !== next.pads?.channel) releasePads();
    routes = next;
    title.textContent = routes.pads ? 'Padboard · MIDI ' + routes.pads.channel : 'Padboard · нет MIDI';
    midi.setRoutes(routes);
    const now = performance.now();
    follower.outputChanged();
    master.configure(!follower.external && device && typeof device.send === 'function' ? [device] : [], flags, now);
    pump(now);
    try { localStorage.setItem(storageKey, JSON.stringify({ routes: choices, sync: [...flags], output })); }
    catch { status.textContent = 'Настройки MIDI доступны до перезагрузки страницы.'; }
  }

  function drawSync() {
    sync.replaceChildren();
    updateTiming();
    const device = connected.get(output ?? '');
    if (!device || typeof device.send !== 'function') return;
    const config = flags.get(device.id) ?? { clock: false, transport: false };
    flags.set(device.id, config);
    for (const key of ['clock', 'transport'] as const) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = config[key];
      input.onchange = () => { config[key] = input.checked; apply(); };
      label.append(input, key === 'clock' ? ' Send Clock' : ' Send Transport');
      sync.append(label);
    }
  }

  function refresh(outputs: MIDIOutput[], accessGranted = true) {
    outputs = outputs.map(monitor.normalize);
    const next = new Map(outputs.map(p => [p.id, p]));
    const unchanged = authorized && next.size === connected.size && outputs.every(p => connected.get(p.id) === p);
    status.textContent = !accessGranted ? 'Подключите MIDI для выбора выходов.' : outputs.length
      ? 'Подключено MIDI-выходов: ' + outputs.length : 'Устройства MIDI не обнаружены.';
    if (unchanged) {
      const current = next.get(output ?? '');
      if (current && !opening && (current !== active || current.connection === 'closed' ||
          current.connection === 'pending')) selectOutput();
      else if (active) {
        if (active.connection === 'open') status.textContent = 'Порт открыт · ' + (active.name || active.id);
        monitor.log('State ' + monitor.describe(active));
        apply();
      }
      return;
    }
    monitor.log('Outputs ' + outputs.map(p => p.name + ' [' + p.id + '] ' + (p.state ?? '?')).join(', '));
    authorized = accessGranted;
    list.textContent = 'Выходы · ' + (outputs.map(p => outputName(p) + (typeof p.send === 'function' ? '' : ' · нет send()')).join(', ') || (authorized ? 'нет' : 'нет доступа'));
    for (const [id, previous] of connected) {
      if (next.get(id) === previous || id !== output) continue;
      remember(id);
      if (!keepLocal() && !follower.external && (flags.get(id)?.clock || flags.get(id)?.transport)) stopExternal();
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
    if (output === undefined && outputs.length) output = outputs.length === 1 ? outputs[0].id : '';
    port.replaceChildren(new Option(outputs.length ? 'Не выбран' : 'Нет портов', ''));
    for (const p of outputs) port.add(new Option(outputName(p), p.id));
    if (output && !connected.has(output)) port.add(new Option('Отключён · ' + output, output));
    port.disabled = !outputs.length;
    port.value = output ?? '';
    drawSync();
    selectOutput();
  }
  const follower = setupWebSync(source, monitor, () => active, send, silence, wake, () => {
    timing.hidden = follower.external;
    apply();
  });
  refresh([], false);
  return { refresh, change, failed, stopExternal, hasOutputs: () => connected.size > 0 || follower.external,
    transport: follower.transport, refreshInputs: follower.refreshInputs };
}
