import { InternalTransport } from './transport.ts';

export type TransportEvent = 'tempo' | 'start' | 'stop' | 'continue';

export function setupInternalTransport(transportChanged: (now: number, event: TransportEvent) => void): InternalTransport {
  const transport = new InternalTransport();
  const toggle = document.querySelector<HTMLButtonElement>('#transport-toggle')!;
  const readout = document.querySelector<HTMLButtonElement>('#transport-tempo')!;
  const editor = document.querySelector<HTMLFormElement>('#transport-editor')!;
  const input = document.querySelector<HTMLInputElement>('#transport-bpm')!;
  const min = Number(input.min);
  const max = Number(input.max);
  const pixelsPerStep = 4;
  let drag: { pointer: number; x: number; bpm: number; moved: boolean } | undefined;
  let skipClick = false;

  function setTempo(bpm: number): void {
    const now = performance.now();
    const next = Math.min(max, Math.max(min, bpm));
    if (transport.read(now).bpm === next) return;
    transport.setTempo(next, now);
    readout.textContent = next + ' BPM';
    transportChanged(now, 'tempo');
  }

  toggle.addEventListener('click', () => {
    const now = performance.now();
    const start = transport.read(now).state === 'stopped';
    if (start) transport.start(now);
    else transport.stop(now);
    toggle.textContent = start ? 'Stop' : 'Start';
    transportChanged(now, start ? 'start' : 'stop');
  });

  readout.addEventListener('pointerdown', event => {
    if (readout.hasAttribute('data-external')) return;
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    skipClick = false;
    drag = { pointer: event.pointerId, x: event.clientX, bpm: transport.read(performance.now()).bpm, moved: false };
    readout.setPointerCapture(event.pointerId);
  });
  readout.addEventListener('pointermove', event => {
    if (readout.hasAttribute('data-external')) return;
    if (!drag || drag.pointer !== event.pointerId) return;
    const distance = event.clientX - drag.x;
    if (Math.abs(distance) < pixelsPerStep && !drag.moved) return;
    drag.moved = true;
    setTempo(drag.bpm + Math.trunc(distance / pixelsPerStep));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    readout.addEventListener(type, event => {
      if (!drag || drag.pointer !== event.pointerId) return;
      skipClick = drag.moved;
      drag = undefined;
    });
  }
  readout.addEventListener('keydown', event => {
    if (readout.hasAttribute('data-external')) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const bpm = transport.read(performance.now()).bpm;
    setTempo(bpm + (event.key === 'ArrowRight' ? 1 : -1));
  });
  readout.addEventListener('click', event => {
    if (readout.hasAttribute('data-external')) return;
    if (skipClick && event.detail > 0) return;
    input.value = String(transport.read(performance.now()).bpm);
    editor.hidden = false;
    readout.hidden = true;
    input.focus({ preventScroll: true });
    input.select();
  });

  function finishEditing(save: boolean, focus: boolean): void {
    if (editor.hidden) return;
    if (save && editor.checkValidity()) setTempo(input.valueAsNumber);
    editor.hidden = true;
    readout.hidden = false;
    if (focus) readout.focus();
  }

  editor.addEventListener('submit', event => {
    event.preventDefault();
    finishEditing(true, true);
  });
  input.addEventListener('blur', () => finishEditing(true, false));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    finishEditing(false, true);
  });
  document.getElementById('internal-transport')!.hidden = false;
  return transport;
}
