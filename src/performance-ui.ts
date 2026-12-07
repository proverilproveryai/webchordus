import {
  ROWS, STRING_COUNT, DEFAULT_VELOCITY, Instrument, nameOfPitch,
  type ModuleKind, type PlayingInput, type PlayingWindow, type SharedHarmony,
} from './instrument.ts';
import { renderKnobs } from './module-knobs.ts';
import { setupModulePicker } from './module-picker.ts';
import type { Arpeggiator } from './arpeggiator.ts';
import type { EuclideanPulse } from './euclidean-pulse.ts';
import { mountPulse } from './pulse-ui.ts';

type Dispatch = (input: PlayingInput, audioDelay?: number) => void;
type Action = (id: string) => PlayingInput;
type ModuleView = {
  releaseInputs: () => void;
  refresh: () => void;
};

const pointerEnd = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;

export function mountPlayingWindow(
  host: HTMLElement,
  slot: PlayingWindow,
  initial: ModuleKind,
  shared: SharedHarmony,
  play: (events: ReturnType<Instrument['dispatch']>, audioDelay?: number) => void,
  onHarmonyChange: () => void,
  arp: Arpeggiator | undefined,
  pulse: EuclideanPulse | undefined,
  syncArps: () => void,
  silenceAudio: () => void,
): ModuleView & { silence: (keepArpArmed?: boolean) => void } {
  const template = document.querySelector<HTMLTemplateElement>('#module-window-template')!;
  host.append(template.content.cloneNode(true));
  const main = host.querySelector<HTMLElement>('.module-main')!;
  const content = host.querySelector<HTMLElement>('.module-content')!;
  const knobs = host.querySelector<HTMLElement>('.module-knobs')!;
  const instrument = new Instrument(slot, shared);
  const picker = arp ? setupModulePicker(host, slot, select) : undefined;
  let closeParameters = () => {};
  const production = document.documentElement.hasAttribute('data-production');
  const toolbar = document.createElement('div');
  toolbar.className = 'module-toolbar';
  const pickerHost = main.querySelector('.module-picker')!;
  if (picker) toolbar.append(pickerHost);
  else {
    pickerHost.remove();
  }
  if (!picker && !production) {
    const caption = document.createElement('span');
    caption.className = 'module-name';
    caption.textContent = 'Аккорды';
    toolbar.append(caption);
  }
  main.prepend(toolbar);
  if (production) {
    const parameters = document.createElement('button');
    parameters.className = 'module-parameters';
    parameters.type = 'button';
    parameters.textContent = 'Параметры';
    knobs.id = slot + '-parameters';
    parameters.setAttribute('aria-controls', knobs.id);
    toolbar.append(parameters);
    const compact = matchMedia('(max-width: 620px), (max-height: 640px)');
    function setOpen(open: boolean): void {
      host.toggleAttribute('data-parameters', open);
      parameters.setAttribute('aria-expanded', String(open));
      parameters.textContent = open ? 'К игре' : 'Параметры';
    }
    function layout(): void {
      setOpen(false);
      (compact.matches ? main : host).append(knobs);
    }
    closeParameters = () => setOpen(false);
    parameters.addEventListener('click', () => setOpen(!host.hasAttribute('data-parameters')));
    compact.addEventListener('change', layout);
    layout();
  }
  let current = initial;
  let view = mount(initial);

  function dispatch(input: PlayingInput, delay?: number): void {
    const previousHarmony = instrument.harmony;
    play(instrument.dispatch(input), delay);
    if (instrument.harmony !== previousHarmony) onHarmonyChange();
  }

  function mount(kind: ModuleKind): ModuleView {
    picker?.showCurrent(kind);
    host.dataset.module = kind;
    if (kind === 'harp') return mountHarp(content, knobs, instrument, dispatch);
    if (kind === 'arp' && arp) return mountArpeggiator(content, knobs, instrument, arp, syncArps);
    if (kind === 'pulse' && pulse) return mountPulse(content, knobs, pulse, syncArps);
    return mountChords(content, knobs, instrument, dispatch);
  }

  function silence(keepArpArmed = false): void {
    if (keepArpArmed) {
      arp?.stop();
      pulse?.stop();
    } else {
      arp?.setArmed(false);
      pulse?.setArmed(false);
    }
    dispatch({ type: 'silence' });
    releaseInputs();
    view.refresh();
  }

  function select(next: ModuleKind): void {
    if (next === current) return;
    silence();
    silenceAudio();
    closeParameters();
    current = next;
    view = mount(current);
    syncArps();
  }

  function releaseInputs(): void {
    picker?.close();
    view.releaseInputs();
  }

  return { silence, releaseInputs, refresh: () => view.refresh() };
}

