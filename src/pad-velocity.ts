import { DEFAULT_VELOCITY } from './instrument.ts';
import type { RetriggerSettings } from './padboard.ts';

export function padVelocity(settings: RetriggerSettings, pitch: number, beat: number): number {
  if (!settings.velocity || !settings.depth) return DEFAULT_VELOCITY;
  const phase = beat / 4 - Math.floor(beat / 4 + 1e-10);
  const step = Math.round(phase * 768);
  let hash = settings.seed ^ Math.imul(step, 0x9e3779b9) ^ Math.imul(pitch + 1, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  const variation = ((hash ^ (hash >>> 15)) >>> 0) % 17 - 8;
  const shape = settings.velocity === 1
    ? step === 0 ? 28 : Math.abs(beat - Math.round(beat)) < 1e-8 ? 12 : -24
    : 34 * Math.cos(2 * Math.PI * (phase - (pitch % 8) / 8));
  const delta = (shape + variation) * settings.depth / 100;
  return Math.max(1, Math.min(127, DEFAULT_VELOCITY + Math.sign(delta) * Math.round(Math.abs(delta))));
}
