import { setupMidiMonitor } from './midi-monitor.ts';
import { MidiMaster, type SyncFlags, type SyncOutput } from './midi-master.ts';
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
    showMode();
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
  const monitor = setupMidiMonitor(panel);
  function send(port: MIDIOutput, bytes: number[], origin = 'Reset', format = 'array') {
    const packet = format.startsWith('u8') ? new Uint8Array(bytes) : bytes;
    monitor.transmit(port, packet, origin, format.endsWith('-ts') ? performance.now() : undefined);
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
  const probe = document.createElement('div');
  probe.id = 'midi-probe';
  probe.innerHTML = `
    <label>Тестовый маршрут <select aria-label="Тестовый маршрут"></select></label>
    <label>Формат нот и Bend <select id="note-format">
      <option value="array">Array</option><option value="array-ts">Array + timestamp</option>
      <option value="u8">Uint8Array</option><option value="u8-ts">Uint8Array + timestamp</option>
    </select></label>
    <label>Канал тестовых нот <select id="test-channel"><option value="">Как в партии</option></select></label>
    <div class="probe-mode"></div>
    <label><input type="checkbox"> Clock с timestamps на этом порту</label>
    <div class="probe-actions">
      <button data-test="direct">Прямая нота 60 · 100</button><button data-test="note">Нота · 48</button><button data-test="poly">3 ноты · 96</button>
      <button data-test="bend">Pitch Bend</button>
      <button data-test="timestamp">F8 +500 мс</button><button data-test="clear">F8 + clear()</button>
    </div>
    <div role="status"></div>
    <div>Проверяйте на приёмнике. Для 24 PPQN включите Send Clock и Send Transport ниже.
    Нажмите Start → Stop → Continue → Stop. За 10 с при 120 BPM ожидается 480 F8.
    Счётчик отправки не измеряет точность.</div>`;
  diagnostics.append(probe);
  const selector = probe.querySelector('select')!;
  const encoding = probe.querySelector<HTMLSelectElement>('#note-format')!;
  const testChannel = probe.querySelector<HTMLSelectElement>('#test-channel')!;
  for (let ch = 1; ch <= 16; ch++) testChannel.add(new Option(String(ch), String(ch)));
  const report = probe.querySelector<HTMLElement>('[role=status]')!;
  const mode = probe.querySelector<HTMLElement>('.probe-mode')!;
  const queue = probe.querySelector('input')!;
  queue.onchange = () => {
    const selected = target();
    if (selected && source.read(performance.now()).state !== 'playing') master.useQueue(selected.port, queue.checked);
    showMode();
  };
  const tests = probe.querySelectorAll<HTMLButtonElement>('button');
  controls.forEach((row, i) => selector.add(new Option(titles[i], row.part)));
  let finish: (() => void) | undefined;

  function target() {
    const row = controls[selector.selectedIndex];
    const port = connected.get(row.port.value);
    return port && typeof port.send === 'function' ?
      { port: port as MIDIOutput & SyncOutput, c: Number(testChannel.value || row.channel.value) - 1 } : undefined;
  }

  function showMode() {
    const selected = target();
    queue.checked = !!selected && master.scheduled(selected.port);
    queue.disabled = !selected || !master.canSchedule(selected.port) || source.read(performance.now()).state === 'playing';
    mode.textContent = selected ? (selected.port.name || selected.port.id) + ' · Ch ' + (selected.c + 1) +
      (master.scheduled(selected.port) ? ' · clear() есть · timestamps требуют проверки'
        : ' · Clock без очереди · ' + (typeof selected.port.clear === 'function' ? 'планирование отключено' : 'нет clear()'))
      : 'Выберите доступный выход партии. Прямой тест обходит Out.';
    for (const button of tests) button.disabled = !selected || source.read(performance.now()).state === 'playing' ||
      (['timestamp', 'clear'].includes(button.dataset.test!) && !master.scheduled(selected.port));
  }
  let noteFormat = encoding.value;
  encoding.onchange = () => {
    finish?.();
    silence();
    noteFormat = encoding.value;
    monitor.log('Note format ' + noteFormat);
    apply();
  };
  selector.onchange = testChannel.onchange = () => { finish?.(); report.textContent = ''; showMode(); };
  for (const button of tests) button.onclick = () => {
    finish?.();
    const selected = target();
    if (!selected) return;
    if (source.read(performance.now()).state === 'playing') {
      report.textContent = 'Для теста остановите транспорт.';
      return;
    }
    const { port, c } = selected;
    const test = button.dataset.test;
    silence();
    if (test === 'timestamp' || test === 'clear') {
      try {
        monitor.transmit(port, [0xf8], 'Test', performance.now() + 500);
        sent(port.id, 0xf8);
        if (test === 'clear') monitor.transmit(port, null, 'Test');
        report.textContent = test === 'clear' ? 'Вызван clear(). Проверьте отсутствие F8 на входе.'
          : 'Вызов принят. Проверьте задержку F8 на входе через 500 мс.';
      } catch {
        master.fallback(port);
        report.textContent = 'Ошибка timestamps или clear(). Clock без очереди.';
        showMode();
      }
      return;
    }
    const notes = test === 'poly' ? [60, 64, 67] : [60];
    const velocity = test === 'direct' ? 100 : test === 'note' ? 48 : 96;
    const format = origin === 'Reset' ? 'array' : encoding.value;
    const direct = (bytes: number[]) => send(port, bytes, 'Test', format);
    const release = () => {
      window.clearTimeout(timeout);
      finish = undefined;
      const off = notes.map(n => [0x80 + c, n, 0]);
      if (test === 'bend') off.push([0xe0 + c, 0, 64]);
      for (const packet of off) {
        try { direct(packet); }
        catch { report.textContent = 'Ошибка отпускания. Нажмите Panic.'; failed(port.id); }
      }
    };
    const timeout = window.setTimeout(release, 450);
    finish = release;
    try {
      for (const n of notes) direct([0x90 + c, n, velocity]);
      if (test === 'bend') direct([0xe0 + c, 0, 96]);
      report.textContent = 'Вызов принят. Проверьте звучание и отпускание на устройстве.';
    } catch {
      release();
      report.textContent = 'Ошибка отправки ' + button.textContent;
    }
  };
  window.addEventListener('blur', () => finish?.());
  window.addEventListener('pagehide', () => finish?.());
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish?.(); });
  diagnostics.addEventListener('toggle', () => { if (!diagnostics.open) finish?.(); });
  let timer: number | undefined;
  function pump(now = performance.now()) {
    window.clearTimeout(timer);
    if (!master.active || source.read(now).state !== 'playing') return;
    const delay = master.pump(now);
    timer = window.setTimeout(() => pump(), delay);
  }

  function change(event: TransportEvent, now: number) {
    finish?.();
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
    finish?.();
    stopExternal();
    silence();
    for (const [id, port] of connected) {
      remember(id);
      reset(port, pending.get(id)!);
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

  function apply() {
    finish?.();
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
      const valid = device && typeof device.send === 'function';
      monitor.log('Route ' + titles[parts.indexOf(part)] + ' | ' + (device?.name || id || '—') +
        ' [' + (id || '—') + '] | Ch ' + channel.value + ' | ' + (!enabled.checked ? 'Out off' : valid ? 'OK' : 'no output'));
      if (enabled.checked && valid) next[part] = {
        id: device.id, channel: Number(channel.value), send: bytes => {
          send(device, bytes, eventSource(part), noteFormat);
        },
      };
    }
    if (routes.pads?.id !== next.pads?.id || routes.pads?.channel !== next.pads?.channel) releasePads();
    routes = next;
    showMode();
    title.textContent = routes.pads ? 'Padboard · MIDI ' + routes.pads.channel : 'Padboard · нет MIDI';
    midi.setRoutes(routes);
    const now = performance.now();
    master.configure([...connected.values()].filter(p => typeof p.send === 'function'), flags, now);
    pump(now);
    try { localStorage.setItem(storageKey, JSON.stringify({ routes: choices, sync: [...flags], shared })); }
    catch { status.textContent = 'Настройки MIDI доступны до перезагрузки страницы.'; }
  }

  setupMidiRouting(value => { shared = value; apply(); });
  for (const b of get('midi-routing').querySelectorAll<HTMLButtonElement>('button')) {
    b.setAttribute('aria-pressed', String(shared === (b.dataset.value === 'shared')));
  }

  function refresh(outputs: MIDIOutput[], accessGranted = true) {
    outputs = outputs.map(monitor.normalize);
    const next = new Map(outputs.map(p => [p.id, p]));
    const unchanged = authorized && next.size === connected.size && outputs.every(p => connected.get(p.id) === p);
    status.textContent = !accessGranted ? 'Подключите MIDI для выбора выходов.' : outputs.length
      ? 'Подключено MIDI-выходов: ' + outputs.length : 'Устройства MIDI не обнаружены.';
    if (unchanged) { midi.setRoutes(routes); showMode(); return; }
    finish?.();
    monitor.log('Outputs ' + outputs.map(p => p.name + ' [' + p.id + '] ' + (p.state ?? '?')).join(', '));
    authorized = accessGranted;
    list.textContent = 'Выходы · ' + (outputs.map(p => outputName(p) + (typeof p.send === 'function' ? '' : ' · нет send()')).join(', ') || (authorized ? 'нет' : 'нет доступа'));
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
      if (typeof p.send !== 'function') continue;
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