function mountArpeggiator(
  host: HTMLElement, knobs: HTMLElement, instrument: Instrument, arp: Arpeggiator, sync: () => void,
): ModuleView {
  const template = document.querySelector<HTMLTemplateElement>('#arp-module-template')!;
  host.replaceChildren(template.content.cloneNode(true));
  const button = host.querySelector<HTMLButtonElement>('.arp-toggle')!;
  const harmony = host.querySelector<HTMLOutputElement>('.harmony')!;
  const pads = host.querySelector<HTMLElement>('.arp-pads')!;
  const auto = pads.querySelector<HTMLButtonElement>('button')!;
  const pitchPads = new Map<number, HTMLButtonElement>();

  function refresh(): void {
    if (harmony.value !== instrument.harmony.label) harmony.value = instrument.harmony.label;
    button.setAttribute('aria-pressed', String(arp.armed));
    auto.setAttribute('aria-pressed', String(arp.startPitch === undefined));
    for (const [pitch, pad] of pitchPads) {
      if (arp.availableStarts.includes(pitch)) continue;
      if (document.activeElement === pad) auto.focus({ preventScroll: true });
      pad.remove();
      pitchPads.delete(pitch);
    }
    arp.availableStarts.forEach((pitch, index) => {
      let pad = pitchPads.get(pitch);
      if (!pad) {
        pad = document.createElement('button');
        pad.type = 'button';
        pad.className = 'arp-pad';
        pad.textContent = nameOfPitch(pitch);
        pad.addEventListener('click', () => selectStart(pitch));
        pitchPads.set(pitch, pad);
      }
      pad.setAttribute('aria-pressed', String(arp.startPitch === pitch));
      const next = pads.children[index + 1] ?? null;
      if (pad !== next) pads.insertBefore(pad, next);
    });
  }

  function selectStart(pitch?: number): void {
    arp.selectStart(pitch);
    sync();
    refresh();
  }

  auto.addEventListener('click', () => selectStart());
  button.addEventListener('click', () => {
    arp.setArmed(!arp.armed);
    sync();
    refresh();
  });
  const cancelKnobs = renderKnobs(knobs, arp.settings, [
    { key: 'direction', reset: 0, label: 'Направление', compactLabel: 'Ход', min: 0, max: 2, labels: ['↑', '↓', '↑↓'] },
    { key: 'octaves', reset: 1, label: 'Октавы', min: 1, max: 3 },
    { key: 'division', reset: 1, label: 'Деление', min: 0, max: 3, labels: ['1/4', '1/8', '1/16', '1/8 триоль'] },
    { key: 'gate', reset: 50, label: 'Gate, %', min: 10, max: 90 },
  ], sync);
  refresh();
  return { refresh, releaseInputs: cancelKnobs };
}

function playingButtons(dispatch: Dispatch, paint: () => void) {
  const active = new Map<string, HTMLButtonElement>();
  const timers = new Map<string, number>();
  let nextVirtualId = 0;

  function press(button: HTMLButtonElement, id: string, action: Action): void {
    if (active.has(id) || button.getAttribute('aria-disabled') === 'true') return;
    active.set(id, button);
    dispatch(action(id));
    paint();
  }

  function release(id: string): void {
    if (!active.delete(id)) return;
    window.clearTimeout(timers.get(id));
    timers.delete(id);
    dispatch({ type: 'up', id });
    paint();
  }

  function bind(button: HTMLButtonElement, action: Action, withPointer = true): void {
    if (withPointer) {
      button.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        press(button, 'p:' + event.pointerId, action);
      });
      for (const type of pointerEnd) {
        button.addEventListener(type, event => release('p:' + event.pointerId));
      }
    }

    button.addEventListener('keydown', event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (!event.repeat) press(button, 'k:' + event.code, action);
    });
    button.addEventListener('keyup', event => release('k:' + event.code));
    button.addEventListener('blur', () => {
      for (const [id, owner] of active) {
        if (owner === button && id.startsWith('k:')) release(id);
      }
    });
    button.addEventListener('click', event => {
      if (event.detail !== 0) return;
      const id = 'virtual:' + nextVirtualId++;
      press(button, id, action);
      if (active.has(id)) timers.set(id, window.setTimeout(() => release(id), 180));
    });
  }

  function releaseInputs(): void {
    for (const [id, button] of active) {
      release(id);
      if (id.startsWith('p:')) {
        const pointer = Number(id.slice(2));
        if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
      }
    }
  }

  return { bind, pressed: () => new Set(active.values()), releaseInputs };
}

