import { DEFAULT_VELOCITY, type NoteEvent, type PlayingWindow } from './instrument.ts';
import type { TransportSnapshot } from './transport.ts';
import type { ArpStep } from './performance-events.ts';

import { LOOKAHEAD_MS, nextGridStep, type NoteAttack, type NoteRelease, type SequenceOutput } from './step-sequencer.ts';

export const ARP_DIVISIONS = [1, 0.5, 0.25, 1 / 3] as const;
export const DEFAULT_ARP_DIVISION = ARP_DIVISIONS.indexOf(0.25);
type Step = { index: number; at: number; until: number; attack: NoteAttack; release: NoteRelease; cancelAudio: () => void };

export const ARP_MODES = ['Up', 'Down', 'Inclusive', 'Exclusive', 'Random', 'Walk', 'Pattern', 'Order'] as const;

export function arpPitches(input: readonly number[], octaves: number, mode: number): number[] {
  const notes = [...new Set(Array.from({ length: octaves }, (_, octave) =>
    input.map(note => note + octave * 12).filter(note => note <= 127)).flat())];
  if (mode === 7) return notes;
  notes.sort((a, b) => a - b);
  if (notes.length < 2) return notes;
  if (mode === 1) return notes.reverse();
  if (mode === 2) return notes.concat([...notes].reverse());
  if (mode === 3) return notes.concat(notes.slice(1, -1).reverse());
  return notes;
}

const EMPTY_PITCHES: readonly number[] = [];

export type ArpProgram = {
  direction: number;
  division: number;
  gate: number;
  velocity: number;
  pitches: readonly number[];
  hold: boolean;
};

export class Arpeggiator {
  readonly settings = { direction: 0, octaves: 1, division: DEFAULT_ARP_DIVISION, gate: 50 };
  private enabled = false;
  private readonly slot: PlayingWindow;
  private readonly output: SequenceOutput;
  private readonly onStep?: (step: ArpStep) => void;
  private revision?: number;
  private division?: number;
  private firstStep?: number;
  private lastStep?: number;
  private serial = 0;
  private held = new Map<string, number>();
  private latched: number[] = [];
  private notes: readonly number[] = [];
  private holdEnabled = false;
  private sequence: number[] = [];
  private sequenceMode?: number;
  private sequenceOctaves?: number;
  private randomStep?: { index: number; position: number };
  private restartRequested = false;
  private pending?: Step;
  private active?: Step;
  private programPitches?: {
    notes: readonly number[];
    direction: number;
    octaves: number;
    pitches: readonly number[];
  };

  constructor(slot: PlayingWindow, output: SequenceOutput, onStep?: (step: ArpStep) => void) {
    this.slot = slot;
    this.output = output;
    this.onStep = onStep;
  }

  get armed(): boolean { return this.enabled; }
  get hasNotes(): boolean { return this.notes.length > 0; }
  get hold(): boolean { return this.holdEnabled; }

  setHold(enabled: boolean): void {
    this.holdEnabled = enabled;
    this.latched = enabled ? [...new Set(this.held.values())] : [];
    this.updateNotes();
  }

  handleNotes(events: readonly NoteEvent[]): void {
    if (!this.held.size && events.some(event => event.type === 'noteOn')) this.latched = [];
    for (const event of events) {
      if (event.type === 'noteOff') this.held.delete(event.voice);
      else {
        this.held.set(event.voice, event.note);
        if (this.holdEnabled && !this.latched.includes(event.note)) this.latched.push(event.note);
      }
    }
    this.updateNotes();
  }

  private updateNotes(): void {
    const notes = this.holdEnabled ? this.latched : [...new Set(this.held.values())];
    if (notes.length === this.notes.length && notes.every((note, index) => note === this.notes[index])) return;
    this.notes = [...notes];
    this.sequenceMode = undefined;
    this.restartRequested = true;
    if (!this.notes.length) this.stop();
  }

