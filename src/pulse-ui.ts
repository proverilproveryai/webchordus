import { PULSE_DEFAULTS, PULSE_RINGS, type EuclideanPulse } from './euclidean-pulse.ts';
import { nameOfPitch } from './instrument.ts';
import { createKnob } from './module-knobs.ts';

const labels = ['Бас', 'Середина', 'Верх'];
const radii = [72, 53, 34];

export function mountPulse(host: HTMLElement, knobs: HTMLElement, pulse: EuclideanPulse, sync: () => void) {
  const panel = document.createElement('div');
  panel.className = 'pulse';
  panel.innerHTML = `
    <div class="pulse-shape">
      <canvas class="pulse-rings" width="176" height="176" role="img" aria-label="Рисунок Euclidean"></canvas>
      <div class="pulse-global"></div>
      <div class="pulse-random">
        <label><input type="checkbox"> Авто</label>
        <label class="pulse-interval">Каждые <select aria-label="Интервал автогенерации в тактах"></select></label>
      </div>
    </div>
    <div class="pulse-controls">
      <div class="pulse-playback">
        <button type="button" class="arp-toggle">Start</button>
        <button type="button" class="pulse-generate">Новый рисунок</button>
        <small class="arp-clock-hint">Запустите Clock</small>
      </div>
      <div class="pulse-layers"></div>
    </div>`;
  host.replaceChildren(panel);
  const display = panel.querySelector('canvas')!;
  const play = panel.querySelector<HTMLButtonElement>('.arp-toggle')!;
  const layers = panel.querySelector('.pulse-layers')!;
  const auto = panel.querySelector('input')!;
  const bars = panel.querySelector('select')!;
  const interval = bars.closest('label')!;
  const style = getComputedStyle(host);
  const ink = style.getPropertyValue('--text').trim() || '#000';
  const blue = style.getPropertyValue('--accent').trim() || '#002fa7';
  const paper = style.getPropertyValue('--paper').trim() || '#f5f1e8';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let lastStep: number | undefined;
  let changedAt = 0;
  let frame = 0;

  const rows = PULSE_RINGS.map((ring, index) => {
    const row = document.createElement('div');
    row.className = 'pulse-layer';
    const name = document.createElement('span');
    name.textContent = labels[index];
    const note = document.createElement('output');
    note.setAttribute('aria-label', 'Нота: ' + labels[index]);
    const mute = document.createElement('button');
    mute.type = 'button';
    mute.textContent = 'Мьют';
    mute.setAttribute('aria-label', 'Мьют: ' + labels[index]);
    mute.addEventListener('click', () => { pulse.toggleRing(ring); changed(); });
    const density = createKnob({
      label: 'Удары: ' + labels[index], reset: PULSE_DEFAULTS[ring], min: 0, max: 16,
    }, pulse.settings[ring], value => {
      pulse.settings[ring] = Math.min(value, pulse.settings.steps);
      changed();
    });
    row.append(name, note, mute, density.element);
    layers.append(row);
    return { row, note, mute, density };
  });
  const steps = createKnob({
    label: 'Шаги', min: 3, max: 16, reset: PULSE_DEFAULTS.steps,
  }, pulse.settings.steps, value => { pulse.setSteps(value); changed(); });
  const octave = createKnob({
    label: 'Октава', min: -2, max: 2, reset: 0,
    format: value => value > 0 ? '+' + value : String(value),
  }, pulse.octave, value => { pulse.setOctave(value); changed(); });
  knobs.replaceChildren();
  panel.querySelector('.pulse-global')!.append(steps.element, octave.element);

  for (let count = 1; count <= 16; count++) {
    bars.add(new Option(String(count) + ' такт.', String(count)));
  }
  auto.checked = pulse.auto;
  bars.value = String(pulse.everyBars);
  syncInterval();
  auto.addEventListener('change', () => {
    pulse.setAuto(auto.checked);
    syncInterval();
    changed();
  });
  bars.addEventListener('change', () => { pulse.setEveryBars(Number(bars.value)); changed(); });
  play.addEventListener('click', () => { pulse.setArmed(!pulse.armed); changed(); });
  panel.querySelector('.pulse-generate')!.addEventListener('click', () => { pulse.generate(); changed(); });

  function syncInterval(): void {
    bars.disabled = !auto.checked;
    interval.toggleAttribute('data-inactive', !auto.checked);
  }

  function changed(): void {
    pulse.invalidate();
    sync();
    refresh();
  }

  function draw(now: number): void {
    frame = 0;
    const ctx = display.getContext('2d');
    if (!ctx || !display.isConnected) return;
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, 176, 176);
    const count = pulse.settings.steps;
    const step = pulse.currentStep;
    const position = step === undefined ? -1 : (step % count + count) % count;
    const impulse = reduced.matches ? 0 : Math.max(0, 1 - (now - changedAt) / 150);
    PULSE_RINGS.forEach((ring, index) => {
      const radius = radii[index];
      const muted = pulse.isMuted(ring);
      ctx.strokeStyle = ink;
      ctx.setLineDash(muted ? [1, 5] : [1, 2]);
      ctx.beginPath();
      ctx.arc(88, 88, radius, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < count; i++) {
        const angle = Math.PI * 2 * i / count - Math.PI / 2;
        const x = Math.round(88 + Math.cos(angle) * radius);
        const y = Math.round(88 + Math.sin(angle) * radius);
        const hit = !muted && pulse.hasHit(ring, i);
        const playing = i === position && pulse.currentHits.includes(ring);
        const size = playing ? 8 + Math.floor(impulse * 5) : hit ? 6 : 2;
        ctx.fillStyle = playing || hit ? blue : ink;
        ctx.fillRect(x - (size >> 1), y - (size >> 1), size, size);
        if (i === position) {
          ctx.setLineDash([]);
          ctx.strokeStyle = blue;
          ctx.strokeRect(x - 7.5, y - 7.5, 15, 15);
        }
      }
    });
    if (impulse && pulse.currentHits.length && step !== undefined) frame = requestAnimationFrame(draw);
  }

  function refresh(): void {
    const armed = String(pulse.armed);
    if (play.getAttribute('aria-pressed') !== armed) {
      play.setAttribute('aria-pressed', armed);
      play.textContent = pulse.armed ? 'Stop' : 'Start';
    }
    const current = pulse.currentStep;
    if (current !== lastStep) {
      lastStep = current;
      changedAt = performance.now();
      panel.dataset.step = current === undefined ? '' : String(current % pulse.settings.steps + 1);
    }
    PULSE_RINGS.forEach((ring, index) => {
      const { row, note, mute, density } = rows[index];
      const muted = pulse.isMuted(ring);
      row.toggleAttribute('data-muted', muted);
      mute.setAttribute('aria-pressed', String(muted));
      if (density.value !== pulse.settings[ring]) density.setValue(pulse.settings[ring]);
      const pitch = pulse.pitch(ring);
      const text = pitch === undefined ? '—' : nameOfPitch(pitch) + (Math.floor(pitch / 12) - 1);
      if (note.value !== text) note.value = text;
    });
    if (!frame) frame = requestAnimationFrame(draw);
  }

  refresh();
  return {
    refresh,
    releaseInputs() {
      cancelAnimationFrame(frame);
      frame = 0;
      for (const knob of [steps, octave, ...rows.map(row => row.density)]) knob.cancelDrag();
    },
  };
}
