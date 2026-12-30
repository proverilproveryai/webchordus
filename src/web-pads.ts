import { DEFAULT_VELOCITY } from './instrument.ts';
import type { MidiOutput } from './midi.ts';
import { defaultRetrigger, type PadAction, type RetriggerSettings } from './padboard.ts';
import type { TransportSnapshot, TransportSource } from './transport.ts';
import { cycles, divisions } from './pad-rhythms.ts';

export function nextHit(rhythm: number, from: number): number {
  const division = divisions[rhythm] ?? .25;
  let index = Math.ceil(from / division);
  const pattern = cycles.get(rhythm);
  while (pattern && !pattern.hits.includes(index % pattern.length)) ++index;
  return index * division;
}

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

type Held = Extract<PadAction, { pressed: true }> & { next: number; until: number; last: number };

export class WebPads {
  private held = new Map<number, Held>();
  private settings = defaultRetrigger;
  private midi: MidiOutput;
  private transport: TransportSource;
  private wake: () => void;
  playing = false;

  constructor(midi: MidiOutput, transport: TransportSource, wake: () => void) {
    this.midi = midi;
    this.transport = transport;
    this.wake = wake;
  }

  get active() {
    return [...this.held.values()].some(p => Number.isFinite(p.next) || Number.isFinite(p.until));
  }

  private send(p: Held, velocity = 0) {
    this.midi.play(p.pitches.map(note => ({
      type: velocity ? 'noteOn' : 'noteOff', window: 'pads', voice: p.pad + ':' + note, note, velocity,
    })));
  }

  playPad = (action: PadAction) => {
    const old = this.held.get(action.pad);
    if (!action.pressed) {
      this.held.delete(action.pad);
      if (old) this.send(old);
      return;
    }
    if (old) return;
    const p = { ...action, last: -Infinity, next: Infinity, until: Infinity };
    this.held.set(action.pad, p);
    const clock = this.transport.read(performance.now());
    if (this.settings.enabled && clock.state === 'playing') {
      p.next = nextHit(this.settings.rhythm, clock.beat);
      this.wake();
    } else this.send(p, DEFAULT_VELOCITY);
  };

  configureRetrigger = (settings: RetriggerSettings) => {
    const changed = settings.enabled !== this.settings.enabled || settings.rhythm !== this.settings.rhythm;
    this.settings = settings;
    const clock = this.transport.read(performance.now());
    if (changed && clock.state === 'playing') {
      for (const p of this.held.values()) {
        p.next = settings.enabled ? nextHit(settings.rhythm, Math.max(clock.beat, p.last + 1e-6)) : Infinity;
      }
      this.wake();
    }
    return true;
  };

  update(clock: TransportSnapshot) {
    const start = !this.playing;
    this.playing = clock.state === 'playing';
    if (clock.state !== 'playing') return Infinity;
    let due = Infinity;
    for (const p of this.held.values()) {
      if (start && this.settings.enabled) p.next = nextHit(this.settings.rhythm, clock.beat);
      if (clock.beat >= p.until || clock.beat >= p.next) {
        this.send(p);
        p.until = Infinity;
      }
    }
    // Release every due owner first. Otherwise a shared pitch can survive
    // the boundary when two overlapping chords re-attack on the same tick.
    for (const p of this.held.values()) {
      if (clock.beat >= p.next) {
        const beat = p.next;
        p.next = nextHit(this.settings.rhythm, beat + 1e-6);
        if (p.next <= clock.beat) {
          // Skip missed ticks after a stalled browser frame.
          p.next = nextHit(this.settings.rhythm, clock.beat + 1e-6);
        } else {
          p.last = beat;
          this.send(p, padVelocity(this.settings, p.pitches[0], beat));
          p.until = beat + (p.next - beat) * .55;
        }
      }
      due = Math.min(due, p.next, p.until);
    }
    return performance.now() + (due - clock.beat) * 60000 / clock.bpm;
  }
}
