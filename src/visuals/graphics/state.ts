import type { ArpStep, PerformanceEvent } from '../../performance-events.ts';
import { SharedHarmony, type Harmony, type NoteEvent, type PlayingWindow } from '../../instrument.ts';
import type { TransportSnapshot } from '../../transport.ts';

export const timeNow = () => performance.timeOrigin + performance.now();

type Clock = { at: number; snapshot: TransportSnapshot };
export type GraphicNote = {
  note: number; velocity: number; window: PlayingWindow; from: number; to?: number;
};

export type GraphicsState = {
  harmony: Harmony;
  clock: Clock;
  voices: GraphicNote[];
  notes: GraphicNote[];
  arp?: ArpStep;
  attack?: { at: number; note: number; velocity: number };
  pitchAttacks: Array<{ at: number; velocity: number } | undefined>;
};

export function positionAt(clock: Clock, at: number): number {
  const { snapshot } = clock;
  if (!('beat' in snapshot)) return 0;
  if (snapshot.state === 'stopped') return snapshot.beat;
  return snapshot.beat + (at - clock.at) * snapshot.bpm / 60_000;
}

export function initialState(): GraphicsState {
  return {
    harmony: new SharedHarmony().current,
    clock: { at: timeNow(), snapshot: { state: 'waiting' } },
    voices: [], notes: [], pitchAttacks: [],
  };
}

const keyOf = (note: NoteEvent) => note.window + '/' + note.voice;

export function createPerformanceState() {
  let state = initialState();
  const active = new Map<string, GraphicNote>();
  const listeners = new Set<() => void>();

  function release(key: string, beat: number): void {
    const voice = active.get(key);
    if (!voice) return;
    voice.to = Math.max(beat, voice.from);
    active.delete(key);
  }

  function accept(event: PerformanceEvent): void {
    const at = performance.timeOrigin + event.at;
    switch (event.type) {
      case 'chord':
        state.harmony = event.harmony;
        break;
      case 'notes': {
        const beat = positionAt(state.clock, at);
        for (const note of event.notes) {
          const key = keyOf(note);
          release(key, beat);
          if (note.type === 'noteOff') continue;
          const voice = { note: note.note, velocity: note.velocity, window: note.window, from: beat };
          active.set(key, voice);
          state.notes.push(voice);
          state.attack = { at, note: note.note, velocity: note.velocity };
          state.pitchAttacks[note.note % 12] = state.attack;
        }
        state.notes = state.notes.slice(-128);
        state.voices = [...active.values()];
        break;
      }
      case 'transport': {
        const previous = state.clock.snapshot;
        const next = event.snapshot;
        if ('revision' in next && 'revision' in previous && next.revision !== previous.revision) {
          for (const note of active.values()) note.from = next.beat;
          state.notes = [...active.values()];
          state.arp = undefined;
        }
        state.clock = { at, snapshot: next };
        if (!event.arpArmed) state.arp = undefined;
        break;
      }
      case 'arp':
        state.arp = { index: event.index, division: event.division, note: event.note, at };
        break;
      case 'silence': {
        const beat = positionAt(state.clock, at);
        for (const key of active.keys()) release(key, beat);
        state = { ...state, voices: [], arp: undefined, attack: undefined, pitchAttacks: [] };
        break;
      }
    }
    for (const listener of listeners) listener();
  }

  return {
    accept,
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function pitchEnergy(state: GraphicsState): number[] {
  const result = Array<number>(12).fill(0);
  for (const voice of state.voices) {
    const pitch = voice.note % 12;
    result[pitch] = Math.max(result[pitch], voice.velocity / 127);
  }
  return result;
}
