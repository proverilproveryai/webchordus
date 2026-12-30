import { MODES, nameOfPitch, type ScaleMode } from './instrument.ts';
import { createKnob } from './module-knobs.ts';
import { rhythmFamilies, rhythmNames } from './pad-rhythms.ts';

type PadMode = 'drum' | 'chord';
export type PadAction = { pad: number } & (
  { pressed: true; pitches: readonly number[]; drum: boolean } | { pressed: false }
);
export type RetriggerSettings = { enabled: boolean; rhythm: number; velocity: number; depth: number; seed: number };
export const defaultRetrigger: RetriggerSettings = { enabled: false, rhythm: 2, velocity: 0, depth: 50, seed: 1 };
type Point = { x: number; y: number };
type PadLabel = { text: string; pitches: readonly number[]; degree?: string };
const degrees = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'I↑'];
const drumColors = ['#003ba4', '#386052', '#754917', '#71416c', '#285c7a', '#8a4136'];
const drumMinOctave = -2;
const drumMaxOctave = 8;

const octaveOf = (pitch: number) => Math.floor(pitch / 12) - 2;
const noteWithOctave = (pitch: number) => nameOfPitch(pitch) + octaveOf(pitch);
const matrixOf = (position: number) => Math.floor(position / 32) * 2 + Math.floor(position % 8 / 4);
// DOM quadrants are top-left first. MIDI banks start at the bottom left.
const bankOrder = [2, 3, 0, 1];
const matrixStart = (matrix: number, octave: number) => (octave + 2) * 12 + bankOrder.indexOf(matrix) * 16;

export function drumNote(position: number, octave: number): number {
  const rowFromBottom = 3 - Math.floor(position / 8) % 4;
  return matrixStart(matrixOf(position), octave) + rowFromBottom * 4 + position % 4;
}

function chordLabels(tonic: number, mode: ScaleMode, degree: number): PadLabel[] {
  const intervals = MODES[mode].intervals;
  const pitches = [0, 2, 4, 6].map(interval => {
    const position = degree + interval;
    return 60 + tonic + intervals[position % intervals.length] + 12 * Math.floor(position / intervals.length);
  });
  const [root, third, fifth, seventh] = pitches;
  const quality = fifth - root === 6 ? 'dim' : fifth - root === 8 ? '+' : third - root === 3 ? 'm' : '';
  const triad = nameOfPitch(root) + quality;
  const seventhSuffix = quality === 'dim' ? 'm7♭5' : quality + (seventh - root === 11 ? 'maj7' : '7');
  return [
    { text: triad, pitches: [root, third, fifth], degree: degrees[degree] },
    { text: nameOfPitch(root) + seventhSuffix, pitches },
    { text: triad + '/' + nameOfPitch(third), pitches: [third, fifth, root + 12] },
    { text: triad + '/' + nameOfPitch(fifth), pitches: [fifth, root + 12, third + 12] },
    ...pitches.map(pitch => ({ text: nameOfPitch(pitch), pitches: [pitch] })),
  ];
}

