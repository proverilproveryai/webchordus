import type { Synth } from './audio.ts';
import { PLAYING_WINDOWS, type PlayingWindow } from './instrument.ts';
import { createKnob, renderKnobs } from './module-knobs.ts';
import { MODELS, SYNTH_MODULATION, defaultEnvelope, isAdditionalModel, type Envelope, type SynthModel, type SynthSlot } from './synth-patch.ts';

const names = {
  classic: 'Классика', sine: 'Синус', triangle: 'Треугольник', guitar: 'Электрогитара',
  harpsichord: 'Клавесин', 'vintage-poly': 'Vintage Poly', 'dub-resonator': 'Dub Resonator',
  nocturne: 'Nocturne',
};
const profileNames = { upper: 'Аккорды', lower: 'Щипок' } as const;
export const percent = (value: number) => value + '%';
const time = (milliseconds: number) => milliseconds < 1000 ? milliseconds + ' мс' : milliseconds / 1000 + ' с';

const envelopeControls = [
  { key: 'attack', label: 'A', min: 1, max: 1000, format: time },
  { key: 'decay', label: 'D', min: 1, max: 2000, format: time },
  { key: 'sustain', label: 'S', min: 0, max: 100, format: percent },
  { key: 'release', label: 'R', min: 1, max: 3000, format: time },
] as const;

function drawEnvelope(canvas: HTMLCanvasElement, settings: Envelope, trace: ReturnType<Synth['envelopeTrace']>,
  colors: { axis: string; trace: string; active: string }): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const bottom = height - 12;
  const top = 12;
  const weights = [settings.attack, settings.decay, settings.release].map(value => Math.sqrt(value) + 10);
  const scale = (width - 24) * 0.8 / weights.reduce((sum, weight) => sum + weight, 0);
  const sustainLength = (width - 24) * 0.2;
  const peak = 12 + weights[0] * scale;
  const sustain = peak + weights[1] * scale;
  const release = sustain + sustainLength;
  const sustainY = bottom - (bottom - top) * settings.sustain / 100;
  const points = [[12, bottom], [peak, top], [sustain, sustainY], [release, sustainY], [width - 12, bottom]];
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = colors.axis;
  ctx.beginPath();
  ctx.moveTo(12, bottom);
  ctx.lineTo(width - 12, bottom);
  ctx.stroke();

  ctx.beginPath();
  for (const [index, [x, y]] of points.entries()) {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = colors.trace;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.lineWidth = 1;

  if (trace) {
    const { now, voice } = trace;
    const age = (now - voice.startedAt) * 1000;
    const { attack, decay, release: tail } = voice.envelope;
    const phase = now >= voice.releaseAt ? 3 : age < attack ? 0 : age < attack + decay ? 1 : 2;
    const progress = [
      age / attack, (age - attack) / decay, (age - attack - decay) / 280, (now - voice.releaseAt) * 1000 / tail,
    ][phase];
    const fraction = Math.min(1, Math.max(0, progress));
    const [x0, y0] = points[phase];
    const [x1, y1] = points[phase + 1];
    ctx.beginPath();
    ctx.arc(x0 + (x1 - x0) * fraction, y0 + (y1 - y0) * fraction, 4, 0, 2 * Math.PI);
    ctx.fillStyle = colors.active;
    ctx.fill();
  }
}

