import { setupWebOutputs } from './web-outputs.ts';
import { MidiClock } from './clock.ts';
import { MidiOutput, type MidiRoute } from './midi.ts';
import { PLAYING_WINDOWS, type PlayingWindow } from './instrument.ts';
import { isLivePage, setupLiveNetwork } from './live-network.ts';
import type { LiveSessionChanged } from './live-session.ts';
import { setupMidiRouting } from './midi-routing.ts';
import type { TransportSource } from './transport.ts';
import { setupInternalTransport } from './internal-clock-ui.ts';

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const selected = <P extends MIDIPort>(ports: ReadonlyMap<string, P> | undefined, id: string) => {
  const port = ports?.get(id);
  return port?.state === 'connected' ? port : undefined;
};

export function setupMidiPanel(
  silence: (keepArpsArmed?: boolean) => void,
  transportChanged: (now?: number) => void,
  sessionChanged: LiveSessionChanged,
  releasePads: () => void,
  keepLocal?: () => boolean,
): { midi: MidiOutput; transport: TransportSource; stopExternal?: () => void; hasOutputs?: () => boolean } {
  const button = get<HTMLButtonElement>('midi-enable');
  const status = get('midi-status');
  if (isLivePage()) {
    get('back-to-standalone').hidden = new URLSearchParams(location.search).get('from') !== 'pages';
    return setupLiveNetwork(silence, transportChanged, sessionChanged);
  }
  const pages = !!document.querySelector('[data-web-pads]');
  let web: ReturnType<typeof setupWebOutputs> | undefined;
  const transport = setupInternalTransport((now, event) => {
    web?.change(event, now);
    transportChanged(now);
  });
  const upperRoute = get('midi-upper-route');
  const lowerRoute = get('midi-lower-route');
  const primaryLabel = get('midi-primary-label');
  const clockSettings = get('midi-clock-settings');
  const clockPort = get<HTMLSelectElement>('clock-port');
  const clockMonitor = get('clock-monitor');
  const clockState = get('clock-state');
  const clockPhase = get<HTMLProgressElement>('clock-phase');
  const clockStats = get('clock-stats');
  const ports = { upper: get<HTMLSelectElement>('upper-port'), lower: get<HTMLSelectElement>('lower-port') };
  const channels = { upper: get<HTMLSelectElement>('upper-channel'), lower: get<HTMLSelectElement>('lower-channel') };
  let access: MIDIAccess | undefined;
  let source: MIDIInput | undefined;
  let shared = false;
  let clock = new MidiClock();
  let monitorTimer: number | undefined;

  const midi = new MidiOutput(id => {
    if (web) return web.failed(id);
    for (const slot of PLAYING_WINDOWS) {
      if (ports[slot].value === id) ports[slot].value = '';
    }

    status.textContent = 'Связь с MIDI-выходом прервана.';
  });

  if (pages) web = setupWebOutputs(midi, transport, silence, releasePads, transportChanged, keepLocal);

  function renderClock(): void {
    const sample = clock.snapshot(performance.now());
    const labels = { waiting: 'Ожидание Clock', playing: 'Воспроизведение', stopped: 'Остановлено', lost: 'Сигнал Clock потерян' };
    clockState.textContent = labels[sample.status] + (sample.bpm === null ? '' : ' · ' + sample.bpm.toFixed(1) + ' BPM')
      + (sample.status === 'playing' ? ' · Доля ' + sample.quarter : '');
    clockPhase.value = sample.status === 'playing' ? sample.phase : 0;
    clockStats.textContent = sample.receivedTicks === 0 ? ''
      : 'Импульсы ' + sample.receivedTicks + ' · Длинные интервалы ' + sample.longGaps
        + (sample.jitter === null ? '' : ' · Разброс ' + sample.jitter.toFixed(1) + ' мс');
  }

  function showClock(enabled: boolean): void {
    clock = new MidiClock();
    clockMonitor.hidden = !enabled;
    window.clearInterval(monitorTimer);
    monitorTimer = enabled ? window.setInterval(renderClock, 100) : undefined;
    renderClock();
  }

  function selectInput(id: string): void {
    const next = selected(access?.inputs, id);
    if (source === next) return;
    if (source) source.onmidimessage = null;
    source = next;
    showClock(Boolean(source));
    if (source) {
      source.onmidimessage = event => {
        if (!event.data) return;
        clock.receive([{ at: event.timeStamp, bytes: Array.from(event.data) }], performance.now());
        renderClock();
      };
    }
  }

  function routeFor(slot: PlayingWindow): MidiRoute | undefined {
    const port = selected(access?.outputs, ports[slot].value);
    if (port) return { id: port.id, channel: Number(channels[slot].value), send: bytes => port.send(bytes) };
  }

  function applyRoutes(): void {
    const upper = routeFor('upper');
    lowerRoute.hidden = shared;
    primaryLabel.textContent = shared ? 'Оба окна' : 'Верхнее окно';
    midi.setRoutes({ upper, lower: shared ? upper : routeFor('lower') });
  }

  function populate<P extends MIDIPort>(dropdown: HTMLSelectElement, values: readonly P[], initial?: string): void {
    const id = dropdown.value;
    dropdown.replaceChildren(new Option('Не выбран', ''));
    for (const port of values) dropdown.add(new Option(port.name || port.id, port.id));
    dropdown.value = values.some(port => port.id === id) ? id : initial ?? '';
  }

  function updatePorts(initial = false): void {
    // iOS bridges may expose arrays or forEach only, and omit MIDIPort.state.
    const outputs: MIDIOutput[] = [];
    const outputMap = access?.outputs;
    if (!outputMap) throw new Error('Missing MIDI outputs');
    const add = (port: MIDIOutput) => {
      if (port.state !== 'disconnected') outputs.push(port);
    };
    if (typeof outputMap.forEach === 'function') outputMap.forEach(add);
    else for (const port of outputMap.values()) add(port);
    if (web) {
      const inputs: MIDIInput[] = [];
      const map = access?.inputs;
      if (map) {
        const addInput = (input: MIDIInput) => { if (input.state !== 'disconnected') inputs.push(input); };
        if (typeof map.forEach === 'function') map.forEach(addInput);
        else if (typeof map.values === 'function') for (const input of map.values()) addInput(input);
      }
      web.refreshInputs(inputs);
      web.refresh(outputs);
      return;
    }
    for (const slot of PLAYING_WINDOWS) {
      populate(ports[slot], outputs, initial && outputs.length === 1 ? outputs[0].id : undefined);
    }
    const inputMap = access?.inputs;
    clockSettings.hidden = !inputMap || typeof inputMap.values !== 'function' || typeof inputMap.get !== 'function';
    const inputs = !inputMap || clockSettings.hidden ? [] : Array.from(inputMap.values()).filter(p => p.state === 'connected');
    populate(clockPort, inputs);
    if (!clockSettings.hidden) selectInput(clockPort.value);
    else if (source) { source.onmidimessage = null; source = undefined; showClock(false); }
    if (!web) {
      status.textContent = outputs.length ? '' : 'MIDI-выходы не найдены.';
      applyRoutes();
    }
  }

  if (!web) for (const slot of PLAYING_WINDOWS) {
    for (let channel = 1; channel <= 16; channel++) channels[slot].add(new Option(String(channel), String(channel)));
    channels[slot].value = slot === 'upper' ? '1' : '2';
    channels[slot].addEventListener('change', applyRoutes);
    ports[slot].addEventListener('change', applyRoutes);
  }
  if (!web) clockPort.addEventListener('change', () => selectInput(clockPort.value));

  button.hidden = typeof navigator.requestMIDIAccess !== 'function';
  if (pages && button.hidden) status.textContent = window.isSecureContext
    ? 'Web MIDI недоступен в этом браузере. Каналы можно настроить без подключения.' : 'Для Web MIDI откройте HTTPS или localhost.';

  // A wrapper can inject the bridge after the launcher has already opened.
  if (web) get('tab-midi').addEventListener('click', () => {
    if (button.hidden && typeof navigator.requestMIDIAccess === 'function') {
      button.hidden = false;
      status.textContent = 'Подключите MIDI для выбора выходов.';
    }
  });

  function refreshWeb() {
    try { updatePorts(); }
    catch {
      web?.refreshInputs([]);
      web?.refresh([]);
      status.textContent = 'Не удалось прочитать MIDI-выходы. Повторите подключение.';
    }
  }

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const next = await navigator.requestMIDIAccess();
      if (web && access && access !== next) {
        access.removeEventListener?.('statechange', refreshWeb);
        if (access.onstatechange === refreshWeb) access.onstatechange = null;
      }
      const changed = access !== next;
      access = next;
      if (web) {
        if (changed) {
          if (typeof access.addEventListener === 'function') access.addEventListener('statechange', refreshWeb);
          else try { access.onstatechange = refreshWeb; } catch { /* Manual refresh remains available. */ }
        }
        refreshWeb();
        button.textContent = 'Обновить MIDI';
        button.disabled = false;
        return;
      }
      access.addEventListener('statechange', () => updatePorts());
      clockSettings.hidden = false;
      if (!web) upperRoute.hidden = false;
      if (!web) setupMidiRouting(value => {
        shared = value;
        applyRoutes();
      });
      button.hidden = true;
      updatePorts(true);
    } catch (error) {
      status.textContent = web && ['SecurityError', 'NotAllowedError'].includes((error as Error)?.name)
        ? 'Доступ к MIDI запрещён. Проверьте разрешения сайта и повторите подключение.'
        : 'Не удалось получить доступ к MIDI.';
      button.disabled = false;
    }
  });
  return { midi, transport: web?.transport ?? transport, stopExternal: web?.stopExternal, hasOutputs: web?.hasOutputs };
}