export function mountPadboard(
  application: HTMLElement,
  leaveScore: () => void,
  play: (action: PadAction) => void,
  configureRetrigger: (settings: RetriggerSettings) => boolean,
) {
  const panel = application.querySelector<HTMLElement>('#padboard')!;
  const grid = panel.querySelector<HTMLElement>('.padboard-grid')!;
  const views = [
    application.querySelector<HTMLButtonElement>('#instrument-score-view')!,
    application.querySelector<HTMLButtonElement>('#instrument-pads-view')!,
  ];
  const score = application.querySelectorAll<HTMLElement>(
    '#chords-heading, .sections, #panel-chords, .editor-pane, #lower-window',
  );
  const layoutControls = panel.querySelector<HTMLElement>('.padboard-layout')!;
  const layoutButtons = layoutControls.querySelectorAll<HTMLButtonElement>('[data-pad-layout]');
  const bankControls = panel.querySelector<HTMLElement>('.padboard-banks')!;
  const bankName = panel.querySelector<HTMLElement>('#bank-name')!;
  const bankRange = panel.querySelector<HTMLOutputElement>('#bank-range')!;
  const bankButtons = bankOrder.map((matrix, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (singleBank && bank === matrix) return;
      release();
      singleBank = true;
      bank = matrix;
      layout();
    });
    button.textContent = 'ABCD'[index];
    bankControls.append(button);
    return { button, matrix };
  });
  const modeButtons = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-pad-mode]'));
  const chordTools = panel.querySelector<HTMLElement>('#padboard-chord-octave')!;
  const octave = createKnob({
    label: 'Октава аккордов', min: -2, max: 2, reset: 0,
    format: value => value > 0 ? '+' + value : String(value),
  }, 0, () => {}); // Read once per attack so held voices retain their original pitches.
  chordTools.append(octave.element);
  const drumTools = panel.querySelector<HTMLElement>('.padboard-map')!;
  const octaveLabel = panel.querySelector<HTMLOutputElement>('#padboard-octave')!;
  const octaveDown = panel.querySelector<HTMLButtonElement>('#padboard-octave-down')!;
  const octaveUp = panel.querySelector<HTMLButtonElement>('#padboard-octave-up')!;
  const toggleRetrigger = panel.querySelector<HTMLButtonElement>('#padboard-retrigger-toggle')!;
  const rhythmValue = panel.querySelector<HTMLOutputElement>('#padboard-rhythm-value')!;
  const rhythm = panel.querySelector<HTMLInputElement>('#padboard-rhythm')!;
  const encoder = panel.querySelector<HTMLElement>('.padboard-encoder')!;
  const dial = encoder.querySelector<HTMLElement>('.knob-dial')!;
  const rhythmIndex = encoder.querySelector<HTMLElement>('#rhythm-index')!;
  const families = panel.querySelectorAll<HTMLButtonElement>('.padboard-families button');
  let family = 0;
  const choices = [defaultRetrigger.rhythm, 7, 8];
  const velocities = panel.querySelectorAll<HTMLButtonElement>('[data-pad-velocity]');
  const depth = panel.querySelector<HTMLInputElement>('#padboard-depth')!;
  const depthValue = panel.querySelector<HTMLOutputElement>('#padboard-depth-value')!;
  const reseed = panel.querySelector<HTMLButtonElement>('#padboard-reseed')!;
  let settings = defaultRetrigger;
  let settingsTimer: number | undefined;
  let lastSent = -Infinity;
  let mode: PadMode = 'drum';
  let singleBank = false;
  let bank = bankOrder[0];
  let drumOctave = 1;
  let tonic = 0;
  let scale: ScaleMode = 'ionian';
  let focusedPad = 56;
  let labels: PadLabel[];
  const held = new Map<string, number>();
  const pointers = new Map<number, Point>();
  const pads = Array.from({ length: 64 }, (_, position) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.pad = String(position);
    button.className = 'padboard-pad';
    button.tabIndex = position === focusedPad ? 0 : -1;
    return button;
  });
  const matrices = Array.from({ length: 4 }, (_, index) => {
    const root = document.createElement('section');
    root.className = 'padboard-matrix';
    const range = document.createElement('h3');
    range.dataset.bank = 'ABCD'[bankOrder.indexOf(index)];
    range.id = 'padboard-matrix-range-' + index;
    root.setAttribute('aria-labelledby', range.id);
    const cells = document.createElement('div');
    cells.className = 'padboard-matrix-pads';
    root.append(range, cells);
    return { root, range, cells };
  });
  const heldBy = (position: number) => Array.from(held.values()).includes(position);
  const numberOf = (position: number) => (7 - Math.floor(position / 8)) * 8 + position % 8 + 1;
  function layout(): void {
    panel.dataset.mode = grid.dataset.mode = mode;
    const bankView = mode === 'drum' && singleBank;
    chordTools.hidden = mode !== 'chord';
    drumTools.hidden = mode !== 'drum';
    application.toggleAttribute('data-padboard-drum', !panel.hidden && mode === 'drum');
    panel.toggleAttribute('data-single-bank', bankView);
    for (const button of layoutButtons) {
      button.setAttribute('aria-pressed', String((button.dataset.padLayout === 'bank') === singleBank));
    }
    if (mode === 'drum') {
      for (const [position, button] of pads.entries()) {
        const cells = matrices[matrixOf(position)].cells;
        if (button.parentElement !== cells) cells.append(button);
      }
      grid.replaceChildren(...(bankView ? [matrices[bank].root] : matrices.map(matrix => matrix.root)));
    } else {
      grid.replaceChildren(...pads);
    }
    showLabels();
  }

  function showLabels(): void {
    const drum = mode === 'drum';
    labels = drum
      ? pads.map((_, position) => {
        const pitch = drumNote(position, drumOctave);
        return pitch <= 127 ? { text: noteWithOctave(pitch), pitches: [pitch] } : { text: 'За пределами MIDI', pitches: [] };
      })
      : Array.from({ length: 8 }, (_, row) => chordLabels(tonic, scale, 7 - row)).flat();
    if (drum) {
      octaveLabel.value = 'C' + drumOctave;
      octaveDown.disabled = drumOctave === drumMinOctave;
      octaveUp.disabled = drumOctave === drumMaxOctave;
      const outOfRange = (index: number) => matrixStart(index, drumOctave) > 127;
      if (singleBank && outOfRange(bank)) {
        bank = bankOrder[0]; // The lowest bank always has at least one playable pitch.
        grid.replaceChildren(matrices[bank].root);
      }
      matrices.forEach(({ root, range }, index) => {
        const start = matrixStart(index, drumOctave);
        range.textContent = start <= 127 ? noteWithOctave(start) + '–' + noteWithOctave(Math.min(start + 15, 127)) : 'За пределами MIDI';
        const color = (octaveOf(start) - drumMinOctave) % drumColors.length;
        root.style.setProperty('--drum-octave-color', drumColors[color]);
        root.toggleAttribute('data-out-of-range', start > 127);
      });
      bankName.textContent = singleBank ? 'Банк ' + 'ABCD'[bankOrder.indexOf(bank)] : 'Все банки';
      const first = matrixStart(bankOrder[0], drumOctave);
      bankRange.value = singleBank ? matrices[bank].range.textContent!
        : noteWithOctave(first) + '–' + noteWithOctave(Math.min(127, first + 63));
      for (const { button, matrix } of bankButtons) {
        const range = matrices[matrix].range.textContent!;
        button.setAttribute('aria-label', 'Банк ' + button.textContent + ' · ' + range);
        button.setAttribute('aria-pressed', String(singleBank && bank === matrix));
        button.disabled = outOfRange(matrix);
      }
    }
    for (const [position, button] of pads.entries()) {
      const { text, degree, pitches } = labels[position];
      button.textContent = drum ? '' : text;
      button.disabled = pitches.length === 0;
      button.toggleAttribute('data-chord', !drum && pitches.length > 1);
      button.toggleAttribute('data-tonic', !drum && pitches.length === 1 && pitches[0] % 12 === tonic);
      if (degree) {
        const label = document.createElement('span');
        label.className = 'padboard-degree';
        label.textContent = degree;
        button.prepend(label);
      }
      button.setAttribute('aria-label', degree ? degree + ' · ' + text : text);
    }
    pads[focusedPad].tabIndex = -1;
    if (pads[focusedPad].disabled || !grid.contains(pads[focusedPad])) {
      focusedPad = pads.findIndex(button => !button.disabled && grid.contains(button));
    }
    pads[focusedPad].tabIndex = 0;
  }

  function press(key: string, position: number): void {
    if (held.has(key) || labels[position].pitches.length === 0) return;
    const alreadyHeld = heldBy(position);
    held.set(key, position);
    if (alreadyHeld) return;
    pads[position].dataset.pressed = '';
    const notes = labels[position].pitches;
    const pitches = mode === 'chord' && notes.length > 1
      ? notes.map(note => note + octave.value * 12)
      : notes;
    play({ pad: numberOf(position), pitches, pressed: true, drum: mode === 'drum' });
  }

  function releaseInput(key: string): void {
    const position = held.get(key);
    if (position === undefined) return;
    held.delete(key);
    if (heldBy(position)) return;
    delete pads[position].dataset.pressed;
    play({ pad: numberOf(position), pressed: false });
  }

  function endPointer(pointer: number): void {
    pointers.delete(pointer);
    releaseInput('pointer:' + pointer);
    if (grid.hasPointerCapture(pointer)) grid.releasePointerCapture(pointer);
  }

  function release(): void {
    cancelEncoder();
    octave.cancelDrag();
    for (const pointer of pointers.keys()) endPointer(pointer);
    for (const key of held.keys()) releaseInput(key);
  }

  function enterPad(pointer: number, x: number, y: number): void {
    const target = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>('[data-pad]');
    const position = target && grid.contains(target) && !target.disabled ? Number(target.dataset.pad) : undefined;
    const key = 'pointer:' + pointer;
    if (held.get(key) === position) return;
    releaseInput(key);
    if (position !== undefined) press(key, position);
  }

  grid.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    grid.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const target = (event.target as Element).closest<HTMLButtonElement>('[data-pad]');
    if (target && !target.disabled) press('pointer:' + event.pointerId, Number(target.dataset.pad));
  });

  grid.addEventListener('pointermove', event => {
    let previous = pointers.get(event.pointerId);
    if (!previous) return;
    const bounds = pads[focusedPad].getBoundingClientRect();
    const stride = Math.max(1, Math.min(bounds.width, bounds.height) / 3);
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const { clientX: x, clientY: y } of [...samples, event]) {
      const dx = x - previous.x;
      const dy = y - previous.y;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / stride));
      for (let step = 1; step <= steps; ++step) {
        enterPad(event.pointerId, previous.x + dx * step / steps, previous.y + dy * step / steps);
      }
      previous = { x, y };
    }
    pointers.set(event.pointerId, previous);
  });

  for (const type of ['pointerup', 'pointercancel'] as const) {
    grid.addEventListener(type, event => endPointer(event.pointerId));
  }
  grid.addEventListener('lostpointercapture', event => {
    if (event.target === grid) endPointer(event.pointerId);
  });
  grid.addEventListener('contextmenu', event => event.preventDefault());
  grid.addEventListener('touchmove', event => { if (event.cancelable) event.preventDefault(); }, { passive: false });

  let drag: { pointer: number; y: number } | undefined;
  function cancelEncoder() {
    if (!drag) return;
    const { pointer } = drag;
    drag = undefined;
    if (encoder.hasPointerCapture(pointer)) encoder.releasePointerCapture(pointer);
  }
  families.forEach((button, index) => button.addEventListener('click', () => {
    cancelEncoder();
    family = index;
    changeRetrigger({ rhythm: choices[index] });
  }));
  function selectRhythm(index: number) {
    const id = rhythmFamilies[family][index];
    if (id !== undefined && id !== settings.rhythm) changeRetrigger({ rhythm: id });
  }
  rhythm.addEventListener('input', () => selectRhythm(rhythm.valueAsNumber));
  encoder.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    encoder.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, y: event.clientY };
  });
  encoder.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.pointer) return;
    const delta = drag.y - event.clientY;
    // A fresh threshold after each detent prevents jitter and catch-up jumps.
    if (Math.abs(delta) < 20) return;
    drag.y = event.clientY;
    selectRhythm(rhythm.valueAsNumber + Math.sign(delta));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    encoder.addEventListener(type, event => {
      if (event.pointerId === drag?.pointer) cancelEncoder();
    });
  }

  function showRetrigger(): void {
    toggleRetrigger.setAttribute('aria-pressed', String(settings.enabled));
    choices[family] = settings.rhythm;
    rhythmValue.value = rhythmNames[settings.rhythm];
    families.forEach((button, i) => button.setAttribute('aria-pressed', String(i === family)));
    const ids = rhythmFamilies[family];
    const index = ids.indexOf(settings.rhythm);
    rhythm.max = String(ids.length - 1);
    rhythm.value = String(index);
    rhythm.setAttribute('aria-valuetext', rhythmValue.value);
    rhythmIndex.textContent = (index + 1) + ' / ' + ids.length;
    dial.style.setProperty('--angle', (-135 + 270 * index / (ids.length - 1)) + 'deg');
    for (const button of velocities) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.padVelocity) === settings.velocity));
    }
    depth.value = String(settings.depth);
    depthValue.value = depth.value + '%';
    depth.disabled = settings.velocity === 0;
    reseed.disabled = depth.disabled || settings.depth === 0;
  }

  function sendRetrigger(): void {
    window.clearTimeout(settingsTimer);
    settingsTimer = undefined;
    if (configureRetrigger(settings)) lastSent = performance.now();
  }

  function changeRetrigger(change: Partial<RetriggerSettings>, continuous = false): void {
    settings = { ...settings, ...change };
    showRetrigger();
    const delay = 32 - (performance.now() - lastSent);
    if (!continuous || delay <= 0) sendRetrigger();
    else if (settingsTimer === undefined) settingsTimer = window.setTimeout(sendRetrigger, delay);
  }

  toggleRetrigger.addEventListener('click', () => changeRetrigger({ enabled: !settings.enabled }));
  for (const button of velocities) {
    button.addEventListener('click', () => changeRetrigger({ velocity: Number(button.dataset.padVelocity) }));
  }
  function bindDepth(slider: HTMLInputElement, thumb: number): void {
    function select(value: number): void {
      if (settings.depth !== value) changeRetrigger({ depth: value }, true);
    }
    let drag: number | undefined;
    function move(event: PointerEvent): void {
      const bounds = slider.getBoundingClientRect();
      const length = bounds.width;
      const position = event.clientX - bounds.left;
      if (length <= thumb) return;
      const ratio = Math.min(1, Math.max(0, (position - thumb / 2) / (length - thumb)));
      const value = Math.round(ratio * Number(slider.max));
      select(value);
    }
    slider.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag !== undefined || slider.disabled) return;
      event.preventDefault();
      slider.setPointerCapture(event.pointerId);
      drag = event.pointerId;
      move(event);
    });
    slider.addEventListener('pointermove', event => {
      if (event.pointerId === drag) move(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      slider.addEventListener(type, event => {
        if (event.pointerId !== drag) return;
        if (type === 'pointerup') move(event);
        drag = undefined;
        if (settingsTimer !== undefined) sendRetrigger();
      });
    }
    slider.addEventListener('input', () => select(slider.valueAsNumber));
    slider.addEventListener('change', () => { if (settingsTimer !== undefined) sendRetrigger(); });
  }

  bindDepth(depth, 16);
  let confirmation: number | undefined;
  reseed.addEventListener('click', () => {
    const [seed] = crypto.getRandomValues(new Uint32Array(1));
    changeRetrigger({ seed: seed & 0x7fffffff });
    window.clearTimeout(confirmation);
    reseed.textContent = 'Готово ✓';
    confirmation = window.setTimeout(() => { reseed.textContent = 'Вариация'; }, 650);
  });
  showRetrigger();

  function transposeDrum(delta: number): void {
    const next = drumOctave + delta;
    if (mode !== 'drum' || next < drumMinOctave || next > drumMaxOctave) return;
    release();
    drumOctave = next;
    showLabels();
  }

  octaveDown.addEventListener('click', () => transposeDrum(-1));
  octaveUp.addEventListener('click', () => transposeDrum(1));

  for (const [position, button] of pads.entries()) {
    button.addEventListener('focus', () => {
      pads[focusedPad].tabIndex = -1;
      focusedPad = position;
      button.tabIndex = 0;
    });
    button.addEventListener('keydown', event => {
      switch (event.key) {
        case ' ':
        case 'Enter':
          event.preventDefault();
          if (!event.repeat) press('keyboard:' + event.key, position);
          break;
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'ArrowUp':
        case 'ArrowDown': {
          event.preventDefault();
          const row = Math.floor(position / 8);
          const column = position % 8;
          const nextRow = Math.max(0, Math.min(7, row + Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')));
          const nextColumn = Math.max(0, Math.min(7, column + Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')));
          const next = pads[nextRow * 8 + nextColumn];
          if (grid.contains(next)) next.focus();
          break;
        }
      }
    });
    button.addEventListener('keyup', event => releaseInput('keyboard:' + event.key));
    button.addEventListener('blur', () => {
      releaseInput('keyboard: ');
      releaseInput('keyboard:Enter');
    });
  }

  for (const button of layoutButtons) {
    button.addEventListener('click', () => {
      const next = button.dataset.padLayout === 'bank';
      if (singleBank === next) return;
      release();
      singleBank = next;
      layout();
    });
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      if (button.dataset.padMode === mode) return;
      release();
      mode = button.dataset.padMode as PadMode;
      for (const choice of modeButtons) choice.setAttribute('aria-pressed', String(choice === button));
      layout();
    });
  }

  for (const [index, button] of views.entries()) {
    button.addEventListener('click', () => {
      const showPads = index === 1;
      if (panel.hidden !== showPads) return;
      if (showPads) leaveScore();
      else release();
      panel.hidden = !showPads;
      application.toggleAttribute('data-padboard', showPads);
      application.toggleAttribute('data-padboard-drum', showPads && mode === 'drum');
      for (const element of score) element.hidden = showPads;
      for (const view of views) view.setAttribute('aria-pressed', String(view === button));
    });
  }
  layout();

  return {
    release,
    setScale(root: number, next: ScaleMode) {
      if (mode === 'chord') release();
      tonic = root;
      scale = next;
      if (mode === 'chord') showLabels();
    },
  };
}