export function mountSynthEditor(host: HTMLElement, synth: Synth, slot: SynthSlot,
  soundChanged: (part?: PlayingWindow) => void): void {
  const patch = synth.patches[slot];
  let profile: PlayingWindow = slot === 'A' ? 'upper' : 'lower';
  const heading = document.createElement('div');
  heading.className = 'synth-heading';
  const name = document.createElement('h2');
  name.textContent = slot;
  const pitch = createKnob({
    label: 'Pitch', reset: 0, min: -12, max: 12, format: value => (value > 0 ? '+' : '') + value + ' пт',
  }, patch.pitch, value => synth.setPitch(slot, value));
  pitch.element.querySelector('input')!.setAttribute('aria-label', 'Pitch ' + slot + ' (полутоны)');
  const profiles = document.createElement('div');
  profiles.className = 'segments envelope-profiles';
  profiles.setAttribute('role', 'group');
  profiles.setAttribute('aria-label', 'Профиль ADSR');
  const profileButtons = PLAYING_WINDOWS.map(part => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = profileNames[part];
    button.addEventListener('click', () => {
      if (profile === part) return;
      profile = part;
      refreshEnvelope();
    });
    profiles.append(button);
    return button;
  });
  heading.append(name, profiles, pitch.element);

  const canvas = document.createElement('canvas');
  canvas.className = 'envelope-graph';
  canvas.width = 520;
  canvas.height = 96;
  canvas.setAttribute('role', 'img');
  const envelope = document.createElement('div');
  envelope.className = 'direct-knobs envelope-knobs';

  const label = document.createElement('label');
  label.textContent = 'Инструмент';
  const model = document.createElement('select');
  model.setAttribute('aria-label', 'Инструмент ' + slot);
  for (const id of MODELS) model.add(new Option(names[id], id));
  label.append(model);
  const modulation = document.createElement('div');
  modulation.className = 'direct-knobs';

  const message = document.createElement('p');
  message.className = 'synth-status';
  message.setAttribute('role', 'status');
  const envelopeRow = document.createElement('div');
  envelopeRow.className = 'synth-row synth-envelope';
  envelopeRow.append(canvas, envelope);
  const instrumentRow = document.createElement('div');
  instrumentRow.className = 'synth-row synth-model';
  instrumentRow.append(label, modulation);
  host.append(heading, envelopeRow, instrumentRow, message);

  const style = getComputedStyle(host);
  const colors = {
    axis: style.getPropertyValue('--instrument-graph-axis').trim() || '#675366',
    trace: style.getPropertyValue('--instrument-graph-trace').trim() || '#f4ab79',
    active: style.getPropertyValue('--instrument-graph-active').trim() || '#fff2e2',
  };
  const draw = (trace = synth.envelopeTrace(slot, profile)) =>
    drawEnvelope(canvas, patch.envelopes[profile][patch.model], trace, colors);
  let animation = 0;
  let hadTrace = false;
  function paint(): void {
    const trace = synth.envelopeTrace(slot, profile);
    if (trace || hadTrace) draw(trace);
    hadTrace = Boolean(trace);
    animation = requestAnimationFrame(paint);
  }
  const visibility = new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(animation);
    if (entry.isIntersecting) {
      draw();
      paint();
    }
  });
  visibility.observe(canvas);

  let cancelEnvelopeDrag = () => {};
  let cancelModulationDrag = () => {};
  function refreshEnvelope(): void {
    cancelEnvelopeDrag();
    const part = profile;
    const model = patch.model;
    const defaults = defaultEnvelope(model, part);
    profileButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(PLAYING_WINDOWS[index] === part)));
    canvas.setAttribute('aria-label', 'Огибающая ADSR ' + slot + ' · ' + profileNames[part]);
    cancelEnvelopeDrag = renderKnobs(envelope, patch.envelopes[part][model],
      envelopeControls.map(spec => ({ ...spec, reset: defaults[spec.key] })), () => {
        soundChanged(part);
        draw();
      });
    draw();
  }

  function refresh(): void {
    model.value = patch.model;
    cancelModulationDrag();
    const current = patch.model;
    modulation.classList.toggle('three-knobs',
      current === 'vintage-poly' || current === 'dub-resonator' || current === 'nocturne');
    refreshEnvelope();
    const vibrato = { key: 'vibrato', label: 'Vibrato', reset: 0, min: 0, max: 100, format: percent } as const;
    const update = () => synth.updateModulation(slot);
    switch (current) {
      case 'harpsichord':
        cancelModulationDrag = renderKnobs(modulation, patch.modulation.harpsichord, [
          { key: 'octaveRegister', label: '4′', reset: SYNTH_MODULATION.harpsichord.octaveRegister, min: 0, max: 100, format: percent },
          { key: 'pluck', label: 'Щипок', reset: SYNTH_MODULATION.harpsichord.pluck, min: 0, max: 100, format: percent },
        ], update);
        break;
      case 'guitar':
        cancelModulationDrag = renderKnobs(modulation, patch.modulation.guitar,
          [{ key: 'drive', label: 'Drive', reset: SYNTH_MODULATION.guitar.drive, min: 0, max: 100, format: percent }, vibrato], update);
        break;
      case 'vintage-poly': {
        const defaults = SYNTH_MODULATION[current];
        cancelModulationDrag = renderKnobs(modulation, patch.modulation[current], [
          { key: 'pwm', label: 'PWM', reset: defaults.pwm, min: 0, max: 100, format: percent },
          { key: 'sub', label: 'Sub', reset: defaults.sub, min: 0, max: 100, format: percent },
          { key: 'chorus', label: 'Chorus', reset: defaults.chorus, min: 0, max: 100, format: percent },
        ], update);
        break;
      }
      case 'dub-resonator': {
        const defaults = SYNTH_MODULATION[current];
        cancelModulationDrag = renderKnobs(modulation, patch.modulation[current], [
          { key: 'strike', label: 'Strike', reset: defaults.strike, min: 0, max: 100, format: percent },
          { key: 'damp', label: 'Damp', reset: defaults.damp, min: 0, max: 100, format: percent },
          { key: 'ring', label: 'Ring', reset: defaults.ring, min: 0, max: 100, format: percent },
        ], update);
        break;
      }
      case 'nocturne': {
        const defaults = SYNTH_MODULATION[current];
        cancelModulationDrag = renderKnobs(modulation, patch.modulation[current], [
          { key: 'spread', label: 'Spread', reset: defaults.spread, min: 0, max: 100, format: percent },
          { key: 'bloom', label: 'Bloom', reset: defaults.bloom, min: 0, max: 100, format: percent },
          { key: 'tone', label: 'Tone', reset: defaults.tone, min: 0, max: 100, format: percent },
        ], update);
        break;
      }
      default:
        cancelModulationDrag = renderKnobs(modulation, patch.modulation[current],
          [vibrato, { key: 'chorus', label: 'Chorus', reset: 0, min: 0, max: 100, format: percent }], update);
    }
  }

  model.addEventListener('change', async () => {
    const next = model.value as SynthModel;
    model.disabled = true;
    message.textContent = isAdditionalModel(next) ? names[next] + ' загружается…' : '';
    try {
      await synth.selectModel(slot, next);
      soundChanged();
      message.textContent = '';
    } catch {
      message.textContent = 'Не удалось загрузить тембр «' + names[next] + '». Попробуйте выбрать его ещё раз.';
    } finally {
      model.disabled = false;
      refresh();
    }
  });
  refresh();
}
