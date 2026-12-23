import { mountRouting, type HardwareSession } from './vst3-routing.ts';
import { ARP_DIVISIONS, type ArpProgram } from './arpeggiator.ts';
import { DEFAULT_VELOCITY, type NoteEvent } from './instrument.ts';
import type { PadAction, RetriggerSettings } from './padboard.ts';
import type { ArpStep } from './performance-events.ts';
import type { NoteAttack } from './step-sequencer.ts';
import type { TransportSnapshot } from './transport.ts';

export const isVst3Page = () => document.querySelector('meta[name="webchordus-vst3"][content="local"]') !== null;
const editorKey = () => new URLSearchParams(location.hash.slice(1)).get('editor');
export const isVst3Editor = () => isVst3Page() && Boolean(editorKey());

type ClockPacket = {
  valid: boolean; playing: boolean; beat: number; bpm: number; at: number;
  revision: number; barRevision: number; loopOffset: number; loopStart: number;
  loopEnd: number; barStart: number; numerator: number; denominator: number;
  boundaryBeat: number; boundaryTime: number;
};
type Session = HardwareSession & {
  authorized: boolean; owner: boolean; editor: boolean; channels: number[];
  lan: boolean; url: string; homeUrl?: string; lanStatus?: string; pending: boolean; paired: boolean;
  faust?: boolean; mode?: number; takeAccepted?: boolean; retrigger?: RetriggerSettings; retriggerEdit?: number;
};

function get<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function control(panel: HTMLElement, label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  panel.append(button);
  return button;
}

const lanHints: Record<string, string> = {
  offline: 'Подключите Mac к локальной сети.',
  probing: 'Проверяем имя webchordus.local…',
  portBusy: 'Порт 8765 занят. Используйте адрес по IP.',
  nameBusy: 'Имя webchordus.local уже занято. Используйте адрес по IP.',
  unavailable: 'Bonjour или LAN недоступны. Если виден адрес по IP, используйте его.',
};
const padboardPart = 2;
const defaultChannels = [2, 3, 1];
const lanIndicatorMinimumMs = 250;

