import { cycles, divisions, rhythmNames } from './pad-rhythms.ts';
import { padVelocity } from './pad-velocity.ts';
import type { RetriggerSettings } from './padboard.ts';

const svgNS = 'http://www.w3.org/2000/svg';
function point(angle: number, radius: number) {
  return [Math.sin(angle) * radius, -Math.cos(angle) * radius].map(v => v.toFixed(2)).join(' ');
}

// Clockwise from twelve o'clock. One sector per attack, short marks within a group.
export function drawRhythm(svg: SVGSVGElement, rhythm: number) {
  if (svg.dataset.rhythm === String(rhythm)) return;
  svg.dataset.rhythm = String(rhythm);
  const cycle = cycles.get(rhythm);
  const count = cycle?.length ?? Math.round(4 / divisions[rhythm]);
  const hits = cycle?.hits ?? Array.from({ length: count }, (_, i) => i);
  const step = 2 * Math.PI / count;
  const inner = cycle ? 70 : 78;
  const sectors = document.createElementNS(svgNS, 'path');
  const marks = document.createElementNS(svgNS, 'path');
  const cuts = document.createElementNS(svgNS, 'path');
  let fill = '', ticks = '', notches = '';
  hits.forEach((start, index) => {
    const end = hits[index + 1] ?? count;
    const a = step * start;
    const b = step * end - Math.min(step * .18, Math.PI / 60);
    const large = Number(b - a > Math.PI);
    fill += 'M' + point(a, inner) + 'L' + point(a, 92) + 'A92 92 0 ' + large + ' 1 ' + point(b, 92)
      + 'L' + point(b, inner) + 'A' + inner + ' ' + inner + ' 0 ' + large + ' 0 ' + point(a, inner) + 'Z';
    for (let k = start; k < end; k++) {
      const major = cycle ? k === start : k % (count / 4) === 0;
      ticks += 'M' + point(k * step, 96) + 'L' + point(k * step, major ? 107 : 101);
      if (k !== start) notches += 'M' + point(k * step, inner) + 'L' + point(k * step, 82);
    }
  });
  sectors.setAttribute('d', fill);
  marks.setAttribute('d', ticks);
  cuts.setAttribute('d', notches);
  marks.setAttribute('stroke', 'currentColor');
  cuts.setAttribute('stroke', 'var(--blue)');
  svg.replaceChildren(sectors, marks, cuts);
  svg.closest('.padboard-encoder')!.setAttribute('data-length', rhythmNames[rhythm].length > 9 ? 'long' :
    rhythmNames[rhythm].length > 5 ? 'medium' : 'short');
}

// A common reference note and 16 sixteenths make all three profiles comparable.
export function velocityPreviews(buttons: NodeListOf<HTMLButtonElement>) {
  const paths = Array.from(buttons, button => {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 64 18');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svgNS, 'path');
    svg.append(path);
    button.prepend(svg);
    return path;
  });
  let depth = -1, seed = -1;
  return (settings: RetriggerSettings) => {
    if (depth === settings.depth && seed === settings.seed) return;
    ({ depth, seed } = settings);
    paths.forEach((path, velocity) => {
      const profile = { ...settings, velocity };
      let bars = '';
      for (let step = 0; step < 16; step++) {
        const value = padVelocity(profile, 36, step / 4);
        bars += 'M' + (2 + 4 * step) + ' 18V' + ((127 - value) / 5).toFixed(2);
      }
      path.setAttribute('d', bars);
    });
  };
}
