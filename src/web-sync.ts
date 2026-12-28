import { setupClockLog } from './clock-log.ts';
import { MidiClock } from './clock.ts';
import type { InternalTransport, TransportSource } from './transport.ts';
import type { setupMidiMonitor } from './midi-monitor.ts';

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function sameEndpoint(input: MIDIInput, output: MIDIOutput) {
  const name = (p: MIDIPort) => (p.name || '').trim().toLowerCase()
    .replace(/^(?:network|rtp-?midi) +/, '').replace(/[ _-]+(?:in|out|input|output)$/, '');
  return String(input.id) === output.id || (!!name(input) && name(input) === name(output));
}

export function setupWebSync(internal: InternalTransport, monitor: ReturnType<typeof setupMidiMonitor>,
  output: () => MIDIOutput | undefined, send: (port: MIDIOutput, bytes: number[], origin: string) => void,
  silence: (keepArpsArmed?: boolean) => void, wake: (now?: number) => void, configure: () => void) {
  const panel = get('web-outputs');
  const section = document.createElement('div');
  section.id = 'web-clock';
  section.innerHTML = `
    <label>Sync <select id="clock-mode"><option value="internal">Internal · Master</option>
      <option value="external">External · Slave</option></select></label>
    <div id="clock-lights"><span id="clock-in">Clock IN</span><span id="clock-out">Clock OUT</span></div>
    <label id="thru-label" hidden><input type="checkbox" id="clock-thru">Clock Thru</label>`;
  get('web-sync').before(section);
  const mode = get<HTMLSelectElement>('clock-mode');
  const input = get<HTMLSelectElement>('clock-port');
  const thru = get<HTMLInputElement>('clock-thru');
  const label = input.closest('label')!;
  label.firstChild!.textContent = 'MIDI Input ';
  section.firstElementChild!.after(label);
  const status = get('clock-state');
  get('clock-lights').append(status);
  const details = get<HTMLDetailsElement>('midi-clock-settings');
  const toggle = get<HTMLButtonElement>('transport-toggle');
  const tempo = get<HTMLButtonElement>('transport-tempo');
  const incoming = get('clock-in');
  const outgoing = get('clock-out');
  const progress = get<HTMLProgressElement>('clock-phase');
  const stats = get('clock-stats');
  const app = panel.closest<HTMLElement>('.instrument')!;
  app.dataset.clock = 'internal';
  let ports = new Map<string, MIDIInput>();
  let selected = '';
  let source: MIDIInput | undefined;
  let external = false;
  let clock = new MidiClock();
  let lastIn = -Infinity, lastOut = -Infinity;
  let forwarded = false;
  let running = false;
  let error = '';
  let forwarding = false;
  let timer: number | undefined;
  const trace = setupClockLog(get('midi-diagnostics'));
  const transport: TransportSource = { read: now => external ? clock.read(now) : internal.read(now) };

  const internalTitle = tempo.title + ' · Локальные доли 4/4';
  const taps: number[] = [];
  function clockActive(now: number) { return now - lastIn <= 500; }
  tempo.addEventListener('click', () => {
    const now = performance.now();
    if (!external || clockActive(now)) return;
    if (now - taps[taps.length - 1] > 2000) taps.length = 0;
    if (now <= taps[taps.length - 1]) return;
    taps.push(now);
    if (taps.length > 6) taps.shift();
    render(now);
  });

  let frame = 0;
  function beat() {
    cancelAnimationFrame(frame);
    const current = transport.read(performance.now());
    const playing = current.state === 'playing';
    const sector = 'beat' in current ? String(Math.floor(current.beat) % 4 + 1) : '1';
    if (tempo.dataset.beat !== sector) tempo.dataset.beat = sector;
    tempo.toggleAttribute('data-playing', playing);
    const value = tempo.textContent!.split(' ')[0];
    if (tempo.dataset.bpm !== value) tempo.dataset.bpm = value;
    if (playing) frame = requestAnimationFrame(beat);
  }

  function render(now: number) {
    const s = clock.snapshot(now);
    const destination = output();
    const loop = source && destination && sameEndpoint(source, destination);
    thru.disabled = !source || !destination || !!loop || !!error;
    incoming.toggleAttribute('data-on', now - lastIn < 300);
    outgoing.toggleAttribute('data-on', now - lastOut < 300);
    let bpm = s.bpm == null ? '—' : s.bpm.toFixed(1);
    const state = { waiting: 'Ожидание Clock', lost: 'Clock потерян', stopped: 'Stop', playing: 'Play' };
    status.textContent = error || (!source ? (selected ? 'Вход отключён' : 'Вход не выбран') :
      state[s.status] + ' · ' + bpm + ' BPM' + (external && loop ? ' · Thru заблокирован: тот же порт' : ''));
    if (external) {
      tempo.disabled = clockActive(now);
      tempo.title = tempo.disabled ? 'External MIDI Clock' : 'Tap Tempo';
      if (taps.length >= 3) {
        const intervals = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b);
        const mid = Math.floor(intervals.length / 2);
        const median = (intervals[mid] + intervals[Math.floor((intervals.length - 1) / 2)]) / 2;
        bpm = (60000 / median).toFixed(1);
      } else if (!tempo.disabled) bpm = taps.length ? String(taps.length) + '/3' : 'Tap';
      const display = !tempo.disabled && taps.length < 3 ? 'Tap Tempo · ' + taps.length + '/3' : bpm + ' BPM';
      if (tempo.textContent !== display) tempo.textContent = display;
      const text = s.status === 'playing' ? 'Play' : s.status === 'stopped' ? 'Stop' : 'Ext';
      if (toggle.textContent !== text) toggle.textContent = text;
    }
    if (external && tempo.dataset.bpm !== bpm) tempo.dataset.bpm = bpm;
    if (details.open) {
      progress.value = s.phase;
      stats.textContent = s.receivedTicks + ' F8 · Длинные интервалы ' + s.longGaps +
        (s.jitter === null ? '' : ' · Разброс ' + s.jitter.toFixed(1) + ' мс');
    }
  }

  function forward(byte: number, payload: number[] = []) {
    const port = output();
    if (!external || !thru.checked || !source || !port || sameEndpoint(source, port)) return;
    forwarding = true;
    try {
      send(port, [byte, ...payload], 'Thru');
      if (byte === 0xfa || byte === 0xfb) forwarded = true;
      if (byte === 0xfc) forwarded = false;
    } catch {
      thru.checked = forwarded = false;
      error = 'Ошибка Clock Thru';
    } finally { forwarding = false; }
  }

  function resetThru() {
    if (forwarded) forward(0xfc);
    forwarded = thru.checked = false;
  }

  function halt() {
    resetThru();
    if (external) {
      taps.length = 0;
      running = false;
      clock = new MidiClock();
      beat();
      lastIn = -Infinity;
      silence(true);
      wake();
    }
  }

  function checkLoss(now: number) {
    if (external && running && clock.snapshot(now).status === 'lost') {
      running = false;
      trace(selected, external, 'loss', undefined, now, now, clock);
      resetThru();
      beat();
      monitor.log('Clock IN lost · Stop');
      silence();
      wake(now);
    }
  }

  function watch() {
    if (timer !== undefined) return;
    timer = window.setInterval(() => {
      const now = performance.now();
      checkLoss(now);
      render(now);
      if (!running && now - Math.max(lastIn, lastOut) > 550) {
        window.clearInterval(timer);
        timer = undefined;
      }
    }, 60);
  }

  function receive(event: MIDIMessageEvent) {
    if (!source || forwarding || document.hidden || !event.data) return;
    const now = performance.now();
    const stamp = event.timeStamp;
    const at = Number.isFinite(stamp) && stamp > 0 && Math.abs(stamp - now) < 500 ? stamp : now;
    checkLoss(now);
    let accepted = false;
    let changed = false;
    let pulse = false;
    for (let i = 0; i < event.data.length; i++) {
      const byte = event.data[i];
      if (byte >= 0x80 && byte < 0xf0) monitor.receive(source, byte, at);
      // Song Position Pointer is sent before Continue by hosts such as Live.
      const position = byte === 0xf2 && event.data[i + 1] < 128 && event.data[i + 2] < 128;
      if (!position && ![0xf8, 0xfa, 0xfb, 0xfc].includes(byte)) continue;
      const payload = position ? [event.data[++i], event.data[++i]] : [];
      accepted = true;
      monitor.receive(source, byte, at);
      if (byte === 0xf8) {
        changed ||= external && !clockActive(now);
        lastIn = now;
        taps.length = 0;
      }
      clock.receive([{ at, bytes: [byte, ...payload] }], now);
      trace(selected, external, byte, stamp, now, at, clock);
      if (!external) continue;
      changed ||= byte !== 0xf8 || (running && !tempo.hasAttribute('data-playing'));
      forward(byte, payload);
      if (byte === 0xfc) {
        running = false;
        silence(true);
      } else if (byte === 0xfa || byte === 0xfb) running = true;
      if (byte === 0xf8) pulse = true;
      else wake(now);
    }
    if (pulse && external) wake(now);
    if (changed) { render(now); beat(); }
    if (accepted) watch();
  }

  function selectInput() {
    const next = ports.get(selected);
    if (next === source && !error && next?.connection !== 'closed') return;
    if (source) {
      halt();
      try { source.onmidimessage = null; }
      catch (reason) { monitor.log('Input detach ERROR ' + String(reason)); }
      if (next !== source && typeof source.close === 'function') {
        try { Promise.resolve(source.close()).catch(e => monitor.log('Input close ERROR ' + String(e))); }
        catch (e) { monitor.log('Input close ERROR ' + String(e)); }
      }
    }
    const now = performance.now();
    trace(selected, external, next ? 'input' : 'disconnect', undefined, now, now, clock);
    taps.length = 0;
    source = next;
    error = '';
    lastIn = -Infinity;
    clock = new MidiClock();
    if (next) {
      monitor.log('Input ' + (next.name || next.id) + ' [' + next.id + ']');
      const failed = (reason: unknown) => {
        if (source !== next) return;
        error = 'Ошибка открытия MIDI Input';
        monitor.log('Input ERROR ' + String(reason));
        halt();
        render(performance.now());
      };
      try {
        next.onmidimessage = event => { if (next === source) receive(event); };
        if (next.open && next.connection !== 'open') Promise.resolve(next.open()).catch(failed);
      } catch (reason) { failed(reason); }
    }
    render(performance.now());
  }

  function refreshInputs(inputs: MIDIInput[]) {
    ports = new Map(inputs.map(p => [String(p.id), p]));
    input.replaceChildren(new Option('Не выбран', ''));
    for (const [id, device] of ports) input.add(new Option(device.name || id, id));
    if (selected && !ports.has(selected)) input.add(new Option('Отключён · ' + selected, selected));
    input.value = selected;
    input.disabled = !ports.size;
    selectInput();
    render(performance.now());
  }
  input.onchange = () => { selected = input.value; selectInput(); };
  thru.onchange = () => {
    if (!thru.checked && forwarded) {
      thru.checked = true;
      resetThru();
    }
  };
  mode.onchange = () => {
    if (internal.read(performance.now()).state === 'playing') toggle.click();
    halt();
    clock = new MidiClock();
    external = mode.value === 'external';
    taps.length = 0;
    tempo.toggleAttribute('data-external', external);
    tempo.title = internalTitle;
    app.dataset.clock = mode.value;
    toggle.disabled = tempo.disabled = external;
    get('transport-editor').hidden = true;
    tempo.hidden = false;
    get('thru-label').hidden = !external;
    get('web-sync').hidden = external;
    toggle.textContent = 'Start';
    tempo.textContent = internal.read(performance.now()).bpm + ' BPM';
    silence(true);
    configure();
    render(performance.now());
    beat();
    wake();
  };
  details.addEventListener('toggle', () => render(performance.now()));
  tempo.title = internalTitle;
  beat();
  refreshInputs([]);
  return {
    transport, refreshInputs, halt, resetThru, beat,
    get external() { return external; },
    outputChanged: () => render(performance.now()),
    sentClock() { lastOut = performance.now(); watch(); },
  };
}