function mountChords(
  host: HTMLElement, knobs: HTMLElement, instrument: Instrument, dispatch: Dispatch,
): ModuleView {
  const template = document.querySelector<HTMLTemplateElement>('#chord-module-template')!;
  host.replaceChildren(template.content.cloneNode(true));
  const matrix = host.querySelector<HTMLElement>('.matrix')!;
  const harmony = host.querySelector<HTMLOutputElement>('.harmony')!;
  const sounding = host.querySelector<HTMLOutputElement>('.chord-notes')!;
  const hold = host.querySelector<HTMLButtonElement>('.hold')!;
  const sharp = host.querySelector<HTMLButtonElement>('.sharp')!;
  const keys: { button: HTMLButtonElement; name: HTMLElement; column: number; row: number; suffix: string }[] = [];
  const controls = playingButtons(dispatch, paint);

  function paint(): void {
    const pressed = controls.pressed();
    const notes = instrument.soundingChord;
    for (const { button } of keys) {
      const active = pressed.has(button);
      const held = !active && instrument.hold && notes.length > 0 && button.classList.contains('selected');
      button.classList.toggle('active', active);
      button.classList.toggle('held', held);
      button.setAttribute('aria-pressed', String(active || held));
    }
    const readout = notes.map(note => nameOfPitch(note) + (Math.floor(note / 12) - 1)).join(' ');
    if (sounding.value !== readout) sounding.value = readout;
    sharp.setAttribute('aria-pressed', String(pressed.has(sharp)));
    hold.setAttribute('aria-pressed', String(instrument.hold));
  }

  function refresh(): void {
    const current = instrument.harmony;
    if (harmony.value !== current.label) harmony.value = current.label;
    for (const { button, name, column, row, suffix } of keys) {
      const label = nameOfPitch(instrument.roots[column]) + suffix;
      if (name.textContent !== label) {
        name.textContent = label;
        button.setAttribute('aria-label', label);
      }
      const selected = (current.column === column && Boolean(current.mask & row)) || current.slash === column;
      button.classList.toggle('selected', selected);
    }
    paint();
  }

  for (const { label, mask } of ROWS) {
    instrument.roots.forEach((_, column) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'key';
      button.dataset.row = String(mask);
      const name = document.createElement('span');
      if (column === 0) button.dataset.rowLabel = label;
      button.append(name);
      matrix.append(button);
      keys.push({ button, name, row: mask, column, suffix: label === 'Maj' ? '' : label === 'Min' ? 'm' : '7' });
      controls.bind(button, id => ({ type: 'down', id, control: { kind: 'chord', row: mask, column } }));
    });
  }
  controls.bind(sharp, id => ({ type: 'down', id, control: { kind: 'sharp' } }));
  hold.addEventListener('click', () => {
    if (instrument.hold) controls.releaseInputs();
    dispatch({ type: 'hold', enabled: !instrument.hold });
    paint();
  });
  const cancelKnobs = renderKnobs(knobs, instrument.chordSettings, [
    { key: 'octave', reset: 0, label: 'Октава', min: -2, max: 2 },
    { key: 'velocity', reset: DEFAULT_VELOCITY, label: 'Velocity', compactLabel: 'Сила', min: 1, max: 127 },
    { key: 'inversion', reset: 0, label: 'Обращение', compactLabel: 'Обр.', min: 0, max: 3, labels: ['Осн.', '1', '2', '3'] },
    { key: 'spread', reset: 0, label: 'Раскладка', compactLabel: 'Охват', min: 0, max: 1, labels: ['Обычная', 'Широкая'] },
  ], refresh);
  refresh();
  return {
    refresh,
    releaseInputs() {
      controls.releaseInputs();
      cancelKnobs();
    },
  };
}