export function setupVst3Network(
  silence: (keepArpsArmed?: boolean) => void,
  transportChanged: () => void,
  arpNote: (event: NoteEvent, step?: ArpStep) => void,
  releasePadboard: () => void,
  updateRetrigger: (settings?: RetriggerSettings) => void,
) {
  const screen = get('vst3-session');
  const application = screen.closest<HTMLElement>('.instrument')!;
  const gameplay = Array.from(application.querySelectorAll<HTMLElement>(
    '[data-vst3-gameplay], .editor-pane, #chords-heading, #visual-heading, #panel-chords, #lower-window',
  ));
  for (const element of gameplay) element.dataset.vst3Gameplay = '';
  const routing = get('panel-routing');
  const settings = get<HTMLDialogElement>('vst3-settings');
  get('vst3-settings-open').addEventListener('click', () => {
    if (canPlay() && !settings.open) settings.showModal();
  });
  const panel = document.createElement('div');
  panel.className = 'vst3-connection';
  const actions = document.createElement('div');
  actions.className = 'vst3-connection-actions';
  const status = get('midi-status');
  const wifi = get<HTMLButtonElement>('vst3-wifi-open');
  const indicator = document.createElement('span');
  indicator.className = 'vst3-lan-spinner';
  indicator.setAttribute('aria-hidden', 'true');
  const statusRow = document.createElement('div');
  statusRow.className = 'vst3-connection-status';
  statusRow.append(indicator, status);
  const key = editorKey();
  const storageKey = 'webchordus-vst3-key';
  const channelSelectors = ['upper-channel', 'lower-channel', 'padboard-channel'].map(get<HTMLSelectElement>);
  let socket: WebSocket | undefined;
  let heartbeat: number | undefined;
  let retry: number | undefined;
  let suspended = false;
  let session: Session | undefined;
  let pairingScreen = false;
  let lanTimer: number | undefined;
  let lanReadyTimer: number | undefined;
  let lanStartedAt = 0;
  let lanError = '';
  let takeRequested = false;
  let latest: (ClockPacket & { received: number }) | undefined;
  let clockOffset: { value: number; rtt: number; at: number } | undefined;
  let lastMessage = 0;
  let nextId = 0;
  let retriggerEdit = 0;
  let pendingRetrigger = 0;
  let lastArp: string | undefined;
  const voices = new Map<string, number>();
  const padVoices = new Map<number, number>();
  const address = document.createElement('output');
  const fallbackAddress = document.createElement('output');
  const lanHint = document.createElement('p');
  const take = control(actions, 'Играть с этого устройства', () => {
    takeRequested = send({ type: 'take' });
    render();
  });
  const pair = control(actions, 'Подключиться', () => send({ type: 'pair' }));
  const lanRetry = control(actions, 'Включить доступ по Wi-Fi', startLan);
  const lanDisable = control(actions, 'Выключить доступ по Wi-Fi', () => {
    if (send({ type: 'lan', enabled: false })) {
      finishLanStart();
      render();
    }
  });
  wifi.addEventListener('click', () => {
    if (!session?.editor || !canPlay()) return;
    if (!session.lan || !(session.url || session.homeUrl)) return startLan();
    pairingScreen = true;
    render();
    silence();
  });
  const approve = control(actions, 'Подтвердить внешнее устройство', () => send({ type: 'approve' }));
  const reset = control(actions, 'Сбросить привязку внешнего устройства', () => send({ type: 'unpair' }));
  panel.append(statusRow, address, fallbackAddress, lanHint, actions);
  const output = document.createElement('label');
  output.textContent = 'Вывод в DAW ';
  const mode = document.createElement('select');
  for (const [value, label] of ['Только MIDI', 'Faust + MIDI', 'Только Faust'].entries()) {
    mode.add(new Option(label, String(value)));
  }
  mode.addEventListener('change', () => {
    releasePadboard();
    send({ type: 'mode', mode: Number(mode.value) });
  });
  output.append(mode);
  panel.append(output);

  let credential = key;
  if (!key) {
    try { credential = localStorage.getItem(storageKey); } catch { /* Safari may deny persistence. */ }
  }

  for (const [part, selector] of channelSelectors.entries()) {
    const fieldset = selector.closest('fieldset')!;
    fieldset.hidden = false;
    if (part !== padboardPart) fieldset.querySelector('label')!.hidden = true;
    for (let channel = 1; channel <= 16; ++channel) selector.add(new Option(String(channel), String(channel)));
    selector.value = String(defaultChannels[part]);
    selector.addEventListener('change', () => {
      if (part === padboardPart) releasePadboard();
      send({ type: 'channel', part, channel: Number(selector.value) });
    });
  }

  const hardware = mountRouting(routing, channelSelectors, send, silence);

  function send(message: Record<string, unknown>): boolean {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount > 8192) {
      socket.close();
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  function canPlay(): boolean {
    return Boolean(session?.authorized && session.owner && !pairingScreen);
  }

  function finishLanStart(error = ''): void {
    window.clearTimeout(lanTimer);
    window.clearTimeout(lanReadyTimer);
    lanTimer = undefined;
    lanReadyTimer = undefined;
    lanError = error;
  }

  function startLan(): void {
    if (!session?.editor || lanTimer !== undefined) return;
    pairingScreen = true;
    lanError = '';
    lanStartedAt = performance.now();
    lanTimer = window.setTimeout(() => {
      finishLanStart('Сервер не сообщил адрес. Повторите попытку.');
      render();
    }, 5000);
    render();
    silence();
    if (!send({ type: 'lan', enabled: true })) {
      finishLanStart('Связь с VST3 потеряна. Повторите попытку после подключения.');
      render();
    }
  }

  function acceptLanAddress(): void {
    const remaining = lanIndicatorMinimumMs - (performance.now() - lanStartedAt);
    if (lanTimer === undefined || remaining <= 0) {
      finishLanStart();
    } else if (lanReadyTimer === undefined) {
      lanReadyTimer = window.setTimeout(() => {
        lanReadyTimer = undefined;
        if (!session?.lan || !(session.url || session.homeUrl)) return;
        finishLanStart();
        render();
      }, remaining);
    }
  }

  function render(): void {
    const playing = canPlay();
    const host = playing ? routing : screen;
    const changingView = application.hasAttribute('data-awaiting-vst3') === playing;
    const focused = document.activeElement;
    const atlas = application.querySelector<HTMLDialogElement>('#vst3-atlas[open]');
    const focusConnection = !playing && changingView &&
      (settings.open || atlas || gameplay.some(element => element.contains(focused)) || focused?.closest('.scale-options'));
    application.toggleAttribute('data-awaiting-vst3', !playing);
    for (const element of gameplay) element.inert = !playing;
    screen.hidden = playing;
    if (!playing) {
      if (settings.open) settings.close();
      atlas?.close();
    }
    if (panel.parentElement !== host) host.append(panel);
    if (focusConnection) get('vst3-session-heading').focus();
    take.hidden = !session?.authorized || playing;
    take.disabled = takeRequested;
    output.hidden = !playing || !session?.faust;
    mode.disabled = !playing;
    mode.value = String(session?.mode ?? 0);
    pair.hidden = Boolean(key || !session || session.authorized || session.pending);
    const startingLan = lanTimer !== undefined;
    const hasLanAddress = Boolean(session?.lan && (session.url || session.homeUrl));
    const wifiLabel = hasLanAddress ? 'Открыть подключение по Wi-Fi' : 'Включить доступ по Wi-Fi';
    wifi.hidden = !session?.editor;
    wifi.setAttribute('aria-label', wifiLabel);
    wifi.title = wifiLabel;
    wifi.classList.toggle('wifi-active', hasLanAddress);
    lanRetry.hidden = playing || !session?.editor || startingLan || hasLanAddress;
    lanRetry.textContent = lanError ? 'Повторить подключение по Wi-Fi' : 'Включить доступ по Wi-Fi';
    lanDisable.hidden = playing || !session?.editor || !session.lan || startingLan;
    approve.hidden = !session?.editor || !session.pending;
    reset.hidden = !session?.editor || !session.paired;
    const primary = playing ? undefined : [approve, pair, take, lanRetry, lanDisable].find(button => !button.hidden);
    for (const button of actions.querySelectorAll('button')) button.classList.toggle('primary', button === primary);
    if (primary && actions.firstElementChild !== primary) actions.prepend(primary);
    const localSession = session?.editor && session.lan && !startingLan ? session : undefined;
    address.textContent = localSession?.homeUrl || localSession?.url || '';
    fallbackAddress.textContent = localSession?.homeUrl ? 'По IP: ' + localSession.url : '';
    lanHint.hidden = startingLan || Boolean(lanError) || !localSession?.lanStatus || localSession.lanStatus === 'ready';
    lanHint.textContent = localSession?.lanStatus ? lanHints[localSession.lanStatus] ?? '' : '';
    fallbackAddress.hidden = !fallbackAddress.textContent;
    address.hidden = !address.textContent;
    for (const [part, selector] of channelSelectors.entries()) {
      selector.disabled = !playing;
      if (session?.channels[part] !== undefined) selector.value = String(session.channels[part]);
    }
    if (playing && session) hardware.update(session, session.mode ?? 0);
    indicator.hidden = !startingLan;
    status.textContent = startingLan ? 'Включаем доступ по Wi-Fi…'
      : lanError && !playing ? lanError
      : !session ? 'Связь с VST3…'
      : playing ? latest?.playing ? 'Транспорт DAW запущен' : 'Готово к игре'
      : session.editor && session.pending ? 'Подтвердите запрос от внешнего устройства'
      : session.editor && pairingScreen && (address.textContent || fallbackAddress.textContent)
        ? 'Откройте показанный адрес на внешнем устройстве'
      : session.authorized ? 'Управление на другом устройстве'
      : session.pending ? 'Подтвердите внешнее устройство в редакторе плагина'
      : session.paired ? 'Для этого адреса нужно заново подтвердить внешнее устройство в редакторе'
      : 'Подключите внешнее устройство';
  }

  function connect(): void {
    if (suspended || socket) return;
    const connection = new WebSocket('ws://' + location.host + '/ws');
    socket = connection;
    connection.addEventListener('open', () => {
      send({ type: 'auth', key: credential ?? '' });
      lastMessage = performance.now();
      const ping = () => {
        const at = performance.now();
        if (at - lastMessage > 3200) connection.close();
        else send({ type: 'ping', at });
      };
      ping();
      heartbeat = window.setInterval(ping, 650);
    });
    connection.addEventListener('message', event => {
      const now = performance.now();
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      lastMessage = now;
      if (message.type === 'hello') {
        const wasPlaying = canPlay();
        const outputMode = session?.mode;
        if (session && (session.mode !== message.mode ||
            session.channels[padboardPart] !== message.channels?.[padboardPart])) releasePadboard();
        session = message as Session;
        if (!session.owner || (session.retriggerEdit ?? 0) >= pendingRetrigger) {
          pendingRetrigger = 0;
          updateRetrigger(session.retrigger);
        }
        if (session.editor && session.lan) {
          if (session.url || session.homeUrl) acceptLanAddress();
          else if (lanTimer !== undefined && session.lanStatus && session.lanStatus !== 'starting' &&
                   session.lanStatus !== 'probing') {
            finishLanStart(lanHints[session.lanStatus] ?? 'Не удалось получить адрес для подключения.');
          }
        }
        if (takeRequested && session.takeAccepted && session.authorized && session.owner) {
          takeRequested = false;
          pairingScreen = false;
          finishLanStart();
        }
        if (wasPlaying !== canPlay() || outputMode !== session.mode) lastArp = undefined;
        render();
        if (wasPlaying && !canPlay()) silence();
        transportChanged();
      } else if (message.type === 'resyncArp') {
        lastArp = undefined;
        transportChanged();
      } else if (message.type === 'arpNote' && canPlay()) {
        const voice = 'native-arp:' + message.id;
        const note = message.note;
        if (message.on) {
          arpNote({ type: 'noteOn', window: 'lower', voice, note, velocity: message.velocity, timbre: 'harp' },
            { index: message.index, division: ARP_DIVISIONS[Number(message.division)], note, at: now });
        } else arpNote({ type: 'noteOff', window: 'lower', voice, note });
      } else if (message.type === 'credentials' && !key) {
        credential = message.key;
        try { localStorage.setItem(storageKey, message.key); } catch { /* Session remains active. */ }
      } else if (message.type === 'unpaired' && !key) {
        credential = null;
        if (session) session = { ...session, authorized: false, owner: false, pending: false };
        takeRequested = false;
        render();
        silence();
        try { localStorage.removeItem(storageKey); } catch { /* Nothing to remove. */ }
      } else if (message.type === 'pong') {
        const rtt = now - message.sentAt;
        if (rtt >= 0 && rtt < 2000 && (!clockOffset || rtt <= clockOffset.rtt || now - clockOffset.at > 10000)) {
          clockOffset = { value: message.at - now + rtt / 2, rtt, at: now };
        }
      } else if (message.type === 'transport') {
        hardware.clock(message.valid, message.playing, message.bpm);
        const stopped = latest?.playing && !message.playing;
        if (latest?.revision !== message.revision) lastArp = undefined;
        latest = { ...message as ClockPacket, received: now };
        if (stopped && canPlay()) silence(Boolean(message.valid));
        transportChanged();
      }
    });
    connection.addEventListener('close', () => {
      window.clearInterval(heartbeat);
      if (lanTimer !== undefined) finishLanStart('Связь с VST3 потеряна. Повторите попытку после подключения.');
      socket = undefined;
      session = undefined;
      takeRequested = false;
      lastArp = undefined;
      latest = undefined;
      clockOffset = undefined;
      pendingRetrigger = 0;
      render();
      silence();
      if (!suspended) retry = window.setTimeout(connect, 750);
    });
  }

  const transport = {
    read(now: number): TransportSnapshot {
      const clock = latest;
      if (!canPlay() || !clock) return { state: 'waiting' };
      if (!clock.valid || now - clock.received > 600) return { state: 'lost' };
      const elapsed = clockOffset ? now + clockOffset.value - clock.at : now - clock.received;
      const advance = clock.playing ? Math.max(0, Math.min(120, elapsed)) * clock.bpm / 60000 : 0;
      const inLoop = clock.loopEnd > clock.loopStart && clock.beat >= clock.loopStart && clock.beat < clock.loopEnd;
      const sourceNow = clock.at + Math.max(0, elapsed);
      const atBoundary = clock.playing && sourceNow - clock.boundaryTime < 28;
      const beat = atBoundary ? clock.boundaryBeat
        : inLoop ? Math.min(clock.beat + advance, clock.loopEnd - 1e-8) : clock.beat + advance;
      const meter = clock.numerator > 0 && clock.denominator > 0;
      const length = meter ? clock.numerator * 4 / clock.denominator : 4;
      const offset = meter ? beat - clock.barStart : beat;
      return {
        state: clock.playing ? 'playing' : 'stopped', bpm: clock.bpm, beat, revision: clock.revision,
        bars: { beat: beat + clock.loopOffset, revision: clock.barRevision, length,
          offset: ((offset % length) + length) % length,
          signature: meter ? clock.numerator + '/' + clock.denominator : '4/4' },
        ...(inLoop && { loop: { start: clock.loopStart, length: clock.loopEnd - clock.loopStart } }),
      };
    },
  };
  const voiceKey = (event: NoteEvent) => event.window + ':' + event.voice;
  const attack = (event: NoteAttack) => ({
    id: ++nextId, part: event.window === 'upper' ? 0 : 1, note: event.note, velocity: event.velocity,
  });

  window.addEventListener('pagehide', () => {
    suspended = true;
    window.clearTimeout(retry);
    finishLanStart();
    session = undefined;
    takeRequested = false;
    render();
    socket?.close();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    suspended = false;
    connect();
  });
  render();
  connect();
  return {
    transport,
    releaseTransportNotes() {
      voices.clear();
      padVoices.clear();
    },
    playPad(action: PadAction) {
      if (action.pressed) {
        if (!canPlay() || (session?.mode === 2 && !session.routes?.[padboardPart]?.hardware) || padVoices.has(action.pad)) return;
        const id = ++nextId;
        if (send({ type: 'padOn', id, pitches: action.pitches, velocity: DEFAULT_VELOCITY,
                   ...(action.drum && { drum: true }) })) {
          padVoices.set(action.pad, id);
        }
      } else {
        const id = padVoices.get(action.pad);
        if (id !== undefined && canPlay()) send({ type: 'off', id });
        padVoices.delete(action.pad);
      }
    },
    configureRetrigger(settings: RetriggerSettings) {
      if (!canPlay() || !send({ type: 'retrigger', ...settings, edit: ++retriggerEdit })) return false;
      pendingRetrigger = retriggerEdit;
      return true;
    },
    syncArp(program: ArpProgram) {
      if (!canPlay()) return;
      const signature = JSON.stringify(program);
      if (signature !== lastArp && send({ type: 'arp', ...program })) lastArp = signature;
    },
    midi: {
      play(events: readonly NoteEvent[]) {
        if (!canPlay()) return;
        for (const event of events) {
          const key = voiceKey(event);
          if (event.type === 'noteOn') {
            const note = attack(event);
            if (send({ type: 'on', ...note })) voices.set(key, note.id);
          } else {
            const id = voices.get(key);
            if (id !== undefined) send({ type: 'off', id });
            voices.delete(key);
          }
        }
      },
      silence() {
        if (session?.owner) send({ type: 'silence' });
        lastArp = undefined;
        voices.clear();
        padVoices.clear();
      },
    },
    schedule(event: NoteAttack, at: number, until: number) {
      const now = performance.now();
      const clock = transport.read(now);
      if (clock.state !== 'playing') return () => {};
      const note = attack(event);
      const beat = clock.beat + (at - now) * clock.bpm / 60000;
      const end = beat + (until - at) * clock.bpm / 60000;
      const key = voiceKey(event);
      if (send({ type: 'schedule', ...note, revision: clock.revision, beat, until: end })) voices.set(key, note.id);
      return () => {
        send({ type: 'cancel', id: note.id });
        if (voices.get(key) === note.id) voices.delete(key);
      };
    },
  };
}
