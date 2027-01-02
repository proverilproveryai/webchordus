import { DEFAULT_VELOCITY } from './instrument.ts';
import type { MidiOutput } from './midi.ts';
import { defaultRetrigger, type PadAction, type RetriggerSettings } from './padboard.ts';
import type { TransportSnapshot, TransportSource } from './transport.ts';
import { padVelocity } from './pad-velocity.ts';
import { cycles, divisions } from './pad-rhythms.ts';

export function nextHit(rhythm: number, from: number): number {
  const division = divisions[rhythm] ?? .25;
  let index = Math.ceil(from / division);
  const pattern = cycles.get(rhythm);
  while (pattern && !pattern.hits.includes(index % pattern.length)) ++index;
  return index * division;
}

export { padVelocity };

type Held = Extract<PadAction, { pressed: true }> & { next: number; until: number; last: number };

export class WebPads {
  private held = new Map<number, Held>();
  private settings = defaultRetrigger;
  private midi: MidiOutput;
  private transport: TransportSource;
  private wake: () => void;
  chordOutput?: (pad: number, pitches: readonly number[], velocity: number, period?: number) => boolean;
  onAttack?: (pad: number) => void;
  playing = false;

  constructor(midi: MidiOutput, transport: TransportSource, wake: () => void) {
    this.midi = midi;
    this.transport = transport;
    this.wake = wake;
  }

  get active() {
    return [...this.held.values()].some(p => Number.isFinite(p.next) || Number.isFinite(p.until));
  }

  private send(p: Held, velocity = 0, period?: number) {
    this.midi.play(p.pitches.map(note => ({
      type: velocity ? 'noteOn' : 'noteOff', window: 'pads', voice: p.pad + ':' + note, note, velocity,
    })));
    const local = !p.drum && this.chordOutput?.(p.pad, p.pitches, velocity, period);
    if (velocity && (p.drum || !this.chordOutput || local || this.midi.hasPadRoute)) this.onAttack?.(p.pad);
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
          this.send(p, padVelocity(this.settings, p.pitches[0], beat), (p.next - beat) * 60 / clock.bpm);
          p.until = beat + (p.next - beat) * .55;
        }
      }
      due = Math.min(due, p.next, p.until);
    }
    return performance.now() + (due - clock.beat) * 60000 / clock.bpm;
  }
}
