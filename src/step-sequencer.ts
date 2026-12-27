import type { NoteEvent } from './instrument.ts';
import type { TransportSnapshot } from './transport.ts';

export const LOOKAHEAD_MS = 40;

export type NoteAttack = Extract<NoteEvent, { type: 'noteOn' }>;
export type NoteRelease = Extract<NoteEvent, { type: 'noteOff' }>;
export type SequenceOutput = {
  scheduleAudio: (event: NoteAttack, at: number, until: number) => () => void;
  playMidi: (event: NoteEvent) => void;
};

export function nextGridStep(
  transport: Extract<TransportSnapshot, { bpm: number }> & { gridGraceMs?: number },
  division: number, now: number, lastStep = -Infinity,
) {
  const msPerBeat = 60_000 / transport.bpm;
  // An external phase correction can move the grid just ahead of a pending
  // attack. Allow a short late delivery once, never replay a completed step.
  const grace = (transport.gridGraceMs ?? 0) / msPerBeat;
  const index = Math.max(Math.ceil((transport.beat - grace) / division - 1e-8), lastStep + 1);
  return { index, at: now + Math.max(0, (index * division - transport.beat) * msPerBeat), msPerBeat };
}