function mountHarp(
  host: HTMLElement, knobs: HTMLElement, instrument: Instrument, dispatch: Dispatch,
): ModuleView {
  const harp = document.createElement('div');
  harp.className = 'harp';
  harp.setAttribute('role', 'group');
  harp.setAttribute('aria-label', 'Струны арфы');
  host.replaceChildren(harp);
  const strings: HTMLButtonElement[] = [];
  const pitches: { name: HTMLElement; octave: HTMLElement }[] = [];
  const active = new Map<number, number>();
  const controls = playingButtons(dispatch, paint);

  function paint(): void {
    const pressed = controls.pressed();
    const activeStrings = new Set<number>();
    for (const [pointer, string] of active) {
      if (instrument.hasStringVoice('p:' + pointer)) activeStrings.add(string);
    }
    strings.forEach((button, index) => {
      const sounding = pressed.has(button) || activeStrings.has(index);
      button.classList.toggle('active', sounding);
    });
  }

  function refresh(): void {
    strings.forEach((button, index) => {
      const note = instrument.harpNote(index);
      const label = 'Струна ' + (index + 1);
      const unavailable = note === undefined;
      const pitch = unavailable ? '' : nameOfPitch(note) + (Math.floor(note / 12) - 1);
      const { name, octave } = pitches[index];
      if (name.textContent + octave.textContent !== pitch) {
        name.textContent = unavailable ? '' : nameOfPitch(note);
        octave.textContent = unavailable ? '' : String(Math.floor(note / 12) - 1);
      }
      // Changing the tab order leaves an already focused string able to receive keyup.
      button.tabIndex = unavailable ? -1 : 0;
      button.setAttribute('aria-disabled', String(unavailable));
      button.setAttribute('aria-label', unavailable ? label + ' вне диапазона' : label + ', ' + pitch);
    });
    paint();
  }

  function stringIndex(event: PointerEvent): number {
    const rect = harp.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY >= rect.bottom || !rect.width) return -2;
    const index = Math.floor((event.clientX - rect.left) * STRING_COUNT / rect.width);
    return Math.max(-1, Math.min(STRING_COUNT, index));
  }

  function move(event: PointerEvent): void {
    const previous = active.get(event.pointerId);
    if (previous === undefined) return;
    const next = stringIndex(event);
    if (previous === next) return;
    const id = 'p:' + event.pointerId;
    if (next === -2) {
      dispatch({ type: 'up', id });
    } else if (previous < 0 || previous >= STRING_COUNT) {
      dispatch({ type: 'string', id, string: next });
    } else {
      const step = Math.sign(next - previous);
      for (let index = previous + step; index !== next + step; index += step) {
        const delay = (Math.abs(index - previous) - 1) * 0.003;
        dispatch({ type: 'string', id, string: index }, delay);
      }
    }
    active.set(event.pointerId, next);
    paint();
  }

  function release(pointer: number): void {
    if (!active.delete(pointer)) return;
    dispatch({ type: 'up', id: 'p:' + pointer });
    paint();
  }

  harp.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    harp.setPointerCapture(event.pointerId);
    active.set(event.pointerId, -2);
    move(event);
  });
  harp.addEventListener('pointermove', move);
  harp.addEventListener('touchmove', event => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
  for (const type of pointerEnd) harp.addEventListener(type, event => release(event.pointerId));

  for (let index = 0; index < STRING_COUNT; index++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'string';
    const label = document.createElement('span');
    label.className = 'string-pitch';
    const name = document.createElement('span');
    const octave = document.createElement('sup');
    label.append(name, octave);
    button.append(label);
    pitches.push({ name, octave });
    harp.append(button);
    strings.push(button);
    controls.bind(button, id => ({ type: 'string', id, string: index }), false);
  }
  const cancelKnobs = renderKnobs(knobs, instrument.harpSettings, [
    { key: 'octave', reset: 0, label: 'Октава', min: -2, max: 0 },
    { key: 'velocity', reset: DEFAULT_VELOCITY, label: 'Velocity', compactLabel: 'Сила', min: 1, max: 127 },
    { key: 'octaves', reset: 4, label: 'Октавы', min: 1, max: 4 },
    { key: 'order', reset: 0, label: 'Порядок', compactLabel: 'Ход', min: 0, max: 1, labels: ['Прямой', 'Обратный'] },
  ], refresh);
  refresh();

  function releaseInputs(): void {
    controls.releaseInputs();
    cancelKnobs();
    for (const pointer of active.keys()) {
      release(pointer);
      if (harp.hasPointerCapture(pointer)) harp.releasePointerCapture(pointer);
    }
  }

  return { refresh, releaseInputs };
}
