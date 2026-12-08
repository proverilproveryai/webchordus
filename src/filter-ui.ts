import {
  FILTER_DEFAULTS, FILTER_MAX, FILTER_MIN, FILTER_TYPES, LFO_BEATS, LFO_DEPTHS, LFO_WAVES,
  filterResponse, filterSweep, lfoSample,
  type FilterSettings,
} from './filter.ts';
import { createKnob } from './module-knobs.ts';

const floor = -42;
const ceiling = 21;
const frequencies = Array.from({ length: 193 }, (_, i) => FILTER_MIN * (FILTER_MAX / FILTER_MIN) ** (i / 192));
const filterLabels = ['Bypass', 'LPF', 'LP4', 'BP', 'HP'];
const waveLabels = ['Синус', 'Треугольник', 'Пила', 'Прямоугольник'];
const divisionLabels = ['1/16', '1/8', '1/4', '1/2', '1 такт', '2 такта'];
const depthLabels = LFO_DEPTHS.map(cents => cents ? `±${cents / 100} пт` : '0');

export function mountFilterEditor(
  host: HTMLElement, read: () => FilterSettings, update: () => void, sampleRate: () => number,
) {
  host.classList.add('filter-editor');
  host.innerHTML = `
    <div class="filter-main">
      <div class="filter-response">
        <canvas width="384" height="128" role="img" aria-label="Амплитудно-частотная характеристика"></canvas>
        <div class="filter-scale" aria-hidden="true"><span>20 Гц</span><span>200</span><span>2 кГц</span><span>18 кГц</span></div>
      </div>
      <div class="filter-knobs"></div>
    </div>
    <section class="filter-lfo" aria-label="LFO среза">
      <div class="lfo-controls">
        <div class="lfo-preview">
          <canvas width="256" height="96" role="img" aria-label="Форма LFO"></canvas>
          <span>LFO среза</span>
        </div>
        <div class="lfo-knobs"></div>
      </div>
    </section>`;
  const [response, wave] = host.querySelectorAll('canvas');
  const handle = (change: (settings: FilterSettings) => void) => {
    change(read());
    update();
    draw();
  };
  const displayFrequency = (value: number) => Math.round(FILTER_MIN * (FILTER_MAX / FILTER_MIN) ** (value / 100));
  const knobPosition = (frequency: number) => Math.log(frequency / FILTER_MIN) / Math.log(FILTER_MAX / FILTER_MIN) * 100;
  const type = createKnob({
    label: 'Тип фильтра', compactLabel: 'Тип', min: 0, max: FILTER_TYPES.length - 1, reset: FILTER_TYPES.indexOf(FILTER_DEFAULTS.type), labels: filterLabels,
  }, 0, value => handle(settings => { settings.type = FILTER_TYPES[value]; }));
  const cutoff = createKnob({
    label: 'Срез', min: 0, max: 100, step: 0.01, reset: knobPosition(FILTER_DEFAULTS.frequency),
    format: value => displayFrequency(value) + ' Гц',
  }, 0, value => handle(settings => { settings.frequency = displayFrequency(value); }));
  const resonance = createKnob({
    label: 'Резонанс', min: -3, max: 18, step: 0.5, reset: FILTER_DEFAULTS.resonance,
    format: value => value + ' дБ',
  }, 0, value => handle(settings => { settings.resonance = value; }));
  const shape = createKnob({
    label: 'Форма волны LFO', compactLabel: 'Волна', min: 0, max: LFO_WAVES.length - 1, reset: 0, labels: waveLabels,
  }, 0, value => handle(settings => { settings.wave = LFO_WAVES[value]; }));
  const defaultDivision = LFO_BEATS.indexOf(FILTER_DEFAULTS.beats);
  const division = createKnob({
    label: 'Деление LFO', compactLabel: 'Деление', min: 0, max: LFO_BEATS.length - 1,
    reset: defaultDivision, labels: divisionLabels,
  }, defaultDivision, value => handle(settings => { settings.beats = LFO_BEATS[value]; }));
  const depth = createKnob({
    label: 'Глубина', min: 0, max: LFO_DEPTHS.length - 1, reset: 0, labels: depthLabels,
  }, 0, value => handle(settings => { settings.depth = LFO_DEPTHS[value]; }));
  host.querySelector('.filter-knobs')!.append(type.element, cutoff.element, resonance.element);
  host.querySelector('.lfo-knobs')!.append(shape.element, division.element, depth.element);

  function draw(): void {
    const settings = read();
    const ctx = response.getContext('2d');
    const ink = '#000000';
    const blue = '#002fa7';
    const paper = '#f5f1e8';
    if (ctx) {
      const { width, height } = response;
      const x = (freq: number) => knobPosition(freq) / 100 * (width - 2) + 1;
      const y = (db: number) => height - 8 - (Math.min(ceiling, Math.max(floor, db)) - floor) / (ceiling - floor) * (height - 16);
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = ink;
      for (const value of [-36, -24, -12, 0, 12]) {
        for (let i = 0; i < width; i += 5) ctx.fillRect(i, Math.round(y(value)), value === 0 ? 3 : 1, 1);
      }
      for (const freq of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 18000]) {
        for (let j = 0; j < height; j += 5) ctx.fillRect(Math.round(x(freq)), j, 1, 1);
      }
      const fs = sampleRate();
      if (settings.type !== 'bypass') {
        const span = filterSweep(settings, fs);
        ctx.fillStyle = blue;
        for (let i = Math.round(x(span.min)); i <= x(span.max); i += 4) {
          for (let j = i % 3; j < height; j += 6) ctx.fillRect(i, j, 1, 1);
        }
        ctx.fillRect(Math.round(x(span.center)), 0, 1, height);
      }
      ctx.strokeStyle = settings.type === 'bypass' ? ink : blue;
      ctx.lineWidth = 3;
      ctx.beginPath();
      filterResponse(settings, frequencies, fs).forEach((db, i) => {
        if (i) ctx.lineTo(x(frequencies[i]), y(db));
        else ctx.moveTo(1, y(db));
      });
      ctx.stroke();
    }
    const lfo = wave.getContext('2d');
    if (lfo) {
      lfo.fillStyle = paper;
      lfo.fillRect(0, 0, wave.width, wave.height);
      lfo.strokeStyle = blue;
      lfo.lineWidth = 2;
      lfo.beginPath();
      for (let x = 0; x < wave.width; x++) {
        const y = wave.height / 2 - lfoSample(settings.wave, x / wave.width) * wave.height * 0.36;
        if (x) lfo.lineTo(x, y);
        else lfo.moveTo(x, y);
      }
      lfo.stroke();
    }
  }

  return () => {
    const settings = read();
    for (const knob of [type, cutoff, resonance, shape, division, depth]) knob.cancelDrag();
    type.setValue(FILTER_TYPES.indexOf(settings.type));
    cutoff.setValue(knobPosition(settings.frequency));
    resonance.setValue(settings.resonance);
    shape.setValue(LFO_WAVES.indexOf(settings.wave));
    division.setValue(LFO_BEATS.indexOf(settings.beats));
    depth.setValue(LFO_DEPTHS.indexOf(settings.depth));
    draw();
  };
}