  setArmed(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.held.clear();
      this.setHold(false);
      this.stop();
    }
  }

  private noteFor(index: number): number {
    const { direction, octaves } = this.settings;
    if (this.sequenceMode !== direction || this.sequenceOctaves !== octaves) {
      const notes = arpPitches(this.notes, octaves, direction);
      this.sequence = direction === 6 ? Array.from({ length: 16 }, () => notes[Math.floor(Math.random() * notes.length)]) : notes;
      this.sequenceMode = direction;
      this.sequenceOctaves = octaves;
      this.randomStep = undefined;
    }
    if (direction !== 4 && direction !== 5) return this.sequence[(index - (this.firstStep ?? index)) % this.sequence.length];
    const count = this.sequence.length;
    const previous = this.randomStep;
    if (previous?.index === index) return this.sequence[previous.position];
    const roll = Math.random();
    const position = direction === 4 ? Math.floor(roll * count)
      : previous ? Math.max(0, Math.min(count - 1, previous.position + (roll < .25 ? -1 : roll < .5 ? 0 : 1))) : 0;
    this.randomStep = { index, position };
    return this.sequence[position];
  }

  nativeProgram(): ArpProgram {
    const { direction, octaves, division, gate } = this.settings;
    const notes = this.armed ? this.notes : EMPTY_PITCHES;
    const previous = this.programPitches;
    if (!previous || previous.notes !== notes || previous.direction !== direction || previous.octaves !== octaves) {
      const pitches = arpPitches(notes, octaves, direction);
      this.programPitches = {
        notes, direction, octaves,
        pitches: direction === 6 && pitches.length
          ? Array.from({ length: 16 }, () => pitches[Math.floor(Math.random() * pitches.length)])
          : pitches,
      };
    }
    return {
      direction: direction === 4 ? 1 : direction === 5 ? 2 : 0,
      division, gate, velocity: DEFAULT_VELOCITY, pitches: this.programPitches!.pitches, hold: this.holdEnabled,
    };
  }

  refreshPendingAudio(now: number): void {
    if (this.pending && this.pending.at > now) this.cancelPending();
  }

  stop(): void {
    this.cancelPending();
    if (this.active) {
      this.active.cancelAudio();
      this.output.playMidi(this.active.release);
      this.active = undefined;
    }
    this.firstStep = this.lastStep = this.revision = this.division = undefined;
    this.restartRequested = false;
    this.randomStep = undefined;
  }

  update(transport: TransportSnapshot, now: number): number | undefined {
    if (transport.state === 'lost') this.setArmed(false);
    if (!this.armed || transport.state !== 'playing' || this.notes.length === 0) {
      this.stop();
      return;
    }

    const division = ARP_DIVISIONS[this.settings.division];
    if (transport.revision !== this.revision || division !== this.division) {
      this.stop();
      this.revision = transport.revision;
      this.division = division;
    }

    if (this.restartRequested) {
      this.cancelPending();
      this.firstStep = undefined;
      this.restartRequested = false;
    }
    this.sendDue(now);
    const { index, at, msPerBeat } = nextGridStep(transport, division, now, this.lastStep);
    const insideLoop = !transport.loop || index * division < transport.loop.start + transport.loop.length - 1e-7;
    if (at - now <= LOOKAHEAD_MS && insideLoop) {
      const note = this.noteFor(index);
      const duration = division * msPerBeat * this.settings.gate / 100;
      this.prepare(index, note, at, duration);
      this.sendDue(now);
    } else {
      this.cancelPending();
    }

    return Math.min(this.pending?.at ?? Infinity, this.active?.until ?? Infinity);
  }

  private prepare(index: number, note: number, at: number, duration: number): void {
    const pending = this.pending;
    if (pending && pending.index === index && pending.attack.note === note
        && Math.abs(pending.at - at) < 3 && Math.abs(pending.until - at - duration) < 3) return;
    this.cancelPending();
    const voice = 'arp:' + this.serial++;
    const attack: NoteAttack = { type: 'noteOn', window: this.slot, voice, note, timbre: 'harp', velocity: DEFAULT_VELOCITY };
    const release: NoteRelease = { type: 'noteOff', window: this.slot, voice, note };
    const until = at + duration;
    this.pending = { index, at, until, attack, release, cancelAudio: this.output.scheduleAudio(attack, at, until) };
  }

  private sendDue(now: number): void {
    const step = this.pending;
    if (this.active && (this.active.until <= now || (step && step.at <= now))) {
      this.output.playMidi(this.active.release);
      this.active = undefined;
    }
    if (!step || step.at > now) return;
    this.pending = undefined;
    this.lastStep = step.index;
    if (step.until <= now) return;
    this.firstStep ??= step.index;
    this.output.playMidi(step.attack);
    this.active = step;
    this.onStep?.({ index: step.index, division: ARP_DIVISIONS[this.settings.division], note: step.attack.note, at: step.at });
  }

  private cancelPending(): void {
    this.pending?.cancelAudio();
    this.pending = undefined;
  }
}
